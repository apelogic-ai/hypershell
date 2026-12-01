use crate::{
    admission::{HeldAuthorityWriter, RunAdmitter, RunTokenSigner},
    entry_identity::{
        ENTRY_BINDING_HEADER, IDENTITY_REQUEST_HEADER, IamIdentityVerifier, IdentityClock,
        StsIdentityClient,
    },
    grant_source::{FlowGrantStore, FreshGrantSource},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use http::{HeaderMap, HeaderName, HeaderValue};
use hypershell_governor_core::authority::BackendClock;
use serde_json::{Map, Value, json};
use std::{error::Error, fmt, future::Future};

pub const RUNTIME_SESSION_HEADER: &str = "x-amzn-bedrock-agentcore-runtime-session-id";

pub trait CallerIdentity: Send + Sync {
    fn caller_principal(
        &self,
        headers: &HeaderMap,
        gateway_arn: &str,
    ) -> impl Future<Output = Result<String, EntryError>> + Send;
}

impl<C, S> CallerIdentity for IamIdentityVerifier<C, S>
where
    C: IdentityClock,
    S: StsIdentityClient,
{
    #[allow(clippy::manual_async_fn)]
    fn caller_principal(
        &self,
        headers: &HeaderMap,
        gateway_arn: &str,
    ) -> impl Future<Output = Result<String, EntryError>> + Send {
        async move {
            self.verify(headers, gateway_arn)
                .await
                .map_err(|_| EntryError::refused())
        }
    }
}

pub trait ActiveGrantSource: Send + Sync {
    fn active_grants(
        &self,
        runtime_arn: &str,
    ) -> impl Future<Output = Result<Vec<Value>, EntryError>> + Send;
}

impl<C, S> ActiveGrantSource for FreshGrantSource<C, S>
where
    C: BackendClock + Send + Sync,
    S: FlowGrantStore,
{
    #[allow(clippy::manual_async_fn)]
    fn active_grants(
        &self,
        runtime_arn: &str,
    ) -> impl Future<Output = Result<Vec<Value>, EntryError>> + Send {
        async move {
            self.grants_for_runtime(runtime_arn)
                .await
                .map_err(|_| EntryError::refused())
        }
    }
}

pub trait RuntimeRunAdmission: Send + Sync {
    fn admit_run(
        &self,
        run_id: &str,
        flow_grants: &[Value],
        runtime_arn: &str,
        caller_principal: &str,
    ) -> impl Future<Output = Result<String, EntryError>> + Send;
}

impl<C, S, W> RuntimeRunAdmission for RunAdmitter<C, S, W>
where
    C: BackendClock + Clone + Send + Sync,
    S: RunTokenSigner,
    W: HeldAuthorityWriter,
{
    #[allow(clippy::manual_async_fn)]
    fn admit_run(
        &self,
        run_id: &str,
        flow_grants: &[Value],
        runtime_arn: &str,
        caller_principal: &str,
    ) -> impl Future<Output = Result<String, EntryError>> + Send {
        async move {
            self.admit(run_id, flow_grants, runtime_arn, caller_principal)
                .await
                .map(|admitted| admitted.token().to_owned())
                .map_err(|_| EntryError::refused())
        }
    }
}

pub struct EntryAdmission<I, G, A> {
    runtime_arn: String,
    identity: I,
    grants: G,
    admitter: A,
}

impl<I, G, A> EntryAdmission<I, G, A>
where
    I: CallerIdentity,
    G: ActiveGrantSource,
    A: RuntimeRunAdmission,
{
    #[must_use]
    pub fn new(runtime_arn: impl Into<String>, identity: I, grants: G, admitter: A) -> Self {
        Self {
            runtime_arn: runtime_arn.into(),
            identity,
            grants,
            admitter,
        }
    }

    pub async fn handle(&self, event: Value, run_id: &str, gateway_arn: &str) -> Value {
        match self.admit(event, run_id, gateway_arn).await {
            Ok(output) => output,
            Err(_) => refusal(),
        }
    }

    async fn admit(
        &self,
        event: Value,
        run_id: &str,
        gateway_arn: &str,
    ) -> Result<Value, EntryError> {
        if run_id.is_empty() || self.runtime_arn.is_empty() || gateway_arn.is_empty() {
            return Err(EntryError::refused());
        }
        let request = event
            .pointer("/http/gatewayRequest")
            .and_then(Value::as_object)
            .ok_or_else(EntryError::refused)?;
        let body = request
            .get("body")
            .filter(|body| body.is_string())
            .cloned()
            .ok_or_else(EntryError::refused)?;
        let original_headers = request
            .get("headers")
            .and_then(Value::as_object)
            .ok_or_else(EntryError::refused)?;
        let headers = http_headers(original_headers)?;
        let caller_principal = self
            .identity
            .caller_principal(&headers, gateway_arn)
            .await?;
        let grants = self.grants.active_grants(&self.runtime_arn).await?;
        let run_token = self
            .admitter
            .admit_run(run_id, &grants, &self.runtime_arn, &caller_principal)
            .await?;
        let mut transformed_headers = original_headers.clone();
        transformed_headers.retain(|name, _| {
            !name.eq_ignore_ascii_case("authorization")
                && !name.eq_ignore_ascii_case(RUNTIME_SESSION_HEADER)
                && !name.eq_ignore_ascii_case(IDENTITY_REQUEST_HEADER)
                && !name.eq_ignore_ascii_case(ENTRY_BINDING_HEADER)
        });
        transformed_headers.insert(
            "Authorization".to_owned(),
            Value::String(format!("Bearer {run_token}")),
        );
        transformed_headers.insert(
            "X-Amzn-Bedrock-AgentCore-Runtime-Session-Id".to_owned(),
            Value::String(run_id.to_owned()),
        );
        Ok(json!({
            "interceptorOutputVersion": "1.0",
            "http": {
                "transformedGatewayRequest": {
                    "headers": transformed_headers,
                    "body": body
                }
            }
        }))
    }
}

#[derive(Clone, Debug)]
pub struct EntryError;

impl EntryError {
    #[must_use]
    pub fn refused() -> Self {
        Self
    }
}

impl fmt::Display for EntryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("The run was not admitted.")
    }
}

impl Error for EntryError {}

fn http_headers(headers: &Map<String, Value>) -> Result<HeaderMap, EntryError> {
    let mut parsed = HeaderMap::new();
    for (name, value) in headers {
        let name = HeaderName::from_bytes(name.as_bytes()).map_err(|_| EntryError::refused())?;
        let value = value
            .as_str()
            .and_then(|value| HeaderValue::from_str(value).ok())
            .ok_or_else(EntryError::refused)?;
        parsed.append(name, value);
    }
    Ok(parsed)
}

fn refusal() -> Value {
    let body = STANDARD.encode(
        serde_json::to_vec(&json!({
            "code": "not_admitted",
            "reason": "This run was not admitted."
        }))
        .expect("static refusal body is valid JSON"),
    );
    json!({
        "interceptorOutputVersion": "1.0",
        "http": {
            "transformedGatewayResponse": {
                "statusCode": 403,
                "contentType": "application/json",
                "body": body
            }
        }
    })
}
