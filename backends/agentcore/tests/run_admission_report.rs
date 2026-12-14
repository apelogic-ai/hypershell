use aws_sdk_dynamodb::{
    Client as DynamoClient,
    config::{Credentials, Region},
};
use aws_smithy_http_client::test_util::{ReplayEvent, StaticReplayClient};
use aws_smithy_types::body::SdkBody;
use http::{Request, Response};
use hypershell_agentcore::{
    aws::{ADMISSION_SCAN_PAGE, ADMISSION_SCAN_PAGES, DynamoAuthorityStore},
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

#[derive(Clone, Default)]
struct MemoryStore {
    pending: Arc<Mutex<Vec<AdmittedRun>>>,
    marked: Arc<Mutex<Vec<(String, String, String)>>>,
    mark_fails_for: Option<String>,
}

impl AdmittedRunStore for MemoryStore {
    fn pending_reports(
        &self,
    ) -> impl Future<Output = Result<Vec<AdmittedRun>, RunReportError>> + Send {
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
async fn the_backends_own_test_runs_and_runs_without_a_grant_digest_are_not_reported() {
    let store = MemoryStore::default();
    let mut no_digest = run("run-3", CALLER, "cancelled");
    no_digest.grant_digest = None;
    store
        .pending
        .lock()
        .expect("pending")
        .extend([run("run-own", INVOKER, "running"), no_digest]);
    let reporter = MemoryReporter::default();

    report_admitted_runs(&registration(), Some(INVOKER), &store, &reporter)
        .await
        .expect("reports");

    assert!(reporter.sent.lock().expect("sent").is_empty());
    assert!(store.marked.lock().expect("marked").is_empty());
}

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

#[tokio::test]
async fn reports_are_capped_per_pass_and_skipped_rows_never_use_the_cap() {
    let store = MemoryStore::default();
    {
        let mut pending = store.pending.lock().expect("pending");
        pending.extend(
            (0..REPORTS_PER_PASS).map(|index| run(&format!("own-{index}"), INVOKER, "running")),
        );
        pending.extend(
            (0..=REPORTS_PER_PASS).map(|index| run(&format!("run-{index}"), CALLER, "running")),
        );
    }
    let reporter = MemoryReporter::default();

    report_admitted_runs(&registration(), Some(INVOKER), &store, &reporter)
        .await
        .expect("reports");

    let sent = reporter.sent.lock().expect("sent");
    assert_eq!(sent.len(), REPORTS_PER_PASS);
    assert!(sent.iter().all(|(run_id, _)| run_id.starts_with("run-")));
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

fn scan_page(items: &serde_json::Value, next: Option<&str>) -> ReplayEvent {
    let mut body = json!({ "Items": items, "Count": 1, "ScannedCount": ADMISSION_SCAN_PAGE });
    if let Some(next) = next {
        body["LastEvaluatedKey"] = json!({ "run_id": { "S": next } });
    }
    dynamo_event(200, &body, None)
}

fn request_json(body: Option<&[u8]>) -> serde_json::Value {
    serde_json::from_slice(body.expect("body")).expect("JSON body")
}

#[tokio::test]
async fn the_scan_reads_bounded_pages_and_the_next_pass_resumes_where_it_stopped() {
    let row = json!([{
        "run_id": { "S": "run-1" }, "caller_principal": { "S": CALLER },
        "runtime_arn": { "S": "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/example" },
        "state": { "S": "cancelled" }, "created_at": { "N": "1765620000" },
        "reported_grant_digest": { "S": "sha256:kept" }
    }]);
    let mut events: Vec<ReplayEvent> = (0..ADMISSION_SCAN_PAGES)
        .map(|page| {
            let items = if page == 0 { row.clone() } else { json!([]) };
            scan_page(&items, Some(&format!("key-{page}")))
        })
        .collect();
    events.push(scan_page(&json!([]), None));
    let http = StaticReplayClient::new(events);
    let store = DynamoAuthorityStore::new(dynamo(http.clone()), "authority");

    let first = store.pending_reports().await.expect("first pass");
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].grant_digest.as_deref(), Some("sha256:kept"));
    assert_eq!(first[0].state, "cancelled");
    assert_eq!(
        http.actual_requests().count(),
        ADMISSION_SCAN_PAGES,
        "one pass reads at most the page budget"
    );

    store.pending_reports().await.expect("second pass");
    let requests = http.actual_requests().collect::<Vec<_>>();
    assert_eq!(requests.len(), ADMISSION_SCAN_PAGES + 1);
    let first_request = request_json(requests[0].body().bytes());
    assert_eq!(first_request["TableName"], "authority");
    assert_eq!(first_request["Limit"], ADMISSION_SCAN_PAGE);
    assert_eq!(
        first_request["FilterExpression"],
        "attribute_exists(caller_principal) AND attribute_exists(runtime_arn) AND (attribute_not_exists(reported_state) OR reported_state <> #state)"
    );
    assert!(first_request.get("ExclusiveStartKey").is_none());
    assert_eq!(
        request_json(requests[1].body().bytes())["ExclusiveStartKey"],
        json!({ "run_id": { "S": "key-0" } })
    );
    // The next pass picks up from the last key the first one saw.
    assert_eq!(
        request_json(requests[ADMISSION_SCAN_PAGES].body().bytes())["ExclusiveStartKey"],
        json!({ "run_id": { "S": format!("key-{}", ADMISSION_SCAN_PAGES - 1) } })
    );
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
