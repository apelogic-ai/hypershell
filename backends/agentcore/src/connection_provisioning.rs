//! Handing a submitted connection value from renewal to the provisioner, and what the provisioner does with it.
//!
//! Two functions with two roles. Renewal holds the control-plane credential: it finds connections waiting for a
//! value, fetches the encrypted value and reports the result, but it cannot decrypt. The provisioner can ask
//! the key service to unwrap a value's data key, but it has no control-plane credential and calls nothing but
//! the key service. A request names only the connection; it cannot choose a gateway, a scope or a resource name.

use aws_sdk_kms::{
    Client as KmsClient, operation::decrypt::DecryptError, primitives::Blob,
    types::EncryptionAlgorithmSpec,
};
use aws_sdk_lambda::{Client as LambdaClient, primitives::Blob as LambdaBlob};
use aws_smithy_types::error::metadata::ProvideErrorMetadata;
use reqwest::{Client as HttpClient, RequestBuilder, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{collections::BTreeMap, error::Error, fmt, future::Future};
use url::Url;

use crate::{
    aws::PublishedEncryptionKey,
    connection_recipe::{
        ConnectionStore, Provisioned, Recipe, ResourceNames, SetupError, StoreError,
        connection_scopes, set_up, valid_scopes,
    },
    connection_value::{
        ConnectionSlot, DataKey, DataKeyUnwrapper, EncryptedValue, OpenError, Refusal, UnwrapError,
        ValueLimits, open_value,
    },
    startup::RegistrationSecret,
};

const UNVERIFIED_PHASE: &str = "Unverified";
const FAILED_PHASE: &str = "Failed";
const ACTIVE_PHASE: &str = "Active";
const AWAITING_AUTHORIZATION_PHASE: &str = "AwaitingAuthorization";
const REVOKING_PHASE: &str = "Revoking";
const REVOKED_PHASE: &str = "Revoked";
const KMS_RSA_OAEP_SHA256: &str = "RSA-OAEP-256";

/// What renewal hands the provisioner. Unknown members are refused, so nothing but the connection's identity
/// and its encrypted value can be asked for.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProvisionRequest {
    pub backend_id: String,
    pub connection_id: String,
    pub connection: ConnectionSlot,
    pub encrypted_value: EncryptedValue,
}

/// A deletion handed to the provisioner. It carries no backend resource name: those are derived again from
/// the install prefix and connection ID.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeleteRequest {
    pub operation: String,
    pub connection_id: String,
}

/// Deletion either completed, has a fixed plain refusal, or should be tried again.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(
    tag = "outcome",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum DeleteOutcome {
    Deleted,
    Failed { reason: String },
    Retry,
}

impl DeleteOutcome {
    fn from_store(error: StoreError) -> Self {
        match error {
            StoreError::Unavailable => Self::Retry,
            StoreError::NotAllowed => Self::Failed {
                reason: "This backend is not allowed to delete this connection. Ask the backend's operator."
                    .to_owned(),
            },
            StoreError::Refused => Self::Failed {
                reason: "The backend refused to delete a resource it did not create.".to_owned(),
            },
        }
    }

    #[must_use]
    pub fn log_line(&self, connection_id: &str) -> String {
        let connection_id = if is_connection_id(connection_id) {
            connection_id
        } else {
            "<invalid>"
        };
        match self {
            Self::Deleted => format!("connection={connection_id} deletion=revoked"),
            Self::Failed { reason } => {
                format!("connection={connection_id} deletion=failed reason={reason:?}")
            }
            Self::Retry => format!("connection={connection_id} deletion=retry"),
        }
    }
}

/// The provisioner Lambda accepts only the established setup request or a name-free deletion request.
#[derive(Clone, Debug, Deserialize)]
#[serde(untagged)]
pub enum ProvisionerRequest {
    Provision(Box<ProvisionRequest>),
    Delete(DeleteRequest),
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum ProvisionerOutcome {
    Provision(ProvisionOutcome),
    Delete(DeleteOutcome),
}

/// What the provisioner answers: the references of what it set up, a plain reason, or that it is worth asking
/// again. Never any part of the value.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(
    tag = "outcome",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ProvisionOutcome {
    Provisioned {
        credential_provider_ref: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        authorization_callback_url: Option<String>,
        target_ref: String,
    },
    Failed {
        reason: String,
    },
    Retry,
}

impl ProvisionOutcome {
    fn refused(refusal: Refusal) -> Self {
        Self::Failed {
            reason: refusal.reason().to_owned(),
        }
    }

    /// The one line the provisioner logs for a request: the connection's ID and how it ended. An ID that is
    /// not shaped like one is not written, so whoever supplies it cannot put a line of their own in the log.
    #[must_use]
    pub fn log_line(&self, connection_id: &str) -> String {
        let connection_id = if is_connection_id(connection_id) {
            connection_id
        } else {
            "<invalid>"
        };
        match self {
            // The references are names of the backend's own resources; they are reported, not logged.
            Self::Provisioned { .. } => format!("connection={connection_id} outcome=provisioned"),
            Self::Failed { reason } => {
                format!("connection={connection_id} outcome=failed reason={reason:?}")
            }
            Self::Retry => format!("connection={connection_id} outcome=retry"),
        }
    }
}

/// Whether text is shaped like a resource ID: a short run of letters, digits and `-._:`. IDs come from the
/// control plane and end up in log lines, so nothing else is accepted as one.
#[must_use]
pub fn is_connection_id(value: &str) -> bool {
    (1..=128).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-._:".contains(&byte))
}

/// Sorts a key service failure by its error code. A refusal about this one encapsulation is final for the
/// value; a refusal to let this backend use the key is final too and is the operator's to fix; anything else
/// (throttling, a timeout, a fault) is worth another try.
#[must_use]
pub fn unwrap_error_for(code: Option<&str>) -> UnwrapError {
    match code {
        Some("InvalidCiphertextException" | "IncorrectKeyException") => UnwrapError::Refused,
        Some(
            "AccessDeniedException"
            | "DisabledException"
            | "InvalidKeyUsageException"
            | "KMSInvalidStateException"
            | "KmsInvalidStateException"
            | "NotFoundException"
            | "InvalidGrantTokenException",
        ) => UnwrapError::KeyUnusable,
        _ => UnwrapError::Unavailable,
    }
}

/// The provisioner's whole decision for one request.
///
/// The recipe is looked up first, so a value for a system this Governor cannot set up is never opened, and the
/// connection's parameters are checked against the recipe before any key is asked for. Then the value is
/// opened for exactly this connection and must carry exactly the recipe's fields. Only then is anything made.
/// `name_prefix` is the install's; with the connection's ID it gives every resource its name.
#[allow(clippy::too_many_arguments)]
pub async fn provision(
    request: &ProvisionRequest,
    now: u64,
    limits: &ValueLimits,
    keys: &[PublishedEncryptionKey],
    recipes: &[Recipe],
    unwrapper: &impl DataKeyUnwrapper,
    store: &impl ConnectionStore,
    name_prefix: &str,
) -> ProvisionOutcome {
    if !is_connection_id(&request.connection_id) {
        return ProvisionOutcome::refused(Refusal::Malformed);
    }
    let Some(recipe) = recipes.iter().find(|recipe| {
        recipe.template.connection_kind == request.connection.connection_kind
            && recipe.template.mode == request.connection.mode
    }) else {
        return ProvisionOutcome::refused(Refusal::NoTemplate);
    };
    if !recipe.accepts_parameters(&request.connection.parameters) {
        return ProvisionOutcome::refused(Refusal::WrongParameters);
    }
    if !request
        .connection
        .scopes
        .as_deref()
        .is_none_or(valid_scopes)
    {
        return ProvisionOutcome::refused(Refusal::WrongScopes);
    }
    let fields = match open_value(
        &request.encrypted_value,
        &request.backend_id,
        &request.connection,
        now,
        limits,
        keys,
        unwrapper,
    )
    .await
    {
        Ok(fields) => fields,
        Err(OpenError::Refused(refusal)) => return ProvisionOutcome::refused(refusal),
        Err(OpenError::TryAgain) => return ProvisionOutcome::Retry,
    };
    if !recipe.template.accepts(&fields) {
        return ProvisionOutcome::refused(Refusal::WrongFields);
    }
    let names = ResourceNames::for_connection(name_prefix, &request.connection_id);
    match set_up(
        store,
        &names,
        &request.connection.parameters,
        &connection_scopes(request.connection.scopes.as_deref(), recipe),
        fields,
        recipe,
    )
    .await
    {
        Ok(Provisioned {
            credential_provider_ref,
            authorization_callback_url,
            target_ref,
        }) => ProvisionOutcome::Provisioned {
            credential_provider_ref,
            authorization_callback_url,
            target_ref,
        },
        Err(SetupError::Refused(refusal)) => ProvisionOutcome::refused(refusal),
        Err(SetupError::TryAgain) => ProvisionOutcome::Retry,
    }
}

/// Removes a connection's resources in dependency order. Missing resources are already removed; after a
/// partial failure, the next call starts with the first resource still present.
pub async fn delete_connection(
    request: &DeleteRequest,
    store: &impl ConnectionStore,
    name_prefix: &str,
) -> DeleteOutcome {
    if request.operation != "delete" || !is_connection_id(&request.connection_id) {
        return DeleteOutcome::Failed {
            reason: "The connection deletion request is not valid.".to_owned(),
        };
    }
    let names = ResourceNames::for_connection(name_prefix, &request.connection_id);
    match store.find_target(&names.target).await {
        Ok(Some(target_ref)) => {
            if let Err(error) = store.delete_target(&names.target, &target_ref).await {
                return DeleteOutcome::from_store(error);
            }
        }
        Ok(None) => {}
        Err(error) => return DeleteOutcome::from_store(error),
    }
    match store.find_provider(&names.provider).await {
        Ok(Some(provider)) => {
            if let Err(error) = store
                .delete_provider(&names.provider, &provider.reference)
                .await
            {
                return DeleteOutcome::from_store(error);
            }
        }
        Ok(None) => {}
        Err(error) => return DeleteOutcome::from_store(error),
    }
    match store.delete_secret(&names.secret).await {
        Ok(()) => DeleteOutcome::Deleted,
        Err(error) => DeleteOutcome::from_store(error),
    }
}

/// Unwraps data keys with the install's connection key in KMS. The private key never leaves KMS.
#[derive(Clone)]
pub struct KmsDataKeyUnwrapper {
    client: KmsClient,
}

impl KmsDataKeyUnwrapper {
    #[must_use]
    pub fn new(client: KmsClient) -> Self {
        Self { client }
    }

    /// The IAM actions this type calls. The deployment policy is tested against this list.
    #[must_use]
    pub const fn required_iam_actions() -> [&'static str; 1] {
        ["kms:Decrypt"]
    }
}

impl DataKeyUnwrapper for KmsDataKeyUnwrapper {
    async fn unwrap_data_key(
        &self,
        key_id: &str,
        algorithm: &str,
        encapsulation: &[u8],
    ) -> Result<DataKey, UnwrapError> {
        if algorithm != KMS_RSA_OAEP_SHA256 {
            return Err(UnwrapError::Refused);
        }
        let output = self
            .client
            .decrypt()
            .key_id(key_id)
            .encryption_algorithm(EncryptionAlgorithmSpec::RsaesOaepSha256)
            .ciphertext_blob(Blob::new(encapsulation))
            .send()
            .await
            // Only the error's code is read; its message never leaves this function.
            .map_err(|error| {
                unwrap_error_for(error.as_service_error().and_then(DecryptError::code))
            })?;
        output
            .plaintext
            .map(|plaintext| DataKey::new(plaintext.into_inner()))
            .ok_or(UnwrapError::Unavailable)
    }
}

/// A connection waiting for its value to be provisioned, as the control plane lists it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingConnection {
    pub id: String,
    pub resource_version: String,
    pub generation: u64,
    pub slot: ConnectionSlot,
}

impl PendingConnection {
    /// Reads a listed resource; `None` unless it is a Connection in the Unverified phase.
    #[must_use]
    pub fn from_resource(item: &Map<String, Value>) -> Option<Self> {
        let text = |value: Option<&Value>| value.and_then(Value::as_str).map(str::to_owned);
        if item.get("kind").and_then(Value::as_str) != Some("Connection")
            || item.get("status")?.get("phase").and_then(Value::as_str) != Some(UNVERIFIED_PHASE)
        {
            return None;
        }
        let metadata = item.get("metadata")?;
        let spec = item.get("spec")?;
        let authorization = spec.get("authorization")?;
        Some(Self {
            // An ID that is not shaped like one never becomes a path segment or a log line.
            id: text(metadata.get("id")).filter(|id| is_connection_id(id))?,
            resource_version: text(metadata.get("resourceVersion"))?,
            generation: metadata.get("generation")?.as_u64()?,
            slot: ConnectionSlot {
                connection_kind: text(spec.get("connectionKind"))?,
                name: text(spec.get("name"))?,
                mode: text(authorization.get("mode"))?,
                subject_ref: text(authorization.get("subjectRef")),
                // The admin's scopes as a list of text; a connection whose scopes are anything else is not taken.
                scopes: match authorization.get("requestedScopes") {
                    None => None,
                    Some(scopes) => Some(
                        scopes
                            .as_array()?
                            .iter()
                            .map(|scope| scope.as_str().map(str::to_owned))
                            .collect::<Option<_>>()?,
                    ),
                },
                // Text by name; a connection whose parameters are anything else is not taken.
                parameters: match spec.get("parameters") {
                    None => BTreeMap::new(),
                    Some(parameters) => parameters
                        .as_object()?
                        .iter()
                        .map(|(name, value)| Some((name.clone(), value.as_str()?.to_owned())))
                        .collect::<Option<_>>()?,
                },
            },
        })
    }
}

/// A connection whose backend resources must be removed. It deliberately carries no resource references;
/// the provisioner derives names and re-discovers only resources owned by this install.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RevokingConnection {
    pub id: String,
    pub resource_version: String,
    pub generation: u64,
}

impl RevokingConnection {
    #[must_use]
    pub fn from_resource(item: &Map<String, Value>) -> Option<Self> {
        let text = |value: Option<&Value>| value.and_then(Value::as_str).map(str::to_owned);
        if item.get("kind").and_then(Value::as_str) != Some("Connection")
            || item.get("status")?.get("phase").and_then(Value::as_str) != Some(REVOKING_PHASE)
        {
            return None;
        }
        let metadata = item.get("metadata")?;
        Some(Self {
            id: text(metadata.get("id")).filter(|id| is_connection_id(id))?,
            resource_version: text(metadata.get("resourceVersion"))?,
            generation: metadata.get("generation")?.as_u64()?,
        })
    }
}

/// All connection work found in one paginated read of the control plane.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ConnectionBatch {
    pub pending: Vec<PendingConnection>,
    pub revoking: Vec<RevokingConnection>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ConnectionSyncError;

impl fmt::Display for ConnectionSyncError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Connection provisioning could not be completed.")
    }
}

impl Error for ConnectionSyncError {}

/// Renewal's view of the control plane for connections.
pub trait ConnectionControl: Send + Sync {
    fn pending(
        &self,
        registration: &RegistrationSecret,
    ) -> impl Future<Output = Result<ConnectionBatch, ConnectionSyncError>> + Send;

    /// The connection's encrypted value as the control plane holds it.
    fn encrypted_value(
        &self,
        registration: &RegistrationSecret,
        connection_id: &str,
    ) -> impl Future<Output = Result<WaitingValue, ConnectionSyncError>> + Send;

    fn report_failed(
        &self,
        registration: &RegistrationSecret,
        connection: &PendingConnection,
        reason: &str,
        now: &str,
    ) -> impl Future<Output = Result<(), ConnectionSyncError>> + Send;

    /// Reports the connection as set up, with the opaque references of what the backend made for it.
    fn report_active(
        &self,
        registration: &RegistrationSecret,
        connection: &PendingConnection,
        credential_provider_ref: &str,
        authorization_callback_url: Option<&str>,
        target_ref: &str,
        now: &str,
    ) -> impl Future<Output = Result<(), ConnectionSyncError>> + Send;

    /// Reports that delegated backend resources are ready, but the named person has not completed consent.
    fn report_awaiting_authorization(
        &self,
        registration: &RegistrationSecret,
        connection: &PendingConnection,
        credential_provider_ref: &str,
        authorization_callback_url: Option<&str>,
        target_ref: &str,
        now: &str,
    ) -> impl Future<Output = Result<(), ConnectionSyncError>> + Send;

    fn report_delete_failed(
        &self,
        registration: &RegistrationSecret,
        connection: &RevokingConnection,
        reason: &str,
        now: &str,
    ) -> impl Future<Output = Result<(), ConnectionSyncError>> + Send;

    fn report_revoked(
        &self,
        registration: &RegistrationSecret,
        connection: &RevokingConnection,
        now: &str,
    ) -> impl Future<Output = Result<(), ConnectionSyncError>> + Send;
}

/// What the control plane holds for a connection that is waiting.
#[derive(Clone, Debug)]
pub enum WaitingValue {
    /// Nothing was submitted, or it was already used.
    None,
    Value(EncryptedValue),
    /// Something is stored that is not an encrypted value this Governor can read. Asking again will not
    /// change it, so the connection is failed and the person enters the value again.
    Unreadable,
}

/// Renewal's way to ask the provisioner.
pub trait Provisioner: Send + Sync {
    fn provision(
        &self,
        request: &ProvisionRequest,
    ) -> impl Future<Output = Result<ProvisionOutcome, ConnectionSyncError>> + Send;

    fn delete(
        &self,
        request: &DeleteRequest,
    ) -> impl Future<Output = Result<DeleteOutcome, ConnectionSyncError>> + Send;
}

/// One pass over the connections waiting for a value. A connection that cannot be handled now is left for the
/// next pass and does not stop the others; the pass then ends in an error so the failure is visible.
///
/// # Errors
/// [`ConnectionSyncError`] when the list could not be read or any connection could not be handled.
pub async fn sync_connections(
    registration: &RegistrationSecret,
    control: &impl ConnectionControl,
    provisioner: &impl Provisioner,
    now: &str,
) -> Result<(), ConnectionSyncError> {
    let mut result = Ok(());
    let batch = control.pending(registration).await?;
    for connection in batch.pending {
        let handled = async {
            let encrypted_value = match control
                .encrypted_value(registration, &connection.id)
                .await?
            {
                WaitingValue::None => return Ok("waiting"),
                WaitingValue::Unreadable => {
                    let reason = Refusal::Malformed.reason();
                    control
                        .report_failed(registration, &connection, reason, now)
                        .await?;
                    return Ok("failed");
                }
                WaitingValue::Value(value) => value,
            };
            let outcome = provisioner
                .provision(&ProvisionRequest {
                    backend_id: registration.backend_id.clone(),
                    connection_id: connection.id.clone(),
                    connection: connection.slot.clone(),
                    encrypted_value,
                })
                .await?;
            match outcome {
                ProvisionOutcome::Provisioned {
                    credential_provider_ref,
                    authorization_callback_url,
                    target_ref,
                } => {
                    if connection.slot.mode == "delegated" {
                        control
                            .report_awaiting_authorization(
                                registration,
                                &connection,
                                &credential_provider_ref,
                                authorization_callback_url.as_deref(),
                                &target_ref,
                                now,
                            )
                            .await?;
                        Ok("awaiting-authorization")
                    } else {
                        control
                            .report_active(
                                registration,
                                &connection,
                                &credential_provider_ref,
                                authorization_callback_url.as_deref(),
                                &target_ref,
                                now,
                            )
                            .await?;
                        Ok("active")
                    }
                }
                ProvisionOutcome::Failed { reason } => {
                    control
                        .report_failed(registration, &connection, &reason, now)
                        .await?;
                    Ok("failed")
                }
                ProvisionOutcome::Retry => Ok("retry"),
            }
        }
        .await;
        match handled {
            Ok(outcome) => println!("connection={} provisioning={outcome}", connection.id),
            Err(error) => {
                eprintln!("connection={} provisioning=unavailable", connection.id);
                result = Err(error);
            }
        }
    }
    for connection in batch.revoking {
        let handled = async {
            match provisioner
                .delete(&DeleteRequest {
                    operation: "delete".to_owned(),
                    connection_id: connection.id.clone(),
                })
                .await?
            {
                DeleteOutcome::Deleted => {
                    control
                        .report_revoked(registration, &connection, now)
                        .await?;
                    Ok("revoked")
                }
                DeleteOutcome::Failed { reason } => {
                    control
                        .report_delete_failed(registration, &connection, &reason, now)
                        .await?;
                    Ok("failed")
                }
                DeleteOutcome::Retry => Ok("retry"),
            }
        }
        .await;
        match handled {
            Ok(outcome) => println!("connection={} deletion={outcome}", connection.id),
            Err(error) => {
                eprintln!("connection={} deletion=unavailable", connection.id);
                result = Err(error);
            }
        }
    }
    result
}

/// Asks the provisioner function. The payload is the encrypted value; the answer is a plain outcome.
#[derive(Clone)]
pub struct LambdaProvisioner {
    client: LambdaClient,
    function_name: String,
}

impl LambdaProvisioner {
    #[must_use]
    pub fn new(client: LambdaClient, function_name: String) -> Self {
        Self {
            client,
            function_name,
        }
    }

    /// The IAM actions this type calls. The deployment policy is tested against this list.
    #[must_use]
    pub const fn required_iam_actions() -> [&'static str; 1] {
        ["lambda:InvokeFunction"]
    }
}

impl Provisioner for LambdaProvisioner {
    async fn provision(
        &self,
        request: &ProvisionRequest,
    ) -> Result<ProvisionOutcome, ConnectionSyncError> {
        let payload = serde_json::to_vec(request).map_err(|_| ConnectionSyncError)?;
        let output = self
            .client
            .invoke()
            .function_name(&self.function_name)
            .payload(LambdaBlob::new(payload))
            .send()
            .await
            .map_err(|_| ConnectionSyncError)?;
        if output.function_error().is_some() {
            return Err(ConnectionSyncError);
        }
        let payload = output.payload().ok_or(ConnectionSyncError)?;
        serde_json::from_slice(payload.as_ref()).map_err(|_| ConnectionSyncError)
    }

    async fn delete(&self, request: &DeleteRequest) -> Result<DeleteOutcome, ConnectionSyncError> {
        let payload = serde_json::to_vec(request).map_err(|_| ConnectionSyncError)?;
        let output = self
            .client
            .invoke()
            .function_name(&self.function_name)
            .payload(LambdaBlob::new(payload))
            .send()
            .await
            .map_err(|_| ConnectionSyncError)?;
        if output.function_error().is_some() {
            return Err(ConnectionSyncError);
        }
        let payload = output.payload().ok_or(ConnectionSyncError)?;
        serde_json::from_slice(payload.as_ref()).map_err(|_| ConnectionSyncError)
    }
}

#[derive(Deserialize)]
struct ResourcePage {
    items: Vec<Map<String, Value>>,
    #[serde(rename = "continue")]
    continue_: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EncryptedValueDocument {
    encrypted_value: EncryptedValue,
}

/// The control plane's Governor API for connections.
#[derive(Clone)]
pub struct HttpConnectionControl {
    base_url: String,
    client: HttpClient,
}

impl HttpConnectionControl {
    #[must_use]
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into().trim_end_matches('/').to_owned(),
            client: HttpClient::new(),
        }
    }

    fn url(&self, segments: &[&str]) -> Result<Url, ConnectionSyncError> {
        let mut url = Url::parse(&self.base_url).map_err(|_| ConnectionSyncError)?;
        url.path_segments_mut()
            .map_err(|()| ConnectionSyncError)?
            .extend(segments);
        Ok(url)
    }

    fn authenticated(
        request: RequestBuilder,
        registration: &RegistrationSecret,
        request_id: String,
    ) -> RequestBuilder {
        request
            .bearer_auth(&registration.backend_credential)
            .header("X-Request-Id", request_id)
            .header("X-Governor-Session", &registration.session_id)
            .header(
                "X-Governor-Lease-Generation",
                &registration.lease_generation,
            )
    }
}

impl ConnectionControl for HttpConnectionControl {
    async fn pending(
        &self,
        registration: &RegistrationSecret,
    ) -> Result<ConnectionBatch, ConnectionSyncError> {
        let mut batch = ConnectionBatch::default();
        let mut continue_token: Option<String> = None;
        loop {
            let mut url = self.url(&["api", "v1", "governor", "resources"])?;
            {
                let mut query = url.query_pairs_mut();
                query.append_pair("limit", "100");
                if let Some(token) = &continue_token {
                    query.append_pair("continue", token);
                }
            }
            let response = Self::authenticated(
                self.client.get(url),
                registration,
                format!("{}-connection-resources", registration.backend_id),
            )
            .send()
            .await
            .map_err(|_| ConnectionSyncError)?;
            if !response.status().is_success() {
                return Err(ConnectionSyncError);
            }
            let page = response
                .json::<ResourcePage>()
                .await
                .map_err(|_| ConnectionSyncError)?;
            batch.pending.extend(
                page.items
                    .iter()
                    .filter_map(PendingConnection::from_resource),
            );
            batch.revoking.extend(
                page.items
                    .iter()
                    .filter_map(RevokingConnection::from_resource),
            );
            continue_token = page.continue_;
            if continue_token.is_none() {
                return Ok(batch);
            }
        }
    }

    async fn encrypted_value(
        &self,
        registration: &RegistrationSecret,
        connection_id: &str,
    ) -> Result<WaitingValue, ConnectionSyncError> {
        let url = self.url(&[
            "api",
            "v1",
            "governor",
            "resources",
            "Connection",
            connection_id,
            "encrypted-value",
        ])?;
        let response = Self::authenticated(
            self.client.get(url),
            registration,
            format!("{connection_id}-encrypted-value"),
        )
        .send()
        .await
        .map_err(|_| ConnectionSyncError)?;
        if response.status() == StatusCode::NOT_FOUND {
            return Ok(WaitingValue::None);
        }
        if !response.status().is_success() {
            return Err(ConnectionSyncError);
        }
        // A body that did not arrive whole is worth another try; one that arrived and is not an envelope is not.
        let body = response
            .json::<Value>()
            .await
            .map_err(|_| ConnectionSyncError)?;
        Ok(serde_json::from_value::<EncryptedValueDocument>(body)
            .map_or(WaitingValue::Unreadable, |document| {
                WaitingValue::Value(document.encrypted_value)
            }))
    }

    async fn report_failed(
        &self,
        registration: &RegistrationSecret,
        connection: &PendingConnection,
        reason: &str,
        now: &str,
    ) -> Result<(), ConnectionSyncError> {
        self.put_status(
            registration,
            &connection.id,
            &connection.resource_version,
            "failed",
            json!({
                "observedGeneration": connection.generation,
                "phase": FAILED_PHASE,
                "conditions": [{
                    "type": "Provisioned",
                    "status": "False",
                    "reason": reason,
                    "lastTransitionTime": now,
                }],
            }),
        )
        .await
    }

    async fn report_active(
        &self,
        registration: &RegistrationSecret,
        connection: &PendingConnection,
        credential_provider_ref: &str,
        authorization_callback_url: Option<&str>,
        target_ref: &str,
        now: &str,
    ) -> Result<(), ConnectionSyncError> {
        let mut status = json!({
            "observedGeneration": connection.generation,
            "phase": ACTIVE_PHASE,
            "credentialProviderRef": credential_provider_ref,
            "targetRef": target_ref,
            "conditions": [{
                "type": "Provisioned",
                "status": "True",
                "reason": "The connection is set up.",
                "lastTransitionTime": now,
            }],
        });
        if let Some(callback) = authorization_callback_url {
            status["authorizationCallbackUrl"] = json!(callback);
        }
        self.put_status(
            registration,
            &connection.id,
            &connection.resource_version,
            "active",
            status,
        )
        .await
    }

    async fn report_awaiting_authorization(
        &self,
        registration: &RegistrationSecret,
        connection: &PendingConnection,
        credential_provider_ref: &str,
        authorization_callback_url: Option<&str>,
        target_ref: &str,
        now: &str,
    ) -> Result<(), ConnectionSyncError> {
        let mut status = json!({
            "observedGeneration": connection.generation,
            "phase": AWAITING_AUTHORIZATION_PHASE,
            "credentialProviderRef": credential_provider_ref,
            "targetRef": target_ref,
            "conditions": [{
                "type": "Provisioned",
                "status": "True",
                "reason": "The connection is ready for delegated authorization.",
                "lastTransitionTime": now,
            }],
        });
        if let Some(callback) = authorization_callback_url {
            status["authorizationCallbackUrl"] = json!(callback);
        }
        self.put_status(
            registration,
            &connection.id,
            &connection.resource_version,
            "awaiting-authorization",
            status,
        )
        .await
    }

    async fn report_delete_failed(
        &self,
        registration: &RegistrationSecret,
        connection: &RevokingConnection,
        reason: &str,
        now: &str,
    ) -> Result<(), ConnectionSyncError> {
        self.put_status(
            registration,
            &connection.id,
            &connection.resource_version,
            "deletion-failed",
            json!({
                "observedGeneration": connection.generation,
                "phase": REVOKING_PHASE,
                "conditions": [{
                    "type": "Deleted",
                    "status": "False",
                    "reason": reason,
                    "lastTransitionTime": now,
                }],
            }),
        )
        .await
    }

    async fn report_revoked(
        &self,
        registration: &RegistrationSecret,
        connection: &RevokingConnection,
        now: &str,
    ) -> Result<(), ConnectionSyncError> {
        self.put_status(
            registration,
            &connection.id,
            &connection.resource_version,
            "revoked",
            json!({
                "observedGeneration": connection.generation,
                "phase": REVOKED_PHASE,
                "conditions": [{
                    "type": "Deleted",
                    "status": "True",
                    "reason": "The connection's backend resources were removed.",
                    "lastTransitionTime": now,
                }],
            }),
        )
        .await
    }
}

impl HttpConnectionControl {
    // The same result for the same version of the connection is the same update, however often it is sent.
    async fn put_status(
        &self,
        registration: &RegistrationSecret,
        connection_id: &str,
        resource_version: &str,
        result: &str,
        status: Value,
    ) -> Result<(), ConnectionSyncError> {
        let url = self.url(&[
            "api",
            "v1",
            "governor",
            "resources",
            "Connection",
            connection_id,
            "status",
        ])?;
        let update_id = format!("{connection_id}-{resource_version}-{result}");
        let response = Self::authenticated(self.client.put(url), registration, update_id.clone())
            .json(&json!({
                "updateId": update_id,
                "resourceVersion": resource_version,
                "status": status,
            }))
            .send()
            .await
            .map_err(|_| ConnectionSyncError)?;
        if response.status().is_success() {
            Ok(())
        } else {
            Err(ConnectionSyncError)
        }
    }
}
