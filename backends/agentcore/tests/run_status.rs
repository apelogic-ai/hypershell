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
        if !record.state.authorizes_tools() {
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
    }
}

fn stream_event(events: Value) -> Value {
    json!({
        "http": {
            "gatewayRequest": {
                "headers": {
                    "X-Amzn-Bedrock-AgentCore-Runtime-Session-Id": RUN_ID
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

#[tokio::test]
async fn returns_each_stored_state_and_derives_expiry() {
    for state in [
        RunState::Admitted,
        RunState::Running,
        RunState::Cancelled,
        RunState::Refused,
        RunState::Completed,
        RunState::Failed,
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

    let expired = RunStatusService::new(
        FixedClock,
        MemoryRuns::with(record(RunState::Running, 1_800_000_099)),
    )
    .read(RUN_ID, CALLER_ARN)
    .await
    .expect("expired status remains readable");
    assert_eq!(expired.state, "expired");
    assert_run_status_matches_contract(&expired.as_value());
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
async fn missing_or_ambiguous_stream_end_markers_remain_running() {
    for events in [
        json!([{ "event": "message", "data": { "text": "still working" } }]),
        json!([
            { "event": COMPLETED_EVENT, "data": {} },
            { "event": FAILED_EVENT, "data": {} }
        ]),
    ] {
        let store = MemoryRuns::with(record(RunState::Admitted, i64::MAX));
        RunStatusService::new(FixedClock, store.clone())
            .record_response(stream_event(events))
            .await
            .expect("response batch is observed");
        assert_eq!(store.state(), RunState::Running);
    }
}

#[tokio::test]
async fn a_markerless_buffered_response_keeps_tool_authority_active() {
    for status_code in [200, 503] {
        let store = MemoryRuns::with(record(RunState::Admitted, i64::MAX));
        RunStatusService::new(FixedClock, store.clone())
            .record_response(json!({
                "http": {
                    "gatewayRequest": {
                        "headers": {
                            "x-amzn-bedrock-agentcore-runtime-session-id": RUN_ID
                        }
                    },
                    "gatewayResponse": {
                        "statusCode": status_code,
                        "isStreamingResponse": false,
                        "body": "ignored"
                    }
                }
            }))
            .await
            .expect("markerless response is observed");
        assert_eq!(store.state(), RunState::Admitted);
        assert!(store.state().authorizes_tools());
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
