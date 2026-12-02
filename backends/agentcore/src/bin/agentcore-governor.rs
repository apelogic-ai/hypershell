use aws_config::BehaviorVersion;
use aws_sdk_bedrock::Client as BedrockClient;
use aws_sdk_bedrockagentcore::Client as RuntimeClient;
use aws_sdk_bedrockagentcorecontrol::Client as ControlClient;
use aws_sdk_dynamodb::Client as DynamoClient;
use aws_sdk_iam::Client as IamClient;
use aws_sdk_lambda::Client as LambdaClient;
use aws_sdk_secretsmanager::Client as SecretsClient;
use hypershell_agentcore::{
    AgentCoreDriver,
    aws::{
        AwsGovernorConfig, AwsGovernorEffects, DynamoGrantStore, EntryGatewayUpdater,
        HttpLeaseClient, SecretsManagerCredentialSource,
    },
    discovery::{
        AwsDiscoveryScanner, DiscoverySchedule, ExpectedInterceptors, HttpDiscoveryControl,
        run_discovery,
    },
    governor::{RunInput, execute_durably},
    grant_sync::{HttpFlowGrantClient, sync_flow_grants},
    startup::{
        RegistrationInvocationResult, RegistrationSecret, StartupConfig, StartupMode,
        load_registration_credential, register_handler, renew_registration,
    },
};
use hypershell_governor_core::{HttpControlPlane, authority::SystemClock};
use lambda_runtime::{LambdaEvent, service_fn};
use serde_json::Value;
use std::{env, io, sync::Arc, time::Instant};
use tokio::sync::Mutex;

const RUNTIME_ARN_ENV: &str = "HYPERSHELL_RUNTIME_ARN";
const RUNTIME_ARNS_ENV: &str = "HYPERSHELL_RUNTIME_ARNS";
const API_URL_ENV: &str = "HYPERSHELL_API_URL";
const AUTHORITY_TABLE_ENV: &str = "HYPERSHELL_AUTHORITY_TABLE";
const BACKEND_IDENTITY_ENV: &str = "HYPERSHELL_BACKEND_IDENTITY";
const MODE_ENV: &str = "HYPERSHELL_GOVERNOR_MODE";
const DISCOVERY_INTERVAL_ENV: &str = "HYPERSHELL_DISCOVERY_INTERVAL_MINUTES";
const INTERCEPTOR_ARN_ENV: &str = "HYPERSHELL_INTERCEPTOR_ARN";
const ADMISSION_INTERCEPTOR_ARN_ENV: &str = "HYPERSHELL_ADMISSION_INTERCEPTOR_ARN";
const ENTRY_GATEWAY_ID_ENV: &str = "HYPERSHELL_ENTRY_GATEWAY_ID";
const GRANT_TABLE_ENV: &str = "HYPERSHELL_GRANT_TABLE";
const GRANT_SNAPSHOT_VALID_FOR_ENV: &str = "HYPERSHELL_GRANT_SNAPSHOT_VALID_FOR_SECONDS";

#[derive(Clone)]
struct RenewalDiscovery {
    scanner: AwsDiscoveryScanner,
    control: HttpDiscoveryControl,
    schedule: Arc<Mutex<DiscoverySchedule>>,
    process_started: Instant,
    expected_interceptors: ExpectedInterceptors,
    grant_sync: Option<RenewalGrantSync>,
    entry_gateway: Option<RenewalEntryGateway>,
}

#[derive(Clone)]
struct RenewalGrantSync {
    client: HttpFlowGrantClient,
    store: DynamoGrantStore,
    runtime_arns: Vec<String>,
    valid_for_seconds: u64,
}

#[derive(Clone)]
struct RenewalEntryGateway {
    updater: EntryGatewayUpdater,
    gateway_id: String,
    interceptor_arn: String,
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
            invoke_register(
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
        let interval_minutes = env::var(DISCOVERY_INTERVAL_ENV)
            .unwrap_or_else(|_| "60".to_owned())
            .parse::<u64>()
            .map_err(|_| io::Error::other("Discovery configuration is invalid."))?;
        let expected_tool_interceptor_arn = env::var(INTERCEPTOR_ARN_ENV)
            .ok()
            .filter(|value| !value.is_empty());
        let expected_admission_interceptor_arn = env::var(ADMISSION_INTERCEPTOR_ARN_ENV)
            .ok()
            .filter(|value| !value.is_empty());
        let expected_interceptors = ExpectedInterceptors::new(
            expected_tool_interceptor_arn.as_deref(),
            expected_admission_interceptor_arn.as_deref(),
        );
        let grant_sync = renewal_grant_sync(&api_url, DynamoClient::new(&sdk_config))?;
        let entry_gateway = renewal_entry_gateway(
            ControlClient::new(&sdk_config),
            expected_admission_interceptor_arn.as_deref(),
        )?;
        let discovery = RenewalDiscovery {
            scanner: AwsDiscoveryScanner::new(
                ControlClient::new(&sdk_config),
                LambdaClient::new(&sdk_config),
                IamClient::new(&sdk_config),
                BedrockClient::new(&sdk_config),
            ),
            control: HttpDiscoveryControl::new(api_url.clone()),
            schedule: Arc::new(Mutex::new(DiscoverySchedule::new(interval_minutes))),
            process_started: Instant::now(),
            expected_interceptors,
            grant_sync,
            entry_gateway,
        };
        return lambda_runtime::run(service_fn(move |_: LambdaEvent<Value>| {
            invoke_renew(
                startup.clone(),
                secret_store.clone(),
                api_url.clone(),
                discovery.clone(),
            )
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

async fn invoke_register(
    startup: StartupConfig,
    secret_store: SecretsManagerCredentialSource,
    api_url: String,
    backend_identity: String,
) -> Result<RegistrationInvocationResult, lambda_runtime::Error> {
    let control_plane = HttpControlPlane::new(api_url.clone())?;
    Ok(register_handler(
        &startup,
        secret_store,
        api_url,
        backend_identity,
        AgentCoreDriver,
        control_plane,
    )
    .await?)
}

async fn invoke_renew(
    startup: StartupConfig,
    secret_store: SecretsManagerCredentialSource,
    api_url: String,
    discovery: RenewalDiscovery,
) -> Result<(), lambda_runtime::Error> {
    let stored = load_registration_credential(&startup, secret_store).await?;
    let registration = RegistrationSecret::from_json(&stored)?;
    if let Err(error) = renew_registration(&registration, HttpLeaseClient::new(api_url)).await {
        eprintln!("{error}");
        return Err(error.into());
    }
    if let Some(sync) = &discovery.grant_sync {
        for runtime_arn in &sync.runtime_arns {
            sync_flow_grants(
                &SystemClock,
                &registration,
                runtime_arn,
                sync.valid_for_seconds,
                &sync.client,
                &sync.store,
            )
            .await?;
        }
    }
    if let Some(entry_gateway) = &discovery.entry_gateway {
        entry_gateway
            .updater
            .enable_streaming_responses(&entry_gateway.gateway_id, &entry_gateway.interceptor_arn)
            .await?;
    }
    let mut schedule = discovery.schedule.lock().await;
    run_discovery(
        &mut schedule,
        discovery.process_started.elapsed(),
        &jiff::Timestamp::now().to_string(),
        &registration,
        &discovery.expected_interceptors,
        &discovery.scanner,
        &discovery.control,
    )
    .await?;
    Ok(())
}

fn renewal_entry_gateway(
    client: ControlClient,
    interceptor_arn: Option<&str>,
) -> Result<Option<RenewalEntryGateway>, io::Error> {
    let gateway_id = env::var(ENTRY_GATEWAY_ID_ENV)
        .ok()
        .filter(|value| !value.is_empty());
    match (gateway_id, interceptor_arn) {
        (None, None) => Ok(None),
        (Some(gateway_id), Some(interceptor_arn)) => Ok(Some(RenewalEntryGateway {
            updater: EntryGatewayUpdater::new(client),
            gateway_id,
            interceptor_arn: interceptor_arn.to_owned(),
        })),
        _ => Err(io::Error::other(
            "Entry Gateway response configuration is invalid.",
        )),
    }
}

fn renewal_grant_sync(
    api_url: &str,
    dynamo: DynamoClient,
) -> Result<Option<RenewalGrantSync>, io::Error> {
    let table = env::var(GRANT_TABLE_ENV)
        .ok()
        .filter(|value| !value.is_empty());
    let runtime_arns = env::var(RUNTIME_ARNS_ENV)
        .ok()
        .filter(|value| !value.is_empty());
    let valid_for_seconds = env::var(GRANT_SNAPSHOT_VALID_FOR_ENV)
        .ok()
        .filter(|value| !value.is_empty());
    match (table, runtime_arns, valid_for_seconds) {
        (None, None, None) => Ok(None),
        (Some(table), Some(runtime_arns), Some(valid_for_seconds)) => {
            let runtime_arns = serde_json::from_str::<Vec<String>>(&runtime_arns)
                .ok()
                .filter(|values| values.iter().all(|value| !value.is_empty()))
                .ok_or_else(|| io::Error::other("Grant sync configuration is invalid."))?;
            let valid_for_seconds = valid_for_seconds
                .parse::<u64>()
                .ok()
                .filter(|value| *value > 0)
                .ok_or_else(|| io::Error::other("Grant sync configuration is invalid."))?;
            Ok(Some(RenewalGrantSync {
                client: HttpFlowGrantClient::new(api_url),
                store: DynamoGrantStore::new(dynamo, table),
                runtime_arns,
                valid_for_seconds,
            }))
        }
        _ => Err(io::Error::other("Grant sync configuration is invalid.")),
    }
}

fn required_env(name: &str) -> Result<String, io::Error> {
    env::var(name)
        .ok()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| io::Error::other("Required Governor configuration is missing."))
}
