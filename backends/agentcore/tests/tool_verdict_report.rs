//! Reporting the gateway's tool verdicts from the renewal: each run's unreported verdicts are sent once, in order,
//! as a verdict batch, and marked reported only after the control plane took them.

use aws_sdk_dynamodb::{
    Client as DynamoClient,
    config::{Credentials, Region},
};
use aws_smithy_http_client::test_util::{ReplayEvent, StaticReplayClient};
use aws_smithy_types::body::SdkBody;
use http::{Request, Response};
use hypershell_agentcore::{
    aws::{DynamoAuthorityStore, VERDICTS_PER_RUN_PASS},
    interceptor::{CallRecorder, ToolVerdict, ToolVerdictEffect},
    startup::RegistrationSecret,
    tool_verdict_report::{
        PendingVerdicts, ToolVerdictReporter, ToolVerdictStore, VerdictReportError,
        report_tool_verdicts, verdict_batch,
    },
};
use serde_json::{Value, json};
use std::sync::Mutex;

fn registration() -> RegistrationSecret {
    RegistrationSecret {
        backend_id: "backend-one".into(),
        backend_credential: "credential".into(),
        session_id: "session".into(),
        lease_generation: "1".into(),
    }
}

fn verdict(tool: &str, effect: ToolVerdictEffect) -> ToolVerdict {
    ToolVerdict {
        tool_name: tool.to_owned(),
        effect,
        reason: match effect {
            ToolVerdictEffect::Allow => "The tool is in the run's tools.",
            ToolVerdictEffect::Deny => "Not in this run's tools.",
            ToolVerdictEffect::Ask => "Consent is required.",
        }
        .to_owned(),
        occurred_at: 1_800_000_000,
    }
}

#[derive(Default)]
struct Store {
    pending: Vec<PendingVerdicts>,
    marked: Mutex<Vec<(String, usize, usize)>>,
}

impl ToolVerdictStore for Store {
    async fn pending_verdicts(
        &self,
        _max: usize,
    ) -> Result<Vec<PendingVerdicts>, VerdictReportError> {
        Ok(self.pending.clone())
    }

    async fn mark_verdicts_reported(
        &self,
        run_id: &str,
        from: usize,
        to: usize,
    ) -> Result<(), VerdictReportError> {
        self.marked
            .lock()
            .unwrap()
            .push((run_id.to_owned(), from, to));
        Ok(())
    }
}

#[derive(Default)]
struct Reporter {
    refuse: Vec<String>,
    sent: Mutex<Vec<(String, String, Value)>>,
}

impl ToolVerdictReporter for Reporter {
    async fn report(
        &self,
        _registration: &RegistrationSecret,
        run_id: &str,
        request_id: &str,
        body: &Value,
    ) -> Result<(), VerdictReportError> {
        if self.refuse.iter().any(|refused| refused == run_id) {
            return Err(VerdictReportError);
        }
        self.sent
            .lock()
            .unwrap()
            .push((run_id.to_owned(), request_id.to_owned(), body.clone()));
        Ok(())
    }
}

#[test]
fn a_batch_carries_only_the_tool_its_verdict_the_reason_and_the_time() {
    let batch = verdict_batch(&PendingVerdicts {
        run_id: "run-one".into(),
        start: 2,
        verdicts: vec![
            verdict("getIssue", ToolVerdictEffect::Allow),
            verdict("searchIssues", ToolVerdictEffect::Deny),
            verdict("updateIssue", ToolVerdictEffect::Ask),
        ],
    })
    .unwrap();
    assert_eq!(
        batch,
        json!({ "verdicts": [
            { "callId": "3", "toolName": "getIssue", "effect": "allow", "reason": "The tool is in the run's tools.", "occurredAt": "2027-01-15T08:00:00Z" },
            { "callId": "4", "toolName": "searchIssues", "effect": "deny", "reason": "Not in this run's tools.", "occurredAt": "2027-01-15T08:00:00Z" },
            { "callId": "5", "toolName": "updateIssue", "effect": "ask", "reason": "Consent is required.", "occurredAt": "2027-01-15T08:00:00Z" },
        ]})
    );
}

#[tokio::test]
async fn each_runs_new_verdicts_are_sent_once_then_marked_and_a_refusal_is_tried_again() {
    let store = Store {
        pending: vec![
            PendingVerdicts {
                run_id: "run-one".into(),
                start: 0,
                verdicts: vec![verdict("getIssue", ToolVerdictEffect::Allow)],
            },
            PendingVerdicts {
                run_id: "run-two".into(),
                start: 1,
                verdicts: vec![
                    verdict("searchIssues", ToolVerdictEffect::Deny),
                    verdict("getIssue", ToolVerdictEffect::Allow),
                ],
            },
        ],
        ..Store::default()
    };
    // The control plane doesn't know run-two yet (its run isn't reported): it is tried again next time.
    let reporter = Reporter {
        refuse: vec!["run-two".into()],
        ..Reporter::default()
    };

    report_tool_verdicts(&registration(), &store, &reporter)
        .await
        .unwrap();

    let sent = reporter.sent.lock().unwrap();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].0, "run-one");
    // The request identity names the range, so a retry of the same verdicts is the same request.
    assert_eq!(sent[0].1, "run-one-verdicts-0-1");
    assert_eq!(
        *store.marked.lock().unwrap(),
        [("run-one".to_owned(), 0, 1)]
    );
}

fn dynamo(http: StaticReplayClient) -> DynamoClient {
    DynamoClient::from_conf(
        aws_sdk_dynamodb::Config::builder()
            .region(Region::new("us-east-1"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://dynamodb.invalid")
            .http_client(http)
            .build(),
    )
}

fn dynamo_event(status: u16, body: &Value) -> ReplayEvent {
    ReplayEvent::new(
        Request::builder()
            .method("POST")
            .uri("https://dynamodb.invalid/")
            .body(SdkBody::empty())
            .expect("request"),
        Response::builder()
            .status(status)
            .header("content-type", "application/x-amz-json-1.0")
            .body(SdkBody::from(body.to_string().into_bytes()))
            .expect("response"),
    )
}

fn sent(http: &StaticReplayClient, index: usize) -> Value {
    let request = http.actual_requests().nth(index).expect("request");
    serde_json::from_slice(request.body().bytes().expect("body")).expect("JSON body")
}

#[tokio::test]
async fn a_verdict_is_one_append_to_its_existing_runs_row_and_carries_no_arguments() {
    let http = StaticReplayClient::new(vec![dynamo_event(200, &json!({}))]);
    let store = DynamoAuthorityStore::new(dynamo(http.clone()), "authority");
    store
        .record("run-1", &verdict("getIssue", ToolVerdictEffect::Deny))
        .await
        .unwrap();

    let request = sent(&http, 0);
    assert_eq!(request["Key"], json!({ "run_id": { "S": "run-1" } }));
    assert_eq!(
        request["UpdateExpression"],
        "SET tool_verdicts = list_append(if_not_exists(tool_verdicts, :none), :verdict)"
    );
    assert_eq!(request["ConditionExpression"], "attribute_exists(run_id)");
    assert_eq!(
        request["ExpressionAttributeValues"][":verdict"],
        json!({ "L": [{ "M": {
            "tool": { "S": "getIssue" }, "effect": { "S": "deny" },
            "reason": { "S": "Not in this run's tools." }, "at": { "N": "1800000000" }
        } }] })
    );
}

fn entry(tool: &str, allowed: bool) -> Value {
    json!({ "M": {
        "tool": { "S": tool }, "allowed": { "BOOL": allowed },
        "reason": { "S": "The tool is in the run's tools." }, "at": { "N": "1800000000" }
    } })
}

fn effect_entry(tool: &str, effect: &str) -> Value {
    json!({ "M": {
        "tool": { "S": tool }, "effect": { "S": effect },
        "reason": { "S": "Consent is required." }, "at": { "N": "1800000000" }
    } })
}

#[tokio::test]
async fn pending_verdicts_number_on_from_those_already_reported_and_marking_removes_them() {
    let http = StaticReplayClient::new(vec![
        dynamo_event(200, &json!({})),
        dynamo_event(
            200,
            &json!({ "Items": [
            // One verdict was reported and removed earlier: the row's first entry is call 2.
            { "run_id": { "S": "run-1" }, "verdicts_reported": { "N": "1" },
              "tool_verdicts": { "L": [entry("searchIssues", false), entry("getIssue", true)] } },
            // A verdict the store cannot read: the run is skipped whole, never renumbered.
            { "run_id": { "S": "run-2" }, "tool_verdicts": { "L": [{ "M": { "tool": { "S": "x" } } }] } },
            { "run_id": { "S": "run-3" }, "tool_verdicts": { "L": [entry("getIssue", true)] } },
            { "run_id": { "S": "run-4" }, "tool_verdicts": { "L": [effect_entry("updateIssue", "ask")] } },
        ], "Count": 4, "ScannedCount": 4 }),
        ),
        dynamo_event(200, &json!({})),
        dynamo_event(200, &json!({})),
    ]);
    let store = DynamoAuthorityStore::new(dynamo(http.clone()), "authority");

    let pending = store.pending_verdicts(100).await.unwrap();
    assert_eq!(
        pending
            .iter()
            .map(|run| (run.run_id.as_str(), run.start, run.verdicts.len()))
            .collect::<Vec<_>>(),
        [("run-1", 1, 2), ("run-3", 0, 1), ("run-4", 0, 1)]
    );
    assert_eq!(
        pending[0]
            .verdicts
            .iter()
            .map(|verdict| verdict.effect)
            .collect::<Vec<_>>(),
        [ToolVerdictEffect::Deny, ToolVerdictEffect::Allow]
    );
    assert_eq!(pending[2].verdicts[0].effect, ToolVerdictEffect::Ask);
    assert_eq!(
        verdict_batch(&pending[0]).unwrap()["verdicts"][0]["callId"],
        "2"
    );
    assert_eq!(
        sent(&http, 1)["FilterExpression"],
        "size(tool_verdicts) > :none"
    );

    store.mark_verdicts_reported("run-1", 1, 3).await.unwrap();
    let mark = sent(&http, 3);
    // The reported entries leave the row, so a long run's row never grows toward the item size limit.
    assert_eq!(
        mark["UpdateExpression"],
        "SET verdicts_reported = :to REMOVE tool_verdicts[0], tool_verdicts[1]"
    );
    assert_eq!(
        mark["ConditionExpression"],
        "attribute_exists(run_id) AND ((attribute_not_exists(verdicts_reported) AND :from = :zero) OR verdicts_reported = :from)"
    );
    assert_eq!(
        mark["ExpressionAttributeValues"][":from"],
        json!({ "N": "1" })
    );
    assert_eq!(
        mark["ExpressionAttributeValues"][":to"],
        json!({ "N": "3" })
    );
}

#[tokio::test]
async fn a_run_with_many_calls_is_reported_a_bounded_share_per_pass() {
    let many = (0..250)
        .map(|index| entry(&format!("tool-{index}"), true))
        .collect::<Vec<_>>();
    let http = StaticReplayClient::new(vec![
        dynamo_event(200, &json!({})),
        dynamo_event(
            200,
            &json!({ "Items": [
            { "run_id": { "S": "run-1" }, "tool_verdicts": { "L": many } },
        ], "Count": 1, "ScannedCount": 1 }),
        ),
        dynamo_event(200, &json!({})),
        dynamo_event(200, &json!({})),
    ]);
    let store = DynamoAuthorityStore::new(dynamo(http.clone()), "authority");

    let pending = store.pending_verdicts(100).await.unwrap();
    assert_eq!(pending[0].verdicts.len(), VERDICTS_PER_RUN_PASS);
    assert_eq!(pending[0].verdicts[99].tool_name, "tool-99");
    store
        .mark_verdicts_reported("run-1", 0, VERDICTS_PER_RUN_PASS)
        .await
        .unwrap();
    let removed = sent(&http, 3)["UpdateExpression"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(removed.ends_with("tool_verdicts[98], tool_verdicts[99]"));
    assert!(removed.len() < 4096, "within DynamoDB's expression size");
}

/// A run's row as the store keeps it: unreported verdicts, after the count already reported and removed.
#[derive(Default)]
struct Row {
    reported: Mutex<usize>,
    verdicts: Mutex<Vec<ToolVerdict>>,
}

impl ToolVerdictStore for Row {
    async fn pending_verdicts(
        &self,
        _max: usize,
    ) -> Result<Vec<PendingVerdicts>, VerdictReportError> {
        let verdicts = self.verdicts.lock().unwrap();
        Ok(if verdicts.is_empty() {
            Vec::new()
        } else {
            vec![PendingVerdicts {
                run_id: "run-1".into(),
                start: *self.reported.lock().unwrap(),
                verdicts: verdicts
                    .iter()
                    .take(VERDICTS_PER_RUN_PASS)
                    .cloned()
                    .collect(),
            }]
        })
    }

    async fn mark_verdicts_reported(
        &self,
        _run_id: &str,
        from: usize,
        to: usize,
    ) -> Result<(), VerdictReportError> {
        let mut reported = self.reported.lock().unwrap();
        assert_eq!(*reported, from);
        self.verdicts.lock().unwrap().drain(..to - from);
        *reported = to;
        Ok(())
    }
}

#[tokio::test]
async fn every_call_of_a_long_run_is_reported_once_numbered_in_order_and_the_row_empties() {
    let row = Row::default();
    *row.verdicts.lock().unwrap() = (0..250)
        .map(|index| verdict(&format!("tool-{index}"), ToolVerdictEffect::Allow))
        .collect();
    let reporter = Reporter::default();
    for _ in 0..3 {
        report_tool_verdicts(&registration(), &row, &reporter)
            .await
            .unwrap();
    }
    let call_ids = reporter
        .sent
        .lock()
        .unwrap()
        .iter()
        .flat_map(|(_, _, body)| body["verdicts"].as_array().unwrap().clone())
        .map(|verdict| {
            verdict["callId"]
                .as_str()
                .unwrap()
                .parse::<usize>()
                .unwrap()
        })
        .collect::<Vec<_>>();
    assert_eq!(call_ids, (1..=250).collect::<Vec<_>>());
    assert!(row.verdicts.lock().unwrap().is_empty());
    assert_eq!(*row.reported.lock().unwrap(), 250);
}
