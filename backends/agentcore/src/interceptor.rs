use crate::admission::RunTokenVerifier;
use crate::run_status::RunState;
use hypershell_governor_core::authority::SystemClock;
use serde_json::{Value, json};
use std::{error::Error, fmt, future::Future, time::Duration};

pub(crate) const DENIED_MESSAGE: &str = "This tool call is not authorized.";

pub trait AuthorityStore: Send + Sync {
    fn held_authority(
        &self,
        run_id: &str,
    ) -> impl Future<Output = Result<Option<HeldRunAuthority>, StoreError>> + Send;
}

#[derive(Clone, Debug)]
pub struct HeldRunAuthority {
    pub grant_digest: String,
    pub runtime_arn: String,
    pub caller_principal: String,
    pub agent_id: Option<String>,
    pub harness_id: Option<String>,
    pub state: RunState,
    pub created_at: i64,
    pub updated_at: i64,
    pub expires_at: i64,
    pub allowed_tools: Vec<String>,
}

/// One decision on a tool call, as the run's page shows it: the tool, allowed or refused, why, and when. Never the
/// call's arguments: a customer's tool data stays in their account.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ToolVerdict {
    pub tool_name: String,
    pub allowed: bool,
    pub reason: String,
    pub occurred_at: i64,
}

/// Keeps each verdict with its run so the renewal can report it.
pub trait CallRecorder: Send + Sync {
    fn record(
        &self,
        run_id: &str,
        verdict: &ToolVerdict,
    ) -> impl Future<Output = Result<(), StoreError>> + Send;
}

/// Records nothing.
#[derive(Clone, Copy, Debug, Default)]
pub struct NoRecorder;

impl CallRecorder for NoRecorder {
    async fn record(&self, _run_id: &str, _verdict: &ToolVerdict) -> Result<(), StoreError> {
        Ok(())
    }
}

/// The longest a decision waits for its record. Recording is best-effort: a write that fails or takes longer is
/// logged and dropped, and the decision stands.
pub const RECORD_TIMEOUT: Duration = Duration::from_millis(100);

const ALLOWED_REASON: &str = "The tool is in the run's tools.";
const NOT_GRANTED_REASON: &str = "Not in this run's tools.";
const MALFORMED_REASON: &str = "The call was not in the expected form.";

#[derive(Clone, Debug)]
pub struct StoreError;

impl fmt::Display for StoreError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("The held authority could not be read.")
    }
}

impl Error for StoreError {}

#[derive(Debug)]
pub struct InterceptorError {
    message: &'static str,
}

impl InterceptorError {
    fn configuration() -> Self {
        Self {
            message: "The interceptor configuration is invalid.",
        }
    }
}

impl fmt::Display for InterceptorError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.message)
    }
}

impl Error for InterceptorError {}

pub struct Interceptor<S, R = NoRecorder> {
    verifier: RunTokenVerifier<SystemClock>,
    store: S,
    recorder: R,
}

impl<S> Interceptor<S, NoRecorder>
where
    S: AuthorityStore,
{
    pub fn new(
        key_id: impl Into<String>,
        public_key_der: impl Into<Vec<u8>>,
        expected_issuer: impl Into<String>,
        expected_audience: impl Into<String>,
        store: S,
    ) -> Result<Self, InterceptorError> {
        let verifier = RunTokenVerifier::new(
            key_id,
            public_key_der,
            expected_issuer,
            expected_audience,
            SystemClock,
        )
        .map_err(|_| InterceptorError::configuration())?;
        Ok(Self {
            verifier,
            store,
            recorder: NoRecorder,
        })
    }

    /// Records each tool verdict of a verified run with `recorder`.
    #[must_use]
    pub fn with_recorder<R: CallRecorder>(self, recorder: R) -> Interceptor<S, R> {
        Interceptor {
            verifier: self.verifier,
            store: self.store,
            recorder,
        }
    }
}

impl<S, R> Interceptor<S, R>
where
    S: AuthorityStore,
    R: CallRecorder,
{
    // Best-effort and bounded: the decision never waits longer than RECORD_TIMEOUT for its record.
    async fn record(&self, run_id: &str, tool_name: &str, allowed: bool, reason: &'static str) {
        let verdict = ToolVerdict {
            tool_name: tool_name.to_owned(),
            allowed,
            reason: reason.to_owned(),
            occurred_at: jiff::Timestamp::now().as_second(),
        };
        match tokio::time::timeout(RECORD_TIMEOUT, self.recorder.record(run_id, &verdict)).await {
            Ok(Ok(())) => {}
            Ok(Err(_)) => eprintln!("tool verdict for run {run_id} not recorded"),
            Err(_) => eprintln!("tool verdict for run {run_id} not recorded in time"),
        }
    }

    pub async fn handle(&self, event: Value) -> Result<Value, InterceptorError> {
        let request = event.pointer("/mcp/gatewayRequest");
        let body = request.and_then(|value| value.get("body"));
        let request_id = body.and_then(|value| value.get("id")).cloned();
        let Some(token) = request.and_then(bearer_token) else {
            return Ok(deny(request_id));
        };
        let Ok(claims) = self.verifier.verify(token) else {
            return Ok(deny(request_id));
        };
        let held = match self.store.held_authority(claims.run_id()).await {
            Ok(Some(held)) => held,
            Ok(None) | Err(_) => return Ok(deny(request_id)),
        };
        if !held.state.authorizes_tools()
            || held.grant_digest != claims.grant_digest()
            || held.runtime_arn != claims.runtime_arn()
            || held.agent_id.as_deref() != claims.agent_id()
            || held.harness_id.as_deref() != claims.harness_id()
        {
            return Ok(deny(request_id));
        }
        let Some(body) = body else {
            return Ok(deny(request_id));
        };
        match body.get("method").and_then(Value::as_str) {
            // Discovery remains available to an admitted run. The Gateway
            // applies its configured discovery behavior before the response.
            Some("tools/list") => Ok(passthrough(body.clone())),
            Some("tools/call") => {
                let decision = authorize_call(body, claims.run_id(), &held.allowed_tools);
                if let Some(tool) = body.pointer("/params/name").and_then(Value::as_str) {
                    let (allowed, reason) = match &decision {
                        Ok(output)
                            if output.pointer("/mcp/transformedGatewayRequest").is_some() =>
                        {
                            (true, ALLOWED_REASON)
                        }
                        _ if held.allowed_tools.iter().any(|allowed| allowed == tool) => {
                            (false, MALFORMED_REASON)
                        }
                        _ => (false, NOT_GRANTED_REASON),
                    };
                    self.record(claims.run_id(), tool, allowed, reason).await;
                }
                decision
            }
            _ => Ok(deny(request_id)),
        }
    }
}

fn bearer_token(request: &Value) -> Option<&str> {
    request
        .get("headers")?
        .as_object()?
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("authorization"))?
        .1
        .as_str()?
        .strip_prefix("Bearer ")
}

fn authorize_call(
    body: &Value,
    run_id: &str,
    allowed_tools: &[String],
) -> Result<Value, InterceptorError> {
    let request_id = body.get("id").cloned();
    let Some(tool) = body.pointer("/params/name").and_then(Value::as_str) else {
        return Ok(deny(request_id));
    };
    if !allowed_tools.iter().any(|allowed| allowed == tool) {
        return Ok(deny(request_id));
    }
    let mut transformed = body.clone();
    let Some(arguments) = transformed
        .pointer_mut("/params/arguments")
        .and_then(Value::as_object_mut)
    else {
        return Ok(deny(request_id));
    };
    arguments.insert(
        "_hypershell".to_owned(),
        json!({
            "runId": run_id,
        }),
    );
    Ok(passthrough(transformed))
}

fn passthrough(body: Value) -> Value {
    json!({
        "interceptorOutputVersion": "1.0",
        "mcp": {
            "transformedGatewayRequest": {
                "body": body
            }
        }
    })
}

fn deny(request_id: Option<Value>) -> Value {
    json!({
        "interceptorOutputVersion": "1.0",
        "mcp": {
            "transformedGatewayResponse": {
                "statusCode": 200,
                "body": {
                    "jsonrpc": "2.0",
                    "id": request_id.unwrap_or(Value::Null),
                    "error": {
                        "code": -32001,
                        "message": DENIED_MESSAGE
                    }
                }
            }
        }
    })
}
