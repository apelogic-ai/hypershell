use crate::{
    admission::{AdmissionError, HeldAuthorityWriter, RunTokenSigner, RuntimeSessionStopper},
    approval::{ApprovalApplication, ApprovalError, ApprovalStore, StoredApproval},
    governor::{GovernorEffects, GovernorError, RuntimeInvocation},
    grant_source::{FlowGrantStore, GrantReadError, GrantSnapshot},
    grant_sync::GrantSnapshotWriter,
    held_run::{HeldRunError, HeldRunStore},
    interceptor::{
        AuthorityStore, CallRecorder, HeldRunAuthority, StoreError, ToolVerdict, ToolVerdictEffect,
    },
    run_admission_report::{AdmittedRun, AdmittedRunStore, RunReportError},
    run_status::{
        RefusedRunWriter, RunRecord, RunState, RunStatusError, RunStatusReader, RunStatusWriter,
    },
    startup::{
        CredentialSource, LeaseClient, LeaseRenewalError, RegistrationSecret,
        RegistrationSecretWriter,
    },
    tool_verdict_report::{PendingVerdicts, ToolVerdictStore, VerdictReportError},
};
use aws_sdk_bedrockagentcore::Client as RuntimeClient;
use aws_sdk_bedrockagentcore::operation::invoke_agent_runtime::InvokeAgentRuntimeError;
use aws_sdk_bedrockagentcorecontrol::Client as ControlClient;
use aws_sdk_bedrockagentcorecontrol::types::{
    GatewayInterceptionPoint, GatewayInterceptorConfiguration, GatewayProtocolType,
    InterceptorConfiguration, ResponseInterceptionMode, ResponseStreamingConfiguration,
};
use aws_sdk_dynamodb::{
    Client as DynamoClient,
    operation::transact_write_items::TransactWriteItemsError,
    types::{AttributeValue, Put, TransactWriteItem},
};
use aws_sdk_kms::{
    Client as KmsClient,
    types::{MessageType, SigningAlgorithmSpec},
};
use aws_sdk_secretsmanager::Client as SecretsClient;
use aws_smithy_runtime_api::{
    box_error::BoxError,
    client::{
        interceptors::{Intercept, context::AfterDeserializationInterceptorContextRef},
        orchestrator::HttpResponse,
        result::SdkError,
        runtime_components::RuntimeComponents,
    },
};
use aws_smithy_types::Blob;
use aws_smithy_types::config_bag::ConfigBag;
use aws_smithy_types::error::{display::DisplayErrorContext, metadata::ProvideErrorMetadata};
use http::{HeaderName, HeaderValue};
use hypershell_governor_core::{authority::canonicalize_json, generated::HeldRunReport};
use reqwest::Client as HttpClient;
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashMap},
    future::Future,
    sync::{
        Arc,
        atomic::{AtomicU8, Ordering},
    },
};

pub const RUN_TOKEN_HEADER: &str = "x-amzn-bedrock-agentcore-runtime-custom-run-token";

pub fn streaming_interceptor_configurations(
    current: &[GatewayInterceptorConfiguration],
    response_interceptor_arn: &str,
) -> Result<Vec<GatewayInterceptorConfiguration>, GatewayUpdateError> {
    let mut matched = 0;
    let mut updated = Vec::with_capacity(current.len());
    for configuration in current {
        let is_expected = matches!(
            configuration.interceptor(),
            Some(InterceptorConfiguration::Lambda(lambda))
                if lambda.arn() == response_interceptor_arn
        );
        if !is_expected {
            updated.push(configuration.clone());
            continue;
        }
        matched += 1;
        updated.push(
            GatewayInterceptorConfiguration::builder()
                .set_interceptor(configuration.interceptor().cloned())
                .set_interception_points(Some(vec![
                    GatewayInterceptionPoint::Request,
                    GatewayInterceptionPoint::Response,
                ]))
                .set_input_configuration(configuration.input_configuration().cloned())
                .response_interception_mode(ResponseInterceptionMode::Stream)
                .response_streaming_configuration(
                    ResponseStreamingConfiguration::builder()
                        .max_events_per_invocation(10)
                        .build(),
                )
                .build()
                .map_err(|_| {
                    GatewayUpdateError::configuration(
                        "the streaming interceptor configuration could not be built".to_owned(),
                    )
                })?,
        );
    }
    if matched != 1 {
        return Err(GatewayUpdateError::configuration(format!(
            "expected exactly one interceptor with the configured ARN, found {matched}"
        )));
    }
    Ok(updated)
}

#[derive(Clone, Debug)]
pub struct GatewayUpdateError {
    aws_code: Option<String>,
    stage: &'static str,
    cause: String,
}

impl GatewayUpdateError {
    fn configuration(cause: String) -> Self {
        Self {
            aws_code: None,
            stage: "interceptor configuration",
            cause,
        }
    }

    // Service errors keep only their code because their messages may echo request content.
    // Other SDK failures carry no service data, so their kind and source chain are kept for diagnosis.
    fn from_sdk<E>(stage: &'static str, error: &SdkError<E, HttpResponse>) -> Self
    where
        E: ProvideErrorMetadata + std::error::Error + 'static,
    {
        let kind = match error {
            SdkError::ConstructionFailure(_) => "construction",
            SdkError::TimeoutError(_) => "timeout",
            SdkError::DispatchFailure(_) => "dispatch",
            SdkError::ResponseError(_) => "response",
            SdkError::ServiceError(_) => "service",
            _ => "unknown",
        };
        let cause = if error.as_service_error().is_some() {
            let status = error.raw_response().map_or_else(
                || "unknown".to_owned(),
                |response| response.status().as_u16().to_string(),
            );
            format!("service failure without an AWS error code (HTTP {status})")
        } else {
            format!("{kind} failure: {}", DisplayErrorContext(error))
        };
        Self {
            aws_code: error
                .as_service_error()
                .and_then(ProvideErrorMetadata::code)
                .map(str::to_owned),
            stage,
            cause,
        }
    }
}

impl std::fmt::Display for GatewayUpdateError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.aws_code {
            Some(code) => write!(
                formatter,
                "The entry Gateway response interceptor could not be configured (AWS error code: {code})."
            ),
            None => write!(
                formatter,
                "The entry Gateway response interceptor could not be configured ({}: {}).",
                self.stage, self.cause
            ),
        }
    }
}

impl std::error::Error for GatewayUpdateError {}

#[derive(Clone, Debug, Default)]
struct ProtocolTypePresence(Arc<AtomicU8>);

impl ProtocolTypePresence {
    const ABSENT: u8 = 1;
    const PRESENT: u8 = 2;

    fn preserved(
        &self,
        protocol_type: &GatewayProtocolType,
    ) -> Result<Option<GatewayProtocolType>, GatewayUpdateError> {
        match self.0.load(Ordering::Acquire) {
            Self::ABSENT => Ok(None),
            Self::PRESENT => Ok(Some(protocol_type.clone())),
            _ => Err(GatewayUpdateError::configuration(
                "the Gateway protocol type could not be read".to_owned(),
            )),
        }
    }
}

impl Intercept for ProtocolTypePresence {
    fn name(&self) -> &'static str {
        "ProtocolTypePresence"
    }

    // The body is buffered only after deserialization; before it, a live connector still streams it.
    fn read_after_deserialization(
        &self,
        context: &AfterDeserializationInterceptorContextRef<'_>,
        _runtime_components: &RuntimeComponents,
        _cfg: &mut ConfigBag,
    ) -> Result<(), BoxError> {
        if context.output_or_error().is_err() {
            return Ok(());
        }
        let body = context
            .response()
            .body()
            .bytes()
            .ok_or_else(|| std::io::Error::other("Gateway response body was not buffered"))?;
        let response: Value = serde_json::from_slice(body)?;
        let state = if response.get("protocolType").is_some() {
            Self::PRESENT
        } else {
            Self::ABSENT
        };
        self.0.store(state, Ordering::Release);
        Ok(())
    }
}

#[derive(Clone)]
pub struct EntryGatewayUpdater {
    client: ControlClient,
}

impl EntryGatewayUpdater {
    #[must_use]
    pub const fn required_iam_actions() -> &'static [&'static str] {
        &[
            "bedrock-agentcore:CreateGateway",
            "bedrock-agentcore:GetGateway",
            "bedrock-agentcore:UpdateGateway",
            "iam:PassRole",
        ]
    }

    #[must_use]
    pub fn new(client: ControlClient) -> Self {
        Self { client }
    }

    pub async fn enable_streaming_responses(
        &self,
        gateway_id: &str,
        interceptor_arn: &str,
    ) -> Result<(), GatewayUpdateError> {
        let protocol_type_presence = ProtocolTypePresence::default();
        let gateway = self
            .client
            .get_gateway()
            .gateway_identifier(gateway_id)
            .customize()
            .interceptor(protocol_type_presence.clone())
            .send()
            .await
            .map_err(|error| GatewayUpdateError::from_sdk("GetGateway", &error))?;
        let protocol_type = protocol_type_presence.preserved(gateway.protocol_type())?;
        let interceptors = streaming_interceptor_configurations(
            gateway.interceptor_configurations(),
            interceptor_arn,
        )?;
        if gateway.interceptor_configurations() == interceptors {
            return Ok(());
        }
        self.client
            .update_gateway()
            .gateway_identifier(gateway.gateway_id())
            .name(gateway.name())
            .set_description(gateway.description().map(str::to_owned))
            .set_role_arn(gateway.role_arn().map(str::to_owned))
            .set_protocol_type(protocol_type)
            .set_protocol_configuration(gateway.protocol_configuration().cloned())
            .authorizer_type(gateway.authorizer_type().clone())
            .set_authorizer_configuration(gateway.authorizer_configuration().cloned())
            .set_kms_key_arn(gateway.kms_key_arn().map(str::to_owned))
            .set_custom_transform_configuration(gateway.custom_transform_configuration().cloned())
            .set_interceptor_configurations(Some(interceptors))
            .set_policy_engine_configuration(gateway.policy_engine_configuration().cloned())
            .set_exception_level(gateway.exception_level().cloned())
            .set_waf_configuration(gateway.waf_configuration().cloned())
            .set_domain_override(gateway.domain_override().cloned())
            .set_workload_identity_template_arn(
                gateway.workload_identity_template_arn().map(str::to_owned),
            )
            .send()
            .await
            .map_err(|error| GatewayUpdateError::from_sdk("UpdateGateway", &error))?;
        Ok(())
    }
}

#[derive(Clone)]
pub struct SecretsManagerCredentialSource(pub SecretsClient);

impl CredentialSource for SecretsManagerCredentialSource {
    type Error = StoreError;

    fn read_secret(
        &self,
        secret_arn: &str,
    ) -> impl Future<Output = Result<String, Self::Error>> + Send {
        let client = self.0.clone();
        let secret_arn = secret_arn.to_owned();
        async move {
            client
                .get_secret_value()
                .secret_id(secret_arn)
                .send()
                .await
                .map_err(|_| StoreError)?
                .secret_string
                .filter(|value| !value.is_empty())
                .ok_or(StoreError)
        }
    }
}

impl RegistrationSecretWriter for SecretsManagerCredentialSource {
    type Error = StoreError;

    fn write_secret(
        &self,
        secret_arn: &str,
        value: &str,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send {
        let client = self.0.clone();
        let secret_arn = secret_arn.to_owned();
        let value = value.to_owned();
        async move {
            client
                .put_secret_value()
                .secret_id(secret_arn)
                .secret_string(value)
                .send()
                .await
                .map_err(|_| StoreError)?;
            Ok(())
        }
    }
}

/// What the Governor says about itself with each heartbeat. A value it wasn't given is left out, never made up.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeartbeatReport {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub governor_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    /// The authenticated principal that starts entry-gateway runs for this backend.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub invoker_principal: Option<String>,
    /// The public keys the install can decrypt connection values with. Absent when the install has none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub encryption_keys: Option<Vec<PublishedEncryptionKey>>,
    /// The systems this Governor can provision connections to now. Sent with the keys; empty until a template
    /// ships.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connection_kinds: Option<Vec<Value>>,
    /// How the connection provisioner can reach the network, as the install reports it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connection_provisioner_network: Option<String>,
}

/// One public key as the install's configuration states it. The algorithm and the key are data: nothing here
/// depends on which algorithm it is.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PublishedEncryptionKey {
    pub key_id: String,
    pub algorithm: String,
    /// The encryption suites the install accepts with this key, as named in its configuration.
    pub suites: Vec<String>,
    pub public_key_jwk: serde_json::Map<String, Value>,
}

// JWK members that hold private or secret key material, for every key type.
const PRIVATE_JWK_MEMBERS: [&str; 8] = ["d", "p", "q", "dp", "dq", "qi", "oth", "k"];

impl PublishedEncryptionKey {
    fn is_publishable(&self) -> bool {
        let opaque_name = !self.key_id.is_empty()
            && self.key_id.len() <= 128
            && self
                .key_id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');
        opaque_name
            && !self.algorithm.is_empty()
            && !self.suites.is_empty()
            && self.suites.iter().all(|suite| !suite.is_empty())
            && !self.public_key_jwk.is_empty()
            && !PRIVATE_JWK_MEMBERS
                .iter()
                .any(|member| self.public_key_jwk.contains_key(*member))
    }
}

impl HeartbeatReport {
    #[must_use]
    pub fn with_invoker_principal(mut self, principal: Option<&str>) -> Self {
        self.invoker_principal = principal
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned);
        self
    }

    /// Adds the connection keys the install was configured with, as a JSON list. Nothing is published unless
    /// every entry is a public key under an opaque name: a list with any other entry is left out whole, and
    /// the heartbeat goes on without it. No value from the list is ever logged.
    #[must_use]
    pub fn with_connection_keys(mut self, configured: Option<&str>) -> Self {
        let Some(configured) = configured.filter(|value| !value.is_empty()) else {
            return self;
        };
        match serde_json::from_str::<Vec<PublishedEncryptionKey>>(configured) {
            Ok(keys) if keys.iter().all(PublishedEncryptionKey::is_publishable) => {
                self.encryption_keys = Some(keys);
                self.connection_kinds = Some(Vec::new());
            }
            _ => eprintln!("The configured connection keys are not valid; none are published."),
        }
        self
    }

    /// Declares the systems the install can provision connections to now. Sent only with keys: without a key
    /// no value can be submitted, so nothing is declared.
    #[must_use]
    pub fn with_connection_kinds(mut self, kinds: Vec<Value>) -> Self {
        if self.encryption_keys.is_some() {
            self.connection_kinds = Some(kinds);
        }
        self
    }

    /// Adds the install's current connection-provisioner network mode when one was configured.
    #[must_use]
    pub fn with_connection_provisioner_network(mut self, configured: Option<&str>) -> Self {
        self.connection_provisioner_network = configured
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned);
        self
    }

    /// Keeps only the values that are set and non-empty.
    #[must_use]
    pub fn from_values(governor_version: Option<String>, profile: Option<String>) -> Self {
        Self {
            governor_version: governor_version.filter(|value| !value.is_empty()),
            profile: profile.filter(|value| !value.is_empty()),
            ..Self::default()
        }
    }
}

#[derive(Clone)]
pub struct HttpLeaseClient {
    base_url: String,
    client: HttpClient,
    report: HeartbeatReport,
}

impl HttpLeaseClient {
    #[must_use]
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into(),
            client: HttpClient::new(),
            report: HeartbeatReport::default(),
        }
    }

    #[must_use]
    pub fn with_report(mut self, report: HeartbeatReport) -> Self {
        self.report = report;
        self
    }
}

impl LeaseClient for HttpLeaseClient {
    fn renew(
        &self,
        registration: &RegistrationSecret,
    ) -> impl Future<Output = Result<(), LeaseRenewalError>> + Send {
        let url = format!(
            "{}/api/v1/governor/heartbeat",
            self.base_url.trim_end_matches('/')
        );
        let client = self.client.clone();
        let registration = registration.clone();
        let report = self.report.clone();
        async move {
            let response = client
                .put(url)
                .json(&report)
                .bearer_auth(registration.backend_credential)
                .header(
                    "X-Request-Id",
                    format!("{}-heartbeat", registration.backend_id),
                )
                .header("X-Governor-Session", registration.session_id)
                .header("X-Governor-Lease-Generation", registration.lease_generation)
                .send()
                .await
                .map_err(|_| LeaseRenewalError::Unavailable {
                    status: None,
                    code: None,
                })?;
            if response.status().is_success() {
                return Ok(());
            }
            let status = response.status().as_u16();
            let code = response
                .json::<Value>()
                .await
                .ok()
                .and_then(|body| body.get("code").and_then(Value::as_str).map(str::to_owned));
            Err(match code {
                Some(code) if code == "SESSION_FENCED" => {
                    LeaseRenewalError::SessionFenced { status, code }
                }
                code => LeaseRenewalError::Unavailable {
                    status: Some(status),
                    code,
                },
            })
        }
    }
}

#[derive(Clone)]
pub struct DynamoAuthorityStore {
    client: DynamoClient,
    table_name: String,
}

impl DynamoAuthorityStore {
    #[must_use]
    pub const fn required_renewal_iam_actions() -> &'static [&'static str] {
        &["dynamodb:GetItem", "dynamodb:Scan", "dynamodb:UpdateItem"]
    }

    #[must_use]
    pub fn new(client: DynamoClient, table_name: impl Into<String>) -> Self {
        Self {
            client,
            table_name: table_name.into(),
        }
    }
}

fn run_record_from_item(
    item: &HashMap<String, AttributeValue>,
) -> Result<RunRecord, RunStatusError> {
    let string = |name: &str| {
        item.get(name)
            .and_then(|value| value.as_s().ok())
            .filter(|value| !value.is_empty())
            .map(String::as_str)
    };
    let number = |name: &str| {
        item.get(name)
            .and_then(|value| value.as_n().ok())
            .and_then(|value| value.parse::<i64>().ok())
    };
    let caller_principal = string("caller_principal")
        .ok_or_else(RunStatusError::unavailable)?
        .to_owned();
    let caller = match string("caller") {
        Some(value) => serde_json::from_str(value).map_err(|_| RunStatusError::unavailable())?,
        None => BTreeMap::from([("principal".to_owned(), caller_principal.clone())]),
    };
    let differences = match string("differences") {
        Some(value) => serde_json::from_str(value).map_err(|_| RunStatusError::unavailable())?,
        None => Vec::new(),
    };
    let approval = match (
        string("approval_id"),
        string("approval_digest"),
        string("approval_record"),
    ) {
        (Some(id), Some(digest), Some(document)) => Some(StoredApproval {
            id: id.to_owned(),
            digest: digest.to_owned(),
            document: serde_json::from_str(document).map_err(|_| RunStatusError::unavailable())?,
        }),
        (None, None, None) => None,
        _ => return Err(RunStatusError::unavailable()),
    };
    Ok(RunRecord {
        agent_ref: string("runtime_arn")
            .ok_or_else(RunStatusError::unavailable)?
            .to_owned(),
        caller_principal,
        state: match item.get("state") {
            None => RunState::Admitted,
            Some(value) => value
                .as_s()
                .ok()
                .and_then(|value| RunState::from_stored(value))
                .ok_or_else(RunStatusError::unavailable)?,
        },
        created_at: number("created_at").ok_or_else(RunStatusError::unavailable)?,
        updated_at: number("updated_at").ok_or_else(RunStatusError::unavailable)?,
        expires_at: number("expires_at"),
        caller,
        request_digest: string("request_digest").map(str::to_owned),
        differences,
        approval,
    })
}

impl AuthorityStore for DynamoAuthorityStore {
    fn held_authority(
        &self,
        run_id: &str,
    ) -> impl Future<Output = Result<Option<HeldRunAuthority>, StoreError>> + Send {
        let client = self.client.clone();
        let table_name = self.table_name.clone();
        let run_id = run_id.to_owned();
        async move {
            let output = client
                .get_item()
                .table_name(table_name)
                .key("run_id", AttributeValue::S(run_id))
                .consistent_read(true)
                .send()
                .await
                .map_err(|_| StoreError)?;
            let Some(item) = output.item else {
                return Ok(None);
            };
            let state = match item.get("state") {
                None => RunState::Admitted,
                Some(value) => value
                    .as_s()
                    .ok()
                    .and_then(|value| RunState::from_stored(value))
                    .ok_or(StoreError)?,
            };
            if !state.authorizes_tools() {
                return Ok(None);
            }
            let grant_digest = item
                .get("grant_digest")
                .and_then(|value| value.as_s().ok())
                .filter(|value| !value.is_empty())
                .ok_or(StoreError)?;
            let runtime_arn = item
                .get("runtime_arn")
                .and_then(|value| value.as_s().ok())
                .filter(|value| !value.is_empty())
                .ok_or(StoreError)?;
            let caller_principal = item
                .get("caller_principal")
                .and_then(|value| value.as_s().ok())
                .filter(|value| !value.is_empty())
                .ok_or(StoreError)?;
            let agent_id = item
                .get("agent_id")
                .and_then(|value| value.as_s().ok())
                .filter(|value| !value.is_empty());
            let harness_id = item
                .get("harness_id")
                .and_then(|value| value.as_s().ok())
                .filter(|value| !value.is_empty());
            let (agent_id, harness_id) = match (agent_id, harness_id) {
                (None, None) => (None, None),
                (Some(agent_id), Some(harness_id)) => {
                    (Some(agent_id.to_owned()), Some(harness_id.to_owned()))
                }
                _ => return Err(StoreError),
            };
            let created_at = item
                .get("created_at")
                .and_then(|value| value.as_n().ok())
                .and_then(|value| value.parse::<i64>().ok())
                .unwrap_or_default();
            let updated_at = item
                .get("updated_at")
                .and_then(|value| value.as_n().ok())
                .and_then(|value| value.parse::<i64>().ok())
                .unwrap_or(created_at);
            let expires_at = item
                .get("expires_at")
                .and_then(|value| value.as_n().ok())
                .and_then(|value| value.parse::<i64>().ok())
                .ok_or(StoreError)?;
            let allowed_tools = item
                .get("allowed_tools")
                .and_then(|value| value.as_s().ok())
                .ok_or(StoreError)?;
            let allowed_tools =
                serde_json::from_str::<Vec<String>>(allowed_tools).map_err(|_| StoreError)?;
            Ok(Some(HeldRunAuthority {
                grant_digest: grant_digest.to_owned(),
                runtime_arn: runtime_arn.to_owned(),
                caller_principal: caller_principal.to_owned(),
                agent_id,
                harness_id,
                state,
                created_at,
                updated_at,
                expires_at,
                allowed_tools,
            }))
        }
    }
}

impl RunStatusReader for DynamoAuthorityStore {
    fn run_record(
        &self,
        run_id: &str,
    ) -> impl Future<Output = Result<Option<RunRecord>, RunStatusError>> + Send {
        let client = self.client.clone();
        let table_name = self.table_name.clone();
        let run_id = run_id.to_owned();
        async move {
            let output = client
                .get_item()
                .table_name(table_name)
                .key("run_id", AttributeValue::S(run_id))
                .consistent_read(true)
                .send()
                .await
                .map_err(|_| RunStatusError::unavailable())?;
            let Some(item) = output.item else {
                return Ok(None);
            };
            run_record_from_item(&item).map(Some)
        }
    }
}

impl ApprovalStore for DynamoAuthorityStore {
    fn approval_run(
        &self,
        run_id: &str,
    ) -> impl Future<Output = Result<Option<RunRecord>, ApprovalError>> + Send {
        let client = self.client.clone();
        let table_name = self.table_name.clone();
        let run_id = run_id.to_owned();
        async move {
            let output = client
                .get_item()
                .table_name(table_name)
                .key("run_id", AttributeValue::S(run_id))
                .consistent_read(true)
                .send()
                .await
                .map_err(|_| ApprovalError::unavailable())?;
            output
                .item
                .as_ref()
                .map(run_record_from_item)
                .transpose()
                .map_err(|_| ApprovalError::unavailable())
        }
    }

    fn apply_or_replay(
        &self,
        run_id: &str,
        application: ApprovalApplication,
    ) -> impl Future<Output = Result<(), ApprovalError>> + Send {
        let client = self.client.clone();
        let table_name = self.table_name.clone();
        let run_id = run_id.to_owned();
        async move {
            let document = canonicalize_json(&application.approval.document)
                .map_err(|_| ApprovalError::invalid())?;
            let update = client
                .update_item()
                .table_name(&table_name)
                .key("run_id", AttributeValue::S(run_id.clone()))
                .update_expression(
                    "SET #state = :state, updated_at = :updated_at, expires_at = :expires_at, approval_id = :approval_id, approval_digest = :approval_digest, approval_record = :approval_record",
                )
                .condition_expression(
                    "#state = :held AND request_digest = :request_digest AND expires_at > :updated_at",
                )
                .expression_attribute_names("#state", "state")
                .expression_attribute_values(
                    ":state",
                    AttributeValue::S(application.state.as_str().to_owned()),
                )
                .expression_attribute_values(
                    ":held",
                    AttributeValue::S(RunState::Held.as_str().to_owned()),
                )
                .expression_attribute_values(
                    ":request_digest",
                    AttributeValue::S(application.request_digest.clone()),
                )
                .expression_attribute_values(
                    ":updated_at",
                    AttributeValue::N(application.updated_at.to_string()),
                )
                .expression_attribute_values(
                    ":expires_at",
                    AttributeValue::N(application.expires_at.to_string()),
                )
                .expression_attribute_values(
                    ":approval_id",
                    AttributeValue::S(application.approval.id.clone()),
                )
                .expression_attribute_values(
                    ":approval_digest",
                    AttributeValue::S(application.approval.digest.clone()),
                )
                .expression_attribute_values(":approval_record", AttributeValue::S(document));
            match update.send().await {
                Ok(_) => return Ok(()),
                Err(error)
                    if error
                        .as_service_error()
                        .is_some_and(|service| service.is_conditional_check_failed_exception()) => {
                }
                Err(_) => return Err(ApprovalError::unavailable()),
            }
            let output = client
                .get_item()
                .table_name(table_name)
                .key("run_id", AttributeValue::S(run_id))
                .consistent_read(true)
                .send()
                .await
                .map_err(|_| ApprovalError::unavailable())?;
            let stored = output
                .item
                .as_ref()
                .ok_or_else(ApprovalError::conflict)
                .and_then(|item| {
                    run_record_from_item(item).map_err(|_| ApprovalError::unavailable())
                })?;
            if stored.state == application.state
                && stored.request_digest.as_deref() == Some(&application.request_digest)
                && stored.expires_at == Some(application.expires_at)
                && stored.approval.as_ref() == Some(&application.approval)
            {
                Ok(())
            } else {
                Err(ApprovalError::conflict())
            }
        }
    }
}

impl HeldRunStore for DynamoAuthorityStore {
    fn create_or_replay(
        &self,
        run_id: &str,
        candidate: RunRecord,
    ) -> impl Future<Output = Result<RunRecord, HeldRunError>> + Send {
        let client = self.client.clone();
        let table_name = self.table_name.clone();
        let run_id = run_id.to_owned();
        async move {
            let caller =
                serde_json::to_string(&candidate.caller).map_err(|_| HeldRunError::invalid())?;
            let differences = serde_json::to_string(&candidate.differences)
                .map_err(|_| HeldRunError::invalid())?;
            let mut put = client
                .put_item()
                .table_name(&table_name)
                .item("run_id", AttributeValue::S(run_id.clone()))
                .item(
                    "runtime_arn",
                    AttributeValue::S(candidate.agent_ref.clone()),
                )
                .item(
                    "caller_principal",
                    AttributeValue::S(candidate.caller_principal.clone()),
                )
                .item("caller", AttributeValue::S(caller))
                .item(
                    "state",
                    AttributeValue::S(candidate.state.as_str().to_owned()),
                )
                .item(
                    "created_at",
                    AttributeValue::N(candidate.created_at.to_string()),
                )
                .item(
                    "updated_at",
                    AttributeValue::N(candidate.updated_at.to_string()),
                )
                .item("differences", AttributeValue::S(differences))
                .condition_expression("attribute_not_exists(run_id)");
            if let Some(expires_at) = candidate.expires_at {
                put = put.item("expires_at", AttributeValue::N(expires_at.to_string()));
            }
            if let Some(request_digest) = &candidate.request_digest {
                put = put.item("request_digest", AttributeValue::S(request_digest.clone()));
            }
            if put.send().await.is_ok() {
                return Ok(candidate);
            }
            let output = client
                .get_item()
                .table_name(table_name)
                .key("run_id", AttributeValue::S(run_id))
                .consistent_read(true)
                .send()
                .await
                .map_err(|_| HeldRunError::unavailable())?;
            let stored = output
                .item
                .as_ref()
                .ok_or_else(HeldRunError::unavailable)
                .and_then(|item| {
                    run_record_from_item(item).map_err(|_| HeldRunError::unavailable())
                })?;
            if stored.same_start_as(&candidate) {
                Ok(stored)
            } else {
                Err(HeldRunError::conflict())
            }
        }
    }

    fn pending_held_reports(
        &self,
        now: i64,
    ) -> impl Future<Output = Result<Vec<(String, HeldRunReport)>, HeldRunError>> + Send {
        let client = self.client.clone();
        let table_name = self.table_name.clone();
        async move {
            let mut reports = Vec::new();
            let mut cursor = None;
            loop {
                let output = client
                    .scan()
                    .table_name(&table_name)
                    .filter_expression("#state = :held AND expires_at > :now")
                    .expression_attribute_names("#state", "state")
                    .expression_attribute_values(
                        ":held",
                        AttributeValue::S(RunState::Held.as_str().to_owned()),
                    )
                    .expression_attribute_values(":now", AttributeValue::N(now.to_string()))
                    .set_exclusive_start_key(cursor)
                    .send()
                    .await
                    .map_err(|_| HeldRunError::unavailable())?;
                for item in output.items.unwrap_or_default() {
                    let run_id = item
                        .get("run_id")
                        .and_then(|value| value.as_s().ok())
                        .filter(|value| !value.is_empty())
                        .cloned()
                        .ok_or_else(HeldRunError::invalid)?;
                    let record =
                        run_record_from_item(&item).map_err(|_| HeldRunError::invalid())?;
                    reports.push((run_id, record.held_run_report()?));
                }
                cursor = output.last_evaluated_key;
                if cursor.as_ref().is_none_or(HashMap::is_empty) {
                    return Ok(reports);
                }
            }
        }
    }
}

// One run-report pass reads at most ADMISSION_SCAN_PAGES pages of ADMISSION_SCAN_PAGE items and returns at most the
// requested number of reportable runs. Where it stopped is kept in the authority table itself, right after the last
// run it returned, so the next pass, warm or cold, continues there; after the table's last page it starts over.
pub const ADMISSION_SCAN_PAGE: i32 = 100;
pub const ADMISSION_SCAN_PAGES: usize = 10;
// The one authority-table item that is not a run. It has no caller or runtime, so no run scan or read admits it.
pub const ADMISSION_REPORT_CURSOR_KEY: &str = "hypershell:run-report-cursor";

impl DynamoAuthorityStore {
    async fn report_cursor(&self) -> Result<Option<String>, RunReportError> {
        self.scan_cursor(ADMISSION_REPORT_CURSOR_KEY)
            .await
            .map_err(|()| RunReportError)
    }

    async fn save_report_cursor(&self, after: Option<String>) -> Result<(), RunReportError> {
        self.save_scan_cursor(ADMISSION_REPORT_CURSOR_KEY, after)
            .await
            .map_err(|()| RunReportError)
    }

    // Where a reporting scan stopped, kept on its own row so a cold renewal continues from there.
    async fn scan_cursor(&self, key: &str) -> Result<Option<String>, ()> {
        let output = self
            .client
            .get_item()
            .table_name(&self.table_name)
            .key("run_id", AttributeValue::S(key.to_owned()))
            .consistent_read(true)
            .send()
            .await
            .map_err(|_| ())?;
        Ok(output
            .item
            .and_then(|item| {
                item.get("after_run_id")
                    .and_then(|value| value.as_s().ok())
                    .cloned()
            })
            .filter(|value| !value.is_empty()))
    }

    async fn save_scan_cursor(&self, key: &str, after: Option<String>) -> Result<(), ()> {
        let update = self
            .client
            .update_item()
            .table_name(&self.table_name)
            .key("run_id", AttributeValue::S(key.to_owned()));
        let update = match after {
            Some(run_id) => update
                .update_expression("SET after_run_id = :after")
                .expression_attribute_values(":after", AttributeValue::S(run_id)),
            None => update.update_expression("REMOVE after_run_id"),
        };
        update.send().await.map(|_| ()).map_err(|_| ())
    }
}

// A run row the reporter can send: a caller other than the backend's own invoker, a grant digest, and times the report
// can express. Anything else is skipped here, so it never takes one of the pass's report slots.
fn reportable_run(
    item: &HashMap<String, AttributeValue>,
    own_invoker: Option<&str>,
) -> Option<AdmittedRun> {
    let string = |name: &str| {
        item.get(name)
            .and_then(|value| value.as_s().ok())
            .filter(|value| !value.is_empty())
            .cloned()
    };
    let number = |name: &str| {
        item.get(name)
            .and_then(|value| value.as_n().ok())
            .and_then(|value| value.parse::<i64>().ok())
    };
    let run_id = string("run_id")?;
    let caller_principal = string("caller_principal")?;
    let runtime_arn = string("runtime_arn")?;
    let created_at = number("created_at")?;
    let updated_at = number("updated_at").unwrap_or(created_at);
    let grant_digest = string("grant_digest").or_else(|| string("reported_grant_digest"))?;
    if own_invoker == Some(caller_principal.as_str())
        || jiff::Timestamp::from_second(created_at).is_err()
        || jiff::Timestamp::from_second(updated_at).is_err()
    {
        return None;
    }
    Some(AdmittedRun {
        run_id,
        grant_digest: Some(grant_digest),
        agent_ref: string("agent_id").unwrap_or(runtime_arn),
        harness_id: string("harness_id"),
        caller_principal,
        state: string("state").unwrap_or_else(|| RunState::Admitted.as_str().to_owned()),
        created_at,
        updated_at,
    })
}

impl AdmittedRunStore for DynamoAuthorityStore {
    fn pending_reports(
        &self,
        own_invoker: Option<&str>,
        max: usize,
    ) -> impl Future<Output = Result<Vec<AdmittedRun>, RunReportError>> + Send {
        let store = self.clone();
        let own_invoker = own_invoker.map(str::to_owned);
        async move {
            let mut runs = Vec::new();
            let mut start = store.report_cursor().await?;
            for _ in 0..ADMISSION_SCAN_PAGES {
                let output = store
                    .client
                    .scan()
                    .table_name(&store.table_name)
                    .limit(ADMISSION_SCAN_PAGE)
                    .filter_expression(
                        "attribute_exists(caller_principal) AND attribute_exists(runtime_arn) AND (attribute_not_exists(reported_state) OR reported_state <> #state)",
                    )
                    .expression_attribute_names("#state", "state")
                    .set_exclusive_start_key(start.take().map(|run_id| {
                        HashMap::from([("run_id".to_owned(), AttributeValue::S(run_id))])
                    }))
                    .send()
                    .await
                    .map_err(|_| RunReportError)?;
                for item in output.items.unwrap_or_default() {
                    if let Some(run) = reportable_run(&item, own_invoker.as_deref()) {
                        let run_id = run.run_id.clone();
                        runs.push(run);
                        if runs.len() >= max {
                            store.save_report_cursor(Some(run_id)).await?;
                            return Ok(runs);
                        }
                    }
                }
                start = output.last_evaluated_key.and_then(|key| {
                    key.get("run_id")
                        .and_then(|value| value.as_s().ok())
                        .cloned()
                });
                if start.is_none() {
                    break;
                }
            }
            store.save_report_cursor(start).await?;
            Ok(runs)
        }
    }

    fn mark_reported(
        &self,
        run: &AdmittedRun,
        grant_digest: &str,
    ) -> impl Future<Output = Result<(), RunReportError>> + Send {
        let client = self.client.clone();
        let table_name = self.table_name.clone();
        let run_id = run.run_id.clone();
        let state = run.state.clone();
        let grant_digest = grant_digest.to_owned();
        async move {
            // Only while the run is still in the reported state: a later change is reported on the next renewal.
            client
                .update_item()
                .table_name(table_name)
                .key("run_id", AttributeValue::S(run_id))
                .update_expression(
                    "SET reported_state = :state, reported_grant_digest = :grant_digest",
                )
                // The run must still exist: an update never recreates a deleted run's row.
                .condition_expression(
                    "attribute_exists(run_id) AND (#state = :state OR (attribute_not_exists(#state) AND :state = :admitted))",
                )
                .expression_attribute_names("#state", "state")
                .expression_attribute_values(":state", AttributeValue::S(state))
                .expression_attribute_values(":grant_digest", AttributeValue::S(grant_digest))
                .expression_attribute_values(
                    ":admitted",
                    AttributeValue::S(RunState::Admitted.as_str().to_owned()),
                )
                .send()
                .await
                .map(|_| ())
                .map_err(|_| RunReportError)
        }
    }
}

/// Where the tool-verdict report scan stopped.
pub const VERDICT_REPORT_CURSOR_KEY: &str = "hypershell:verdict-report-cursor";

/// The most verdicts of one run reported, and removed from its row, in one pass. Reported verdicts leave the row, so
/// a long run's row never grows toward the item size limit; the rest follow on the next pass.
pub const VERDICTS_PER_RUN_PASS: usize = 100;

impl CallRecorder for DynamoAuthorityStore {
    // One atomic append to the run's own row: no counter item, and only an existing run's row is touched.
    fn record(
        &self,
        run_id: &str,
        verdict: &ToolVerdict,
    ) -> impl Future<Output = Result<(), StoreError>> + Send {
        let client = self.client.clone();
        let table_name = self.table_name.clone();
        let run_id = run_id.to_owned();
        let run_id_for_log = run_id.clone();
        let entry = AttributeValue::M(HashMap::from([
            (
                "tool".to_owned(),
                AttributeValue::S(verdict.tool_name.clone()),
            ),
            (
                "effect".to_owned(),
                AttributeValue::S(verdict.effect.as_str().to_owned()),
            ),
            (
                "reason".to_owned(),
                AttributeValue::S(verdict.reason.clone()),
            ),
            (
                "at".to_owned(),
                AttributeValue::N(verdict.occurred_at.to_string()),
            ),
        ]));
        async move {
            client
                .update_item()
                .table_name(table_name)
                .key("run_id", AttributeValue::S(run_id))
                .update_expression(
                    "SET tool_verdicts = list_append(if_not_exists(tool_verdicts, :none), :verdict)",
                )
                .condition_expression("attribute_exists(run_id)")
                .expression_attribute_values(":none", AttributeValue::L(Vec::new()))
                .expression_attribute_values(":verdict", AttributeValue::L(vec![entry]))
                .send()
                .await
                .map(|_| ())
                .map_err(|error| {
                    // A row at the item size limit refuses the append: say so plainly, since that verdict is lost.
                    if error
                        .as_service_error()
                        .and_then(|service| service.meta().message())
                        .is_some_and(|message| message.contains("size"))
                    {
                        eprintln!(
                            "tool verdict for run {run_id_for_log} not recorded: the run's row is full until the renewal reports its verdicts"
                        );
                    }
                    StoreError
                })
        }
    }
}

// A row's verdicts not reported yet: the row keeps only those, after `verdicts_reported` already reported and
// removed. A row with any verdict it cannot read in this pass's share is skipped whole, so the numbering the control
// plane sees always matches the row.
fn pending_verdicts_of(item: &HashMap<String, AttributeValue>) -> Option<PendingVerdicts> {
    let run_id = item.get("run_id")?.as_s().ok()?.clone();
    let start = match item.get("verdicts_reported") {
        None => 0,
        Some(value) => value.as_n().ok()?.parse::<usize>().ok()?,
    };
    let all = item.get("tool_verdicts")?.as_l().ok()?;
    let verdicts = all
        .iter()
        .take(VERDICTS_PER_RUN_PASS)
        .map(|entry| {
            let entry = entry.as_m().ok()?;
            let effect = match entry.get("effect") {
                Some(value) => ToolVerdictEffect::from_str(value.as_s().ok()?)?,
                None => {
                    if *entry.get("allowed")?.as_bool().ok()? {
                        ToolVerdictEffect::Allow
                    } else {
                        ToolVerdictEffect::Deny
                    }
                }
            };
            Some(ToolVerdict {
                tool_name: entry.get("tool")?.as_s().ok()?.clone(),
                effect,
                reason: entry.get("reason")?.as_s().ok()?.clone(),
                occurred_at: entry.get("at")?.as_n().ok()?.parse().ok()?,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    (!verdicts.is_empty()).then_some(PendingVerdicts {
        run_id,
        start,
        verdicts,
    })
}

impl ToolVerdictStore for DynamoAuthorityStore {
    fn pending_verdicts(
        &self,
        max: usize,
    ) -> impl Future<Output = Result<Vec<PendingVerdicts>, VerdictReportError>> + Send {
        let store = self.clone();
        async move {
            let mut runs = Vec::new();
            let mut start = store
                .scan_cursor(VERDICT_REPORT_CURSOR_KEY)
                .await
                .map_err(|()| VerdictReportError)?;
            for _ in 0..ADMISSION_SCAN_PAGES {
                let output = store
                    .client
                    .scan()
                    .table_name(&store.table_name)
                    .limit(ADMISSION_SCAN_PAGE)
                    .filter_expression("size(tool_verdicts) > :none")
                    .expression_attribute_values(":none", AttributeValue::N("0".to_owned()))
                    .set_exclusive_start_key(start.take().map(|run_id| {
                        HashMap::from([("run_id".to_owned(), AttributeValue::S(run_id))])
                    }))
                    .send()
                    .await
                    .map_err(|_| VerdictReportError)?;
                for item in output.items.unwrap_or_default() {
                    if let Some(pending) = pending_verdicts_of(&item) {
                        let run_id = pending.run_id.clone();
                        runs.push(pending);
                        if runs.len() >= max {
                            store
                                .save_scan_cursor(VERDICT_REPORT_CURSOR_KEY, Some(run_id))
                                .await
                                .map_err(|()| VerdictReportError)?;
                            return Ok(runs);
                        }
                    }
                }
                start = output.last_evaluated_key.and_then(|key| {
                    key.get("run_id")
                        .and_then(|value| value.as_s().ok())
                        .cloned()
                });
                if start.is_none() {
                    break;
                }
            }
            store
                .save_scan_cursor(VERDICT_REPORT_CURSOR_KEY, start)
                .await
                .map_err(|()| VerdictReportError)?;
            Ok(runs)
        }
    }

    fn mark_verdicts_reported(
        &self,
        run_id: &str,
        from: usize,
        to: usize,
    ) -> impl Future<Output = Result<(), VerdictReportError>> + Send {
        let client = self.client.clone();
        let table_name = self.table_name.clone();
        let run_id = run_id.to_owned();
        // The reported verdicts are the first entries of the row's list: the interceptor only appends after them.
        let removed = (0..to.saturating_sub(from))
            .map(|index| format!("tool_verdicts[{index}]"))
            .collect::<Vec<_>>()
            .join(", ");
        async move {
            if removed.is_empty() {
                return Ok(());
            }
            // Only from where reporting stood, so two renewals never remove or count a verdict twice.
            client
                .update_item()
                .table_name(table_name)
                .key("run_id", AttributeValue::S(run_id))
                .update_expression(format!("SET verdicts_reported = :to REMOVE {removed}"))
                .condition_expression(
                    "attribute_exists(run_id) AND ((attribute_not_exists(verdicts_reported) AND :from = :zero) OR verdicts_reported = :from)",
                )
                .expression_attribute_values(":to", AttributeValue::N(to.to_string()))
                .expression_attribute_values(":from", AttributeValue::N(from.to_string()))
                .expression_attribute_values(":zero", AttributeValue::N("0".to_owned()))
                .send()
                .await
                .map(|_| ())
                .map_err(|_| VerdictReportError)
        }
    }
}

impl RunStatusWriter for DynamoAuthorityStore {
    fn transition_run(
        &self,
        run_id: &str,
        state: RunState,
        updated_at: i64,
    ) -> impl Future<Output = Result<(), RunStatusError>> + Send {
        let client = self.client.clone();
        let table_name = self.table_name.clone();
        let run_id = run_id.to_owned();
        async move {
            let (condition, prior_states): (&str, &[RunState]) = match state {
                RunState::Running => (
                    "attribute_exists(run_id) AND (attribute_not_exists(#state) OR #state = :admitted)",
                    &[RunState::Admitted],
                ),
                RunState::Responded => (
                    "attribute_exists(run_id) AND (attribute_not_exists(#state) OR #state IN (:admitted, :running))",
                    &[RunState::Admitted, RunState::Running],
                ),
                _ => (
                    "attribute_exists(run_id) AND (attribute_not_exists(#state) OR #state IN (:admitted, :running, :responded))",
                    &[RunState::Admitted, RunState::Running, RunState::Responded],
                ),
            };
            let mut update = client
                .update_item()
                .table_name(table_name)
                .key("run_id", AttributeValue::S(run_id))
                .update_expression(if state.authorizes_tools() {
                    "SET #state = :state, updated_at = :updated_at"
                } else {
                    "SET #state = :state, updated_at = :updated_at REMOVE grant_digest, allowed_tools"
                })
                .condition_expression(condition)
                .expression_attribute_names("#state", "state")
                .expression_attribute_values(
                    ":state",
                    AttributeValue::S(state.as_str().to_owned()),
                )
                .expression_attribute_values(
                    ":updated_at",
                    AttributeValue::N(updated_at.to_string()),
                );
            for prior_state in prior_states {
                update = update.expression_attribute_values(
                    format!(":{}", prior_state.as_str()),
                    AttributeValue::S(prior_state.as_str().to_owned()),
                );
            }
            update
                .send()
                .await
                .map_err(|_| RunStatusError::unavailable())?;
            Ok(())
        }
    }
}

impl RefusedRunWriter for DynamoAuthorityStore {
    fn record_refused(
        &self,
        run_id: &str,
        record: RunRecord,
    ) -> impl Future<Output = Result<(), RunStatusError>> + Send {
        let client = self.client.clone();
        let table_name = self.table_name.clone();
        let run_id = run_id.to_owned();
        async move {
            client
                .put_item()
                .table_name(table_name)
                .item("run_id", AttributeValue::S(run_id))
                .item("runtime_arn", AttributeValue::S(record.agent_ref))
                .item(
                    "caller_principal",
                    AttributeValue::S(record.caller_principal),
                )
                .item(
                    "state",
                    AttributeValue::S(RunState::Refused.as_str().to_owned()),
                )
                .item(
                    "created_at",
                    AttributeValue::N(record.created_at.to_string()),
                )
                .item(
                    "updated_at",
                    AttributeValue::N(record.updated_at.to_string()),
                )
                .condition_expression("attribute_not_exists(run_id)")
                .send()
                .await
                .map_err(|_| RunStatusError::unavailable())?;
            Ok(())
        }
    }
}

impl HeldAuthorityWriter for DynamoAuthorityStore {
    fn hold_authority(
        &self,
        run_id: &str,
        authority: HeldRunAuthority,
        expires_at: i64,
    ) -> impl Future<Output = Result<(), AdmissionError>> + Send {
        let client = self.client.clone();
        let table_name = self.table_name.clone();
        let run_id = run_id.to_owned();
        async move {
            match (&authority.agent_id, &authority.harness_id) {
                (None, None) => {}
                (Some(agent_id), Some(harness_id))
                    if !agent_id.is_empty() && !harness_id.is_empty() => {}
                _ => return Err(AdmissionError::storage()),
            }
            let allowed_tools = serde_json::to_string(&authority.allowed_tools)
                .map_err(|_| AdmissionError::storage())?;
            let mut put = client
                .put_item()
                .table_name(table_name)
                .item("run_id", AttributeValue::S(run_id))
                .item("expires_at", AttributeValue::N(expires_at.to_string()))
                .item(
                    "state",
                    AttributeValue::S(authority.state.as_str().to_owned()),
                )
                .item(
                    "created_at",
                    AttributeValue::N(authority.created_at.to_string()),
                )
                .item(
                    "updated_at",
                    AttributeValue::N(authority.updated_at.to_string()),
                )
                .item("grant_digest", AttributeValue::S(authority.grant_digest))
                .item("runtime_arn", AttributeValue::S(authority.runtime_arn))
                .item(
                    "caller_principal",
                    AttributeValue::S(authority.caller_principal),
                )
                .item("allowed_tools", AttributeValue::S(allowed_tools));
            if let (Some(agent_id), Some(harness_id)) = (authority.agent_id, authority.harness_id) {
                put = put
                    .item("agent_id", AttributeValue::S(agent_id))
                    .item("harness_id", AttributeValue::S(harness_id));
            }
            put.send().await.map_err(|_| AdmissionError::storage())?;
            Ok(())
        }
    }

    fn delete_authority(
        &self,
        run_id: &str,
        caller_principal: &str,
    ) -> impl Future<Output = Result<(), AdmissionError>> + Send {
        let client = self.client.clone();
        let table_name = self.table_name.clone();
        let run_id = run_id.to_owned();
        let caller_principal = caller_principal.to_owned();
        async move {
            let updated_at = jiff::Timestamp::now().as_second();
            client
                .update_item()
                .table_name(table_name)
                .key("run_id", AttributeValue::S(run_id))
                .update_expression(
                    "SET #state = :cancelled, updated_at = :updated_at REMOVE grant_digest, allowed_tools",
                )
                .condition_expression(
                    "caller_principal = :caller_principal AND (attribute_not_exists(#state) OR #state IN (:admitted, :running, :responded))",
                )
                .expression_attribute_names("#state", "state")
                .expression_attribute_values(
                    ":caller_principal",
                    AttributeValue::S(caller_principal),
                )
                .expression_attribute_values(
                    ":cancelled",
                    AttributeValue::S(RunState::Cancelled.as_str().to_owned()),
                )
                .expression_attribute_values(
                    ":updated_at",
                    AttributeValue::N(updated_at.to_string()),
                )
                .expression_attribute_values(
                    ":admitted",
                    AttributeValue::S(RunState::Admitted.as_str().to_owned()),
                )
                .expression_attribute_values(
                    ":running",
                    AttributeValue::S(RunState::Running.as_str().to_owned()),
                )
                .expression_attribute_values(
                    ":responded",
                    AttributeValue::S(RunState::Responded.as_str().to_owned()),
                )
                .send()
                .await
                .map_err(|_| AdmissionError::storage())?;
            Ok(())
        }
    }
}

#[derive(Clone)]
pub struct DynamoGrantStore {
    client: DynamoClient,
    table_name: String,
}

impl DynamoGrantStore {
    #[must_use]
    pub fn new(client: DynamoClient, table_name: impl Into<String>) -> Self {
        Self {
            client,
            table_name: table_name.into(),
        }
    }
}

impl FlowGrantStore for DynamoGrantStore {
    fn snapshot(
        &self,
        runtime_arn: &str,
    ) -> impl Future<Output = Result<Option<GrantSnapshot>, GrantReadError>> + Send {
        let client = self.client.clone();
        let table_name = self.table_name.clone();
        let runtime_arn = runtime_arn.to_owned();
        async move {
            let marker = client
                .get_item()
                .table_name(&table_name)
                .key("runtime_arn", AttributeValue::S(runtime_arn.clone()))
                .key("record_key", AttributeValue::S("current".to_owned()))
                .consistent_read(true)
                .send()
                .await
                .map_err(|_| GrantReadError::unavailable())?;
            let Some(marker) = marker.item else {
                return Ok(None);
            };
            let snapshot_id = required_string(&marker, "snapshot_id")?;
            let synced_at = required_number::<i64>(&marker, "synced_at")?;
            let valid_for_seconds = required_number::<u64>(&marker, "valid_for_seconds")?;
            let prefix = format!("snapshot/{snapshot_id}/grant/");
            let mut grants = Vec::new();
            let mut start_key = None;
            loop {
                let page = client
                    .query()
                    .table_name(&table_name)
                    .key_condition_expression(
                        "#runtime_arn = :runtime_arn AND begins_with(#record_key, :prefix)",
                    )
                    .expression_attribute_names("#runtime_arn", "runtime_arn")
                    .expression_attribute_names("#record_key", "record_key")
                    .expression_attribute_values(
                        ":runtime_arn",
                        AttributeValue::S(runtime_arn.clone()),
                    )
                    .expression_attribute_values(":prefix", AttributeValue::S(prefix.clone()))
                    .set_exclusive_start_key(start_key)
                    .consistent_read(true)
                    .send()
                    .await
                    .map_err(|_| GrantReadError::unavailable())?;
                for item in page.items() {
                    let grant = required_string(item, "flow_grant")?;
                    grants.push(
                        serde_json::from_str(grant).map_err(|_| GrantReadError::unavailable())?,
                    );
                }
                start_key = page.last_evaluated_key.filter(|key| !key.is_empty());
                if start_key.is_none() {
                    break;
                }
            }
            Ok(Some(GrantSnapshot {
                synced_at,
                valid_for_seconds,
                grants,
            }))
        }
    }
}

impl GrantSnapshotWriter for DynamoGrantStore {
    type Error = GrantReadError;

    fn replace_snapshot(
        &self,
        runtime_arn: &str,
        snapshot_id: &str,
        snapshot_sequence: i128,
        synced_at: i64,
        valid_for_seconds: u64,
        grants: &[Value],
    ) -> impl Future<Output = Result<(), Self::Error>> + Send {
        let client = self.client.clone();
        let table_name = self.table_name.clone();
        let runtime_arn = runtime_arn.to_owned();
        let snapshot_id = snapshot_id.to_owned();
        let grants = grants.to_vec();
        async move {
            let snapshot_prefix = format!("snapshot/{snapshot_id}/grant/");
            let mut staged_keys = Vec::with_capacity(grants.len());
            for (index, grant) in grants.iter().enumerate() {
                let flow_grant =
                    serde_json::to_string(grant).map_err(|_| GrantReadError::unavailable())?;
                let record_key = format!("{snapshot_prefix}{index:020}");
                client
                    .put_item()
                    .table_name(&table_name)
                    .item("runtime_arn", AttributeValue::S(runtime_arn.clone()))
                    .item("record_key", AttributeValue::S(record_key.clone()))
                    .item(
                        "snapshot_sequence",
                        AttributeValue::N(snapshot_sequence.to_string()),
                    )
                    .item("flow_grant", AttributeValue::S(flow_grant))
                    .send()
                    .await
                    .map_err(|_| GrantReadError::unavailable())?;
                staged_keys.push(record_key);
            }

            let marker = std::collections::HashMap::from([
                (
                    "runtime_arn".to_owned(),
                    AttributeValue::S(runtime_arn.clone()),
                ),
                (
                    "record_key".to_owned(),
                    AttributeValue::S("current".to_owned()),
                ),
                (
                    "snapshot_id".to_owned(),
                    AttributeValue::S(snapshot_id.clone()),
                ),
                (
                    "snapshot_sequence".to_owned(),
                    AttributeValue::N(snapshot_sequence.to_string()),
                ),
                (
                    "synced_at".to_owned(),
                    AttributeValue::N(synced_at.to_string()),
                ),
                (
                    "valid_for_seconds".to_owned(),
                    AttributeValue::N(valid_for_seconds.to_string()),
                ),
            ]);
            let put = Put::builder()
                .table_name(&table_name)
                .set_item(Some(marker))
                .condition_expression(
                    "attribute_not_exists(#snapshot_sequence) OR #snapshot_sequence < :new_sequence",
                )
                .expression_attribute_names("#snapshot_sequence", "snapshot_sequence")
                .expression_attribute_values(
                    ":new_sequence",
                    AttributeValue::N(snapshot_sequence.to_string()),
                );
            let put = put.build().map_err(|_| GrantReadError::unavailable())?;
            let published = client
                .transact_write_items()
                .transact_items(TransactWriteItem::builder().put(put).build())
                .send()
                .await;
            if let Err(error) = published {
                if transaction_condition_failed(&error) {
                    for record_key in staged_keys {
                        client
                            .delete_item()
                            .table_name(&table_name)
                            .key("runtime_arn", AttributeValue::S(runtime_arn.clone()))
                            .key("record_key", AttributeValue::S(record_key))
                            .send()
                            .await
                            .map_err(|_| GrantReadError::unavailable())?;
                    }
                }
                return Err(GrantReadError::unavailable());
            }

            let current = client
                .get_item()
                .table_name(&table_name)
                .key("runtime_arn", AttributeValue::S(runtime_arn.clone()))
                .key("record_key", AttributeValue::S("current".to_owned()))
                .consistent_read(true)
                .send()
                .await
                .map_err(|_| GrantReadError::unavailable())?
                .item
                .ok_or_else(GrantReadError::unavailable)?;
            let current_sequence = required_number::<i128>(&current, "snapshot_sequence")?;

            let mut start_key = None;
            loop {
                let page = client
                    .query()
                    .table_name(&table_name)
                    .key_condition_expression("#runtime_arn = :runtime_arn")
                    .expression_attribute_names("#runtime_arn", "runtime_arn")
                    .expression_attribute_values(
                        ":runtime_arn",
                        AttributeValue::S(runtime_arn.clone()),
                    )
                    .set_exclusive_start_key(start_key)
                    .consistent_read(true)
                    .send()
                    .await
                    .map_err(|_| GrantReadError::unavailable())?;
                for item in page.items() {
                    let record_key = required_string(item, "record_key")?;
                    if record_key.starts_with("snapshot/") {
                        let row_sequence = required_number::<i128>(item, "snapshot_sequence")?;
                        if row_sequence >= current_sequence {
                            continue;
                        }
                        client
                            .delete_item()
                            .table_name(&table_name)
                            .key("runtime_arn", AttributeValue::S(runtime_arn.clone()))
                            .key("record_key", AttributeValue::S(record_key.to_owned()))
                            .send()
                            .await
                            .map_err(|_| GrantReadError::unavailable())?;
                    }
                }
                start_key = page.last_evaluated_key.filter(|key| !key.is_empty());
                if start_key.is_none() {
                    break;
                }
            }
            Ok(())
        }
    }
}

fn transaction_condition_failed(error: &SdkError<TransactWriteItemsError, HttpResponse>) -> bool {
    matches!(
        error.as_service_error(),
        Some(TransactWriteItemsError::TransactionCanceledException(cancelled))
            if cancelled
                .cancellation_reasons()
                .iter()
                .any(|reason| reason.code() == Some("ConditionalCheckFailed"))
    )
}

fn required_string<'a>(
    item: &'a std::collections::HashMap<String, AttributeValue>,
    name: &str,
) -> Result<&'a str, GrantReadError> {
    item.get(name)
        .and_then(|value| value.as_s().ok())
        .filter(|value| !value.is_empty())
        .map(String::as_str)
        .ok_or_else(GrantReadError::unavailable)
}

fn required_number<T>(
    item: &std::collections::HashMap<String, AttributeValue>,
    name: &str,
) -> Result<T, GrantReadError>
where
    T: std::str::FromStr,
{
    item.get(name)
        .and_then(|value| value.as_n().ok())
        .and_then(|value| value.parse().ok())
        .ok_or_else(GrantReadError::unavailable)
}

#[derive(Clone)]
pub struct KmsRunTokenSigner {
    client: KmsClient,
    key_id: String,
}

impl KmsRunTokenSigner {
    #[must_use]
    pub fn new(client: KmsClient, key_id: impl Into<String>) -> Self {
        Self {
            client,
            key_id: key_id.into(),
        }
    }
}

impl RunTokenSigner for KmsRunTokenSigner {
    fn key_id(&self) -> &str {
        &self.key_id
    }

    fn sign(&self, message: &[u8]) -> impl Future<Output = Result<Vec<u8>, AdmissionError>> + Send {
        let client = self.client.clone();
        let key_id = self.key_id.clone();
        let message = Blob::new(message);
        async move {
            let output = client
                .sign()
                .key_id(key_id)
                .message(message)
                .message_type(MessageType::Raw)
                .signing_algorithm(SigningAlgorithmSpec::EcdsaSha256)
                .send()
                .await
                .map_err(|_| AdmissionError::signing())?;
            if output.signing_algorithm() != Some(&SigningAlgorithmSpec::EcdsaSha256) {
                return Err(AdmissionError::signing());
            }
            output
                .signature
                .map(|signature| signature.into_inner())
                .filter(|signature| !signature.is_empty())
                .ok_or_else(AdmissionError::signing)
        }
    }
}

#[derive(Clone)]
pub struct AwsRuntimeSessionStopper {
    client: RuntimeClient,
}

impl AwsRuntimeSessionStopper {
    #[must_use]
    pub fn new(client: RuntimeClient) -> Self {
        Self { client }
    }
}

fn runtime_stop_client_token(runtime_session_id: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let digest =
        aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, runtime_session_id.as_bytes());
    let mut token = String::with_capacity(digest.as_ref().len() * 2);
    for byte in digest.as_ref() {
        token.push(char::from(HEX[usize::from(byte >> 4)]));
        token.push(char::from(HEX[usize::from(byte & 0x0f)]));
    }
    token
}

impl RuntimeSessionStopper for AwsRuntimeSessionStopper {
    fn stop_session(
        &self,
        runtime_arn: &str,
        runtime_session_id: &str,
        qualifier: Option<&str>,
    ) -> impl Future<Output = Result<(), AdmissionError>> + Send {
        let client = self.client.clone();
        let runtime_arn = runtime_arn.to_owned();
        let runtime_session_id = runtime_session_id.to_owned();
        let qualifier = qualifier.map(str::to_owned);
        async move {
            client
                .stop_runtime_session()
                .agent_runtime_arn(runtime_arn)
                .runtime_session_id(&runtime_session_id)
                .set_qualifier(qualifier)
                .client_token(runtime_stop_client_token(&runtime_session_id))
                .send()
                .await
                .map_err(|_| AdmissionError::runtime())?;
            Ok(())
        }
    }
}

#[derive(Clone)]
pub struct AwsGovernorEffects {
    authority_table: String,
    api_base_url: String,
    api_credential: String,
    api_session: String,
    lease_generation: String,
    runtime_arn: String,
    dynamo: DynamoClient,
    runtime: RuntimeClient,
    http: HttpClient,
}

pub struct AwsGovernorConfig {
    pub authority_table: String,
    pub api_base_url: String,
    pub api_credential: String,
    pub api_session: String,
    pub lease_generation: String,
    pub runtime_arn: String,
}

impl AwsGovernorEffects {
    #[must_use]
    pub fn new(config: AwsGovernorConfig, dynamo: DynamoClient, runtime: RuntimeClient) -> Self {
        Self {
            authority_table: config.authority_table,
            api_base_url: config.api_base_url.trim_end_matches('/').to_owned(),
            api_credential: config.api_credential,
            api_session: config.api_session,
            lease_generation: config.lease_generation,
            runtime_arn: config.runtime_arn,
            dynamo,
            runtime,
            http: HttpClient::new(),
        }
    }
}

impl GovernorEffects for AwsGovernorEffects {
    fn hold_authority(
        &self,
        run_id: &str,
        flow_grant: &Value,
        current_step: &str,
        expires_at: i64,
    ) -> impl Future<Output = Result<(), GovernorError>> + Send {
        let client = self.dynamo.clone();
        let table_name = self.authority_table.clone();
        let run_id = run_id.to_owned();
        let flow_grant = flow_grant.to_string();
        let current_step = current_step.to_owned();
        async move {
            // The step is unsigned by design. Only the Governor role may write it;
            // the signed grant still bounds the tool set of every step.
            client
                .put_item()
                .table_name(table_name)
                .item("run_id", AttributeValue::S(run_id))
                .item("expires_at", AttributeValue::N(expires_at.to_string()))
                .item("flow_grant", AttributeValue::S(flow_grant))
                .item("current_step", AttributeValue::S(current_step))
                .send()
                .await
                .map_err(|_| GovernorError::authority())?;
            Ok(())
        }
    }

    fn invoke_runtime(
        &self,
        invocation: &RuntimeInvocation,
    ) -> impl Future<Output = Result<Value, GovernorError>> + Send {
        let client = self.runtime.clone();
        let runtime_arn = self.runtime_arn.clone();
        let invocation = invocation.clone();
        async move {
            let token = HeaderValue::from_str(&invocation.run_token)
                .map_err(|_| GovernorError::runtime())?;
            let payload =
                serde_json::to_vec(&invocation.payload).map_err(|_| GovernorError::runtime())?;
            let output = client
                .invoke_agent_runtime()
                .agent_runtime_arn(runtime_arn)
                .runtime_session_id(invocation.run_id)
                .content_type("application/json")
                .accept("application/json")
                .payload(Blob::new(payload))
                .customize()
                .mutate_request(move |request| {
                    request
                        .headers_mut()
                        .insert(HeaderName::from_static(RUN_TOKEN_HEADER), token.clone());
                })
                .send()
                .await
                .map_err(runtime_sdk_error)?;
            let status = output.status_code;
            let body = output
                .response
                .collect()
                .await
                .map_err(|_| GovernorError::runtime())?
                .into_bytes();
            let body =
                serde_json::from_slice(&body).map_err(|_| GovernorError::runtime_body(status))?;
            Ok(body)
        }
    }

    fn report_events(
        &self,
        run_id: &str,
        result: &Value,
    ) -> impl Future<Output = Result<(), GovernorError>> + Send {
        let api_base_url = self.api_base_url.clone();
        let run_id = run_id.to_owned();
        let request_id = format!("{run_id}-runtime-result");
        let credential = self.api_credential.clone();
        let session = self.api_session.clone();
        let lease_generation = self.lease_generation.clone();
        let body = result.clone();
        let client = self.http.clone();
        async move {
            let mut url =
                reqwest::Url::parse(&api_base_url).map_err(|_| GovernorError::reporting())?;
            url.path_segments_mut()
                .map_err(|()| GovernorError::reporting())?
                .extend(["api", "v1", "governor", "runs", &run_id, "events"]);
            let response = client
                .post(url)
                .bearer_auth(credential)
                .header("X-Request-Id", request_id)
                .header("X-Governor-Session", session)
                .header("X-Governor-Lease-Generation", lease_generation)
                .json(&body)
                .send()
                .await
                .map_err(|_| GovernorError::reporting())?;
            if response.status().is_success() {
                Ok(())
            } else {
                Err(GovernorError::reporting())
            }
        }
    }
}

fn runtime_sdk_error(error: SdkError<InvokeAgentRuntimeError, HttpResponse>) -> GovernorError {
    let status = error
        .raw_response()
        .map(|response| response.status().as_u16());
    if let Some(response) = error.raw_response()
        && let Some(body) = response.body().bytes()
        && let Ok(body) = serde_json::from_slice::<Value>(body)
        && let Some(error) = probe_error(&body)
    {
        return GovernorError::runtime_response(response.status().as_u16(), error);
    }
    let detail = match &error {
        SdkError::ConstructionFailure(_) => "SDK construction failure".to_owned(),
        SdkError::TimeoutError(_) => "SDK timeout".to_owned(),
        SdkError::DispatchFailure(_) => "SDK dispatch failure".to_owned(),
        SdkError::ResponseError(_) => "SDK response error".to_owned(),
        SdkError::ServiceError(service) => service
            .err()
            .code()
            .map(|code| format!("service error {code}"))
            .unwrap_or_else(|| "SDK service error".to_owned()),
        _ => "SDK error".to_owned(),
    };
    GovernorError::runtime_sdk(detail, status)
}

fn probe_error(body: &Value) -> Option<&str> {
    body.get("error")
        .and_then(Value::as_str)
        .filter(|error| !error.is_empty())
}
