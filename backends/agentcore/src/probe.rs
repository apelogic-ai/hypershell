use http::HeaderMap;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{env, error::Error, fmt, future::Future, time::Duration};

use crate::{
    admission::{UnverifiedRunTokenError, unverified_run_token_claims},
    interceptor::DENIED_MESSAGE,
};

const GATEWAY_URL_ENV: &str = "HYPERSHELL_GATEWAY_URL";
const ALLOWED_TOOL_ENV: &str = "HYPERSHELL_ALLOWED_TOOL";
const REFUSED_TOOL_ENV: &str = "HYPERSHELL_REFUSED_TOOL";
const RUN_TOKEN_HEADER: &str = "x-amzn-bedrock-agentcore-runtime-custom-run-token";
const RUN_TOKEN_HEADER_NAME: &str = "X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token";
const RUNTIME_SESSION_HEADER: &str = "x-amzn-bedrock-agentcore-runtime-session-id";
const REFUSED_CALL_CODE: i64 = -32001;

#[must_use]
pub fn run_token_from_headers(headers: &HeaderMap) -> &str {
    headers
        .get(RUN_TOKEN_HEADER)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
}

#[must_use]
pub fn runtime_handoff_evidence(headers: &HeaderMap) -> Value {
    let allowlisted_header_names = headers
        .contains_key(RUN_TOKEN_HEADER)
        .then_some(RUN_TOKEN_HEADER_NAME)
        .into_iter()
        .collect::<Vec<_>>();
    let claims = RunClaims::from_token(run_token_from_headers(headers)).ok();
    let launcher_subject_present = claims
        .as_ref()
        .is_some_and(|claims| claims.agent_id.is_some() && claims.harness_id.is_some());
    let run_claim_matches_runtime_session = claims
        .zip(
            headers
                .get(RUNTIME_SESSION_HEADER)
                .and_then(|value| value.to_str().ok()),
        )
        .is_some_and(|(claims, session)| claims.run_id == session);
    json!({
        "event": "runtimeAdmissionHandoff",
        "allowlistedHeaderNames": allowlisted_header_names,
        "launcherSubjectPresent": launcher_subject_present,
        "runClaimMatchesRuntimeSession": run_claim_matches_runtime_session,
    })
}

#[derive(Clone, Debug)]
pub struct ProbeConfig {
    gateway_url: String,
    allowed_tool: String,
    refused_tool: String,
}

impl ProbeConfig {
    pub fn new(
        gateway_url: impl Into<String>,
        allowed_tool: impl Into<String>,
        refused_tool: impl Into<String>,
    ) -> Result<Self, ProbeError> {
        let gateway_url = gateway_url.into();
        let allowed_tool = allowed_tool.into();
        let refused_tool = refused_tool.into();
        if reqwest::Url::parse(&gateway_url).is_err()
            || allowed_tool.is_empty()
            || refused_tool.is_empty()
            || allowed_tool == refused_tool
        {
            return Err(ProbeError::Configuration);
        }
        Ok(Self {
            gateway_url,
            allowed_tool,
            refused_tool,
        })
    }

    pub fn from_env() -> Result<Self, ProbeError> {
        Self::from_vars(|name| env::var(name).ok())
    }

    pub fn from_vars(mut value: impl FnMut(&str) -> Option<String>) -> Result<Self, ProbeError> {
        Self::new(
            value(GATEWAY_URL_ENV).ok_or(ProbeError::Configuration)?,
            value(ALLOWED_TOOL_ENV).ok_or(ProbeError::Configuration)?,
            value(REFUSED_TOOL_ENV).ok_or(ProbeError::Configuration)?,
        )
    }

    #[must_use]
    pub fn gateway_url(&self) -> &str {
        &self.gateway_url
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeInput {
    pub attempt_id: String,
    pub policy_snapshot_ref: ObjectReference,
    pub step_id: String,
    pub step_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeated_call: Option<RepeatedCall>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepeatedCall {
    pub tool_name: String,
    pub interval_seconds: u64,
    pub duration_seconds: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ObjectReference {
    pub id: String,
}

#[derive(Clone, Debug)]
pub struct GatewayReply {
    pub status: u16,
    pub body: Value,
}

pub trait GatewayClient: Clone + Send + Sync {
    fn send(
        &self,
        token: &str,
        request: Value,
    ) -> impl Future<Output = Result<GatewayReply, ProbeError>> + Send;
}

pub trait ProbeDelay: Clone + Send + Sync {
    fn sleep(&self, seconds: u64) -> impl Future<Output = ()> + Send;
}

#[derive(Clone, Copy, Debug, Default)]
pub struct TokioDelay;

impl ProbeDelay for TokioDelay {
    async fn sleep(&self, seconds: u64) {
        tokio::time::sleep(Duration::from_secs(seconds)).await;
    }
}

#[derive(Clone)]
pub struct ReqwestGateway {
    url: String,
    client: reqwest::Client,
}

impl ReqwestGateway {
    #[must_use]
    pub fn new(url: impl Into<String>) -> Self {
        Self {
            url: url.into(),
            client: reqwest::Client::new(),
        }
    }
}

impl GatewayClient for ReqwestGateway {
    fn send(
        &self,
        token: &str,
        request: Value,
    ) -> impl Future<Output = Result<GatewayReply, ProbeError>> + Send {
        let client = self.client.clone();
        let url = self.url.clone();
        let token = token.to_owned();
        async move {
            let response = client
                .post(url)
                .bearer_auth(token)
                .header("Accept", "application/json, text/event-stream")
                .json(&request)
                .send()
                .await
                .map_err(|_| ProbeError::Gateway { status: None })?;
            let status = response.status().as_u16();
            if status >= 400 {
                return Err(ProbeError::Gateway {
                    status: Some(status),
                });
            }
            let body = response.text().await.map_err(|_| ProbeError::Gateway {
                status: Some(status),
            })?;
            let body = parse_gateway_body(&body).ok_or(ProbeError::Gateway {
                status: Some(status),
            })?;
            Ok(GatewayReply { status, body })
        }
    }
}

fn parse_gateway_body(source: &str) -> Option<Value> {
    serde_json::from_str(source).ok().or_else(|| {
        source
            .lines()
            .filter_map(|line| line.strip_prefix("data:"))
            .filter_map(|data| serde_json::from_str(data.trim()).ok())
            .next_back()
    })
}

#[derive(Clone)]
pub struct Probe<G, D = TokioDelay> {
    config: ProbeConfig,
    gateway: G,
    delay: D,
}

impl<G> Probe<G, TokioDelay>
where
    G: GatewayClient,
{
    #[must_use]
    pub fn new(config: ProbeConfig, gateway: G) -> Self {
        Self {
            config,
            gateway,
            delay: TokioDelay,
        }
    }
}

impl<G, D> Probe<G, D>
where
    G: GatewayClient,
    D: ProbeDelay,
{
    #[must_use]
    pub fn with_delay(config: ProbeConfig, gateway: G, delay: D) -> Self {
        Self {
            config,
            gateway,
            delay,
        }
    }

    pub async fn run(&self, run_token: &str, input: ProbeInput) -> Result<Value, ProbeError> {
        let claims = RunClaims::from_token(run_token)?;
        if input.attempt_id.is_empty()
            || input.policy_snapshot_ref.id.is_empty()
            || input.step_id.is_empty()
            || input.step_name.is_empty()
        {
            return Err(ProbeError::Input);
        }
        if let Some(repeated) = &input.repeated_call {
            return self
                .repeat_call(run_token, &claims, &input.attempt_id, repeated)
                .await;
        }
        let discovery = self
            .gateway
            .send(run_token, rpc_request(1, "tools/list", json!({})))
            .await?;
        let allowed = self
            .gateway
            .send(
                run_token,
                rpc_request(
                    2,
                    "tools/call",
                    json!({
                        "name": self.config.allowed_tool,
                        "arguments": {}
                    }),
                ),
            )
            .await?;
        let refused = self
            .gateway
            .send(
                run_token,
                rpc_request(
                    3,
                    "tools/call",
                    json!({
                        "name": self.config.refused_tool,
                        "arguments": {}
                    }),
                ),
            )
            .await?;
        let allowed_evidence = target_evidence(&allowed, &self.config.allowed_tool, &claims.run_id)
            .ok_or(ProbeError::UnexpectedOutcome)?;
        if !discovery_succeeded(&discovery) || !call_was_refused(&refused) {
            return Err(ProbeError::UnexpectedOutcome);
        }
        Ok(json!({
            "attemptId": input.attempt_id,
            "events": [
                discovery_event(
                    &claims.run_id,
                    &input.attempt_id,
                    &input.step_id,
                    &input.step_name,
                ),
                allowed_tool_event(
                    &claims.run_id,
                    &input.attempt_id,
                    &self.config.allowed_tool,
                    &input.policy_snapshot_ref,
                    &allowed_evidence,
                ),
                refused_tool_event(
                    &claims.run_id,
                    &input.attempt_id,
                    &self.config.refused_tool,
                    &input.policy_snapshot_ref,
                ),
            ]
        }))
    }

    async fn repeat_call(
        &self,
        run_token: &str,
        claims: &RunClaims,
        attempt_id: &str,
        repeated: &RepeatedCall,
    ) -> Result<Value, ProbeError> {
        if repeated.tool_name.is_empty()
            || repeated.interval_seconds == 0
            || repeated.duration_seconds == 0
        {
            return Err(ProbeError::Input);
        }
        let call_count = 1 + (repeated.duration_seconds - 1) / repeated.interval_seconds;
        let mut calls = Vec::new();
        for sequence in 1..=call_count {
            let reply = self
                .gateway
                .send(
                    run_token,
                    rpc_request(
                        sequence,
                        "tools/call",
                        json!({
                            "name": repeated.tool_name,
                            "arguments": {}
                        }),
                    ),
                )
                .await?;
            let decision = if target_evidence(&reply, &repeated.tool_name, &claims.run_id).is_some()
            {
                "allowed"
            } else if call_was_refused(&reply) {
                "refused"
            } else {
                return Err(ProbeError::UnexpectedOutcome);
            };
            calls.push(json!({
                "sequence": sequence,
                "toolName": repeated.tool_name,
                "decision": decision,
            }));
            if decision == "refused" {
                break;
            }
            if sequence < call_count {
                self.delay.sleep(repeated.interval_seconds).await;
            }
        }
        Ok(json!({
            "attemptId": attempt_id,
            "calls": calls,
        }))
    }
}

fn rpc_request(id: u64, method: &str, params: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    })
}

fn discovery_succeeded(reply: &GatewayReply) -> bool {
    reply.status < 400
        && reply.body.get("error").is_none()
        && reply
            .body
            .pointer("/result/tools")
            .is_some_and(Value::is_array)
}

fn target_evidence(reply: &GatewayReply, tool_name: &str, run_id: &str) -> Option<String> {
    if reply.status >= 400
        || reply.body.get("error").is_some()
        || reply
            .body
            .pointer("/result/isError")
            .and_then(Value::as_bool)
            != Some(false)
    {
        return None;
    }
    let text = reply
        .body
        .pointer("/result/content")
        .and_then(Value::as_array)?
        .iter()
        .find(|item| item.get("type").and_then(Value::as_str) == Some("text"))?
        .get("text")
        .and_then(Value::as_str)?;
    let target: Value = serde_json::from_str(text).ok()?;
    (target.get("called").and_then(Value::as_bool) == Some(true)
        && target.get("tool").and_then(Value::as_str) == Some(tool_name)
        && target.get("runId").and_then(Value::as_str) == Some(run_id))
    .then(|| {
        target
            .get("evidenceRef")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    })
    .flatten()
}

fn call_was_refused(reply: &GatewayReply) -> bool {
    reply.status < 400
        && reply.body.get("result").is_none()
        && reply.body.pointer("/error/code").and_then(Value::as_i64) == Some(REFUSED_CALL_CODE)
        && reply.body.pointer("/error/message").and_then(Value::as_str) == Some(DENIED_MESSAGE)
}

fn discovery_event(run_id: &str, attempt_id: &str, step_id: &str, step_name: &str) -> Value {
    run_event(
        run_id,
        attempt_id,
        1,
        "step",
        json!({
            "stepId": step_id,
            "name": step_name,
            "phase": "completed",
            "reason": "The tool list was returned.",
        }),
    )
}

fn allowed_tool_event(
    run_id: &str,
    attempt_id: &str,
    tool_name: &str,
    policy_snapshot_ref: &ObjectReference,
    evidence_ref: &str,
) -> Value {
    run_event(
        run_id,
        attempt_id,
        2,
        "toolCall",
        json!({
            "callId": format!("{attempt_id}-2"),
            "toolName": tool_name,
            "decision": {
                "effect": "allow",
                "reason": "The tool call was admitted.",
                "policySnapshotRef": policy_snapshot_ref,
            },
            "outcome": {
                "status": "succeeded",
                "outputRef": evidence_ref,
            },
        }),
    )
}

fn refused_tool_event(
    run_id: &str,
    attempt_id: &str,
    tool_name: &str,
    policy_snapshot_ref: &ObjectReference,
) -> Value {
    run_event(
        run_id,
        attempt_id,
        3,
        "toolCall",
        json!({
            "callId": format!("{attempt_id}-3"),
            "toolName": tool_name,
            "decision": {
                "effect": "deny",
                "reason": "The tool call was refused.",
                "policySnapshotRef": policy_snapshot_ref,
            },
            "outcome": {
                "status": "notExecuted",
            },
        }),
    )
}

fn run_event(
    run_id: &str,
    attempt_id: &str,
    event_number: u64,
    event_type: &str,
    payload: Value,
) -> Value {
    json!({
        "apiVersion": "v0",
        "kind": "RunEvent",
        "eventId": format!("{attempt_id}-{event_number}"),
        "sequence": event_number,
        "eventType": event_type,
        "runRef": { "id": run_id },
        "attemptId": attempt_id,
        "occurredAt": jiff::Timestamp::now().to_string(),
        "payload": payload,
    })
}

#[derive(Clone, Debug)]
struct RunClaims {
    run_id: String,
    agent_id: Option<String>,
    harness_id: Option<String>,
}

impl RunClaims {
    fn from_token(token: &str) -> Result<Self, ProbeError> {
        // This only recovers routing claims. Tool admission verifies the signature.
        let claims =
            unverified_run_token_claims(token).map_err(|error| ProbeError::InvalidRunToken {
                reason: match error {
                    UnverifiedRunTokenError::Empty => RunTokenRefusal::Empty,
                    UnverifiedRunTokenError::Malformed => RunTokenRefusal::Malformed,
                },
            })?;
        let run_id = claims
            .get("run")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .ok_or(ProbeError::InvalidRunToken {
                reason: RunTokenRefusal::MissingRunClaim,
            })?;
        let _authority = claims
            .get("authority")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .ok_or(ProbeError::InvalidRunToken {
                reason: RunTokenRefusal::MissingAuthorityClaim,
            })?;
        let (agent_id, harness_id) = match (claims.get("agent"), claims.get("harness")) {
            (None, None) => (None, None),
            (Some(Value::String(agent_id)), Some(Value::String(harness_id)))
                if !agent_id.is_empty() && !harness_id.is_empty() =>
            {
                (Some(agent_id.clone()), Some(harness_id.clone()))
            }
            _ => {
                return Err(ProbeError::InvalidRunToken {
                    reason: RunTokenRefusal::IncompleteLauncherSubject,
                });
            }
        };
        Ok(Self {
            run_id: run_id.to_owned(),
            agent_id,
            harness_id,
        })
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub enum RunTokenRefusal {
    Empty,
    Malformed,
    MissingRunClaim,
    MissingAuthorityClaim,
    IncompleteLauncherSubject,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub enum ProbeError {
    Configuration,
    Gateway { status: Option<u16> },
    Input,
    InvalidRunToken { reason: RunTokenRefusal },
    UnexpectedOutcome,
}

impl ProbeError {
    #[must_use]
    pub fn diagnostic(&self) -> String {
        match self {
            Self::Gateway {
                status: Some(status),
            } => format!("ProbeError::Gateway (HTTP {status})"),
            Self::Gateway { status: None } => "ProbeError::Gateway".to_owned(),
            Self::Configuration => "ProbeError::Configuration".to_owned(),
            Self::Input => "ProbeError::Input".to_owned(),
            Self::InvalidRunToken { reason } => format!(
                "ProbeError::InvalidRunToken ({})",
                match reason {
                    RunTokenRefusal::Empty => "empty",
                    RunTokenRefusal::Malformed => "malformed",
                    RunTokenRefusal::MissingRunClaim => "missing run claim",
                    RunTokenRefusal::MissingAuthorityClaim => "missing authority claim",
                    RunTokenRefusal::IncompleteLauncherSubject => {
                        "incomplete launcher subject"
                    }
                }
            ),
            Self::UnexpectedOutcome => "ProbeError::UnexpectedOutcome".to_owned(),
        }
    }
}

impl fmt::Display for ProbeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Configuration => formatter.write_str("The probe configuration is invalid."),
            Self::Gateway {
                status: Some(status),
            } => write!(
                formatter,
                "The tool gateway call failed with HTTP {status}."
            ),
            Self::Gateway { status: None } => {
                formatter.write_str("The tool gateway call did not complete.")
            }
            Self::Input => formatter.write_str("The probe invocation is invalid."),
            Self::InvalidRunToken { .. } => {
                formatter.write_str("The handed-over run token is invalid.")
            }
            Self::UnexpectedOutcome => {
                formatter.write_str("The governed tool outcomes were not the expected outcomes.")
            }
        }
    }
}

impl Error for ProbeError {}

#[cfg(test)]
mod tests {
    use super::RunClaims;
    use crate::admission::RunTokenClaims;
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};

    #[test]
    fn reads_claims_serialized_from_admissions_run_token_type() {
        let claims = RunTokenClaims::new_with_subject(
            "run-1",
            "arn:example:runtime",
            "sha256:authority",
            None,
            None,
            "https://issuer.example.invalid",
            ["runtime-audience"],
            1_800_000_000,
            1_800_000_300,
        );
        let payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&claims).expect("claims JSON"));
        let token = format!("test-header.{payload}.test-signature");

        let observed = RunClaims::from_token(&token).expect("admission token shape is accepted");

        assert_eq!(observed.run_id, "run-1");
        assert_eq!(observed.agent_id, None);
        assert_eq!(observed.harness_id, None);
    }

    #[test]
    fn loads_the_launcher_subject_from_the_token_not_request_names() {
        let request = serde_json::json!({
            "agent": "agent-requested",
            "harness": "harness-requested"
        });
        let claims = RunTokenClaims::new_with_subject(
            "run-1",
            "arn:example:launcher",
            "sha256:authority",
            Some("agent-token"),
            Some("harness-token"),
            "https://issuer.example.invalid",
            ["runtime-audience"],
            1_800_000_000,
            1_800_000_300,
        );
        let payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&claims).expect("claims JSON"));
        let token = format!("test-header.{payload}.test-signature");

        let observed = RunClaims::from_token(&token).expect("launcher token shape is accepted");

        assert_eq!(request["agent"], "agent-requested");
        assert_eq!(observed.agent_id.as_deref(), Some("agent-token"));
        assert_eq!(observed.harness_id.as_deref(), Some("harness-token"));
    }
}
