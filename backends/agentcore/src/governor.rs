use aws_durable_execution_sdk::{BoxError, DurableContext};
use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{error::Error, fmt, future::Future};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunInput {
    pub run_id: String,
    pub run_token: String,
    pub current_step: String,
    pub flow_grant: Value,
    pub payload: Value,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunOutput {
    pub run_id: String,
    pub result: Value,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInvocation {
    pub run_id: String,
    pub run_token: String,
    pub payload: Value,
}

#[derive(Clone, Debug)]
pub struct GovernorError {
    message: String,
}

impl GovernorError {
    #[must_use]
    pub fn authority() -> Self {
        Self {
            message: "The run authority is invalid.".to_owned(),
        }
    }

    #[must_use]
    pub fn runtime() -> Self {
        Self {
            message: "The runtime request failed.".to_owned(),
        }
    }

    #[must_use]
    pub(crate) fn runtime_sdk(detail: impl AsRef<str>, status: Option<u16>) -> Self {
        let status = status
            .map(|status| format!(" (HTTP {status})"))
            .unwrap_or_default();
        Self {
            message: format!("The runtime request failed: {}{status}.", detail.as_ref()),
        }
    }

    #[must_use]
    pub(crate) fn runtime_response(status: u16, error: &str) -> Self {
        Self {
            message: format!(
                "The runtime returned HTTP {status}: {}",
                error.replace(['\r', '\n'], " ")
            ),
        }
    }

    #[must_use]
    pub(crate) fn runtime_body(status: Option<i32>) -> Self {
        Self::runtime_sdk(
            "the response body was not valid JSON",
            status.and_then(|value| u16::try_from(value).ok()),
        )
    }

    #[must_use]
    pub fn reporting() -> Self {
        Self {
            message: "The run result could not be reported.".to_owned(),
        }
    }
}

impl fmt::Display for GovernorError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl Error for GovernorError {}

pub trait GovernorEffects: Clone + Send + Sync + 'static {
    fn hold_authority(
        &self,
        run_id: &str,
        flow_grant: &Value,
        current_step: &str,
        expires_at: i64,
    ) -> impl Future<Output = Result<(), GovernorError>> + Send;

    fn invoke_runtime(
        &self,
        invocation: &RuntimeInvocation,
    ) -> impl Future<Output = Result<Value, GovernorError>> + Send;

    fn report_events(
        &self,
        run_id: &str,
        result: &Value,
    ) -> impl Future<Output = Result<(), GovernorError>> + Send;
}

pub async fn execute_durably<E>(
    input: RunInput,
    context: DurableContext,
    effects: E,
) -> Result<RunOutput, BoxError>
where
    E: GovernorEffects,
{
    let expires_at = authority_expiry(&input.flow_grant)?;
    let hold_effects = effects.clone();
    let hold_run_id = input.run_id.clone();
    let current_step = input.current_step.clone();
    let flow_grant = input.flow_grant.clone();
    context
        .step(move |_| async move {
            hold_effects
                .hold_authority(&hold_run_id, &flow_grant, &current_step, expires_at)
                .await
                .map_err(boxed)
        })
        .name("hold-run-authority")
        .await?;

    let result = start_runtime_durably(&context, &input, effects.clone()).await?;
    let report_effects = effects;
    let report_run_id = input.run_id.clone();
    let reported_result = result.clone();
    context
        .step(move |_| async move {
            report_effects
                .report_events(&report_run_id, &reported_result)
                .await
                .map_err(boxed)
        })
        .name("report-run-events")
        .await?;

    Ok(RunOutput {
        run_id: input.run_id,
        result,
    })
}

pub async fn start_runtime_durably<E>(
    context: &DurableContext,
    input: &RunInput,
    effects: E,
) -> Result<Value, BoxError>
where
    E: GovernorEffects,
{
    let invocation = RuntimeInvocation {
        run_id: input.run_id.clone(),
        run_token: input.run_token.clone(),
        payload: input.payload.clone(),
    };
    context
        .step(move |_| async move { effects.invoke_runtime(&invocation).await.map_err(boxed) })
        .name("start-agent-runtime")
        .await
        .map_err(Into::into)
}

fn authority_expiry(flow_grant: &Value) -> Result<i64, BoxError> {
    let not_after = flow_grant
        .pointer("/spec/signed/notAfter")
        .and_then(Value::as_str)
        .ok_or_else(GovernorError::authority)?;
    let timestamp = not_after
        .parse::<Timestamp>()
        .map_err(|_| GovernorError::authority())?;
    Ok(timestamp.as_second())
}

fn boxed(error: GovernorError) -> BoxError {
    Box::new(error)
}
