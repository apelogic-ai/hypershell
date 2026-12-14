use aws_sdk_dynamodb::{
    Client as DynamoClient,
    config::{Credentials, Region},
};
use aws_smithy_http_client::test_util::{ReplayEvent, StaticReplayClient};
use aws_smithy_types::body::SdkBody;
use http::{Request, Response};
use hypershell_agentcore::{
    aws::{
        ADMISSION_REPORT_CURSOR_KEY, ADMISSION_SCAN_PAGE, ADMISSION_SCAN_PAGES,
        DynamoAuthorityStore,
    },
    run_admission_report::{
        AdmittedRun, AdmittedRunReporter, AdmittedRunStore, HttpAdmittedRunReporter,
        REPORTS_PER_PASS, RunReportError, report_admitted_runs, report_body,
    },
    startup::RegistrationSecret,
};
use serde_json::json;
use std::{
    future::Future,
    io::{Read, Write},
    net::TcpListener,
    sync::{Arc, Mutex},
    thread,
};

const INVOKER: &str = "arn:aws:iam::123456789012:role/backend-renewal";
const CALLER: &str = "arn:aws:iam::123456789012:role/customer-caller";

fn registration() -> RegistrationSecret {
    RegistrationSecret {
        backend_id: "backend-one".into(),
        backend_credential: "credential-one".into(),
        session_id: "session-one".into(),
        lease_generation: "1".into(),
    }
}

fn run(run_id: &str, caller: &str, state: &str) -> AdmittedRun {
    AdmittedRun {
        run_id: run_id.into(),
        grant_digest: Some(format!("sha256:{}", "a".repeat(64))),
        agent_ref: "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/example".into(),
        harness_id: None,
        caller_principal: caller.into(),
        state: state.into(),
        created_at: 1_765_620_000,
        updated_at: 1_765_620_005,
    }
}

// What the reporter asked the store for: the invoker it leaves out and the most runs it wants.
type Asked = (Option<String>, usize);

#[derive(Clone, Default)]
struct MemoryStore {
    pending: Arc<Mutex<Vec<AdmittedRun>>>,
    marked: Arc<Mutex<Vec<(String, String, String)>>>,
    mark_fails_for: Option<String>,
    asked: Arc<Mutex<Option<Asked>>>,
}

impl AdmittedRunStore for MemoryStore {
    fn pending_reports(
        &self,
        own_invoker: Option<&str>,
        max: usize,
    ) -> impl Future<Output = Result<Vec<AdmittedRun>, RunReportError>> + Send {
        *self.asked.lock().expect("asked") = Some((own_invoker.map(str::to_owned), max));
        let pending = self.pending.lock().expect("pending").clone();
        async move { Ok(pending) }
    }

    fn mark_reported(
        &self,
        run: &AdmittedRun,
        grant_digest: &str,
    ) -> impl Future<Output = Result<(), RunReportError>> + Send {
        let marked = Arc::clone(&self.marked);
        let entry = (
            run.run_id.clone(),
            run.state.clone(),
            grant_digest.to_owned(),
        );
        let fails = self.mark_fails_for.as_deref() == Some(run.run_id.as_str());
        async move {
            if fails {
                return Err(RunReportError);
            }
            marked.lock().expect("marked").push(entry);
            Ok(())
        }
    }
}

#[derive(Clone, Default)]
struct MemoryReporter {
    sent: Arc<Mutex<Vec<(String, serde_json::Value)>>>,
    refuses: Option<String>,
}

impl AdmittedRunReporter for MemoryReporter {
    fn report(
        &self,
        _registration: &RegistrationSecret,
        run_id: &str,
        body: &serde_json::Value,
    ) -> impl Future<Output = Result<(), RunReportError>> + Send {
        let sent = Arc::clone(&self.sent);
        let entry = (run_id.to_owned(), body.clone());
        let refused = self.refuses.as_deref() == Some(run_id);
        async move {
            sent.lock().expect("sent").push(entry);
            if refused { Err(RunReportError) } else { Ok(()) }
        }
    }
}

#[test]
fn the_report_carries_only_identifiers_the_caller_the_state_and_times() {
    let body = report_body(&run("run-1", CALLER, "running"), "sha256:abc").expect("body");
    assert_eq!(
        body,
        json!({
            "grantDigest": "sha256:abc",
            "agentRef": { "id": "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/example" },
            "caller": { "principal": CALLER },
            "state": "running",
            "startedAt": "2025-12-13T10:00:00Z",
            "updatedAt": "2025-12-13T10:00:05Z",
        })
    );
    let mut with_harness = run("run-1", CALLER, "running");
    with_harness.harness_id = Some("harness-1".into());
    assert_eq!(
        report_body(&with_harness, "sha256:abc").expect("body")["harnessId"],
        "harness-1"
    );
}

#[tokio::test]
async fn a_run_is_marked_reported_only_after_the_control_plane_accepts_it() {
    let store = MemoryStore::default();
    store
        .pending
        .lock()
        .expect("pending")
        .push(run("run-1", CALLER, "running"));
    let reporter = MemoryReporter::default();

    report_admitted_runs(&registration(), Some(INVOKER), &store, &reporter)
        .await
        .expect("reports");

    assert_eq!(reporter.sent.lock().expect("sent").len(), 1);
    assert_eq!(
        *store.asked.lock().expect("asked"),
        Some((Some(INVOKER.to_owned()), REPORTS_PER_PASS))
    );
    assert_eq!(
        *store.marked.lock().expect("marked"),
        [(
            "run-1".into(),
            "running".into(),
            format!("sha256:{}", "a".repeat(64))
        )]
    );
}

// A refused report is tried again next time. It must not stop the renewal or hold back the next run.
#[tokio::test]
async fn a_refused_report_is_not_marked_and_does_not_hold_back_the_next_run() {
    let store = MemoryStore::default();
    store.pending.lock().expect("pending").extend([
        run("run-1", CALLER, "running"),
        run("run-2", CALLER, "completed"),
    ]);
    let reporter = MemoryReporter {
        refuses: Some("run-1".into()),
        ..Default::default()
    };

    report_admitted_runs(&registration(), Some(INVOKER), &store, &reporter)
        .await
        .expect("a refused report does not fail the renewal");

    assert_eq!(reporter.sent.lock().expect("sent").len(), 2);
    assert_eq!(
        *store.marked.lock().expect("marked"),
        [(
            "run-2".into(),
            "completed".into(),
            format!("sha256:{}", "a".repeat(64))
        )]
    );
}

// The backend's own test runs are reported by the test-run path, under the request's ID.
#[tokio::test]
async fn a_failed_marker_still_reports_the_next_run_and_the_renewal_goes_on() {
    let store = MemoryStore {
        mark_fails_for: Some("run-1".into()),
        ..Default::default()
    };
    store.pending.lock().expect("pending").extend([
        run("run-1", CALLER, "running"),
        run("run-2", CALLER, "running"),
    ]);
    let reporter = MemoryReporter::default();

    report_admitted_runs(&registration(), Some(INVOKER), &store, &reporter)
        .await
        .expect("a marker failure does not fail the renewal");

    assert_eq!(reporter.sent.lock().expect("sent").len(), 2);
    assert_eq!(store.marked.lock().expect("marked").len(), 1);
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

fn dynamo_event(status: u16, body: &serde_json::Value, error: Option<&str>) -> ReplayEvent {
    let mut response = Response::builder()
        .status(status)
        .header("content-type", "application/x-amz-json-1.0");
    if let Some(error) = error {
        response = response.header("x-amzn-errortype", error);
    }
    ReplayEvent::new(
        Request::builder()
            .method("POST")
            .uri("https://dynamodb.invalid/")
            .body(SdkBody::empty())
            .expect("request"),
        response
            .body(SdkBody::from(body.to_string().into_bytes()))
            .expect("response"),
    )
}

fn request_json(body: Option<&[u8]>) -> serde_json::Value {
    serde_json::from_slice(body.expect("body")).expect("JSON body")
}

#[tokio::test]
async fn marking_requires_the_run_to_still_exist_in_the_reported_state() {
    let http = StaticReplayClient::new(vec![
        dynamo_event(200, &json!({}), None),
        dynamo_event(
            400,
            &json!({
                "__type": "com.amazonaws.dynamodb.v20120810#ConditionalCheckFailedException",
                "message": "The conditional request failed"
            }),
            Some("ConditionalCheckFailedException"),
        ),
    ]);
    let store = DynamoAuthorityStore::new(dynamo(http.clone()), "authority");
    let admitted = run("run-1", CALLER, "admitted");

    store
        .mark_reported(&admitted, "sha256:digest")
        .await
        .expect("marked");
    assert!(
        store
            .mark_reported(&admitted, "sha256:digest")
            .await
            .is_err()
    );

    let first_mark = http.actual_requests().next().expect("request");
    let request = request_json(first_mark.body().bytes());
    assert_eq!(request["Key"], json!({ "run_id": { "S": "run-1" } }));
    assert_eq!(
        request["ConditionExpression"],
        "attribute_exists(run_id) AND (#state = :state OR (attribute_not_exists(#state) AND :state = :admitted))"
    );
    assert_eq!(
        request["UpdateExpression"],
        "SET reported_state = :state, reported_grant_digest = :grant_digest"
    );
    assert_eq!(
        request["ExpressionAttributeValues"][":state"],
        json!({ "S": "admitted" })
    );
    assert_eq!(
        request["ExpressionAttributeValues"][":grant_digest"],
        json!({ "S": "sha256:digest" })
    );
}

// A local control plane that answers each request with the next status and records what it received.
fn control_plane(statuses: Vec<u16>) -> (String, Arc<Mutex<Vec<String>>>, thread::JoinHandle<()>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("listener");
    let address = listener.local_addr().expect("address");
    let captured = Arc::new(Mutex::new(Vec::new()));
    let capture = Arc::clone(&captured);
    let server = thread::spawn(move || {
        for status in statuses {
            let (mut stream, _) = listener.accept().expect("request");
            let mut request = Vec::new();
            let mut buffer = [0_u8; 8192];
            loop {
                let read = stream.read(&mut buffer).expect("read");
                request.extend_from_slice(&buffer[..read]);
                let text = String::from_utf8_lossy(&request).to_string();
                if let Some(end) = text.find("\r\n\r\n") {
                    let length = text[..end]
                        .lines()
                        .find_map(|line| {
                            line.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|value| value.trim().parse::<usize>().unwrap_or(0))
                        })
                        .unwrap_or(0);
                    if request.len() >= end + 4 + length {
                        break;
                    }
                }
            }
            capture
                .lock()
                .expect("capture")
                .push(String::from_utf8(request).expect("text"));
            write!(
                stream,
                "HTTP/1.1 {status} X\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
            )
            .expect("response");
        }
    });
    (format!("http://{address}"), captured, server)
}

#[tokio::test]
async fn the_http_reporter_puts_the_report_on_the_governor_session_and_marks_only_accepted_runs() {
    let (base_url, captured, server) = control_plane(vec![201, 409]);
    let reporter = HttpAdmittedRunReporter::new(base_url);
    let store = MemoryStore::default();
    store.pending.lock().expect("pending").extend([
        run("run-1", CALLER, "running"),
        run("run-2", CALLER, "completed"),
    ]);

    report_admitted_runs(&registration(), Some(INVOKER), &store, &reporter)
        .await
        .expect("reports");
    server.join().expect("server");

    assert_eq!(
        *store.marked.lock().expect("marked"),
        [(
            "run-1".into(),
            "running".into(),
            format!("sha256:{}", "a".repeat(64))
        )]
    );
    let requests = captured.lock().expect("captured");
    assert_eq!(requests.len(), 2);
    let first = requests[0].to_ascii_lowercase();
    assert!(
        requests[0].starts_with("PUT /api/v1/governor/runs/run-1/admission HTTP/1.1\r\n"),
        "{}",
        requests[0]
    );
    assert!(first.contains("\r\nauthorization: bearer credential-one\r\n"));
    assert!(first.contains("\r\nx-governor-session: session-one\r\n"));
    assert!(first.contains("\r\nx-governor-lease-generation: 1\r\n"));
    assert!(first.contains("\r\nx-request-id: run-1-admission-running\r\n"));
    let body: serde_json::Value =
        serde_json::from_str(requests[0].split("\r\n\r\n").nth(1).expect("body")).expect("JSON");
    assert_eq!(
        body,
        report_body(
            &run("run-1", CALLER, "running"),
            &format!("sha256:{}", "a".repeat(64))
        )
        .expect("body")
    );
    assert!(requests[1].starts_with("PUT /api/v1/governor/runs/run-2/admission HTTP/1.1\r\n"));
}

fn row(run_id: &str, caller: &str) -> serde_json::Value {
    json!({
        "run_id": { "S": run_id }, "caller_principal": { "S": caller },
        "runtime_arn": { "S": "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/example" },
        "state": { "S": "running" }, "created_at": { "N": "1765620000" },
        "grant_digest": { "S": "sha256:digest" }
    })
}

fn cursor_item(after: Option<&str>) -> ReplayEvent {
    let body = match after {
        Some(after) => json!({ "Item": {
            "run_id": { "S": ADMISSION_REPORT_CURSOR_KEY }, "after_run_id": { "S": after }
        } }),
        None => json!({}),
    };
    dynamo_event(200, &body, None)
}

fn page(items: Vec<serde_json::Value>, next: Option<&str>) -> ReplayEvent {
    let mut body = json!({ "Items": items, "Count": 1, "ScannedCount": ADMISSION_SCAN_PAGE });
    if let Some(next) = next {
        body["LastEvaluatedKey"] = json!({ "run_id": { "S": next } });
    }
    dynamo_event(200, &body, None)
}

// More reportable rows than one pass reports, behind rows the report skips, read by one store and then by a new store
// (a cold renewal): the second pass continues right after the last run the first one returned, so none is skipped.
#[tokio::test]
async fn a_pass_reports_only_reportable_runs_and_the_next_pass_even_cold_continues_after_the_last_one()
 {
    let mut first_page: Vec<serde_json::Value> = Vec::new();
    for index in 0..30 {
        first_page.push(row(&format!("own-{index}"), INVOKER));
    }
    for index in 0..10 {
        let mut no_digest = row(&format!("nodigest-{index}"), CALLER);
        no_digest
            .as_object_mut()
            .expect("row")
            .remove("grant_digest");
        first_page.push(no_digest);
    }
    for index in 0..5 {
        let mut malformed = row(&format!("malformed-{index}"), CALLER);
        malformed["created_at"] = json!({ "N": i64::MAX.to_string() });
        first_page.push(malformed);
    }
    for index in 0..55 {
        first_page.push(row(&format!("run-{index:03}"), CALLER));
    }
    let second_page: Vec<serde_json::Value> = (55..115)
        .map(|index| row(&format!("run-{index:03}"), CALLER))
        .collect();
    let resumed_page: Vec<serde_json::Value> = (100..115)
        .map(|index| row(&format!("run-{index:03}"), CALLER))
        .collect();
    let http = StaticReplayClient::new(vec![
        cursor_item(None),
        page(first_page, Some("last-of-first-page")),
        page(second_page, None),
        dynamo_event(200, &json!({}), None),
        cursor_item(Some("run-099")),
        page(resumed_page, None),
        dynamo_event(200, &json!({}), None),
    ]);

    let first = DynamoAuthorityStore::new(dynamo(http.clone()), "authority")
        .pending_reports(Some(INVOKER), REPORTS_PER_PASS)
        .await
        .expect("first pass");
    assert_eq!(first.len(), REPORTS_PER_PASS);
    assert!(first.iter().all(|run| run.run_id.starts_with("run-")));
    assert_eq!(first.last().expect("last").run_id, "run-099");

    let second = DynamoAuthorityStore::new(dynamo(http.clone()), "authority")
        .pending_reports(Some(INVOKER), REPORTS_PER_PASS)
        .await
        .expect("second pass, from a new store");
    assert_eq!(
        second
            .iter()
            .map(|run| run.run_id.as_str())
            .collect::<Vec<_>>(),
        (100..115)
            .map(|index| format!("run-{index:03}"))
            .collect::<Vec<_>>()
    );

    let requests = http.actual_requests().collect::<Vec<_>>();
    assert_eq!(requests.len(), 7);
    let get = request_json(requests[0].body().bytes());
    assert_eq!(
        get["Key"],
        json!({ "run_id": { "S": ADMISSION_REPORT_CURSOR_KEY } })
    );
    let scan = request_json(requests[1].body().bytes());
    assert_eq!(scan["Limit"], ADMISSION_SCAN_PAGE);
    assert_eq!(
        scan["FilterExpression"],
        "attribute_exists(caller_principal) AND attribute_exists(runtime_arn) AND (attribute_not_exists(reported_state) OR reported_state <> #state)"
    );
    assert!(scan.get("ExclusiveStartKey").is_none());
    assert_eq!(
        request_json(requests[2].body().bytes())["ExclusiveStartKey"],
        json!({ "run_id": { "S": "last-of-first-page" } })
    );
    let saved = request_json(requests[3].body().bytes());
    assert_eq!(
        saved["Key"],
        json!({ "run_id": { "S": ADMISSION_REPORT_CURSOR_KEY } })
    );
    assert_eq!(saved["UpdateExpression"], "SET after_run_id = :after");
    assert_eq!(
        saved["ExpressionAttributeValues"][":after"],
        json!({ "S": "run-099" })
    );
    assert_eq!(
        request_json(requests[5].body().bytes())["ExclusiveStartKey"],
        json!({ "run_id": { "S": "run-099" } })
    );
    // After the table's last page the next pass starts over.
    assert_eq!(
        request_json(requests[6].body().bytes())["UpdateExpression"],
        "REMOVE after_run_id"
    );
}

#[tokio::test]
async fn a_pass_reads_at_most_its_page_budget_and_saves_where_it_stopped() {
    let mut events = vec![cursor_item(None)];
    events.extend(
        (0..ADMISSION_SCAN_PAGES).map(|index| page(Vec::new(), Some(&format!("key-{index}")))),
    );
    events.push(dynamo_event(200, &json!({}), None));
    let http = StaticReplayClient::new(events);

    let runs = DynamoAuthorityStore::new(dynamo(http.clone()), "authority")
        .pending_reports(Some(INVOKER), REPORTS_PER_PASS)
        .await
        .expect("pass");

    assert!(runs.is_empty());
    let requests = http.actual_requests().collect::<Vec<_>>();
    assert_eq!(
        requests.len(),
        ADMISSION_SCAN_PAGES + 2,
        "one read of the cursor, the page budget, one save"
    );
    let saved = request_json(requests[ADMISSION_SCAN_PAGES + 1].body().bytes());
    assert_eq!(
        saved["ExpressionAttributeValues"][":after"],
        json!({ "S": format!("key-{}", ADMISSION_SCAN_PAGES - 1) })
    );
}
