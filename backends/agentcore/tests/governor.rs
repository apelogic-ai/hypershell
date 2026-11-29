use aws_durable_execution_sdk::{DurableContext, test_util::LocalRunner};
use hypershell_agentcore::governor::{
    GovernorEffects, GovernorError, RunInput, RunOutput, RuntimeInvocation, execute_durably,
    start_runtime_durably,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[derive(Clone, Default)]
struct RecordingEffects {
    calls: Arc<Mutex<Vec<String>>>,
    runtime_invocations: Arc<Mutex<Vec<RuntimeInvocation>>>,
}

impl GovernorEffects for RecordingEffects {
    async fn hold_authority(
        &self,
        run_id: &str,
        _flow_grant: &Value,
        expires_at: i64,
    ) -> Result<(), GovernorError> {
        assert_eq!(run_id, "run-1");
        assert!(expires_at > 0);
        self.calls.lock().expect("calls").push("hold".to_owned());
        Ok(())
    }

    async fn invoke_runtime(
        &self,
        invocation: &RuntimeInvocation,
    ) -> Result<Value, GovernorError> {
        self.calls
            .lock()
            .expect("calls")
            .push("invoke".to_owned());
        self.runtime_invocations
            .lock()
            .expect("invocations")
            .push(invocation.clone());
        Ok(json!({ "completed": true }))
    }

    async fn report_events(
        &self,
        run_id: &str,
        result: &Value,
    ) -> Result<(), GovernorError> {
        assert_eq!(run_id, "run-1");
        assert_eq!(result, &json!({ "completed": true }));
        self.calls
            .lock()
            .expect("calls")
            .push("report".to_owned());
        Ok(())
    }
}

fn input() -> RunInput {
    RunInput {
        run_id: "run-1".to_owned(),
        run_token: "signed-run-token".to_owned(),
        flow_grant: json!({
            "spec": { "signed": { "notAfter": "2099-01-01T00:00:00Z" } }
        }),
        payload: json!({ "task": "example" }),
    }
}

#[tokio::test]
async fn durable_governor_holds_authority_starts_runtime_and_reports_completion() {
    let effects = RecordingEffects::default();
    let observed = effects.clone();
    let result = LocalRunner::new()
        .run(
            move |event, context| {
                let effects = effects.clone();
                async move { execute_durably(event, context, effects).await }
            },
            input(),
        )
        .await
        .expect("durable execution succeeds");

    assert_eq!(
        result.output(),
        Some(&RunOutput {
            run_id: "run-1".to_owned(),
            result: json!({ "completed": true })
        })
    );
    assert_eq!(
        *observed.calls.lock().expect("calls"),
        ["hold", "invoke", "report"]
    );
    let invocations = observed.runtime_invocations.lock().expect("invocations");
    assert_eq!(invocations.len(), 1);
    assert_eq!(invocations[0].run_token, "signed-run-token");
    assert_eq!(invocations[0].payload, json!({ "task": "example" }));
}

#[tokio::test]
async fn durable_replay_does_not_start_the_runtime_twice() {
    let effects = RecordingEffects::default();
    let observed = effects.clone();
    let result = LocalRunner::new()
        .run(
            move |event: RunInput, context: DurableContext| {
                let effects = effects.clone();
                async move {
                    let result = start_runtime_durably(&context, &event, effects).await?;
                    context
                        .wait(Duration::from_millis(1))
                        .name("force-replay-after-runtime")
                        .await?;
                    Ok::<Value, aws_durable_execution_sdk::BoxError>(result)
                }
            },
            input(),
        )
        .await
        .expect("durable replay succeeds");

    assert_eq!(result.output(), Some(&json!({ "completed": true })));
    assert_eq!(
        observed
            .runtime_invocations
            .lock()
            .expect("invocations")
            .len(),
        1
    );
}
