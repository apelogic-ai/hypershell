use hypershell_agentcore::{
    held_run::{
        HeldRunError, HeldRunReporter, HeldRunStore, HttpHeldRunReporter, StartDecision,
        StartDecisionInput, decide_start,
    },
    run_status::{RunRecord, RunState},
    startup::RegistrationSecret,
};
use hypershell_governor_core::{
    authority::BackendClock,
    envelope::{EnvelopeParameter, EnvelopeParameters, ParameterValue, RequestedParameters},
    generated::HeldRunReport,
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    convert::Infallible,
    future::Future,
    io::{Read, Write},
    net::TcpListener,
    sync::{Arc, Mutex},
    thread,
};

const RUN_ID: &str = "run-example";
const AGENT_REF: &str = "agent-example";
const CALLER: &str = "caller-example";
const REQUEST_DIGEST: &str =
    "sha256:1111111111111111111111111111111111111111111111111111111111111111";

#[derive(Clone, Copy)]
struct FixedClock;

impl BackendClock for FixedClock {
    fn unix_nanoseconds(&self) -> i128 {
        1_800_000_000_000_000_000
    }
}

#[derive(Clone, Default)]
struct MemoryStore {
    rows: Arc<Mutex<HashMap<String, RunRecord>>>,
    writes: Arc<Mutex<usize>>,
}

impl HeldRunStore for MemoryStore {
    fn create_or_replay(
        &self,
        run_id: &str,
        candidate: RunRecord,
    ) -> impl Future<Output = Result<RunRecord, HeldRunError>> + Send {
        let rows = Arc::clone(&self.rows);
        let writes = Arc::clone(&self.writes);
        let run_id = run_id.to_owned();
        async move {
            let mut rows = rows.lock().expect("rows");
            if let Some(stored) = rows.get(&run_id) {
                return stored
                    .same_start_as(&candidate)
                    .then(|| stored.clone())
                    .ok_or_else(HeldRunError::conflict);
            }
            *writes.lock().expect("writes") += 1;
            rows.insert(run_id, candidate.clone());
            Ok(candidate)
        }
    }

    fn pending_held_reports(
        &self,
        now: i64,
    ) -> impl Future<Output = Result<Vec<(String, HeldRunReport)>, HeldRunError>> + Send {
        let rows = Arc::clone(&self.rows);
        async move {
            rows.lock()
                .expect("rows")
                .iter()
                .filter(|(_, row)| {
                    row.state == RunState::Held && row.expires_at.is_some_and(|expiry| expiry > now)
                })
                .map(|(run_id, row)| Ok((run_id.clone(), row.held_run_report()?)))
                .collect()
        }
    }
}

fn quantity(value: &str) -> ParameterValue {
    ParameterValue::Quantity {
        value: value.to_owned(),
        unit: "unit-example".to_owned(),
    }
}

fn request(value: &str) -> RequestedParameters {
    BTreeMap::from([("open-parameter".to_owned(), quantity(value))])
}

fn envelope(approvers: &[&str]) -> EnvelopeParameters {
    BTreeMap::from([(
        "open-parameter".to_owned(),
        EnvelopeParameter {
            allowance: quantity("10"),
            ceiling: quantity("20"),
            approvers: approvers.iter().map(|value| (*value).to_owned()).collect(),
        },
    )])
}

fn input(requested: RequestedParameters) -> StartDecisionInput {
    StartDecisionInput {
        run_id: RUN_ID.to_owned(),
        agent_ref: AGENT_REF.to_owned(),
        caller: BTreeMap::from([("principal".to_owned(), CALLER.to_owned())]),
        request_digest: REQUEST_DIGEST.to_owned(),
        requested,
        envelope: envelope(&["approver-example"]),
        hold_expires_at: 1_800_000_600,
    }
}

#[tokio::test]
async fn compares_inside_held_and_refused_without_minting_or_starting() {
    let store = MemoryStore::default();
    assert!(matches!(
        decide_start(&FixedClock, &store, input(request("10"))).await,
        Ok(StartDecision::Inside)
    ));
    assert!(store.rows.lock().expect("rows").is_empty());

    let held = decide_start(&FixedClock, &store, input(request("15")))
        .await
        .expect("approvable request is held");
    let StartDecision::Held(report) = held else {
        panic!("expected held decision");
    };
    assert_eq!(
        serde_json::to_value(&report).expect("report JSON"),
        json!({
            "agentRef": { "id": AGENT_REF },
            "caller": { "principal": CALLER },
            "requestDigest": REQUEST_DIGEST,
            "differences": [{
                "parameter": "open-parameter",
                "requested": { "kind": "quantity", "value": "15", "unit": "unit-example" },
                "allowed": { "kind": "quantity", "value": "10", "unit": "unit-example" },
                "ceiling": { "kind": "quantity", "value": "20", "unit": "unit-example" },
                "classification": "approvable",
                "approvers": ["approver-example"],
                "grant": { "kind": "quantity", "value": "15", "unit": "unit-example" }
            }],
            "holdExpiresAt": "2027-01-15T08:10:00Z"
        })
    );
    let stored = store.rows.lock().expect("rows")[RUN_ID].clone();
    assert_eq!(stored.state, RunState::Held);
    assert!(!stored.state.authorizes_tools());
    assert_eq!(stored.request_digest.as_deref(), Some(REQUEST_DIGEST));
    assert_eq!(stored.expires_at, Some(1_800_000_600));

    let mut replay_input = input(request("15"));
    replay_input.hold_expires_at += 60;
    let replay = decide_start(&FixedClock, &store, replay_input)
        .await
        .expect("identical replay");
    let StartDecision::Held(replay) = replay else {
        panic!("expected held replay");
    };
    assert_eq!(replay.hold_expires_at, "2027-01-15T08:10:00Z");
    assert_eq!(*store.writes.lock().expect("writes"), 1);

    let mut changed = input(request("16"));
    changed.request_digest = format!("sha256:{}", "2".repeat(64));
    assert!(decide_start(&FixedClock, &store, changed).await.is_err());

    let refused_store = MemoryStore::default();
    let refused = decide_start(&FixedClock, &refused_store, input(request("21")))
        .await
        .expect("above-ceiling request is recorded");
    let StartDecision::Refused(differences) = refused else {
        panic!("expected refused decision");
    };
    assert_eq!(differences.len(), 1);
    let refused = refused_store.rows.lock().expect("rows")[RUN_ID].clone();
    assert_eq!(refused.state, RunState::Refused);
    assert!(!refused.state.authorizes_tools());
    assert!(refused.held_run_report().is_err());
}

#[derive(Clone, Default)]
struct RecordingReporter(Arc<Mutex<Vec<(String, Value)>>>);

impl HeldRunReporter for RecordingReporter {
    type Error = Infallible;

    fn report(
        &self,
        _registration: &RegistrationSecret,
        run_id: &str,
        report: &HeldRunReport,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send {
        let calls = Arc::clone(&self.0);
        let run_id = run_id.to_owned();
        let report = serde_json::to_value(report).expect("report JSON");
        async move {
            calls.lock().expect("calls").push((run_id, report));
            Ok(())
        }
    }
}

fn registration() -> RegistrationSecret {
    RegistrationSecret {
        backend_credential: "credential-example".to_owned(),
        session_id: "session-example".to_owned(),
        lease_generation: "7".to_owned(),
        backend_id: "backend-example".to_owned(),
    }
}

#[tokio::test]
async fn reports_only_current_held_rows_at_least_once() {
    let store = MemoryStore::default();
    decide_start(&FixedClock, &store, input(request("15")))
        .await
        .expect("held");
    let reporter = RecordingReporter::default();

    hypershell_agentcore::held_run::report_held_runs(
        &FixedClock,
        &registration(),
        &store,
        &reporter,
    )
    .await
    .expect("first report");
    hypershell_agentcore::held_run::report_held_runs(
        &FixedClock,
        &registration(),
        &store,
        &reporter,
    )
    .await
    .expect("idempotent resend");

    let calls = reporter.0.lock().expect("calls");
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].0, RUN_ID);
    assert_eq!(calls[0].1, calls[1].1);
}

#[tokio::test]
async fn puts_the_exact_report_with_governor_identity_and_no_task_content() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("listener");
    let address = listener.local_addr().expect("address");
    let captured = Arc::new(Mutex::new(String::new()));
    let server_capture = Arc::clone(&captured);
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("request");
        let mut request = Vec::new();
        let mut buffer = [0_u8; 4096];
        loop {
            let read = stream.read(&mut buffer).expect("read");
            request.extend_from_slice(&buffer[..read]);
            let text = String::from_utf8_lossy(&request);
            let length = text
                .split("\r\n")
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length: ")
                        .and_then(|v| v.parse::<usize>().ok())
                })
                .unwrap_or_default();
            let Some((headers, body)) = text.split_once("\r\n\r\n") else {
                continue;
            };
            if body.len() < length {
                continue;
            }
            *server_capture.lock().expect("capture") = format!("{headers}\r\n\r\n{body}");
            break;
        }
        stream
            .write_all(b"HTTP/1.1 201 Created\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}")
            .expect("response");
    });
    let store = MemoryStore::default();
    let StartDecision::Held(report) = decide_start(&FixedClock, &store, input(request("15")))
        .await
        .expect("held")
    else {
        panic!("expected held");
    };

    HeldRunReporter::report(
        &HttpHeldRunReporter::new(format!("http://{address}")),
        &registration(),
        RUN_ID,
        &report,
    )
    .await
    .expect("report accepted");
    server.join().expect("server");

    let request = captured.lock().expect("capture").clone();
    assert!(request.starts_with("PUT /api/v1/governor/runs/run-example/hold HTTP/1.1"));
    let lower = request.to_ascii_lowercase();
    assert!(lower.contains("authorization: bearer credential-example"));
    assert!(lower.contains("x-governor-session: session-example"));
    assert!(lower.contains("x-governor-lease-generation: 7"));
    assert!(lower.contains("x-request-id: run-example-held-run"));
    let body = request.split_once("\r\n\r\n").expect("body").1;
    let body: Value = serde_json::from_str(body).expect("body JSON");
    assert_eq!(body, serde_json::to_value(report).expect("report JSON"));
    assert!(body.get("task").is_none());
    assert!(body.get("inputs").is_none());
    assert!(body.get("prompt").is_none());
}

#[test]
fn held_and_approved_wait_without_tool_access() {
    for state in [RunState::Held, RunState::Approved, RunState::Refused] {
        assert!(!state.authorizes_tools());
    }
}
