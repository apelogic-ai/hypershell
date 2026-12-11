use crate::run_status::{RefusedRunWriter, RunRecord, RunState};
use crate::{
    admission::{HeldAuthorityWriter, RunAdmitter, RunTokenSigner},
    entry_identity::{IamIdentityVerifier, IdentityClock, StsIdentityClient},
    grant_source::{FlowGrantStore, FreshGrantSource},
    interceptor::{AuthorityStore, HeldRunAuthority},
};
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use http::{HeaderMap, HeaderName, HeaderValue};
use hypershell_governor_core::authority::{BackendClock, normalize_iam_principal};
use serde_json::{Map, Value, json};
use std::time::{SystemTime, UNIX_EPOCH};
use std::{collections::HashMap, error::Error, fmt, future::Future};

const RUN_TOKEN_HEADER: &str = "X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token";
const AGENT_ID_HEADER: &str = "x-hypershell-agent-id";
const HARNESS_ID_HEADER: &str = "x-hypershell-harness-id";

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

    fn admit_launcher_run(
        &self,
        _run_id: &str,
        _flow_grants: &[Value],
        _runtime_arn: &str,
        _caller_principal: &str,
        _agent_id: &str,
        _harness_id: &str,
    ) -> impl Future<Output = Result<String, EntryError>> + Send {
        std::future::ready(Err(EntryError::refused()))
    }

    fn continue_run(
        &self,
        run_id: &str,
        held: &HeldRunAuthority,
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
                .map_err(|error| {
                    if error.is_authority_refusal() {
                        EntryError::no_grant_match()
                    } else {
                        EntryError::refused()
                    }
                })
        }
    }

    #[allow(clippy::manual_async_fn)]
    fn admit_launcher_run(
        &self,
        run_id: &str,
        flow_grants: &[Value],
        runtime_arn: &str,
        caller_principal: &str,
        agent_id: &str,
        harness_id: &str,
    ) -> impl Future<Output = Result<String, EntryError>> + Send {
        async move {
            self.admit_launcher(
                run_id,
                flow_grants,
                runtime_arn,
                caller_principal,
                agent_id,
                harness_id,
            )
            .await
            .map(|admitted| admitted.token().to_owned())
            .map_err(|error| {
                if error.is_empty_tool_intersection() {
                    EntryError::empty_tool_intersection()
                } else if error.is_authority_refusal() {
                    EntryError::no_grant_match()
                } else {
                    EntryError::refused()
                }
            })
        }
    }

    #[allow(clippy::manual_async_fn)]
    fn continue_run(
        &self,
        run_id: &str,
        held: &HeldRunAuthority,
        caller_principal: &str,
    ) -> impl Future<Output = Result<String, EntryError>> + Send {
        async move {
            self.continue_run(run_id, held, caller_principal)
                .await
                .map(|admitted| admitted.token().to_owned())
                .map_err(|error| {
                    if error.is_authority_refusal() {
                        EntryError::no_grant_match()
                    } else {
                        EntryError::refused()
                    }
                })
        }
    }
}

pub trait HeldRunSource: Send + Sync {
    fn held_run(
        &self,
        run_id: &str,
    ) -> impl Future<Output = Result<Option<HeldRunAuthority>, EntryError>> + Send;

    fn record_refused(
        &self,
        _run_id: &str,
        _record: RunRecord,
    ) -> impl Future<Output = Result<(), EntryError>> + Send {
        std::future::ready(Ok(()))
    }
}

impl<S> HeldRunSource for S
where
    S: AuthorityStore + RefusedRunWriter,
{
    #[allow(clippy::manual_async_fn)]
    fn held_run(
        &self,
        run_id: &str,
    ) -> impl Future<Output = Result<Option<HeldRunAuthority>, EntryError>> + Send {
        async move {
            self.held_authority(run_id)
                .await
                .map_err(|_| EntryError::refused())
        }
    }

    async fn record_refused(&self, run_id: &str, record: RunRecord) -> Result<(), EntryError> {
        RefusedRunWriter::record_refused(self, run_id, record)
            .await
            .map_err(|_| EntryError::refused())
    }
}

pub trait RunIdGenerator: Send + Sync {
    fn new_run_id(&self) -> Result<String, EntryError>;
}

#[derive(Clone, Copy, Debug, Default)]
pub struct SecureRunIdGenerator;

impl RunIdGenerator for SecureRunIdGenerator {
    fn new_run_id(&self) -> Result<String, EntryError> {
        let mut bytes = [0_u8; 32];
        SystemRandom::new()
            .fill(&mut bytes)
            .map_err(|_| EntryError::refused())?;
        Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes))
    }
}

pub struct EntryAdmission<I, G, H, R, A> {
    governed_runtimes: HashMap<String, String>,
    identity: I,
    grants: G,
    held: H,
    run_ids: R,
    admitter: A,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum EntryAdmissionOutcome {
    Admitted,
    Refused,
    NoGrantMatch,
    PassedThrough,
}

impl EntryAdmissionOutcome {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Admitted => "admitted",
            Self::Refused => "refused",
            Self::NoGrantMatch => "no grant match",
            Self::PassedThrough => "passed through",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EntryAdmissionResult {
    output: Value,
    outcome: EntryAdmissionOutcome,
    token_header_attached: bool,
}

impl EntryAdmissionResult {
    #[must_use]
    pub fn passed_through(output: Value) -> Self {
        Self {
            output,
            outcome: EntryAdmissionOutcome::PassedThrough,
            token_header_attached: false,
        }
    }

    #[must_use]
    pub const fn outcome(&self) -> EntryAdmissionOutcome {
        self.outcome
    }

    #[must_use]
    pub const fn token_header_attached(&self) -> bool {
        self.token_header_attached
    }

    #[must_use]
    pub fn safe_diagnostic(&self) -> String {
        format!(
            "Admission outcome: {}; token header attached: {}.",
            self.outcome.as_str(),
            self.token_header_attached
        )
    }

    #[must_use]
    pub fn into_output(self) -> Value {
        self.output
    }
}

impl<I, G, H, R, A> EntryAdmission<I, G, H, R, A>
where
    I: CallerIdentity,
    G: ActiveGrantSource,
    H: HeldRunSource,
    R: RunIdGenerator,
    A: RuntimeRunAdmission,
{
    #[must_use]
    pub fn new(
        governed_runtimes: HashMap<String, String>,
        identity: I,
        grants: G,
        held: H,
        run_ids: R,
        admitter: A,
    ) -> Self {
        Self {
            governed_runtimes,
            identity,
            grants,
            held,
            run_ids,
            admitter,
        }
    }

    pub async fn handle(&self, event: Value, gateway_arn: &str) -> Value {
        self.handle_with_outcome(event, gateway_arn)
            .await
            .into_output()
    }

    pub async fn handle_with_outcome(
        &self,
        event: Value,
        gateway_arn: &str,
    ) -> EntryAdmissionResult {
        match self.admit(event, gateway_arn).await {
            Ok(output) => EntryAdmissionResult {
                output,
                outcome: EntryAdmissionOutcome::Admitted,
                token_header_attached: true,
            },
            Err(error) => EntryAdmissionResult {
                output: refusal(error.refusal_reason()),
                outcome: if error.is_no_grant_match() {
                    EntryAdmissionOutcome::NoGrantMatch
                } else {
                    EntryAdmissionOutcome::Refused
                },
                token_header_attached: false,
            },
        }
    }

    async fn admit(&self, event: Value, gateway_arn: &str) -> Result<Value, EntryError> {
        if self.governed_runtimes.is_empty() || gateway_arn.is_empty() {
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
        let runtime_arn = request
            .get("path")
            .and_then(Value::as_str)
            .and_then(runtime_target_name)
            .and_then(|target| self.governed_runtimes.get(target))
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
        let caller_principal =
            normalize_iam_principal(&caller_principal).ok_or_else(EntryError::refused)?;
        let launcher_subject = launcher_subject(&headers)?;
        let (_, run_token) = self
            .admit_new_run(runtime_arn, &caller_principal, launcher_subject.as_ref())
            .await?;
        let transformed_headers =
            Map::from_iter([(RUN_TOKEN_HEADER.to_owned(), Value::String(run_token))]);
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

    async fn admit_new_run(
        &self,
        runtime_arn: &str,
        caller_principal: &str,
        launcher_subject: Option<&(String, String)>,
    ) -> Result<(String, String), EntryError> {
        let run_id = self.run_ids.new_run_id()?;
        if run_id.len() < 33 || HeaderValue::from_str(&run_id).is_err() {
            return Err(EntryError::refused());
        }
        let attempt = match self.grants.active_grants(runtime_arn).await {
            Ok(grants) => match launcher_subject {
                Some((agent_id, harness_id)) => {
                    self.admitter
                        .admit_launcher_run(
                            &run_id,
                            &grants,
                            runtime_arn,
                            caller_principal,
                            agent_id,
                            harness_id,
                        )
                        .await
                }
                None => {
                    self.admitter
                        .admit_run(&run_id, &grants, runtime_arn, caller_principal)
                        .await
                }
            },
            Err(error) => Err(error),
        };
        match attempt {
            Ok(token) => Ok((run_id, token)),
            Err(error) => {
                let now = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_err(|_| EntryError::refused())?
                    .as_secs();
                let now = i64::try_from(now).map_err(|_| EntryError::refused())?;
                self.held
                    .record_refused(
                        &run_id,
                        RunRecord {
                            agent_ref: runtime_arn.to_owned(),
                            caller_principal: caller_principal.to_owned(),
                            state: RunState::Refused,
                            created_at: now,
                            updated_at: now,
                            expires_at: None,
                            caller: std::collections::BTreeMap::from([(
                                "principal".to_owned(),
                                caller_principal.to_owned(),
                            )]),
                            request_digest: None,
                            differences: Vec::new(),
                            approval: None,
                        },
                    )
                    .await?;
                Err(error)
            }
        }
    }
}

fn launcher_subject(headers: &HeaderMap) -> Result<Option<(String, String)>, EntryError> {
    let value = |name| match headers.get(name) {
        None => Ok(None),
        Some(value) => value
            .to_str()
            .ok()
            .filter(|value| !value.is_empty())
            .map(Some)
            .ok_or_else(EntryError::refused),
    };
    let agent_id = value(AGENT_ID_HEADER)?;
    let harness_id = value(HARNESS_ID_HEADER)?;
    match (agent_id, harness_id) {
        (None, None) => Ok(None),
        (Some(agent_id), Some(harness_id)) => {
            Ok(Some((agent_id.to_owned(), harness_id.to_owned())))
        }
        _ => Err(EntryError::refused()),
    }
}

fn runtime_target_name(path: &str) -> Option<&str> {
    let mut segments = path.strip_prefix('/')?.split('/');
    let target = segments.next().filter(|target| !target.is_empty())?;
    (segments.next() == Some("invocations") && segments.next().is_none()).then_some(target)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum EntryErrorKind {
    Refused,
    NoGrantMatch,
    EmptyToolIntersection,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EntryError {
    kind: EntryErrorKind,
}

impl EntryError {
    #[must_use]
    pub fn refused() -> Self {
        Self {
            kind: EntryErrorKind::Refused,
        }
    }

    #[must_use]
    pub fn no_grant_match() -> Self {
        Self {
            kind: EntryErrorKind::NoGrantMatch,
        }
    }

    #[must_use]
    pub fn empty_tool_intersection() -> Self {
        Self {
            kind: EntryErrorKind::EmptyToolIntersection,
        }
    }

    const fn is_no_grant_match(&self) -> bool {
        matches!(self.kind, EntryErrorKind::NoGrantMatch)
    }

    const fn refusal_reason(&self) -> &'static str {
        match self.kind {
            EntryErrorKind::EmptyToolIntersection => {
                "The launcher and agent have no tools in common."
            }
            EntryErrorKind::Refused | EntryErrorKind::NoGrantMatch => "This run was not admitted.",
        }
    }
}

impl fmt::Display for EntryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self.kind {
            EntryErrorKind::EmptyToolIntersection => {
                "The launcher and agent have no tools in common."
            }
            EntryErrorKind::Refused | EntryErrorKind::NoGrantMatch => "The run was not admitted.",
        })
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

fn refusal(reason: &str) -> Value {
    let body = STANDARD.encode(
        serde_json::to_vec(&json!({
            "code": "not_admitted",
            "reason": reason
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
