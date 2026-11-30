use aws_config::BehaviorVersion;
use aws_sdk_bedrockagentcore::Client as RuntimeClient;
use aws_sdk_dynamodb::Client as DynamoClient;
use aws_sdk_secretsmanager::Client as SecretsClient;
use hypershell_agentcore::{
    aws::{AwsGovernorConfig, AwsGovernorEffects, HttpLeaseClient, SecretsManagerCredentialSource},
    governor::{RunInput, execute_durably},
    startup::{
        RegistrationInvocationResult, RegistrationSecret, StartupConfig, StartupMode,
        load_registration_credential, renew_registration, store_registration_secret,
    },
};
use hypershell_governor_core::{
    Driver, Governor, GovernorConfig, HttpControlPlane, SecretString,
    generated::RegistrationRequestCapabilities,
};
use lambda_runtime::{LambdaEvent, service_fn};
use serde_json::Value;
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
    let mode = StartupMode::from_value(env::var(MODE_ENV).ok().as_deref())?;
    let secrets = SecretsClient::new(&sdk_config);
    let secret_store = SecretsManagerCredentialSource(secrets);
    if mode == StartupMode::Register {
        let api_url = required_env(API_URL_ENV)?;
        let backend_identity = required_env(BACKEND_IDENTITY_ENV)?;
        return lambda_runtime::run(service_fn(move |_: LambdaEvent<Value>| {
            register(
                startup.clone(),
                secret_store.clone(),
                api_url.clone(),
                backend_identity.clone(),
            )
        }))
        .await;
    }
    if mode == StartupMode::Renew {
        let api_url = required_env(API_URL_ENV)?;
        return lambda_runtime::run(service_fn(move |_: LambdaEvent<Value>| {
            renew(startup.clone(), secret_store.clone(), api_url.clone())
        }))
        .await;
    }
    let stored = load_registration_credential(&startup, secret_store).await?;
    let registration = RegistrationSecret::from_json(&stored)?;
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

async fn register(
    startup: StartupConfig,
    secret_store: SecretsManagerCredentialSource,
    api_url: String,
    backend_identity: String,
) -> Result<RegistrationInvocationResult, lambda_runtime::Error> {
    let enrollment = load_registration_credential(&startup, secret_store.clone()).await?;
    let registered = Governor::new(
        GovernorConfig::new(
            api_url.clone(),
            SecretString::new(enrollment),
            backend_identity,
        ),
        AgentCoreDriver,
        HttpControlPlane::new(api_url)?,
    )
    .register()
    .await?;
    let registration = RegistrationSecret {
        backend_credential: registered.credential().expose().to_owned(),
        session_id: registered.session_id().to_owned(),
        lease_generation: registered.lease_generation().to_owned(),
        backend_id: registered.backend_id().to_owned(),
    };
    store_registration_secret(StartupMode::Register, &startup, &registration, secret_store).await?;
    Ok(registration.invocation_result())
}

async fn renew(
    startup: StartupConfig,
    secret_store: SecretsManagerCredentialSource,
    api_url: String,
) -> Result<(), lambda_runtime::Error> {
    let stored = load_registration_credential(&startup, secret_store).await?;
    let registration = RegistrationSecret::from_json(&stored)?;
    if let Err(error) = renew_registration(&registration, HttpLeaseClient::new(api_url)).await {
        eprintln!("{error}");
        return Err(error.into());
    }
    Ok(())
}

fn required_env(name: &str) -> Result<String, io::Error> {
    env::var(name)
        .ok()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| io::Error::other("Required Governor configuration is missing."))
}
