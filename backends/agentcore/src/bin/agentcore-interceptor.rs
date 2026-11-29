use aws_config::BehaviorVersion;
use aws_sdk_dynamodb::Client as DynamoClient;
use hypershell_agentcore::{aws::DynamoAuthorityStore, interceptor::Interceptor};
use lambda_runtime::{Error, LambdaEvent, service_fn};
use serde_json::Value;
use std::{env, io, sync::Arc};

const BACKEND_ID_ENV: &str = "HYPERSHELL_BACKEND_ID";
const AUTHORITY_KEYS_ENV: &str = "HYPERSHELL_AUTHORITY_KEYS";
const AUTHORITY_TABLE_ENV: &str = "HYPERSHELL_AUTHORITY_TABLE";

#[tokio::main]
async fn main() -> Result<(), Error> {
    lambda_runtime::tracing::init_default_subscriber();
    let backend_id = required_env(BACKEND_ID_ENV)?;
    let authority_keys = required_env(AUTHORITY_KEYS_ENV)?;
    let table_name = required_env(AUTHORITY_TABLE_ENV)?;
    let sdk_config = aws_config::load_defaults(BehaviorVersion::latest()).await;
    let store = DynamoAuthorityStore::new(DynamoClient::new(&sdk_config), table_name);
    let interceptor = Arc::new(
        Interceptor::new(backend_id, &authority_keys, store)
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

fn required_env(name: &str) -> Result<String, io::Error> {
    env::var(name)
        .ok()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| io::Error::other("Required interceptor configuration is missing."))
}
