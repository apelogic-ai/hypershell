use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hypershell_governor_core::{
    authority::{AuthorityKeySet, AuthorityVerifier, SystemClock},
    generated::FlowGrant,
};
use serde_json::{Map, Value, json};
use std::{error::Error, fmt, future::Future};

pub(crate) const DENIED_MESSAGE: &str = "This tool call is not authorized.";

pub trait AuthorityStore: Send + Sync {
    fn held_authority(
        &self,
        run_id: &str,
    ) -> impl Future<Output = Result<Option<HeldRunAuthority>, StoreError>> + Send;
}

#[derive(Clone, Debug)]
pub struct HeldRunAuthority {
    pub flow_grant: Value,
    pub current_step: String,
}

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

pub struct Interceptor<S> {
    verifier: AuthorityVerifier<SystemClock>,
    store: S,
}

impl<S> Interceptor<S>
where
    S: AuthorityStore,
{
    pub fn new(
        backend_id: impl Into<String>,
        public_keys_json: &str,
        store: S,
    ) -> Result<Self, InterceptorError> {
        let keys = AuthorityKeySet::from_json(public_keys_json)
            .map_err(|_| InterceptorError::configuration())?;
        let verifier = AuthorityVerifier::new(keys, SystemClock, backend_id.into())
            .map_err(|_| InterceptorError::configuration())?;
        Ok(Self { verifier, store })
    }

    pub async fn handle(&self, event: Value) -> Result<Value, InterceptorError> {
        let request = event.pointer("/mcp/gatewayRequest");
        let body = request.and_then(|value| value.get("body"));
        let request_id = body.and_then(|value| value.get("id")).cloned();
        let Some(claims) = request.and_then(VerifiedClaims::from_request) else {
            return Ok(deny(request_id));
        };
        let held = match self.store.held_authority(&claims.run_id).await {
            Ok(Some(held)) => held,
            Ok(None) | Err(_) => return Ok(deny(request_id)),
        };
        if self.verifier.verify_flow_grant(&held.flow_grant).is_err() {
            return Ok(deny(request_id));
        }
        let Ok(grant) = serde_json::from_value::<FlowGrant>(held.flow_grant) else {
            return Ok(deny(request_id));
        };
        let Some(body) = body else {
            return Ok(deny(request_id));
        };
        match body.get("method").and_then(Value::as_str) {
            // Discovery remains available to agents. The Gateway policy filters
            // this list for the caller's envelope before it reaches the agent.
            Some("tools/list") => Ok(passthrough(body.clone())),
            Some("tools/call") => authorize_call(body, &claims, &held.current_step, &grant),
            _ => Ok(deny(request_id)),
        }
    }
}

#[derive(Debug)]
struct VerifiedClaims {
    run_id: String,
    envelope: String,
}

impl VerifiedClaims {
    fn from_request(request: &Value) -> Option<Self> {
        let headers = request.get("headers")?.as_object()?;
        let authorization = headers
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("authorization"))?
            .1;
        // The Gateway's CUSTOM_JWT authorizer verifies this token before its role
        // can invoke the interceptor. Decode only the already-verified payload.
        let token = authorization.as_str()?.strip_prefix("Bearer ")?;
        let mut parts = token.split('.');
        let _header = parts.next()?;
        let payload = parts.next()?;
        let _signature = parts.next()?;
        if parts.next().is_some() {
            return None;
        }
        let payload = URL_SAFE_NO_PAD.decode(payload).ok()?;
        let claims: Map<String, Value> = serde_json::from_slice(&payload).ok()?;
        Some(Self {
            run_id: required_claim(&claims, "run")?.to_owned(),
            envelope: required_claim(&claims, "envelope")?.to_owned(),
        })
    }
}

fn required_claim<'a>(claims: &'a Map<String, Value>, name: &str) -> Option<&'a str> {
    claims.get(name)?.as_str().filter(|value| !value.is_empty())
}

fn authorize_call(
    body: &Value,
    claims: &VerifiedClaims,
    current_step: &str,
    grant: &FlowGrant,
) -> Result<Value, InterceptorError> {
    let request_id = body.get("id").cloned();
    let Some(tool) = body.pointer("/params/name").and_then(Value::as_str) else {
        return Ok(deny(request_id));
    };
    if !tool_is_allowed(grant, current_step, tool) {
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
            "runId": claims.run_id,
            "stepId": current_step,
            "envelope": claims.envelope,
        }),
    );
    Ok(passthrough(transformed))
}

fn tool_is_allowed(grant: &FlowGrant, step_id: &str, tool: &str) -> bool {
    grant
        .spec
        .signed
        .tools_by_step
        .get(step_id)
        .and_then(Value::as_array)
        .is_some_and(|tools| tools.iter().any(|value| value.as_str() == Some(tool)))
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
