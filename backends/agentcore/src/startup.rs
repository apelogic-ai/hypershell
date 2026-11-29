use serde::{Deserialize, Serialize};
use std::{env, error::Error, fmt, future::Future};

const CREDENTIAL_SECRET_ARN_ENV: &str = "HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN";

pub struct StartupConfig {
    credential_secret_arn: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistrationSecret {
    pub backend_credential: String,
    pub session_id: String,
    pub lease_generation: String,
    pub backend_id: String,
}

impl RegistrationSecret {
    pub fn from_json(source: &str) -> Result<Self, StartupError> {
        let value: Self = serde_json::from_str(source).map_err(|_| StartupError)?;
        if value.backend_credential.is_empty()
            || value.session_id.is_empty()
            || value.lease_generation.is_empty()
            || value.backend_id.is_empty()
        {
            return Err(StartupError);
        }
        Ok(value)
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
            .ok_or(StartupError)?;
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
    type Error: Error + Send + Sync + 'static;
    fn renew(
        &self,
        registration: &RegistrationSecret,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
}

pub async fn renew_registration<C>(
    registration: &RegistrationSecret,
    client: C,
) -> Result<(), StartupError>
where
    C: LeaseClient,
{
    client.renew(registration).await.map_err(|_| StartupError)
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
        .ok_or(StartupError)
}

#[derive(Clone, Copy, Debug)]
pub struct StartupError;

impl fmt::Display for StartupError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("The Governor startup credential is unavailable.")
    }
}

impl Error for StartupError {}
