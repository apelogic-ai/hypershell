use axum::{
    Json, Router,
    extract::State,
    http::HeaderMap,
    routing::{post, put},
};
use hypershell_agentcore::{
    startup::RegistrationSecret,
    test_run::{
        ANSWER_PART_CHARS, EntryRunResult, HttpTestRunControl, RunTarget, TestRunControl,
        TestRunInvoker, entry_result, reconcile_test_runs,
    },
};
use hypershell_governor_core::generated::RunRequest;
use serde_json::{Value, json};
use std::{
    convert::Infallible,
    future::ready,
    sync::{Arc, Mutex},
};

type ReportCalls = Arc<Mutex<Vec<(String, HeaderMap, Value)>>>;

#[derive(Clone)]
struct MemoryControl {
    requests: Arc<Mutex<Vec<RunRequest>>>,
    updates: Arc<Mutex<Vec<String>>>,
}

impl MemoryControl {
    fn new(request: RunRequest) -> Self {
        Self {
            requests: Arc::new(Mutex::new(vec![request])),
            updates: Arc::new(Mutex::new(Vec::new())),
        }
    }
}

impl TestRunControl for MemoryControl {
    type Error = Infallible;

    fn requests(
        &self,
        _: &RegistrationSecret,
    ) -> impl Future<Output = Result<Vec<RunRequest>, Self::Error>> + Send {
        ready(Ok(self.requests.lock().unwrap().clone()))
    }

    fn prepare(
        &self,
        _: &RegistrationSecret,
        request: &RunRequest,
        caller: &str,
        harness: Option<&str>,
    ) -> impl Future<Output = Result<RunRequest, Self::Error>> + Send {
        self.updates.lock().unwrap().push("Prepared".into());
        let mut next = request.clone();
        next.metadata.generation = (next.metadata.generation.get() + 1).try_into().unwrap();
        next.metadata.resource_version = "version-prepared".into();
        next.spec.flow_grant_ref = Some(serde_json::from_value(json!({
            "id": request.metadata.id, "resourceVersion": "grant-version", "digest": format!("sha256:{}", "a".repeat(64))
        })).unwrap());
        next.status = serde_json::from_value(json!({
            "observedGeneration": request.metadata.generation,
            "conditions": [], "phase": "Prepared", "callerPrincipal": caller, "harnessId": harness
        }))
        .unwrap();
        replace(&self.requests, next.clone());
        ready(Ok(next))
    }

    fn claim(
        &self,
        _: &RegistrationSecret,
        request: &RunRequest,
    ) -> impl Future<Output = Result<Option<RunRequest>, Self::Error>> + Send {
        self.updates.lock().unwrap().push("Running".into());
        let current = self
            .requests
            .lock()
            .unwrap()
            .iter()
            .find(|item| item.metadata.id == request.metadata.id)
            .cloned();
        if current.is_none_or(|item| item.status.phase != "Prepared") {
            return ready(Ok(None));
        }
        let mut next = request.clone();
        next.metadata.resource_version = "version-running".into();
        next.status.phase = "Running".into();
        next.status.observed_generation = request.metadata.generation.get();
        replace(&self.requests, next.clone());
        ready(Ok(Some(next)))
    }

    fn complete(
        &self,
        _: &RegistrationSecret,
        request: &RunRequest,
        _: &EntryRunResult,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send {
        self.updates.lock().unwrap().push("Succeeded".into());
        let mut next = request.clone();
        next.status.phase = "Succeeded".into();
        next.status.run_ref =
            Some(serde_json::from_value(json!({ "id": request.metadata.id })).unwrap());
        replace(&self.requests, next);
        ready(Ok(()))
    }

    fn fail(
        &self,
        _: &RegistrationSecret,
        request: &RunRequest,
        reason: &str,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send {
        self.updates
            .lock()
            .unwrap()
            .push(format!("Failed: {reason}"));
        let mut next = request.clone();
        next.status.phase = "Failed".into();
        replace(&self.requests, next);
        ready(Ok(()))
    }

    fn report(
        &self,
        _: &RegistrationSecret,
        _: &RunRequest,
        _: &EntryRunResult,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send {
        self.updates.lock().unwrap().push("Reported".into());
        ready(Ok(()))
    }
}

fn replace(requests: &Mutex<Vec<RunRequest>>, next: RunRequest) {
    let mut guard = requests.lock().unwrap();
    if let Some(item) = guard
        .iter_mut()
        .find(|item| item.metadata.id == next.metadata.id)
    {
        *item = next;
    }
}

#[derive(Clone)]
struct FixedInvoker {
    target: RunTarget,
    calls: Arc<Mutex<Vec<Value>>>,
    lookups: Arc<Mutex<Vec<bool>>>,
}

impl TestRunInvoker for FixedInvoker {
    type Error = Infallible;

    fn target(
        &self,
        _: &str,
        with_harness: bool,
    ) -> impl Future<Output = Result<RunTarget, Self::Error>> + Send {
        self.lookups.lock().unwrap().push(with_harness);
        ready(Ok(self.target.clone()))
    }

    fn invoke(
        &self,
        target: &RunTarget,
        agent_id: Option<&str>,
        prompt: &str,
    ) -> impl Future<Output = Result<EntryRunResult, Self::Error>> + Send {
        self.calls.lock().unwrap().push(json!({
            "path": target.invocation_path, "agent": agent_id, "harness": target.harness_id, "prompt": prompt
        }));
        ready(Ok(EntryRunResult {
            run_id: "run-one".into(),
            result: json!({
                "attemptId": "provider-attempt",
                "events": [{ "runRef": { "id": "run-one" } }],
            }),
            answer: None,
        }))
    }
}

fn registration() -> RegistrationSecret {
    RegistrationSecret {
        backend_id: "backend-one".into(),
        backend_credential: "credential".into(),
        session_id: "session".into(),
        lease_generation: "1".into(),
    }
}

fn request(phase: &str, expires: &str) -> RunRequest {
    serde_json::from_value(json!({
        "apiVersion": "v0", "kind": "RunRequest",
        "metadata": { "id": "request-one", "generation": if phase == "Pending" { 1 } else { 2 },
          "resourceVersion": "version-one", "createdAt": "2026-12-12T00:00:00Z", "updatedAt": "2026-12-12T00:00:00Z" },
        "spec": {
          "backendRef": { "id": "backend-one" }, "agentRef": { "id": "agent-one" },
          "launcherRef": { "id": "arn:example:launcher" }, "principal": { "userRef": { "id": "person-one" } },
          "tools": ["issues.read"], "prompt": "private prompt", "spendCap": { "amount": "1.00", "currency": "USD" },
          "notAfter": expires,
          "flowGrantRef": if phase == "Pending" { Value::Null } else { json!({ "id": "request-one", "resourceVersion": "grant-version", "digest": format!("sha256:{}", "a".repeat(64)) }) }
        },
        "status": { "observedGeneration": if phase == "Pending" { 0 } else { 1 }, "conditions": [], "phase": phase,
          "callerPrincipal": if phase == "Pending" { Value::Null } else { json!("arn:aws:iam::123456789012:role/invoker") },
          "harnessId": if phase == "Pending" { Value::Null } else { json!("harness-one") } }
    })).unwrap()
}

fn invoker() -> FixedInvoker {
    FixedInvoker {
        target: RunTarget {
            harness_id: "harness-one".into(),
            invocation_path: "/target/invocations".into(),
        },
        calls: Arc::new(Mutex::new(Vec::new())),
        lookups: Arc::new(Mutex::new(Vec::new())),
    }
}

const RUNTIME: &str = "arn:example:runtime/governed";

// A discovered runtime run as itself: the agent and the launcher are the same runtime, and it has no harness.
fn direct_request(phase: &str) -> RunRequest {
    let mut value = request(phase, "2099-01-01T00:00:00Z");
    value.spec.agent_ref = serde_json::from_value(json!({ "id": RUNTIME })).unwrap();
    value.spec.launcher_ref = serde_json::from_value(json!({ "id": RUNTIME })).unwrap();
    value.status.harness_id = None;
    value
}

fn direct_invoker() -> FixedInvoker {
    FixedInvoker {
        target: RunTarget {
            harness_id: String::new(),
            invocation_path: "/governed/invocations".into(),
        },
        ..invoker()
    }
}

#[tokio::test]
async fn a_runtime_run_as_itself_is_prepared_without_a_harness_and_invoked_without_launcher_headers()
 {
    let control = MemoryControl::new(direct_request("Pending"));
    let invoker = direct_invoker();
    let invoker_principal = "arn:aws:iam::123456789012:role/invoker";
    reconcile_test_runs(&registration(), invoker_principal, &control, &invoker)
        .await
        .unwrap();
    assert_eq!(
        *invoker.lookups.lock().unwrap(),
        [false],
        "no harness lookup"
    );
    let prepared = control.requests.lock().unwrap()[0].clone();
    assert_eq!(prepared.status.phase, "Prepared");
    assert_eq!(prepared.status.harness_id, None);

    reconcile_test_runs(&registration(), invoker_principal, &control, &invoker)
        .await
        .unwrap();
    assert_eq!(
        *invoker.calls.lock().unwrap(),
        [
            json!({ "path": "/governed/invocations", "agent": null, "harness": "", "prompt": "private prompt" })
        ]
    );
}

#[tokio::test]
async fn a_run_that_names_a_harness_wrongly_ends_failed_without_starting() {
    let invoker_principal = "arn:aws:iam::123456789012:role/invoker";
    // A runtime run as itself whose status names a harness.
    let mut named = direct_request("Prepared");
    named.status.harness_id = Some("harness-one".into());
    let control = MemoryControl::new(named);
    let invoker = direct_invoker();
    reconcile_test_runs(&registration(), invoker_principal, &control, &invoker)
        .await
        .unwrap();
    assert!(invoker.calls.lock().unwrap().is_empty());
    assert_eq!(
        *control.updates.lock().unwrap(),
        ["Failed: The test run's authority didn't match its request."]
    );

    // A registered agent's launcher run whose launcher reports no harness.
    let control = MemoryControl::new(request("Pending", "2099-01-01T00:00:00Z"));
    let invoker = direct_invoker();
    reconcile_test_runs(&registration(), invoker_principal, &control, &invoker)
        .await
        .unwrap();
    assert_eq!(*invoker.lookups.lock().unwrap(), [true]);
    assert_eq!(
        *control.updates.lock().unwrap(),
        ["Failed: The backend has no checked entry for this agent."]
    );

    // A runtime run as itself whose lookup still reports a harness.
    let control = MemoryControl::new(direct_request("Pending"));
    let with_harness = self::invoker();
    reconcile_test_runs(&registration(), invoker_principal, &control, &with_harness)
        .await
        .unwrap();
    assert_eq!(
        *control.updates.lock().unwrap(),
        ["Failed: The backend has no checked entry for this agent."]
    );
}

#[tokio::test]
async fn a_request_that_ends_failed_never_holds_up_the_next() {
    let mut expired = request("Prepared", "2020-01-01T00:00:00Z");
    expired.metadata.id = "request-expired".into();
    let control = MemoryControl::new(expired);
    control
        .requests
        .lock()
        .unwrap()
        .push(request("Pending", "2099-01-01T00:00:00Z"));
    let invoker = invoker();
    reconcile_test_runs(
        &registration(),
        "arn:aws:iam::123456789012:role/invoker",
        &control,
        &invoker,
    )
    .await
    .unwrap();
    assert_eq!(
        *control.updates.lock().unwrap(),
        [
            "Failed: The test run expired before it started.",
            "Prepared"
        ]
    );
}

#[tokio::test]
async fn pending_request_only_reports_the_exact_invoker_and_catalog_harness() {
    let control = MemoryControl::new(request("Pending", "2099-01-01T00:00:00Z"));
    let invoker = invoker();
    reconcile_test_runs(
        &registration(),
        "arn:aws:iam::123456789012:role/invoker",
        &control,
        &invoker,
    )
    .await
    .unwrap();
    assert_eq!(*control.updates.lock().unwrap(), ["Prepared"]);
    assert!(invoker.calls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn prepared_request_is_claimed_then_invoked_once_across_replays() {
    let control = MemoryControl::new(request("Prepared", "2099-01-01T00:00:00Z"));
    let invoker = invoker();
    reconcile_test_runs(
        &registration(),
        "arn:aws:iam::123456789012:role/invoker",
        &control,
        &invoker,
    )
    .await
    .unwrap();
    reconcile_test_runs(
        &registration(),
        "arn:aws:iam::123456789012:role/invoker",
        &control,
        &invoker,
    )
    .await
    .unwrap();
    assert_eq!(
        *control.updates.lock().unwrap(),
        ["Running", "Reported", "Succeeded"]
    );
    assert_eq!(invoker.calls.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn mismatched_or_expired_authority_ends_failed_without_invoking() {
    for (principal, harness, expires, reason) in [
        (
            "arn:aws:iam::123456789012:role/other",
            "harness-one",
            "2099-01-01T00:00:00Z",
            "The test run's authority didn't match its request.",
        ),
        (
            "arn:aws:iam::123456789012:role/invoker",
            "harness-other",
            "2099-01-01T00:00:00Z",
            "The test run's authority didn't match its request.",
        ),
        (
            "arn:aws:iam::123456789012:role/invoker",
            "harness-one",
            "2020-01-01T00:00:00Z",
            "The test run expired before it started.",
        ),
    ] {
        let mut value = request("Prepared", expires);
        value.status.caller_principal = Some(principal.into());
        value.status.harness_id = Some(harness.into());
        let control = MemoryControl::new(value);
        let invoker = invoker();
        reconcile_test_runs(
            &registration(),
            "arn:aws:iam::123456789012:role/invoker",
            &control,
            &invoker,
        )
        .await
        .unwrap();
        assert!(invoker.calls.lock().unwrap().is_empty());
        let updates = control.updates.lock().unwrap().clone();
        assert_eq!(updates, [format!("Failed: {reason}")]);
        assert!(!updates.concat().contains("private prompt"));
    }
}

async fn capture_report(
    State(calls): State<ReportCalls>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    calls.lock().unwrap().push(("run".into(), headers, body));
    Json(json!({}))
}

async fn capture_events(
    State(calls): State<ReportCalls>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    calls.lock().unwrap().push(("events".into(), headers, body));
    Json(json!({ "acceptedEventIds": ["event-one"] }))
}

type StatusCalls = Arc<Mutex<Vec<Value>>>;

async fn capture_status(State(calls): State<StatusCalls>, Json(body): Json<Value>) -> Json<Value> {
    calls.lock().unwrap().push(body["status"].clone());
    Json(serde_json::to_value(direct_request("Prepared")).unwrap())
}

#[tokio::test]
async fn a_runtime_run_as_itself_sends_status_updates_without_a_harness_field() {
    let calls: StatusCalls = Arc::new(Mutex::new(Vec::new()));
    let app = Router::new()
        .route(
            "/api/v1/governor/resources/RunRequest/{id}/status",
            put(capture_status),
        )
        .with_state(calls.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let control = HttpTestRunControl::new(format!("http://{address}"));

    control
        .prepare(
            &registration(),
            &direct_request("Pending"),
            "arn:aws:iam::123456789012:role/invoker",
            None,
        )
        .await
        .unwrap();
    control
        .claim(&registration(), &direct_request("Prepared"))
        .await
        .unwrap();
    control
        .prepare(
            &registration(),
            &request("Pending", "2099-01-01T00:00:00Z"),
            "arn:aws:iam::123456789012:role/invoker",
            Some("harness-one"),
        )
        .await
        .unwrap();
    server.abort();

    let calls = calls.lock().unwrap();
    assert_eq!(calls.len(), 3);
    assert!(calls[0].get("harnessId").is_none(), "{}", calls[0]);
    assert!(calls[1].get("harnessId").is_none(), "{}", calls[1]);
    assert_eq!(calls[2]["harnessId"], "harness-one");
}

#[tokio::test]
async fn ending_a_request_failed_sends_only_its_plain_reason() {
    let calls: StatusCalls = Arc::new(Mutex::new(Vec::new()));
    let app = Router::new()
        .route(
            "/api/v1/governor/resources/RunRequest/{id}/status",
            put(capture_status),
        )
        .with_state(calls.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let control = HttpTestRunControl::new(format!("http://{address}"));

    control
        .fail(
            &registration(),
            &direct_request("Pending"),
            "The test run expired before it started.",
        )
        .await
        .unwrap();
    control
        .fail(
            &registration(),
            &request("Running", "2099-01-01T00:00:00Z"),
            "The agent didn't start.",
        )
        .await
        .unwrap();
    server.abort();

    let calls = calls.lock().unwrap();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0]["phase"], "Failed");
    assert_eq!(
        calls[0]["failureReason"],
        "The test run expired before it started."
    );
    assert_eq!(calls[1]["failureReason"], "The agent didn't start.");
    // A Failed update claims no authority, even for a request that recorded a caller and a harness.
    for call in calls.iter() {
        assert!(call.get("callerPrincipal").is_none(), "{call}");
        assert!(call.get("harnessId").is_none(), "{call}");
    }
    assert!(
        !calls
            .iter()
            .any(|call| call.to_string().contains("private prompt"))
    );
}

// The API refuses any caller that isn't the backend's current invoker, so a Prepared request whose recorded caller is
// stale could never end if its Failed update named that caller. The update the Governor sends is the shared vector
// the API's integration tests send through the real API.
#[tokio::test]
async fn a_prepared_request_with_a_stale_caller_ends_failed_with_the_shared_vector() {
    let vector: Value = serde_json::from_str(include_str!(
        "../../../contract/governor/v0/vectors/run-request/failed-status-update.json"
    ))
    .unwrap();
    let mut prepared = request("Prepared", "2099-01-01T00:00:00Z");
    prepared.status.caller_principal =
        Some("arn:aws:iam::123456789012:role/previous-invoker".into());
    let calls: StatusCalls = Arc::new(Mutex::new(Vec::new()));
    let app = Router::new()
        .route(
            "/api/v1/governor/resources/RunRequest/{id}/status",
            put(capture_status),
        )
        .with_state(calls.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let control = HttpTestRunControl::new(format!("http://{address}"));

    // The reason is the one reconcile gives a stale caller (mismatched_or_expired_authority_ends_failed_without_invoking).
    control
        .fail(
            &registration(),
            &prepared,
            "The test run's authority didn't match its request.",
        )
        .await
        .unwrap();
    server.abort();

    let calls = calls.lock().unwrap();
    let mut expected = vector["status"].clone();
    expected["observedGeneration"] = json!(prepared.metadata.generation.get());
    assert_eq!(calls.as_slice(), [expected]);
}

#[derive(Clone)]
struct BrokenInvoker(FixedInvoker);

impl TestRunInvoker for BrokenInvoker {
    type Error = std::io::Error;

    fn target(
        &self,
        launcher: &str,
        with_harness: bool,
    ) -> impl Future<Output = Result<RunTarget, Self::Error>> + Send {
        let target = self.0.target.clone();
        self.0.lookups.lock().unwrap().push(with_harness);
        let _ = launcher;
        ready(Ok(target))
    }

    fn invoke(
        &self,
        _: &RunTarget,
        _: Option<&str>,
        _: &str,
    ) -> impl Future<Output = Result<EntryRunResult, Self::Error>> + Send {
        ready(Err(std::io::Error::other("provider detail")))
    }
}

#[tokio::test]
async fn a_start_that_fails_ends_the_claimed_request_failed() {
    let control = MemoryControl::new(request("Prepared", "2099-01-01T00:00:00Z"));
    let invoker = BrokenInvoker(invoker());
    reconcile_test_runs(
        &registration(),
        "arn:aws:iam::123456789012:role/invoker",
        &control,
        &invoker,
    )
    .await
    .unwrap();
    assert_eq!(
        *control.updates.lock().unwrap(),
        ["Running", "Failed: The agent didn't start."]
    );
    let requests = control.requests.lock().unwrap();
    assert_eq!(requests[0].status.phase, "Failed");
    // Under the version the claim returned, not the one it replaced.
    assert_eq!(requests[0].metadata.resource_version, "version-running");
}

#[tokio::test]
async fn reports_the_derived_run_then_remaps_gateway_events_to_it() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let app = Router::new()
        .route("/api/v1/governor/runs/{id}", put(capture_report))
        .route("/api/v1/governor/runs/{id}/events", post(capture_events))
        .with_state(calls.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let control = HttpTestRunControl::new(format!("http://{address}"));
    let result = EntryRunResult {
        run_id: "provider-session".into(),
        result: json!({
            "attemptId": "provider-attempt",
            "events": [{
                "apiVersion": "v0", "kind": "RunEvent", "eventId": "event-one",
                "sequence": 1, "eventType": "toolCall", "runRef": { "id": "provider-session" },
                "attemptId": "provider-attempt", "occurredAt": "2026-12-12T00:00:01Z",
                "payload": { "toolName": "issues.read" }
            }]
        }),
        answer: None,
    };

    control
        .report(
            &registration(),
            &request("Prepared", "2099-01-01T00:00:00Z"),
            &result,
        )
        .await
        .unwrap();
    server.abort();

    let calls = calls.lock().unwrap();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].0, "run");
    assert_eq!(calls[0].2, json!({}));
    assert!(calls[0].1.contains_key("authorization"));
    assert_eq!(calls[1].0, "events");
    assert_eq!(calls[1].2["attemptId"], "request-one");
    assert_eq!(calls[1].2["events"][0]["runRef"]["id"], "request-one");
    assert_eq!(calls[1].2["events"][0]["attemptId"], "request-one");
}

#[tokio::test]
async fn reports_the_answer_in_ordered_parts_after_the_events() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let app = Router::new()
        .route("/api/v1/governor/runs/{id}", put(capture_report))
        .route("/api/v1/governor/runs/{id}/events", post(capture_events))
        .with_state(calls.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let control = HttpTestRunControl::new(format!("http://{address}"));
    // Longer than one part, and it quotes the prompt: an answer may repeat what it was asked.
    let answer = format!(
        "About the private prompt: {}",
        "é".repeat(ANSWER_PART_CHARS)
    );
    let result = EntryRunResult {
        run_id: "provider-session".into(),
        result: json!({
            "attemptId": "provider-attempt",
            "events": [{
                "apiVersion": "v0", "kind": "RunEvent", "eventId": "event-one",
                "sequence": 1, "eventType": "toolCall", "runRef": { "id": "provider-session" },
                "attemptId": "provider-attempt", "occurredAt": "2026-12-12T00:00:01Z",
                "payload": { "toolName": "issues.read" }
            }]
        }),
        answer: Some(answer.clone()),
    };

    control
        .report(
            &registration(),
            &request("Prepared", "2099-01-01T00:00:00Z"),
            &result,
        )
        .await
        .unwrap();
    server.abort();

    let calls = calls.lock().unwrap();
    // The run, the gateway's events, then one batch per answer part, each continuing the sequence.
    assert_eq!(
        calls.iter().map(|call| call.0.as_str()).collect::<Vec<_>>(),
        ["run", "events", "events", "events"]
    );
    let parts = calls[2..]
        .iter()
        .map(|call| call.2["events"][0].clone())
        .collect::<Vec<_>>();
    for (index, part) in parts.iter().enumerate() {
        assert_eq!(part["eventType"], "answer");
        assert_eq!(part["sequence"], 2 + index);
        assert_eq!(part["runRef"]["id"], "request-one");
        assert_eq!(part["attemptId"], "request-one");
        assert_eq!(part["payload"]["part"], index + 1);
        assert_eq!(part["payload"]["parts"], 2);
    }
    let joined = parts
        .iter()
        .map(|part| part["payload"]["text"].as_str().unwrap())
        .collect::<String>();
    assert_eq!(joined, answer, "the parts join back to the answer exactly");
}

#[tokio::test]
async fn an_agent_that_reports_only_an_answer_is_recorded() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let app = Router::new()
        .route("/api/v1/governor/runs/{id}", put(capture_report))
        .route("/api/v1/governor/runs/{id}/events", post(capture_events))
        .with_state(calls.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let control = HttpTestRunControl::new(format!("http://{address}"));
    let result = EntryRunResult {
        run_id: "provider-session".into(),
        result: json!({ "reply": "Hello." }),
        answer: Some("{ \"reply\": \"Hello.\" }".into()),
    };

    control
        .report(
            &registration(),
            &request("Prepared", "2099-01-01T00:00:00Z"),
            &result,
        )
        .await
        .unwrap();
    server.abort();

    let calls = calls.lock().unwrap();
    assert_eq!(
        calls.iter().map(|call| call.0.as_str()).collect::<Vec<_>>(),
        ["run", "events"]
    );
    assert_eq!(calls[1].2["events"][0]["sequence"], 1);
    assert_eq!(
        calls[1].2["events"][0]["payload"],
        json!({ "text": "{ \"reply\": \"Hello.\" }", "part": 1, "parts": 1 })
    );
}

#[tokio::test]
async fn an_answer_with_an_empty_event_list_is_recorded() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let app = Router::new()
        .route("/api/v1/governor/runs/{id}", put(capture_report))
        .route("/api/v1/governor/runs/{id}/events", post(capture_events))
        .with_state(calls.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let control = HttpTestRunControl::new(format!("http://{address}"));
    // The combined shape: an answer field next to an empty event list, read as the runtime returned it.
    let result = entry_result(
        "provider-session".into(),
        r#"{"answer":"done","events":[]}"#,
    );
    assert_eq!(result.answer.as_deref(), Some("done"));

    control
        .report(
            &registration(),
            &request("Prepared", "2099-01-01T00:00:00Z"),
            &result,
        )
        .await
        .unwrap();
    server.abort();

    let calls = calls.lock().unwrap();
    assert_eq!(
        calls.iter().map(|call| call.0.as_str()).collect::<Vec<_>>(),
        ["run", "events"]
    );
    assert_eq!(calls[1].2["events"][0]["eventType"], "answer");
    assert_eq!(calls[1].2["events"][0]["sequence"], 1);
    assert_eq!(
        calls[1].2["events"][0]["payload"],
        json!({ "text": "done", "part": 1, "parts": 1 })
    );
}

#[tokio::test]
async fn a_response_with_neither_events_nor_an_answer_is_refused() {
    let control = HttpTestRunControl::new("http://127.0.0.1:9".to_owned());
    let result = entry_result("provider-session".into(), r#"{"events":[]}"#);
    assert_eq!(result.answer, None);
    assert!(
        control
            .report(
                &registration(),
                &request("Prepared", "2099-01-01T00:00:00Z"),
                &result
            )
            .await
            .is_err()
    );
}
