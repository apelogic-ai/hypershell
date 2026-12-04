use crate::{admission::unverified_run_token_claims, approval::StoredApproval};
use hypershell_governor_core::authority::{BackendClock, normalize_iam_principal};
use hypershell_governor_core::envelope::ParameterDifference;
use serde::Serialize;
use serde_json::{Value, json};
use std::{collections::BTreeMap, error::Error, fmt, future::Future};

const NANOS_PER_SECOND: i128 = 1_000_000_000;
const RUN_TOKEN_HEADER: &str = "x-amzn-bedrock-agentcore-runtime-custom-run-token";

pub const COMPLETED_EVENT: &str = "hypershell.run.completed";
pub const FAILED_EVENT: &str = "hypershell.run.failed";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RunState {
    Admitted,
    Running,
    Responded,
    Completed,
    Failed,
    Held,
    Approved,
    Refused,
    Cancelled,
}

impl RunState {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Admitted => "admitted",
            Self::Running => "running",
            Self::Responded => "responded",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Held => "held",
            Self::Approved => "approved",
            Self::Refused => "refused",
            Self::Cancelled => "cancelled",
        }
    }

    #[must_use]
    pub const fn authorizes_tools(self) -> bool {
        matches!(self, Self::Admitted | Self::Running | Self::Responded)
    }

    #[must_use]
    pub fn from_stored(value: &str) -> Option<Self> {
        match value {
            "admitted" => Some(Self::Admitted),
            "running" => Some(Self::Running),
            "responded" => Some(Self::Responded),
            "completed" => Some(Self::Completed),
            "failed" => Some(Self::Failed),
            "held" => Some(Self::Held),
            "approved" => Some(Self::Approved),
            "refused" => Some(Self::Refused),
            "cancelled" => Some(Self::Cancelled),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RunRecord {
    pub agent_ref: String,
    pub caller_principal: String,
    pub state: RunState,
    pub created_at: i64,
    pub updated_at: i64,
    pub expires_at: Option<i64>,
    pub caller: BTreeMap<String, String>,
    pub request_digest: Option<String>,
    pub differences: Vec<ParameterDifference>,
    pub approval: Option<StoredApproval>,
}

pub trait RunStatusReader: Clone + Send + Sync {
    fn run_record(
        &self,
        run_id: &str,
    ) -> impl Future<Output = Result<Option<RunRecord>, RunStatusError>> + Send;
}

pub trait RunStatusWriter: Clone + Send + Sync {
    fn transition_run(
        &self,
        run_id: &str,
        state: RunState,
        updated_at: i64,
    ) -> impl Future<Output = Result<(), RunStatusError>> + Send;
}

pub trait RefusedRunWriter: Clone + Send + Sync {
    fn record_refused(
        &self,
        run_id: &str,
        record: RunRecord,
    ) -> impl Future<Output = Result<(), RunStatusError>> + Send;
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunStatus {
    pub run_id: String,
    pub agent_ref: ObjectReference,
    pub state: String,
    pub created_at: String,
    pub updated_at: String,
}

impl RunStatus {
    #[must_use]
    pub fn as_value(&self) -> Value {
        serde_json::to_value(self).expect("RunStatus contains only serializable values")
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct ObjectReference {
    pub id: String,
}

#[derive(Clone)]
pub struct RunStatusService<C, S> {
    clock: C,
    store: S,
}

impl<C, S> RunStatusService<C, S>
where
    C: BackendClock,
    S: RunStatusReader,
{
    #[must_use]
    pub fn new(clock: C, store: S) -> Self {
        Self { clock, store }
    }

    pub async fn read(
        &self,
        run_id: &str,
        caller_principal: &str,
    ) -> Result<RunStatus, RunStatusError> {
        let caller_principal =
            normalize_iam_principal(caller_principal).ok_or_else(RunStatusError::unavailable)?;
        let record = self
            .store
            .run_record(run_id)
            .await?
            .ok_or_else(RunStatusError::unavailable)?;
        if record.caller_principal != caller_principal {
            return Err(RunStatusError::unavailable());
        }
        let now = self.clock.unix_nanoseconds().div_euclid(NANOS_PER_SECOND);
        let state = if matches!(record.state, RunState::Held | RunState::Approved)
            || record.state.authorizes_tools()
        {
            if record
                .expires_at
                .is_some_and(|expires_at| i128::from(expires_at) <= now)
            {
                "expired"
            } else {
                record.state.as_str()
            }
        } else {
            record.state.as_str()
        };
        Ok(RunStatus {
            run_id: run_id.to_owned(),
            agent_ref: ObjectReference {
                id: record.agent_ref,
            },
            state: state.to_owned(),
            created_at: timestamp(record.created_at)?,
            updated_at: timestamp(record.updated_at)?,
        })
    }
}

impl<C, S> RunStatusService<C, S>
where
    C: BackendClock,
    S: RunStatusWriter,
{
    pub async fn record_response(&self, event: Value) -> Result<Value, RunStatusError> {
        let Some(run_id) = request_run_id(&event) else {
            return Ok(response_passthrough());
        };
        let Some(state) = response_state(&event) else {
            return Ok(response_passthrough());
        };
        let now = self.clock.unix_nanoseconds().div_euclid(NANOS_PER_SECOND);
        let Ok(now) = i64::try_from(now) else {
            return Ok(response_passthrough());
        };
        // Status recording must never truncate an otherwise valid stream. A
        // missing row or conditional transition leaves the last known state.
        let _ = self.store.transition_run(&run_id, state, now).await;
        Ok(response_passthrough())
    }
}

fn request_run_id(event: &Value) -> Option<String> {
    let token = event
        .pointer("/http/gatewayRequest/headers")?
        .as_object()?
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case(RUN_TOKEN_HEADER))?
        .1
        .as_str()
        .filter(|value| !value.is_empty())?;
    unverified_run_token_claims(token)
        .ok()?
        .get("run")?
        .as_str()
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

fn response_state(event: &Value) -> Option<RunState> {
    let response = event.pointer("/http/gatewayResponse")?;
    if response.get("isStreamingResponse").and_then(Value::as_bool) == Some(true) {
        let mut completed = false;
        let mut failed = false;
        for event in response
            .get("events")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            match event.get("event").and_then(Value::as_str) {
                Some(COMPLETED_EVENT) => completed = true,
                Some(FAILED_EVENT) => failed = true,
                _ => {}
            }
        }
        return Some(match (completed, failed) {
            (true, false) => RunState::Completed,
            (false, true) => RunState::Failed,
            (false, false) => RunState::Responded,
            (true, true) => RunState::Running,
        });
    }
    Some(RunState::Responded)
}

fn response_passthrough() -> Value {
    json!({
        "interceptorOutputVersion": "1.0",
        "http": {}
    })
}

fn timestamp(seconds: i64) -> Result<String, RunStatusError> {
    jiff::Timestamp::from_second(seconds)
        .map(|timestamp| timestamp.to_string())
        .map_err(|_| RunStatusError::unavailable())
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RunStatusError;

impl RunStatusError {
    #[must_use]
    pub const fn unavailable() -> Self {
        Self
    }
}

impl fmt::Display for RunStatusError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("The run status is unavailable.")
    }
}

impl Error for RunStatusError {}
