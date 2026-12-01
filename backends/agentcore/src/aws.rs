use crate::{
    admission::{AdmissionError, HeldAuthorityWriter, RunTokenSigner, RuntimeSessionStopper},
    governor::{GovernorEffects, GovernorError, RuntimeInvocation},
    grant_source::{FlowGrantStore, GrantReadError, GrantSnapshot},
    grant_sync::GrantSnapshotWriter,
    interceptor::{AuthorityStore, HeldRunAuthority, StoreError},
    startup::{
        CredentialSource, LeaseClient, LeaseRenewalError, RegistrationSecret,
        RegistrationSecretWriter,
    },
};
use aws_sdk_bedrockagentcore::Client as RuntimeClient;
use aws_sdk_bedrockagentcore::operation::invoke_agent_runtime::InvokeAgentRuntimeError;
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
use aws_smithy_runtime_api::client::{orchestrator::HttpResponse, result::SdkError};
use aws_smithy_types::Blob;
use aws_smithy_types::error::metadata::ProvideErrorMetadata;
use http::{HeaderName, HeaderValue};
use reqwest::Client as HttpClient;
use serde_json::Value;
use std::future::Future;

pub const RUN_TOKEN_HEADER: &str = "x-amzn-bedrock-agentcore-runtime-custom-run-token";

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

#[derive(Clone)]
pub struct HttpLeaseClient {
    base_url: String,
    client: HttpClient,
}

impl HttpLeaseClient {
    #[must_use]
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into(),
            client: HttpClient::new(),
        }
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
        async move {
            let response = client
                .put(url)
                .bearer_auth(registration.backend_credential)
                .header(
                    "X-Request-Id",
                    format!("{}-heartbeat", registration.backend_id),
                )
                .header("X-Governor-Session", registration.session_id)
                .header("X-Governor-Lease-Generation", registration.lease_generation)
                .send()
                .await
                .map_err(|_| LeaseRenewalError::Unavailable)?;
            if response.status().is_success() {
                return Ok(());
            }
            let fenced = response
                .json::<Value>()
                .await
                .ok()
                .and_then(|body| body.get("code").and_then(Value::as_str).map(str::to_owned))
                .is_some_and(|code| code == "SESSION_FENCED");
            Err(if fenced {
                LeaseRenewalError::SessionFenced
            } else {
                LeaseRenewalError::Unavailable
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
    pub fn new(client: DynamoClient, table_name: impl Into<String>) -> Self {
        Self {
            client,
            table_name: table_name.into(),
        }
    }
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
                expires_at,
                allowed_tools,
            }))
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
            let allowed_tools = serde_json::to_string(&authority.allowed_tools)
                .map_err(|_| AdmissionError::storage())?;
            client
                .put_item()
                .table_name(table_name)
                .item("run_id", AttributeValue::S(run_id))
                .item("expires_at", AttributeValue::N(expires_at.to_string()))
                .item("grant_digest", AttributeValue::S(authority.grant_digest))
                .item("runtime_arn", AttributeValue::S(authority.runtime_arn))
                .item(
                    "caller_principal",
                    AttributeValue::S(authority.caller_principal),
                )
                .item("allowed_tools", AttributeValue::S(allowed_tools))
                .send()
                .await
                .map_err(|_| AdmissionError::storage())?;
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
            client
                .delete_item()
                .table_name(table_name)
                .key("run_id", AttributeValue::S(run_id))
                .condition_expression("caller_principal = :caller_principal")
                .expression_attribute_values(
                    ":caller_principal",
                    AttributeValue::S(caller_principal),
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

impl RuntimeSessionStopper for AwsRuntimeSessionStopper {
    fn stop_session(
        &self,
        runtime_arn: &str,
        run_id: &str,
        qualifier: Option<&str>,
    ) -> impl Future<Output = Result<(), AdmissionError>> + Send {
        let client = self.client.clone();
        let runtime_arn = runtime_arn.to_owned();
        let run_id = run_id.to_owned();
        let qualifier = qualifier.map(str::to_owned);
        async move {
            client
                .stop_runtime_session()
                .agent_runtime_arn(runtime_arn)
                .runtime_session_id(&run_id)
                .set_qualifier(qualifier)
                .client_token(run_id)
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
