use aws_config::BehaviorVersion;
use aws_sdk_bedrockagentcore::Client as RuntimeClient;
use aws_sdk_dynamodb::Client as DynamoClient;
use hypershell_agentcore::{
    aws::{AwsGovernorConfig, AwsGovernorEffects},
    governor::{RunInput, execute_durably},
};
use std::{env, io};

const RUNTIME_ARN_ENV: &str = "HYPERSHELL_RUNTIME_ARN";
const API_URL_ENV: &str = "HYPERSHELL_API_URL";
const AUTHORITY_TABLE_ENV: &str = "HYPERSHELL_AUTHORITY_TABLE";
const API_CREDENTIAL_ENV: &str = "HYPERSHELL_GOVERNOR_CREDENTIAL";
const API_SESSION_ENV: &str = "HYPERSHELL_GOVERNOR_SESSION";
const LEASE_GENERATION_ENV: &str = "HYPERSHELL_GOVERNOR_LEASE_GENERATION";

#[tokio::main]
async fn main() -> Result<(), lambda_runtime::Error> {
    aws_durable_execution_sdk::init_default_subscriber()?;
    let sdk_config = aws_config::load_defaults(BehaviorVersion::latest()).await;
    let effects = AwsGovernorEffects::new(
        AwsGovernorConfig {
            authority_table: required_env(AUTHORITY_TABLE_ENV)?,
            api_base_url: required_env(API_URL_ENV)?,
            api_credential: required_env(API_CREDENTIAL_ENV)?,
            api_session: required_env(API_SESSION_ENV)?,
            lease_generation: required_env(LEASE_GENERATION_ENV)?,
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
