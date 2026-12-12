//! Governor registration orchestration and its driver/control-plane boundaries.

mod http;

pub mod authority;
pub mod envelope;
pub mod generated;
pub mod governance_graph;

use generated::{
    Backend, RegistrationRequest, RegistrationRequestCapabilities, RegistrationResponse,
};
use std::{borrow::Cow, env, fmt};
use zeroize::Zeroize;

pub use http::HttpControlPlane;

pub const PROTOCOL_VERSION: &str = "1";
pub const RESOURCE_API_VERSION: &str = "v0";

const API_BASE_URL_ENV: &str = "HYPERSHELL_API_BASE_URL";
const ENROLLMENT_TOKEN_ENV: &str = "HYPERSHELL_ENROLLMENT_TOKEN";
const BACKEND_IDENTITY_ENV: &str = "HYPERSHELL_BACKEND_IDENTITY";

#[derive(Clone)]
pub struct SecretString(String);

impl SecretString {
    #[must_use]
    pub fn new(value: String) -> Self {
        Self(value)
    }

    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for SecretString {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("<redacted>")
    }
}

impl Drop for SecretString {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

pub struct GovernorConfig {
    api_base_url: String,
    enrollment_token: SecretString,
    backend_instance_id: String,
}

impl GovernorConfig {
    #[must_use]
    pub fn new(
        api_base_url: String,
        enrollment_token: SecretString,
        backend_instance_id: String,
    ) -> Self {
        Self {
            api_base_url: api_base_url.trim_end_matches('/').to_owned(),
            enrollment_token,
            backend_instance_id,
        }
    }

    pub fn from_env() -> Result<Self, GovernorError> {
        Self::from_vars(|name| env::var(name).ok())
    }

    pub fn from_vars(mut value: impl FnMut(&str) -> Option<String>) -> Result<Self, GovernorError> {
        let api_base_url = required_config(&mut value, API_BASE_URL_ENV)?;
        let enrollment_token = required_config(&mut value, ENROLLMENT_TOKEN_ENV)?;
        let backend_instance_id = required_config(&mut value, BACKEND_IDENTITY_ENV)?;
        if !api_base_url.starts_with("http://") && !api_base_url.starts_with("https://") {
            return Err(GovernorError::configuration(
                "The API base URL must use HTTP or HTTPS.",
            ));
        }
        Ok(Self {
            api_base_url: api_base_url.trim_end_matches('/').to_owned(),
            enrollment_token: SecretString::new(enrollment_token),
            backend_instance_id,
        })
    }

    #[must_use]
    pub fn api_base_url(&self) -> &str {
        &self.api_base_url
    }

    #[must_use]
    pub fn enrollment_token(&self) -> &SecretString {
        &self.enrollment_token
    }

    #[must_use]
    pub fn backend_instance_id(&self) -> &str {
        &self.backend_instance_id
    }
}

fn required_config(
    value: &mut impl FnMut(&str) -> Option<String>,
    name: &str,
) -> Result<String, GovernorError> {
    value(name).filter(|item| !item.is_empty()).ok_or_else(|| {
        GovernorError::configuration(match name {
            API_BASE_URL_ENV => "The API base URL is not configured.",
            ENROLLMENT_TOKEN_ENV => "The enrollment credential is not configured.",
            BACKEND_IDENTITY_ENV => "The backend identity is not configured.",
            _ => "Governor configuration is incomplete.",
        })
    })
}

pub trait Driver: Send + Sync {
    fn capabilities(&self) -> RegistrationRequestCapabilities;
}

#[allow(async_fn_in_trait)]
pub trait ControlPlane: Send + Sync {
    async fn register(
        &self,
        enrollment_token: &SecretString,
        request: &RegistrationRequest,
    ) -> Result<RegistrationSession, GovernorError>;

    async fn read_backend(&self, session: &RegistrationSession) -> Result<Backend, GovernorError>;
}

#[derive(Clone)]
pub struct RegistrationSession {
    response: RegistrationResponse,
    credential: SecretString,
}

impl RegistrationSession {
    #[must_use]
    pub fn new(response: RegistrationResponse, credential: SecretString) -> Self {
        Self {
            response,
            credential,
        }
    }

    #[must_use]
    pub fn response(&self) -> &RegistrationResponse {
        &self.response
    }

    pub(crate) fn credential(&self) -> &SecretString {
        &self.credential
    }
}

pub struct Governor<D, C> {
    config: GovernorConfig,
    driver: D,
    control_plane: C,
}

impl<D, C> Governor<D, C>
where
    D: Driver,
    C: ControlPlane,
{
    #[must_use]
    pub fn new(config: GovernorConfig, driver: D, control_plane: C) -> Self {
        Self {
            config,
            driver,
            control_plane,
        }
    }

    pub async fn register(&self) -> Result<RegisteredBackend, GovernorError> {
        let request = RegistrationRequest {
            backend_encryption_keys: Vec::new(),
            capabilities: Some(self.driver.capabilities()),
            governor_version: Some(env!("CARGO_PKG_VERSION").to_owned()),
            instance_id: Some(self.config.backend_instance_id.clone()),
            lease_generation: Some("1".to_owned()),
            supported_protocol_versions: vec![PROTOCOL_VERSION.to_owned()],
            supported_resource_api_versions: vec![RESOURCE_API_VERSION.to_owned()],
        };
        let session = self
            .control_plane
            .register(self.config.enrollment_token(), &request)
            .await?;
        validate_registration(session.response(), self.config.backend_instance_id())?;
        let backend = self.control_plane.read_backend(&session).await?;
        validate_backend(session, &backend)
    }
}

fn validate_registration(
    response: &RegistrationResponse,
    expected_identity: &str,
) -> Result<(), GovernorError> {
    if response.selected_protocol_version.as_deref() != Some(PROTOCOL_VERSION)
        || response.selected_resource_api_version.as_deref() != Some(RESOURCE_API_VERSION)
    {
        return Err(GovernorError::unsupported_version(
            "The control plane selected an unsupported protocol version.",
        ));
    }
    if response.backend_id.as_deref().is_none_or(str::is_empty)
        || response.session_id.as_deref().is_none_or(str::is_empty)
        || response
            .lease_generation
            .as_deref()
            .is_none_or(str::is_empty)
    {
        return Err(GovernorError::protocol(
            "The registration response is incomplete.",
        ));
    }
    if expected_identity.is_empty() {
        return Err(GovernorError::configuration(
            "The backend identity is not configured.",
        ));
    }
    Ok(())
}

fn validate_backend(
    session: RegistrationSession,
    backend: &Backend,
) -> Result<RegisteredBackend, GovernorError> {
    let response = session.response();
    let backend_id = response
        .backend_id
        .as_deref()
        .ok_or_else(|| GovernorError::protocol("The registration response is incomplete."))?;
    if backend.metadata.id != backend_id {
        return Err(GovernorError::protocol(
            "The returned Backend does not match the registration.",
        ));
    }
    let generation = backend.metadata.generation.get();
    if generation != backend.status.observed_generation {
        return Err(GovernorError::protocol(
            "The returned Backend has not observed its current generation.",
        ));
    }
    Ok(RegisteredBackend {
        backend_id: backend_id.to_owned(),
        generation,
        observed_generation: backend.status.observed_generation,
        session,
    })
}

#[derive(Clone)]
pub struct RegisteredBackend {
    backend_id: String,
    generation: u64,
    observed_generation: u64,
    session: RegistrationSession,
}

impl fmt::Debug for RegisteredBackend {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("RegisteredBackend")
            .field("backend_id", &self.backend_id)
            .field("generation", &self.generation)
            .field("observed_generation", &self.observed_generation)
            .field("session_id", &self.session_id())
            .field("lease_generation", &self.lease_generation())
            .finish_non_exhaustive()
    }
}

impl PartialEq for RegisteredBackend {
    fn eq(&self, other: &Self) -> bool {
        self.backend_id == other.backend_id
            && self.generation == other.generation
            && self.observed_generation == other.observed_generation
            && self.session_id() == other.session_id()
            && self.lease_generation() == other.lease_generation()
    }
}

impl Eq for RegisteredBackend {}

impl RegisteredBackend {
    #[must_use]
    pub fn backend_id(&self) -> &str {
        &self.backend_id
    }

    #[must_use]
    pub fn generation(&self) -> u64 {
        self.generation
    }

    #[must_use]
    pub fn observed_generation(&self) -> u64 {
        self.observed_generation
    }

    #[must_use]
    pub fn credential(&self) -> &SecretString {
        &self.session.credential
    }

    #[must_use]
    pub fn session_id(&self) -> &str {
        self.session
            .response
            .session_id
            .as_deref()
            .unwrap_or_default()
    }

    #[must_use]
    pub fn lease_generation(&self) -> &str {
        self.session
            .response
            .lease_generation
            .as_deref()
            .unwrap_or_default()
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GovernorErrorKind {
    Authentication,
    Configuration,
    Protocol,
    Transport,
    UnsupportedVersion,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GovernorError {
    kind: GovernorErrorKind,
    code: Option<String>,
    message: Cow<'static, str>,
}

impl GovernorError {
    #[must_use]
    pub fn authentication(message: &'static str) -> Self {
        Self::new(GovernorErrorKind::Authentication, message)
    }

    #[must_use]
    pub fn configuration(message: &'static str) -> Self {
        Self::new(GovernorErrorKind::Configuration, message)
    }

    #[must_use]
    pub fn protocol(message: &'static str) -> Self {
        Self::new(GovernorErrorKind::Protocol, message)
    }

    #[must_use]
    pub fn transport(message: &'static str) -> Self {
        Self::new(GovernorErrorKind::Transport, message)
    }

    #[must_use]
    pub fn unsupported_version(message: &'static str) -> Self {
        Self::new(GovernorErrorKind::UnsupportedVersion, message)
    }

    const fn new(kind: GovernorErrorKind, message: &'static str) -> Self {
        Self {
            kind,
            code: None,
            message: Cow::Borrowed(message),
        }
    }

    fn with_response_details(mut self, code: Option<String>, message: Option<String>) -> Self {
        self.code = code.filter(|value| !value.is_empty());
        if let Some(message) = message.filter(|value| !value.is_empty()) {
            self.message = Cow::Owned(message);
        }
        self
    }

    #[must_use]
    pub fn code(&self) -> Option<&str> {
        self.code.as_deref()
    }

    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }

    #[must_use]
    pub fn is_authentication(&self) -> bool {
        self.kind == GovernorErrorKind::Authentication
    }

    #[must_use]
    pub fn is_protocol(&self) -> bool {
        self.kind == GovernorErrorKind::Protocol
    }

    #[must_use]
    pub fn is_unsupported_version(&self) -> bool {
        self.kind == GovernorErrorKind::UnsupportedVersion
    }
}

impl fmt::Display for GovernorError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for GovernorError {}
