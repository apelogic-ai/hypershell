//! Backend-owned delegated consent. Provider tokens stay inside the vault adapter: this module publishes only
//! the consent URL/session reference while consent is pending, then a terminal connection result.

use aws_sdk_bedrockagentcore::{
    Client as AgentCoreClient,
    types::{Oauth2FlowType, UserIdentifier},
};
use hypershell_governor_core::SecretString;
use reqwest::{Client as HttpClient, RequestBuilder};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::{collections::BTreeMap, error::Error, fmt, future::Future};
use url::Url;

use crate::connection_recipe::{Recipe, TargetGrant, connection_scopes, valid_scopes};
use crate::connection_store::AwsConnectionProviderCleanup;
use crate::startup::RegistrationSecret;

pub const DIFFERENT_ACCOUNT_REASON: &str =
    "You approved with a different account than the one you signed in with";
pub const MISSING_EMAIL_REASON: &str = "The account's email could not be read";

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuthorizationRequest {
    pub id: String,
    pub resource_version: String,
    pub generation: u64,
    pub connection_id: String,
    pub connection_resource_version: String,
    pub subject_ref: String,
    /// The subject's provider-verified sign-in email, present exactly while the connection compares accounts.
    pub subject_email: Option<String>,
    /// The checks the control plane applied when it created the request; they must be the connection's.
    pub identity_checks: IdentityChecks,
    pub phase: AuthorizationPhase,
    pub session_uri: Option<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AuthorizationPhase {
    Pending,
    Confirmed,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DelegatedConnection {
    pub id: String,
    pub resource_version: String,
    pub generation: u64,
    pub connection_kind: String,
    pub subject_ref: String,
    pub credential_provider_ref: String,
    pub authorization_callback_url: Option<String>,
    pub target_ref: String,
    pub parameters: BTreeMap<String, String>,
    /// The scopes the admin chose; absent on a connection made before admins chose scopes.
    pub scopes: Option<Vec<String>>,
    pub identity_checks: IdentityChecks,
}

/// Which checks of the consenting account the admin kept on for a connection. Every check is on unless the admin
/// turned it off. Whether the sign-in email must be provider-verified is checked by the control plane before
/// consent starts; the backend holds the request to the same value.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct IdentityChecks {
    /// The consenting account must show an email.
    pub account_email: bool,
    /// The consenting account's email must be the person's sign-in email. It needs the other two checks.
    pub same_as_sign_in: bool,
    /// The person's sign-in email must be verified by their identity provider.
    pub verified_sign_in_email: bool,
}

impl Default for IdentityChecks {
    fn default() -> Self {
        Self {
            account_email: true,
            same_as_sign_in: true,
            verified_sign_in_email: true,
        }
    }
}

impl IdentityChecks {
    /// Reads checks as a connection or a request carries them: absent means all on. Anything but the known
    /// checks set to true or false, or matching kept on without both checks it needs, is not taken.
    fn from_value(checks: Option<&Value>) -> Option<Self> {
        let Some(checks) = checks else {
            return Some(Self::default());
        };
        let checks = checks.as_object()?;
        if checks.keys().any(|key| {
            !["accountEmail", "sameAsSignIn", "verifiedSignInEmail"].contains(&key.as_str())
        }) {
            return None;
        }
        let check = |name: &str| match checks.get(name) {
            None => Some(true),
            Some(value) => value.as_bool(),
        };
        let parsed = Self {
            account_email: check("accountEmail")?,
            same_as_sign_in: check("sameAsSignIn")?,
            verified_sign_in_email: check("verifiedSignInEmail")?,
        };
        (!parsed.same_as_sign_in || (parsed.account_email && parsed.verified_sign_in_email))
            .then_some(parsed)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuthorizationWork {
    pub request: AuthorizationRequest,
    pub connection: DelegatedConnection,
    pub recipe: Recipe,
}

impl AuthorizationWork {
    /// Finds live backend-owned requests and joins them only to their exact provisioned delegated connection
    /// and a recipe that declares a consenter check.
    #[must_use]
    pub fn from_resources(items: &[Value], recipes: &[Recipe]) -> Vec<Self> {
        let connections = items
            .iter()
            .filter_map(Value::as_object)
            .filter_map(DelegatedConnection::from_resource)
            .map(|connection| (connection.id.clone(), connection))
            .collect::<BTreeMap<_, _>>();
        items
            .iter()
            .filter_map(Value::as_object)
            .filter_map(AuthorizationRequest::from_resource)
            .filter_map(|request| {
                let connection = connections.get(&request.connection_id)?.clone();
                if request.connection_resource_version != connection.resource_version
                    || request.subject_ref != connection.subject_ref
                    // The request carries exactly the connection's checks, and the sign-in email exactly while
                    // the connection compares accounts.
                    || request.identity_checks != connection.identity_checks
                    || request.subject_email.is_some() != connection.identity_checks.same_as_sign_in
                {
                    return None;
                }
                let recipe = recipes.iter().find(|recipe| {
                    recipe.template.connection_kind == connection.connection_kind
                        && recipe.template.mode == "delegated"
                        && recipe.grant == TargetGrant::UserFederation
                        && recipe.consenter.is_some()
                })?;
                Some(Self {
                    request,
                    connection,
                    recipe: *recipe,
                })
            })
            .collect()
    }
}

impl AuthorizationRequest {
    fn from_resource(item: &Map<String, Value>) -> Option<Self> {
        if item.get("kind")?.as_str()? != "AuthorizationRequest"
            || item.get("spec")?.get("consentOwner")?.as_str()? != "backend"
        {
            return None;
        }
        let metadata = item.get("metadata")?;
        let spec = item.get("spec")?;
        let status = item.get("status")?;
        let phase = match status.get("phase")?.as_str()? {
            "Pending" => AuthorizationPhase::Pending,
            "Confirmed" => AuthorizationPhase::Confirmed,
            _ => return None,
        };
        Some(Self {
            id: metadata.get("id")?.as_str()?.to_owned(),
            resource_version: metadata.get("resourceVersion")?.as_str()?.to_owned(),
            generation: metadata.get("generation")?.as_u64()?,
            connection_id: spec.get("connectionRef")?.get("id")?.as_str()?.to_owned(),
            connection_resource_version: spec
                .get("connectionRef")?
                .get("resourceVersion")?
                .as_str()?
                .to_owned(),
            subject_ref: spec.get("subjectRef")?.as_str()?.to_owned(),
            subject_email: match spec.get("subjectEmail") {
                None => None,
                Some(email) => Some(email.as_str()?.to_owned()),
            },
            identity_checks: IdentityChecks::from_value(spec.get("identityChecks"))?,
            phase,
            session_uri: status
                .get("sessionUri")
                .and_then(Value::as_str)
                .map(str::to_owned),
        })
    }
}

impl DelegatedConnection {
    fn from_resource(item: &Map<String, Value>) -> Option<Self> {
        if item.get("kind")?.as_str()? != "Connection"
            || item
                .get("spec")?
                .get("authorization")?
                .get("mode")?
                .as_str()?
                != "delegated"
        {
            return None;
        }
        let metadata = item.get("metadata")?;
        let spec = item.get("spec")?;
        let status = item.get("status")?;
        if !matches!(
            status.get("phase")?.as_str()?,
            "AwaitingAuthorization" | "Active"
        ) {
            return None;
        }
        // The admin's scopes as scope text; a connection whose scopes are anything else is not taken.
        let scopes = match spec.get("authorization")?.get("requestedScopes") {
            None => None,
            Some(scopes) => Some(
                scopes
                    .as_array()?
                    .iter()
                    .map(|scope| scope.as_str().map(str::to_owned))
                    .collect::<Option<Vec<_>>>()
                    .filter(|scopes| valid_scopes(scopes))?,
            ),
        };
        let identity_checks =
            IdentityChecks::from_value(spec.get("authorization")?.get("identityChecks"))?;
        let parameters = match spec.get("parameters") {
            None => BTreeMap::new(),
            Some(parameters) => parameters
                .as_object()?
                .iter()
                .map(|(name, value)| Some((name.clone(), value.as_str()?.to_owned())))
                .collect::<Option<BTreeMap<_, _>>>()?,
        };
        Some(Self {
            id: metadata.get("id")?.as_str()?.to_owned(),
            resource_version: metadata.get("resourceVersion")?.as_str()?.to_owned(),
            generation: metadata.get("generation")?.as_u64()?,
            connection_kind: spec.get("connectionKind")?.as_str()?.to_owned(),
            subject_ref: spec
                .get("authorization")?
                .get("subjectRef")?
                .as_str()?
                .to_owned(),
            credential_provider_ref: status.get("credentialProviderRef")?.as_str()?.to_owned(),
            authorization_callback_url: status
                .get("authorizationCallbackUrl")
                .and_then(Value::as_str)
                .map(str::to_owned),
            target_ref: status.get("targetRef")?.as_str()?.to_owned(),
            parameters,
            scopes,
            identity_checks,
        })
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ConsentStart {
    pub authorization_url: String,
    pub session_uri: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AuthorizationError {
    Unavailable,
    Refused,
}

pub trait AuthorizationVault: Send + Sync {
    fn start(
        &self,
        subject_ref: &str,
        credential_provider_ref: &str,
        scopes: &[&str],
        return_url: &str,
    ) -> impl Future<Output = Result<ConsentStart, AuthorizationError>> + Send;

    fn access_token(
        &self,
        subject_ref: &str,
        credential_provider_ref: &str,
        scopes: &[&str],
        session_uri: &str,
        return_url: &str,
    ) -> impl Future<Output = Result<SecretString, AuthorizationError>> + Send;

    fn complete(
        &self,
        subject_ref: &str,
        session_uri: &str,
    ) -> impl Future<Output = Result<(), AuthorizationError>> + Send;

    fn delete_provider(
        &self,
        credential_provider_ref: &str,
    ) -> impl Future<Output = Result<(), AuthorizationError>> + Send;
}

pub trait ConsenterVerifier: Send + Sync {
    fn email(
        &self,
        access_token: &SecretString,
        recipe: &Recipe,
        parameters: &BTreeMap<String, String>,
    ) -> impl Future<Output = Result<Option<String>, AuthorizationError>> + Send;
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AuthorizationOutcome {
    AwaitingConfirmation(ConsentStart),
    Active,
    Failed { reason: String },
    Retry,
}

impl AuthorizationOutcome {
    #[must_use]
    pub fn log_line(&self, request_id: &str) -> String {
        let outcome = match self {
            Self::AwaitingConfirmation(_) => "awaiting-confirmation",
            Self::Active => "active",
            Self::Failed { .. } => "failed",
            Self::Retry => "retry",
        };
        format!("authorization={request_id} outcome={outcome}")
    }
}

pub trait AuthorizationControl: Send + Sync {
    fn resources(
        &self,
        registration: &RegistrationSecret,
    ) -> impl Future<Output = Result<Vec<Value>, AuthorizationError>> + Send;

    fn report_awaiting_confirmation(
        &self,
        registration: &RegistrationSecret,
        request: &AuthorizationRequest,
        consent: &ConsentStart,
        now: &str,
    ) -> impl Future<Output = Result<(), AuthorizationError>> + Send;

    fn report_active(
        &self,
        registration: &RegistrationSecret,
        connection: &DelegatedConnection,
        now: &str,
    ) -> impl Future<Output = Result<(), AuthorizationError>> + Send;

    fn report_failed(
        &self,
        registration: &RegistrationSecret,
        connection: &DelegatedConnection,
        reason: &str,
        now: &str,
    ) -> impl Future<Output = Result<(), AuthorizationError>> + Send;
}

/// One renewal pass. Terminal connection status is the one transaction that completes or cancels the live
/// authorization request and clears its material in the control plane.
pub async fn sync_authorizations(
    registration: &RegistrationSecret,
    control: &impl AuthorizationControl,
    vault: &impl AuthorizationVault,
    verifier: &impl ConsenterVerifier,
    recipes: &[Recipe],
    return_url: &str,
    now: &str,
) -> Result<(), AuthorizationError> {
    let resources = control.resources(registration).await?;
    let mut result = Ok(());
    for work in AuthorizationWork::from_resources(&resources, recipes) {
        let outcome = advance_authorization(&work, vault, verifier, return_url).await;
        let reported = match &outcome {
            AuthorizationOutcome::AwaitingConfirmation(consent) => {
                control
                    .report_awaiting_confirmation(registration, &work.request, consent, now)
                    .await
            }
            AuthorizationOutcome::Active => {
                control
                    .report_active(registration, &work.connection, now)
                    .await
            }
            AuthorizationOutcome::Failed { reason } => {
                control
                    .report_failed(registration, &work.connection, reason, now)
                    .await
            }
            AuthorizationOutcome::Retry => Err(AuthorizationError::Unavailable),
        };
        println!("{}", outcome.log_line(&work.request.id));
        if reported.is_err() {
            result = Err(AuthorizationError::Unavailable);
        }
    }
    result
}

/// Advances one request. The access token exists only between vault retrieval and the verifier call, is wiped
/// on drop, and is never part of an outcome or log line.
pub async fn advance_authorization(
    work: &AuthorizationWork,
    vault: &impl AuthorizationVault,
    verifier: &impl ConsenterVerifier,
    return_url: &str,
) -> AuthorizationOutcome {
    if work.request.phase == AuthorizationPhase::Pending {
        return match vault
            .start(
                &work.request.subject_ref,
                &work.connection.credential_provider_ref,
                &connection_scopes(work.connection.scopes.as_deref(), &work.recipe),
                return_url,
            )
            .await
        {
            Ok(started) => AuthorizationOutcome::AwaitingConfirmation(started),
            Err(AuthorizationError::Unavailable) => AuthorizationOutcome::Retry,
            Err(AuthorizationError::Refused) => {
                failed_after_provider_cleanup(
                    work,
                    vault,
                    "The provider refused to start authorization.",
                )
                .await
            }
        };
    }
    let Some(session_uri) = work.request.session_uri.as_deref() else {
        return failed_after_provider_cleanup(work, vault, DIFFERENT_ACCOUNT_REASON).await;
    };
    match vault.complete(&work.request.subject_ref, session_uri).await {
        Ok(()) => {}
        Err(AuthorizationError::Unavailable) => return AuthorizationOutcome::Retry,
        Err(AuthorizationError::Refused) => {
            return failed_after_provider_cleanup(
                work,
                vault,
                "The provider refused to complete authorization.",
            )
            .await;
        }
    }
    let access_token = match vault
        .access_token(
            &work.request.subject_ref,
            &work.connection.credential_provider_ref,
            &connection_scopes(work.connection.scopes.as_deref(), &work.recipe),
            session_uri,
            return_url,
        )
        .await
    {
        Ok(token) => token,
        Err(AuthorizationError::Unavailable) => return AuthorizationOutcome::Retry,
        Err(AuthorizationError::Refused) => {
            return failed_after_provider_cleanup(work, vault, DIFFERENT_ACCOUNT_REASON).await;
        }
    };
    let checks = work.connection.identity_checks;
    // With both account checks off, the account is whatever the person approved with: nothing is read.
    if !checks.account_email && !checks.same_as_sign_in {
        drop(access_token);
        return AuthorizationOutcome::Active;
    }
    let vendor_email = match verifier
        .email(&access_token, &work.recipe, &work.connection.parameters)
        .await
    {
        Ok(email) => email,
        Err(AuthorizationError::Unavailable) => return AuthorizationOutcome::Retry,
        Err(AuthorizationError::Refused) => {
            drop(access_token);
            return failed_after_provider_cleanup(work, vault, DIFFERENT_ACCOUNT_REASON).await;
        }
    };
    drop(access_token);
    let Some(vendor_email) = vendor_email else {
        return failed_after_provider_cleanup(work, vault, MISSING_EMAIL_REASON).await;
    };
    if checks.same_as_sign_in {
        // The request was joined only with the sign-in email while this check is on.
        let matches = work
            .request
            .subject_email
            .as_deref()
            .is_some_and(|email| vendor_email.trim().eq_ignore_ascii_case(email.trim()));
        if !matches {
            return failed_after_provider_cleanup(work, vault, DIFFERENT_ACCOUNT_REASON).await;
        }
    }
    AuthorizationOutcome::Active
}

async fn failed_after_provider_cleanup(
    work: &AuthorizationWork,
    vault: &impl AuthorizationVault,
    reason: &str,
) -> AuthorizationOutcome {
    match vault
        .delete_provider(&work.connection.credential_provider_ref)
        .await
    {
        Ok(()) => AuthorizationOutcome::Failed {
            reason: reason.to_owned(),
        },
        Err(_) => AuthorizationOutcome::Retry,
    }
}

impl fmt::Display for AuthorizationError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Delegated authorization could not be completed.")
    }
}

impl Error for AuthorizationError {}

fn provider_name(provider_ref: &str) -> Result<&str, AuthorizationError> {
    provider_ref
        .rsplit('/')
        .next()
        .filter(|name| !name.is_empty() && !name.contains(':'))
        .ok_or(AuthorizationError::Refused)
}

fn agentcore_error(code: Option<&str>) -> AuthorizationError {
    match code {
        Some(
            "AccessDeniedException"
            | "ResourceNotFoundException"
            | "ValidationException"
            | "InvalidInputException",
        ) => AuthorizationError::Refused,
        _ => AuthorizationError::Unavailable,
    }
}

/// The AgentCore token-vault calls for one install-owned workload identity.
#[derive(Clone)]
pub struct AgentCoreAuthorizationVault {
    client: AgentCoreClient,
    cleanup: AwsConnectionProviderCleanup,
    workload_name: String,
}

impl AgentCoreAuthorizationVault {
    #[must_use]
    pub fn new(
        client: AgentCoreClient,
        cleanup: AwsConnectionProviderCleanup,
        workload_name: impl Into<String>,
    ) -> Self {
        Self {
            client,
            cleanup,
            workload_name: workload_name.into(),
        }
    }

    #[must_use]
    pub const fn required_iam_actions() -> [&'static str; 3] {
        [
            "bedrock-agentcore:GetWorkloadAccessTokenForUserId",
            "bedrock-agentcore:GetResourceOauth2Token",
            "bedrock-agentcore:CompleteResourceTokenAuth",
        ]
    }

    async fn workload_token(&self, subject_ref: &str) -> Result<SecretString, AuthorizationError> {
        let output = self
            .client
            .get_workload_access_token_for_user_id()
            .workload_name(&self.workload_name)
            .user_id(subject_ref)
            .send()
            .await
            .map_err(|error| {
                agentcore_error(
                    error
                        .as_service_error()
                        .and_then(|service| service.meta().code()),
                )
            })?;
        Ok(SecretString::new(output.workload_access_token))
    }

    async fn resource_token(
        &self,
        subject_ref: &str,
        credential_provider_ref: &str,
        scopes: &[&str],
        session_uri: Option<&str>,
        return_url: &str,
    ) -> Result<aws_sdk_bedrockagentcore::operation::get_resource_oauth2_token::GetResourceOauth2TokenOutput, AuthorizationError>{
        let workload = self.workload_token(subject_ref).await?;
        let output = self
            .client
            .get_resource_oauth2_token()
            .workload_identity_token(workload.expose())
            .resource_credential_provider_name(provider_name(credential_provider_ref)?)
            .set_scopes(Some(
                scopes.iter().map(|scope| (*scope).to_owned()).collect(),
            ))
            .oauth2_flow(Oauth2FlowType::UserFederation)
            .set_session_uri(session_uri.map(str::to_owned))
            .resource_oauth2_return_url(return_url)
            .force_authentication(session_uri.is_none())
            .send()
            .await
            .map_err(|error| {
                agentcore_error(
                    error
                        .as_service_error()
                        .and_then(|service| service.meta().code()),
                )
            })?;
        drop(workload);
        Ok(output)
    }
}

impl AuthorizationVault for AgentCoreAuthorizationVault {
    async fn start(
        &self,
        subject_ref: &str,
        credential_provider_ref: &str,
        scopes: &[&str],
        return_url: &str,
    ) -> Result<ConsentStart, AuthorizationError> {
        let output = self
            .resource_token(
                subject_ref,
                credential_provider_ref,
                scopes,
                None,
                return_url,
            )
            .await?;
        Ok(ConsentStart {
            authorization_url: output
                .authorization_url
                .ok_or(AuthorizationError::Refused)?,
            session_uri: output.session_uri.ok_or(AuthorizationError::Refused)?,
        })
    }

    async fn access_token(
        &self,
        subject_ref: &str,
        credential_provider_ref: &str,
        scopes: &[&str],
        session_uri: &str,
        return_url: &str,
    ) -> Result<SecretString, AuthorizationError> {
        let output = self
            .resource_token(
                subject_ref,
                credential_provider_ref,
                scopes,
                Some(session_uri),
                return_url,
            )
            .await?;
        output
            .access_token
            .map(SecretString::new)
            .ok_or(AuthorizationError::Unavailable)
    }

    async fn complete(
        &self,
        subject_ref: &str,
        session_uri: &str,
    ) -> Result<(), AuthorizationError> {
        self.client
            .complete_resource_token_auth()
            .user_identifier(UserIdentifier::UserId(subject_ref.to_owned()))
            .session_uri(session_uri)
            .send()
            .await
            .map(|_| ())
            .map_err(|error| {
                agentcore_error(
                    error
                        .as_service_error()
                        .and_then(|service| service.meta().code()),
                )
            })
    }

    async fn delete_provider(
        &self,
        credential_provider_ref: &str,
    ) -> Result<(), AuthorizationError> {
        self.cleanup
            .delete_provider(credential_provider_ref)
            .await
            .map_err(|_| AuthorizationError::Unavailable)
    }
}

/// Calls the verifier endpoint declared by the selected recipe and reads only its declared email field.
#[derive(Clone, Default)]
pub struct HttpConsenterVerifier {
    client: HttpClient,
}

impl HttpConsenterVerifier {
    #[must_use]
    pub fn new() -> Self {
        Self {
            client: HttpClient::new(),
        }
    }
}

impl ConsenterVerifier for HttpConsenterVerifier {
    async fn email(
        &self,
        access_token: &SecretString,
        recipe: &Recipe,
        parameters: &BTreeMap<String, String>,
    ) -> Result<Option<String>, AuthorizationError> {
        let verifier = recipe.consenter.ok_or(AuthorizationError::Refused)?;
        let url = verifier
            .url(parameters)
            .ok_or(AuthorizationError::Refused)?;
        let response = self
            .client
            .get(url)
            .bearer_auth(access_token.expose())
            .send()
            .await
            .map_err(|_| AuthorizationError::Unavailable)?;
        if response.status().is_server_error() {
            return Err(AuthorizationError::Unavailable);
        }
        if !response.status().is_success() {
            return Err(AuthorizationError::Refused);
        }
        let body = response
            .json::<Map<String, Value>>()
            .await
            .map_err(|_| AuthorizationError::Refused)?;
        Ok(body
            .get(verifier.email_field)
            .and_then(Value::as_str)
            .map(str::to_owned))
    }
}

#[derive(Deserialize)]
struct ResourcePage {
    items: Vec<Value>,
    #[serde(rename = "continue")]
    continue_: Option<String>,
}

/// The neutral Governor API surface for backend-owned authorization requests and terminal connection status.
#[derive(Clone)]
pub struct HttpAuthorizationControl {
    base_url: String,
    client: HttpClient,
}

impl HttpAuthorizationControl {
    #[must_use]
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into().trim_end_matches('/').to_owned(),
            client: HttpClient::new(),
        }
    }

    fn url(&self, segments: &[&str]) -> Result<Url, AuthorizationError> {
        let mut url = Url::parse(&self.base_url).map_err(|_| AuthorizationError::Refused)?;
        url.path_segments_mut()
            .map_err(|()| AuthorizationError::Refused)?
            .extend(segments);
        Ok(url)
    }

    fn authenticated(
        request: RequestBuilder,
        registration: &RegistrationSecret,
        request_id: &str,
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

    async fn put_status(
        &self,
        registration: &RegistrationSecret,
        kind: &str,
        id: &str,
        resource_version: &str,
        result: &str,
        status: Value,
    ) -> Result<(), AuthorizationError> {
        let url = self.url(&["api", "v1", "governor", "resources", kind, id, "status"])?;
        let update_id = format!("{id}-{resource_version}-{result}");
        let response = Self::authenticated(self.client.put(url), registration, &update_id)
            .json(&json!({
                "updateId": update_id,
                "resourceVersion": resource_version,
                "status": status,
            }))
            .send()
            .await
            .map_err(|_| AuthorizationError::Unavailable)?;
        if response.status().is_success() {
            Ok(())
        } else {
            Err(AuthorizationError::Unavailable)
        }
    }
}

impl AuthorizationControl for HttpAuthorizationControl {
    async fn resources(
        &self,
        registration: &RegistrationSecret,
    ) -> Result<Vec<Value>, AuthorizationError> {
        let mut items = Vec::new();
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
                &format!("{}-authorization-resources", registration.backend_id),
            )
            .send()
            .await
            .map_err(|_| AuthorizationError::Unavailable)?;
            if !response.status().is_success() {
                return Err(AuthorizationError::Unavailable);
            }
            let page = response
                .json::<ResourcePage>()
                .await
                .map_err(|_| AuthorizationError::Unavailable)?;
            items.extend(page.items);
            continue_token = page.continue_;
            if continue_token.is_none() {
                return Ok(items);
            }
        }
    }

    async fn report_awaiting_confirmation(
        &self,
        registration: &RegistrationSecret,
        request: &AuthorizationRequest,
        consent: &ConsentStart,
        now: &str,
    ) -> Result<(), AuthorizationError> {
        self.put_status(
            registration,
            "AuthorizationRequest",
            &request.id,
            &request.resource_version,
            "awaiting-confirmation",
            json!({
                "observedGeneration": request.generation,
                "phase": "AwaitingConfirmation",
                "authorizationUrl": consent.authorization_url,
                "sessionUri": consent.session_uri,
                "conditions": [{ "type": "AuthorizationReady", "status": "True",
                    "reason": "Continue in the provider window.", "lastTransitionTime": now }],
            }),
        )
        .await
    }

    async fn report_active(
        &self,
        registration: &RegistrationSecret,
        connection: &DelegatedConnection,
        now: &str,
    ) -> Result<(), AuthorizationError> {
        let mut status = json!({
            "observedGeneration": connection.generation,
            "phase": "Active",
            "credentialProviderRef": connection.credential_provider_ref,
            "targetRef": connection.target_ref,
            "conditions": [{ "type": "Authorized", "status": "True",
                "reason": "The consenting account matches the signed-in account.", "lastTransitionTime": now }],
        });
        if let Some(callback) = &connection.authorization_callback_url {
            status["authorizationCallbackUrl"] = json!(callback);
        }
        self.put_status(
            registration,
            "Connection",
            &connection.id,
            &connection.resource_version,
            "active",
            status,
        )
        .await
    }

    async fn report_failed(
        &self,
        registration: &RegistrationSecret,
        connection: &DelegatedConnection,
        reason: &str,
        now: &str,
    ) -> Result<(), AuthorizationError> {
        self.put_status(
            registration,
            "Connection",
            &connection.id,
            &connection.resource_version,
            "authorization-failed",
            json!({
                "observedGeneration": connection.generation,
                "phase": "Failed",
                "conditions": [{ "type": "Authorized", "status": "False",
                    "reason": reason, "lastTransitionTime": now }],
            }),
        )
        .await
    }
}
