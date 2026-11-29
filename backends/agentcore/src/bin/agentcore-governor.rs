use aws_config::BehaviorVersion;
use aws_sdk_bedrockagentcore::Client as RuntimeClient;
use aws_sdk_dynamodb::Client as DynamoClient;
use aws_sdk_secretsmanager::Client as SecretsClient;
use hypershell_agentcore::{
    aws::{AwsGovernorConfig, AwsGovernorEffects, HttpLeaseClient, SecretsManagerCredentialSource},
    governor::{RunInput, execute_durably},
    startup::{
        RegistrationSecret, StartupConfig, load_registration_credential, renew_registration,
    },
};
use hypershell_governor_core::{
    Driver, Governor, GovernorConfig, HttpControlPlane, SecretString,
    generated::RegistrationRequestCapabilities,
};
use std::{env, io};

const RUNTIME_ARN_ENV: &str = "HYPERSHELL_RUNTIME_ARN";
const API_URL_ENV: &str = "HYPERSHELL_API_URL";
const AUTHORITY_TABLE_ENV: &str = "HYPERSHELL_AUTHORITY_TABLE";
const BACKEND_IDENTITY_ENV: &str = "HYPERSHELL_BACKEND_IDENTITY";
const MODE_ENV: &str = "HYPERSHELL_GOVERNOR_MODE";

struct AgentCoreDriver;

impl Driver for AgentCoreDriver {
    fn capabilities(&self) -> RegistrationRequestCapabilities {
        RegistrationRequestCapabilities::default()
    }
}

#[tokio::main]
async fn main() -> Result<(), lambda_runtime::Error> {
    aws_durable_execution_sdk::init_default_subscriber()?;
    let sdk_config = aws_config::load_defaults(BehaviorVersion::latest()).await;
    let startup = StartupConfig::from_env()?;
    let secrets = SecretsClient::new(&sdk_config);
    let stored =
        load_registration_credential(&startup, SecretsManagerCredentialSource(secrets.clone()))
            .await?;
    if env::var(MODE_ENV).ok().as_deref() == Some("register") {
        let api_url = required_env(API_URL_ENV)?;
        let registered = Governor::new(
            GovernorConfig::new(
                api_url.clone(),
                SecretString::new(stored),
                required_env(BACKEND_IDENTITY_ENV)?,
            ),
            AgentCoreDriver,
            HttpControlPlane::new(api_url)?,
        )
        .register()
        .await?;
        let result = RegistrationSecret {
            backend_credential: registered.credential().expose().to_owned(),
            session_id: registered.session_id().to_owned(),
            lease_generation: registered.lease_generation().to_owned(),
            backend_id: registered.backend_id().to_owned(),
        };
        secrets
            .put_secret_value()
            .secret_id(startup.credential_secret_arn())
            .secret_string(serde_json::to_string(&result)?)
            .send()
            .await?;
        return Ok(());
    }
    let registration = RegistrationSecret::from_json(&stored)?;
    if env::var(MODE_ENV).ok().as_deref() == Some("renew") {
        renew_registration(
            &registration,
            HttpLeaseClient::new(required_env(API_URL_ENV)?),
        )
        .await?;
        return Ok(());
    }
    let effects = AwsGovernorEffects::new(
        AwsGovernorConfig {
            authority_table: required_env(AUTHORITY_TABLE_ENV)?,
            api_base_url: required_env(API_URL_ENV)?,
            api_credential: registration.backend_credential,
            api_session: registration.session_id,
            lease_generation: registration.lease_generation,
            runtime_arn: required_env(RUNTIME_ARN_ENV)?,
        },
        DynamoClient::new(&sdk_config),
        RuntimeClient::new(&sdk_config),
    );
    aws_durable_execution_sdk::run(move |event: RunInput, context| {
        let effects = effects.clone();
        async move { execute_durably(event, context, effects).await }
    })
    .await
}

fn required_env(name: &str) -> Result<String, io::Error> {
    env::var(name)
        .ok()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| io::Error::other("Required Governor configuration is missing."))
}
