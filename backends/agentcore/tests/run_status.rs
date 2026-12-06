use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hypershell_agentcore::run_status::{
    COMPLETED_EVENT, FAILED_EVENT, RunRecord, RunState, RunStatusError, RunStatusReader,
    RunStatusService, RunStatusWriter,
};
use hypershell_governor_core::authority::BackendClock;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, Mutex},
};

const RUN_ID: &str = "run-example";
const RUNTIME_SESSION_ID: &str = "provider-session-example";
const RUNTIME_ARN: &str =
    "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/runtime-example";
const CALLER_ARN: &str = "arn:aws:iam::123456789012:role/runtime-caller";

#[derive(Clone, Copy)]
struct FixedClock;

impl BackendClock for FixedClock {
    fn unix_nanoseconds(&self) -> i128 {
        1_800_000_100_000_000_000
    }
}

#[derive(Clone, Default)]
struct MemoryRuns(Arc<Mutex<HashMap<String, RunRecord>>>);

impl MemoryRuns {
    fn with(record: RunRecord) -> Self {
        Self(Arc::new(Mutex::new(HashMap::from([(
            RUN_ID.to_owned(),
            record,
        )]))))
    }

    fn state(&self) -> RunState {
        self.0.lock().expect("run lock")[RUN_ID].state
    }

    fn updated_at(&self) -> i64 {
        self.0.lock().expect("run lock")[RUN_ID].updated_at
    }
}

impl RunStatusReader for MemoryRuns {
    fn run_record(
        &self,
        run_id: &str,
    ) -> impl Future<Output = Result<Option<RunRecord>, RunStatusError>> + Send {
        let value = self.0.lock().expect("run lock").get(run_id).cloned();
        async move { Ok(value) }
    }
}

impl RunStatusWriter for MemoryRuns {
    async fn transition_run(
        &self,
        run_id: &str,
        state: RunState,
        updated_at: i64,
    ) -> Result<(), RunStatusError> {
        let mut runs = self.0.lock().expect("run lock");
        let record = runs
            .get_mut(run_id)
            .ok_or_else(RunStatusError::unavailable)?;
        let allowed = match state {
            RunState::Running => record.state == RunState::Admitted,
            RunState::Responded => {
                matches!(record.state, RunState::Admitted | RunState::Running)
            }
            RunState::Completed | RunState::Failed => record.state.authorizes_tools(),
            RunState::Admitted
            | RunState::Held
            | RunState::Approved
            | RunState::Refused
            | RunState::Cancelled => false,
        };
        if !allowed {
            return Err(RunStatusError::unavailable());
        }
        record.state = state;
        record.updated_at = updated_at;
        Ok(())
    }
}

fn record(state: RunState, expires_at: i64) -> RunRecord {
    RunRecord {
        agent_ref: RUNTIME_ARN.to_owned(),
        caller_principal: CALLER_ARN.to_owned(),
        state,
        created_at: 1_800_000_000,
        updated_at: 1_800_000_000,
        expires_at: Some(expires_at),
        caller: std::collections::BTreeMap::from([("principal".to_owned(), CALLER_ARN.to_owned())]),
        request_digest: None,
        differences: Vec::new(),
        approval: None,
    }
}

fn stream_event(events: Value) -> Value {
    let token = run_token(RUN_ID);
    json!({
        "http": {
            "gatewayRequest": {
                "headers": {
                    "X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token": token,
                    "X-Amzn-Bedrock-AgentCore-Runtime-Session-Id": RUNTIME_SESSION_ID
                }
            },
            "gatewayResponse": {
                "statusCode": 200,
                "contentType": "text/event-stream",
                "isStreamingResponse": true,
                "events": events
            }
        }
    })
}

fn run_token(run_id: &str) -> String {
    let header = URL_SAFE_NO_PAD.encode(b"{}");
    let payload = URL_SAFE_NO_PAD.encode(
        serde_json::to_vec(&json!({
            "run": run_id,
            "authority": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        }))
        .expect("token claims"),
    );
    let signature = URL_SAFE_NO_PAD.encode([0_u8; 64]);
    format!("{header}.{payload}.{signature}")
}

#[tokio::test]
async fn returns_each_stored_state_and_derives_expiry() {
    for state in [
        RunState::Admitted,
        RunState::Running,
        RunState::Responded,
        RunState::Cancelled,
        RunState::Refused,
        RunState::Completed,
        RunState::Failed,
        RunState::Held,
        RunState::Approved,
    ] {
        let service = RunStatusService::new(FixedClock, MemoryRuns::with(record(state, i64::MAX)));
        let status = service
            .read(RUN_ID, CALLER_ARN)
            .await
            .expect("caller reads its run");
        assert_eq!(status.state, state.as_str());
        assert_eq!(status.run_id, RUN_ID);
        assert_eq!(status.agent_ref.id, RUNTIME_ARN);
        assert_run_status_matches_contract(&status.as_value());
    }

    for state in [
        RunState::Running,
        RunState::Responded,
        RunState::Held,
        RunState::Approved,
    ] {
        let expired =
            RunStatusService::new(FixedClock, MemoryRuns::with(record(state, 1_800_000_099)))
                .read(RUN_ID, CALLER_ARN)
                .await
                .expect("expired status remains readable");
        assert_eq!(expired.state, "expired");
        assert_run_status_matches_contract(&expired.as_value());
    }
}

#[tokio::test]
async fn refuses_another_caller_and_an_unknown_run() {
    let service = RunStatusService::new(
        FixedClock,
        MemoryRuns::with(record(RunState::Running, i64::MAX)),
    );

    assert!(
        service
            .read(RUN_ID, "arn:aws:iam::123456789012:role/other-caller")
            .await
            .is_err()
    );
    assert!(service.read("unknown-run", CALLER_ARN).await.is_err());
}

#[tokio::test]
async fn stream_end_markers_make_terminal_states_without_storing_content() {
    for (marker, expected) in [
        (COMPLETED_EVENT, RunState::Completed),
        (FAILED_EVENT, RunState::Failed),
    ] {
        let store = MemoryRuns::with(record(RunState::Admitted, i64::MAX));
        let service = RunStatusService::new(FixedClock, store.clone());
        let output = service
            .record_response(stream_event(json!([{
                "event": marker,
                "data": { "content": "must not be retained" }
            }])))
            .await
            .expect("end marker is recorded");

        assert_eq!(store.state(), expected);
        assert_eq!(
            output,
            json!({
                "interceptorOutputVersion": "1.0",
                "http": {}
            })
        );
    }
}

#[tokio::test]
async fn markerless_streaming_and_non_streaming_responses_record_responded() {
    let token = run_token(RUN_ID);
    let non_streaming = json!({
        "http": {
            "gatewayRequest": {
                "headers": {
                    "x-amzn-bedrock-agentcore-runtime-custom-run-token": token,
                    "x-amzn-bedrock-agentcore-runtime-session-id": RUNTIME_SESSION_ID
                }
            },
            "gatewayResponse": {
                "statusCode": 200,
                "isStreamingResponse": false,
                "body": "ignored"
            }
        }
    });
    for starting_state in [RunState::Admitted, RunState::Running] {
        for event in [
            stream_event(json!([{ "event": "message", "data": { "text": "answer" } }])),
            non_streaming.clone(),
        ] {
            let store = MemoryRuns::with(record(starting_state, i64::MAX));
            RunStatusService::new(FixedClock, store.clone())
                .record_response(event)
                .await
                .expect("response end is observed");
            assert_eq!(store.state(), RunState::Responded);
            assert_eq!(store.updated_at(), 1_800_000_100);
            assert!(store.state().authorizes_tools());
        }
    }
}

#[tokio::test]
async fn responded_timestamp_changes_only_for_a_real_later_state_change() {
    let mut responded = record(RunState::Responded, i64::MAX);
    responded.updated_at = 1_800_000_050;
    let store = MemoryRuns::with(responded);
    let service = RunStatusService::new(FixedClock, store.clone());

    let status = service
        .read(RUN_ID, CALLER_ARN)
        .await
        .expect("responded run remains readable");
    assert_eq!(status.updated_at, "2027-01-15T08:00:50Z");
    assert_eq!(store.updated_at(), 1_800_000_050);

    service
        .record_response(stream_event(json!([{ "event": "message", "data": {} }])))
        .await
        .expect("repeated response batch is ignored");
    assert_eq!(store.state(), RunState::Responded);
    assert_eq!(store.updated_at(), 1_800_000_050);

    service
        .record_response(stream_event(
            json!([{ "event": COMPLETED_EVENT, "data": {} }]),
        ))
        .await
        .expect("terminal marker is recorded");
    assert_eq!(store.state(), RunState::Completed);
    assert_eq!(store.updated_at(), 1_800_000_100);
    assert!(!store.state().authorizes_tools());
}

#[tokio::test]
async fn terminal_markers_move_responded_runs_to_completed_or_failed() {
    for (marker, expected) in [
        (COMPLETED_EVENT, RunState::Completed),
        (FAILED_EVENT, RunState::Failed),
    ] {
        let store = MemoryRuns::with(record(RunState::Responded, i64::MAX));
        RunStatusService::new(FixedClock, store.clone())
            .record_response(stream_event(json!([{ "event": marker, "data": {} }])))
            .await
            .expect("terminal marker is recorded after a response");

        assert_eq!(store.state(), expected);
        assert_eq!(store.updated_at(), 1_800_000_100);
        assert!(!store.state().authorizes_tools());
    }
}

#[tokio::test]
async fn terminal_states_never_move_back_to_responded() {
    for terminal_state in [
        RunState::Completed,
        RunState::Failed,
        RunState::Refused,
        RunState::Cancelled,
    ] {
        let store = MemoryRuns::with(record(terminal_state, i64::MAX));
        RunStatusService::new(FixedClock, store.clone())
            .record_response(stream_event(json!([{ "event": "message", "data": {} }])))
            .await
            .expect("terminal response observation is non-fatal");
        assert_eq!(store.state(), terminal_state);
        assert_eq!(store.updated_at(), 1_800_000_000);
    }
}

fn assert_run_status_matches_contract(status: &Value) {
    let openapi: Value =
        serde_json::from_str(include_str!("../../../contract/run-api/v0/openapi.json"))
            .expect("run API contract");
    let common: Value = serde_json::from_str(include_str!(
        "../../../contract/governor/v0/common.schema.json"
    ))
    .expect("common contract");
    let protocol_error: Value = serde_json::from_str(include_str!(
        "../../../contract/governor/v0/error.schema.json"
    ))
    .expect("error contract");
    let mut schema = json!({
        "$ref": "#/components/schemas/RunStatus",
        "components": openapi["components"].clone()
    });
    *schema
        .pointer_mut("/components/schemas/ObjectReference")
        .expect("object reference schema") = common["$defs"]["objectReference"].clone();
    *schema
        .pointer_mut("/components/schemas/ProtocolError/allOf/0")
        .expect("protocol error schema") = protocol_error;
    let validator = jsonschema::validator_for(&schema).expect("run status validator");
    let errors = validator
        .iter_errors(status)
        .map(|error| error.to_string())
        .collect::<Vec<_>>();
    assert!(errors.is_empty(), "invalid run status: {errors:?}");
}
