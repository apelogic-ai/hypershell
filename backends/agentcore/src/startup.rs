use hypershell_governor_core::{
    ControlPlane, Driver, Governor, GovernorConfig, GovernorError, SecretString,
};
use serde::{Deserialize, Serialize};
use std::{env, error::Error, fmt, future::Future};

const CREDENTIAL_SECRET_ARN_ENV: &str = "HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN";

#[derive(Clone)]
pub struct StartupConfig {
    credential_secret_arn: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StartupMode {
    Run,
    Register,
    Renew,
    /// The connection provisioner: it holds no control-plane credential and reads none.
    Provision,
}

impl StartupMode {
    pub fn from_value(value: Option<&str>) -> Result<Self, StartupError> {
        match value {
            None => Ok(Self::Run),
            Some("register") => Ok(Self::Register),
            Some("renew") => Ok(Self::Renew),
            Some("provision") => Ok(Self::Provision),
            Some(_) => Err(StartupError::InvalidConfiguration),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistrationSecret {
    pub backend_credential: String,
    pub session_id: String,
    pub lease_generation: String,
    pub backend_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistrationInvocationResult {
    backend_id: String,
}

impl RegistrationSecret {
    pub fn from_json(source: &str) -> Result<Self, StartupError> {
        let value: Self =
            serde_json::from_str(source).map_err(|_| StartupError::CredentialUnavailable)?;
        if value.backend_credential.is_empty()
            || value.session_id.is_empty()
            || value.lease_generation.is_empty()
            || value.backend_id.is_empty()
        {
            return Err(StartupError::CredentialUnavailable);
        }
        Ok(value)
    }

    #[must_use]
    pub fn invocation_result(&self) -> RegistrationInvocationResult {
        RegistrationInvocationResult {
            backend_id: self.backend_id.clone(),
        }
    }
}

impl StartupConfig {
    #[must_use]
    pub fn credential_secret_arn(&self) -> &str {
        &self.credential_secret_arn
    }

    pub fn from_env() -> Result<Self, StartupError> {
        Self::from_vars(|name| env::var(name).ok())
    }

    pub fn from_vars(mut value: impl FnMut(&str) -> Option<String>) -> Result<Self, StartupError> {
        let credential_secret_arn = value(CREDENTIAL_SECRET_ARN_ENV)
            .filter(|item| !item.is_empty())
            .ok_or(StartupError::CredentialUnavailable)?;
        Ok(Self {
            credential_secret_arn,
        })
    }
}

pub trait CredentialSource: Clone + Send + Sync {
    type Error: Error + Send + Sync + 'static;

    fn read_secret(
        &self,
        secret_arn: &str,
    ) -> impl Future<Output = Result<String, Self::Error>> + Send;
}

pub trait LeaseClient: Clone + Send + Sync {
    fn renew(
        &self,
        registration: &RegistrationSecret,
    ) -> impl Future<Output = Result<(), LeaseRenewalError>> + Send;
}

pub trait RegistrationSecretWriter: Clone + Send + Sync {
    type Error: Error + Send + Sync + 'static;

    fn write_secret(
        &self,
        secret_arn: &str,
        value: &str,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
}

pub async fn register_handler<S, D, C>(
    config: &StartupConfig,
    secret_store: S,
    api_url: String,
    backend_identity: String,
    driver: D,
    control_plane: C,
) -> Result<RegistrationInvocationResult, StartupHandlerError>
where
    S: CredentialSource + RegistrationSecretWriter,
    D: Driver,
    C: ControlPlane,
{
    let enrollment = load_registration_credential(config, secret_store.clone()).await?;
    // Registration runs on every first apply, including the next apply of an install that already
    // registered. A secret that already holds the account credential is never sent as a code again.
    if let Ok(registration) = RegistrationSecret::from_json(&enrollment) {
        return Ok(registration.invocation_result());
    }
    // An enrollment code is never JSON. Anything that looks like a registration but isn't a complete one
    // (partly written or corrupted, possibly holding the live credential) is refused here, never sent.
    if enrollment.trim_start().starts_with('{') {
        return Err(StartupError::IncompleteRegistration.into());
    }
    // Only an enrollment code is ever sent to register; every enrollment path issues enr_ tokens.
    if !enrollment.starts_with("enr_") {
        return Err(StartupError::NotAnEnrollmentCode.into());
    }
    let registered = Governor::new(
        GovernorConfig::new(api_url, SecretString::new(enrollment), backend_identity),
        driver,
        control_plane,
    )
    .register()
    .await?;
    let registration = RegistrationSecret {
        backend_credential: registered.credential().expose().to_owned(),
        session_id: registered.session_id().to_owned(),
        lease_generation: registered.lease_generation().to_owned(),
        backend_id: registered.backend_id().to_owned(),
    };
    store_registration_secret(StartupMode::Register, config, &registration, secret_store).await?;
    Ok(registration.invocation_result())
}

pub async fn renew_handler<S, C>(
    config: &StartupConfig,
    secret_store: S,
    client: C,
) -> Result<(), StartupHandlerError>
where
    S: CredentialSource,
    C: LeaseClient,
{
    let stored = load_registration_credential(config, secret_store).await?;
    let registration = RegistrationSecret::from_json(&stored)?;
    renew_registration(&registration, client).await?;
    Ok(())
}

pub async fn renew_registration<C>(
    registration: &RegistrationSecret,
    client: C,
) -> Result<(), LeaseRenewalError>
where
    C: LeaseClient,
{
    client.renew(registration).await
}

pub async fn store_registration_secret<W>(
    mode: StartupMode,
    config: &StartupConfig,
    registration: &RegistrationSecret,
    writer: W,
) -> Result<(), StartupError>
where
    W: RegistrationSecretWriter,
{
    if mode != StartupMode::Register {
        return Err(StartupError::SecretWriteNotAllowed);
    }
    let value =
        serde_json::to_string(registration).map_err(|_| StartupError::SecretWriteUnavailable)?;
    writer
        .write_secret(config.credential_secret_arn(), &value)
        .await
        .map_err(|_| StartupError::SecretWriteUnavailable)
}

pub async fn load_registration_credential<S>(
    config: &StartupConfig,
    source: S,
) -> Result<String, StartupError>
where
    S: CredentialSource,
{
    source
        .read_secret(&config.credential_secret_arn)
        .await
        .ok()
        .filter(|value| !value.is_empty())
        .ok_or(StartupError::CredentialUnavailable)
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum LeaseRenewalError {
    SessionFenced {
        status: u16,
        code: String,
    },
    Unavailable {
        status: Option<u16>,
        code: Option<String>,
    },
}

impl fmt::Display for LeaseRenewalError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::SessionFenced { status, code } => {
                write!(
                    formatter,
                    "A newer Governor registration has replaced this one. API returned HTTP {status} ({code})."
                )
            }
            Self::Unavailable {
                status: Some(status),
                code: Some(code),
            } => {
                write!(
                    formatter,
                    "The Governor lease could not be renewed. API returned HTTP {status} ({code})."
                )
            }
            Self::Unavailable {
                status: Some(status),
                code: None,
            } => {
                write!(
                    formatter,
                    "The Governor lease could not be renewed. API returned HTTP {status}."
                )
            }
            Self::Unavailable { status: None, .. } => {
                formatter.write_str("The Governor lease could not be renewed.")
            }
        }
    }
}

impl Error for LeaseRenewalError {}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StartupHandlerError {
    Startup(StartupError),
    Governor(GovernorError),
    Renewal(LeaseRenewalError),
}

impl fmt::Display for StartupHandlerError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Startup(error) => error.fmt(formatter),
            Self::Governor(error) => error.fmt(formatter),
            Self::Renewal(error) => error.fmt(formatter),
        }
    }
}

impl Error for StartupHandlerError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Startup(error) => Some(error),
            Self::Governor(error) => Some(error),
            Self::Renewal(error) => Some(error),
        }
    }
}

impl From<StartupError> for StartupHandlerError {
    fn from(error: StartupError) -> Self {
        Self::Startup(error)
    }
}

impl From<GovernorError> for StartupHandlerError {
    fn from(error: GovernorError) -> Self {
        Self::Governor(error)
    }
}

impl From<LeaseRenewalError> for StartupHandlerError {
    fn from(error: LeaseRenewalError) -> Self {
        Self::Renewal(error)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StartupError {
    CredentialUnavailable,
    IncompleteRegistration,
    NotAnEnrollmentCode,
    InvalidConfiguration,
    SecretWriteNotAllowed,
    SecretWriteUnavailable,
}

impl fmt::Display for StartupError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::CredentialUnavailable => {
                formatter.write_str("The Governor startup credential is unavailable.")
            }
            Self::IncompleteRegistration => formatter.write_str(
                "The credential secret holds an incomplete registration; replace it with a new enrollment code.",
            ),
            Self::NotAnEnrollmentCode => formatter.write_str(
                "The credential secret holds no enrollment code; put the code from the Register page in it.",
            ),
            Self::InvalidConfiguration => {
                formatter.write_str("The Governor startup configuration is invalid.")
            }
            Self::SecretWriteNotAllowed => {
                formatter.write_str("This Governor mode cannot replace the registration secret.")
            }
            Self::SecretWriteUnavailable => {
                formatter.write_str("The Governor registration secret could not be stored.")
            }
        }
    }
}

impl Error for StartupError {}
