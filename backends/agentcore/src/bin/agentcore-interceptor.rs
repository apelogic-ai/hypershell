use aws_config::BehaviorVersion;
use aws_sdk_dynamodb::Client as DynamoClient;
use aws_sdk_kms::{
    Client as KmsClient,
    types::{KeySpec, KeyUsageType, SigningAlgorithmSpec},
};
use hypershell_agentcore::{aws::DynamoAuthorityStore, interceptor::Interceptor};
use lambda_runtime::{Error, LambdaEvent, service_fn};
use serde_json::Value;
use std::{env, io, sync::Arc};

const AUTHORITY_TABLE_ENV: &str = "HYPERSHELL_AUTHORITY_TABLE";
const RUN_TOKEN_KEY_ID_ENV: &str = "HYPERSHELL_RUN_TOKEN_KEY_ID";

#[tokio::main]
async fn main() -> Result<(), Error> {
    lambda_runtime::tracing::init_default_subscriber();
    let key_id = required_env(RUN_TOKEN_KEY_ID_ENV)?;
    let table_name = required_env(AUTHORITY_TABLE_ENV)?;
    let sdk_config = aws_config::load_defaults(BehaviorVersion::latest()).await;
    let store = DynamoAuthorityStore::new(DynamoClient::new(&sdk_config), table_name);
    let public_key = load_public_key(&KmsClient::new(&sdk_config), &key_id).await?;
    let interceptor = Arc::new(
        Interceptor::new(key_id, public_key, store)
            .map_err(|_| io::Error::other("The interceptor configuration is invalid."))?,
    );
    lambda_runtime::run(service_fn(move |event: LambdaEvent<Value>| {
        let interceptor = Arc::clone(&interceptor);
        async move {
            interceptor
                .handle(event.payload)
                .await
                .map_err(|error| -> Error { Box::new(error) })
        }
    }))
    .await
}

async fn load_public_key(client: &KmsClient, key_id: &str) -> Result<Vec<u8>, io::Error> {
    let output = client
        .get_public_key()
        .key_id(key_id)
        .send()
        .await
        .map_err(|_| io::Error::other("The run token public key is unavailable."))?;
    if output.key_spec() != Some(&KeySpec::EccNistP256)
        || output.key_usage() != Some(&KeyUsageType::SignVerify)
        || !output
            .signing_algorithms()
            .contains(&SigningAlgorithmSpec::EcdsaSha256)
    {
        return Err(io::Error::other(
            "The run token key configuration is invalid.",
        ));
    }
    output
        .public_key
        .map(|key| key.into_inner())
        .filter(|key| !key.is_empty())
        .ok_or_else(|| io::Error::other("The run token public key is unavailable."))
}

fn required_env(name: &str) -> Result<String, io::Error> {
    env::var(name)
        .ok()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| io::Error::other("Required interceptor configuration is missing."))
}
