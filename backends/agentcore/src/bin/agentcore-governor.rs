use aws_config::BehaviorVersion;
use aws_sdk_bedrock::Client as BedrockClient;
use aws_sdk_bedrockagentcore::Client as RuntimeClient;
use aws_sdk_bedrockagentcorecontrol::Client as ControlClient;
use aws_sdk_dynamodb::Client as DynamoClient;
use aws_sdk_ec2::Client as Ec2Client;
use aws_sdk_iam::Client as IamClient;
use aws_sdk_kms::Client as KmsClient;
use aws_sdk_lambda::Client as LambdaClient;
use aws_sdk_secretsmanager::Client as SecretsClient;
use hypershell_agentcore::{
    AgentCoreDriver,
    approval::{HttpApprovalRecordClient, complete_renewal, sync_approval_records},
    aws::{
        AwsGovernorConfig, AwsGovernorEffects, DynamoAuthorityStore, DynamoGrantStore,
        EntryGatewayUpdater, HeartbeatReport, HttpLeaseClient, PublishedEncryptionKey,
        SecretsManagerCredentialSource,
    },
    connection_provisioning::{
        HttpConnectionControl, KmsDataKeyUnwrapper, LambdaProvisioner, ProvisionerOutcome,
        ProvisionerRequest, delete_connection, provision, sync_connections,
    },
    connection_recipe::{NoStore, Recipe, configured_recipes, connection_declarations},
    connection_store::{AwsConnectionProviderCleanup, AwsConnectionStore},
    connection_value::ValueLimits,
    delegated_authorization::{
        AgentCoreAuthorizationVault, HttpAuthorizationControl, HttpConsenterVerifier,
        sync_authorizations,
    },
    discovery::{
        AwsDiscoveryScanner, DiscoverySchedule, ExpectedInterceptors, HttpDiscoveryControl,
        PrivateNetworkBoundary, run_discovery,
    },
    governor::{RunInput, execute_durably},
    grant_sync::{HttpFlowGrantClient, sync_flow_grants},
    held_run::{HttpHeldRunReporter, report_held_runs},
    run_admission_report::{HttpAdmittedRunReporter, report_admitted_runs},
    run_stop::{AwsRunCanceller, HttpRunStopControl, reconcile_run_stops},
    startup::{
        RegistrationInvocationResult, RegistrationSecret, StartupConfig, StartupMode,
        load_registration_credential, register_handler, renew_registration,
    },
    test_run::{AwsTestRunInvoker, HttpTestRunControl, reconcile_test_runs},
};
use hypershell_governor_core::{
    HttpControlPlane,
    authority::{AuthorityKeySet, AuthorityVerifier, SystemClock, normalize_iam_principal},
};
use lambda_runtime::{LambdaEvent, service_fn};
use serde_json::Value;
use std::{env, io, sync::Arc, time::Instant};
use tokio::sync::Mutex;

const RUNTIME_ARN_ENV: &str = "HYPERSHELL_RUNTIME_ARN";
const RUNTIME_ARNS_ENV: &str = "HYPERSHELL_RUNTIME_ARNS";
const API_URL_ENV: &str = "HYPERSHELL_API_URL";
const AUTHORITY_TABLE_ENV: &str = "HYPERSHELL_AUTHORITY_TABLE";
const AUTHORITY_KEYS_ENV: &str = "HYPERSHELL_AUTHORITY_KEYS";
const BACKEND_IDENTITY_ENV: &str = "HYPERSHELL_BACKEND_IDENTITY";
const MODE_ENV: &str = "HYPERSHELL_GOVERNOR_MODE";
const GOVERNOR_VERSION_ENV: &str = "HYPERSHELL_GOVERNOR_VERSION";
const GOVERNOR_PROFILE_ENV: &str = "HYPERSHELL_GOVERNOR_PROFILE";
const CONNECTION_ENCRYPTION_KEYS_ENV: &str = "HYPERSHELL_CONNECTION_ENCRYPTION_KEYS";
const CONNECTION_PROVISIONER_FUNCTION_ENV: &str = "HYPERSHELL_CONNECTION_PROVISIONER_FUNCTION";
const CONNECTION_PROVISIONER_NETWORK_ENV: &str = "HYPERSHELL_CONNECTION_PROVISIONER_NETWORK";
// The systems the install is set up to provision, as its deployment says; and where their resources go.
const CONNECTION_RECIPES_ENV: &str = "HYPERSHELL_CONNECTION_RECIPES";
const CONNECTION_GATEWAY_ID_ENV: &str = "HYPERSHELL_CONNECTION_GATEWAY_ID";
const CONNECTION_NAME_PREFIX_ENV: &str = "HYPERSHELL_CONNECTION_NAME_PREFIX";
const CONNECTION_AUTHORIZATION_WORKLOAD_ENV: &str = "HYPERSHELL_CONNECTION_AUTHORIZATION_WORKLOAD";
const CONNECTION_AUTHORIZATION_RETURN_URL_ENV: &str =
    "HYPERSHELL_CONNECTION_AUTHORIZATION_RETURN_URL";
const DISCOVERY_INTERVAL_ENV: &str = "HYPERSHELL_DISCOVERY_INTERVAL_MINUTES";
const INTERCEPTOR_ARN_ENV: &str = "HYPERSHELL_INTERCEPTOR_ARN";
const ADMISSION_INTERCEPTOR_ARN_ENV: &str = "HYPERSHELL_ADMISSION_INTERCEPTOR_ARN";
const ENTRY_GATEWAY_ID_ENV: &str = "HYPERSHELL_ENTRY_GATEWAY_ID";
const ENTRY_GATEWAY_ARN_ENV: &str = "HYPERSHELL_ENTRY_GATEWAY_ARN";
const ENTRY_GATEWAY_URL_ENV: &str = "HYPERSHELL_ENTRY_GATEWAY_URL";
const DNS_SUFFIX_ENV: &str = "HYPERSHELL_AWS_DNS_SUFFIX";
const GRANT_TABLE_ENV: &str = "HYPERSHELL_GRANT_TABLE";
const GRANT_SNAPSHOT_VALID_FOR_ENV: &str = "HYPERSHELL_GRANT_SNAPSHOT_VALID_FOR_SECONDS";
const PRIVATE_NETWORK_VPC_ENV: &str = "HYPERSHELL_PRIVATE_NETWORK_VPC_ID";
const RUN_CANCEL_URL_ENV: &str = "HYPERSHELL_RUN_CANCEL_URL";
const VALIDATE_PRIVATE_NETWORK_OPERATION: &str = "validatePrivateNetwork";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum RenewalOperation {
    Renew,
    ValidatePrivateNetwork,
}

#[derive(Clone)]
struct RenewalDiscovery {
    lease: HttpLeaseClient,
    scanner: AwsDiscoveryScanner,
    control: HttpDiscoveryControl,
    schedule: Arc<Mutex<DiscoverySchedule>>,
    process_started: Instant,
    expected_interceptors: ExpectedInterceptors,
    grant_sync: Option<RenewalGrantSync>,
    entry_gateway: Option<RenewalEntryGateway>,
    held_reports: Option<RenewalHeldReports>,
    admission_reports: Option<RenewalAdmissionReports>,
    approval_sync: Option<RenewalApprovalSync>,
    connections: Option<RenewalConnections>,
    authorization: Option<RenewalAuthorization>,
    run_stops: Option<RenewalRunStops>,
    test_runs: Option<RenewalTestRuns>,
}

#[derive(Clone)]
struct RenewalRunStops {
    control: HttpRunStopControl,
    canceller: AwsRunCanceller,
}

#[derive(Clone)]
struct RenewalTestRuns {
    control: HttpTestRunControl,
    invoker: AwsTestRunInvoker,
    principal: String,
}

#[derive(Clone)]
struct RenewalConnections {
    control: HttpConnectionControl,
    provisioner: LambdaProvisioner,
}

#[derive(Clone)]
struct RenewalAuthorization {
    control: HttpAuthorizationControl,
    vault: AgentCoreAuthorizationVault,
    verifier: HttpConsenterVerifier,
    recipes: Vec<Recipe>,
    return_url: String,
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

#[derive(Clone)]
struct RenewalAdmissionReports {
    reporter: HttpAdmittedRunReporter,
    store: DynamoAuthorityStore,
}

#[derive(Clone)]
struct RenewalHeldReports {
    reporter: HttpHeldRunReporter,
    store: DynamoAuthorityStore,
}

#[derive(Clone)]
struct RenewalApprovalSync {
    client: HttpApprovalRecordClient,
    store: DynamoAuthorityStore,
    keys: AuthorityKeySet,
}

#[tokio::main]
async fn main() -> Result<(), lambda_runtime::Error> {
    aws_durable_execution_sdk::init_default_subscriber()?;
    let sdk_config = aws_config::load_defaults(BehaviorVersion::latest()).await;
    let mode = StartupMode::from_value(env::var(MODE_ENV).ok().as_deref())?;
    // Decided before anything reads the control-plane credential's location: the provisioner is given none.
    if mode == StartupMode::Provision {
        let keys = HeartbeatReport::default()
            .with_connection_keys(env::var(CONNECTION_ENCRYPTION_KEYS_ENV).ok().as_deref())
            .encryption_keys
            .unwrap_or_default();
        let unwrapper = KmsDataKeyUnwrapper::new(KmsClient::new(&sdk_config));
        // Recipes need somewhere to make their resources. An install that names no gateway or prefix has
        // none, whatever recipes it lists, and every request is answered "no template".
        let target = env::var(CONNECTION_GATEWAY_ID_ENV)
            .ok()
            .filter(|value| !value.is_empty())
            .zip(
                env::var(CONNECTION_NAME_PREFIX_ENV)
                    .ok()
                    .filter(|value| !value.is_empty()),
            );
        let recipes = match &target {
            Some(_) => configured_recipes(env::var(CONNECTION_RECIPES_ENV).ok().as_deref()),
            None => Vec::new(),
        };
        let setup = target.map(|(gateway_id, prefix)| {
            let store = AwsConnectionStore::new(
                SecretsClient::new(&sdk_config),
                ControlClient::new(&sdk_config),
                gateway_id,
                prefix.clone(),
            );
            (store, prefix)
        });
        return lambda_runtime::run(service_fn(move |event: LambdaEvent<ProvisionerRequest>| {
            invoke_provisioner(
                event.payload,
                keys.clone(),
                unwrapper.clone(),
                recipes.clone(),
                setup.clone(),
            )
        }))
        .await;
    }
    let startup = StartupConfig::from_env()?;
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
        let test_runs = renewal_test_runs(&api_url, &sdk_config).await?;
        let grant_sync = renewal_grant_sync(&api_url, DynamoClient::new(&sdk_config))?;
        let entry_gateway = renewal_entry_gateway(
            ControlClient::new(&sdk_config),
            expected_admission_interceptor_arn.as_deref(),
        )?;
        let connection_provisioner_network = env::var(CONNECTION_PROVISIONER_NETWORK_ENV)
            .ok()
            .filter(|value| !value.is_empty());
        let connection_authorization_workload = env::var(CONNECTION_AUTHORIZATION_WORKLOAD_ENV)
            .ok()
            .filter(|value| !value.is_empty());
        let connection_authorization_return_url = env::var(CONNECTION_AUTHORIZATION_RETURN_URL_ENV)
            .ok()
            .filter(|value| !value.is_empty());
        let mut scanner = AwsDiscoveryScanner::new(
            ControlClient::new(&sdk_config),
            LambdaClient::new(&sdk_config),
            IamClient::new(&sdk_config),
            BedrockClient::new(&sdk_config),
        )
        .with_connection_provisioner_network(connection_provisioner_network.as_deref())
        .with_release(env::var(GOVERNOR_VERSION_ENV).ok().as_deref());
        if let Some(private_network) = renewal_private_network()? {
            scanner = scanner.with_private_network(private_network, Ec2Client::new(&sdk_config));
        }
        let discovery = RenewalDiscovery {
            lease: HttpLeaseClient::new(api_url.clone()).with_report(
                HeartbeatReport::from_values(
                    env::var(GOVERNOR_VERSION_ENV).ok(),
                    env::var(GOVERNOR_PROFILE_ENV).ok(),
                )
                .with_invoker_principal(test_runs.as_ref().map(|runs| runs.principal.as_str()))
                .with_connection_keys(env::var(CONNECTION_ENCRYPTION_KEYS_ENV).ok().as_deref())
                // Declared only with a provisioner to hand values to.
                .with_connection_kinds(
                    env::var(CONNECTION_PROVISIONER_FUNCTION_ENV)
                        .ok()
                        .filter(|value| !value.is_empty())
                        .map(|_| {
                            let mut recipes = configured_recipes(
                                env::var(CONNECTION_RECIPES_ENV).ok().as_deref(),
                            );
                            if connection_authorization_return_url.is_none()
                                || connection_authorization_workload.is_none()
                            {
                                recipes.retain(|recipe| recipe.template.mode != "delegated");
                            }
                            connection_declarations(&recipes)
                        })
                        .unwrap_or_default(),
                )
                .with_connection_provisioner_network(connection_provisioner_network.as_deref()),
            ),
            scanner,
            control: HttpDiscoveryControl::new(api_url.clone()),
            schedule: Arc::new(Mutex::new(DiscoverySchedule::new(interval_minutes))),
            process_started: Instant::now(),
            expected_interceptors,
            grant_sync,
            entry_gateway,
            held_reports: renewal_held_reports(&api_url, DynamoClient::new(&sdk_config)),
            admission_reports: renewal_admission_reports(&api_url, DynamoClient::new(&sdk_config)),
            connections: env::var(CONNECTION_PROVISIONER_FUNCTION_ENV)
                .ok()
                .filter(|value| !value.is_empty())
                .map(|function| RenewalConnections {
                    control: HttpConnectionControl::new(api_url.clone()),
                    provisioner: LambdaProvisioner::new(LambdaClient::new(&sdk_config), function),
                }),
            authorization: connection_authorization_workload
                .zip(connection_authorization_return_url)
                .zip(
                    env::var(CONNECTION_NAME_PREFIX_ENV)
                        .ok()
                        .filter(|value| !value.is_empty()),
                )
                .map(|((workload, return_url), prefix)| RenewalAuthorization {
                    control: HttpAuthorizationControl::new(api_url.clone()),
                    vault: AgentCoreAuthorizationVault::new(
                        RuntimeClient::new(&sdk_config),
                        AwsConnectionProviderCleanup::new(ControlClient::new(&sdk_config), prefix),
                        workload,
                    ),
                    verifier: HttpConsenterVerifier::new(),
                    recipes: configured_recipes(env::var(CONNECTION_RECIPES_ENV).ok().as_deref()),
                    return_url,
                }),
            approval_sync: renewal_approval_sync(&api_url, DynamoClient::new(&sdk_config))?,
            run_stops: renewal_run_stops(&api_url, &sdk_config)?,
            test_runs,
        };
        return lambda_runtime::run(service_fn(move |event: LambdaEvent<Value>| {
            invoke_renew(
                startup.clone(),
                secret_store.clone(),
                discovery.clone(),
                event.payload,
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
    discovery: RenewalDiscovery,
    invocation: Value,
) -> Result<(), lambda_runtime::Error> {
    if renewal_operation(&invocation) == RenewalOperation::ValidatePrivateNetwork {
        discovery.scanner.validate_private_network().await?;
        return Ok(());
    }
    let stored = load_registration_credential(&startup, secret_store).await?;
    let registration = RegistrationSecret::from_json(&stored)?;
    if let Err(error) = renew_registration(&registration, discovery.lease.clone()).await {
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
    if let Some(run_stops) = &discovery.run_stops {
        reconcile_run_stops(
            &registration,
            &jiff::Timestamp::now().to_string(),
            &run_stops.control,
            &run_stops.canceller,
        )
        .await?;
    }
    if let Some(test_runs) = &discovery.test_runs {
        reconcile_test_runs(
            &registration,
            &test_runs.principal,
            &test_runs.control,
            &test_runs.invoker,
        )
        .await?;
    }
    if let Some(entry_gateway) = &discovery.entry_gateway {
        entry_gateway
            .updater
            .enable_streaming_responses(&entry_gateway.gateway_id, &entry_gateway.interceptor_arn)
            .await?;
    }
    if let Some(held_reports) = &discovery.held_reports {
        report_held_runs(
            &SystemClock,
            &registration,
            &held_reports.store,
            &held_reports.reporter,
        )
        .await?;
    }
    // Runs the entry admitted reach the control plane from here, never from the run path. A run that cannot be
    // reported now is tried again next time and never ends the renewal.
    if let Some(admission_reports) = &discovery.admission_reports
        && let Err(error) = report_admitted_runs(
            &registration,
            discovery
                .test_runs
                .as_ref()
                .map(|test_runs| test_runs.principal.as_str()),
            &admission_reports.store,
            &admission_reports.reporter,
        )
        .await
    {
        eprintln!("{error}");
    }
    let mut schedule = discovery.schedule.lock().await;
    let discovery_result = run_discovery(
        &mut schedule,
        discovery.process_started.elapsed(),
        &jiff::Timestamp::now().to_string(),
        &registration,
        &discovery.expected_interceptors,
        &discovery.scanner,
        &discovery.control,
    )
    .await
    .map(|outcome| println!("renewal heartbeat=ok {outcome}"))
    .map_err(|error| -> lambda_runtime::Error { error.into() });
    drop(schedule);

    complete_renewal(discovery_result, async {
        // Connections first and to the end, so a failure here does not hold back approval records.
        let connections = match &discovery.connections {
            Some(connections) => sync_connections(
                &registration,
                &connections.control,
                &connections.provisioner,
                &jiff::Timestamp::now().to_string(),
            )
            .await
            .map_err(lambda_runtime::Error::from),
            None => Ok(()),
        };
        let authorization = match &discovery.authorization {
            Some(authorization) => sync_authorizations(
                &registration,
                &authorization.control,
                &authorization.vault,
                &authorization.verifier,
                &authorization.recipes,
                &authorization.return_url,
                &jiff::Timestamp::now().to_string(),
            )
            .await
            .map_err(lambda_runtime::Error::from),
            None => Ok(()),
        };
        if let Some(sync) = &discovery.approval_sync {
            let verifier = AuthorityVerifier::new(
                sync.keys.clone(),
                SystemClock,
                registration.backend_id.clone(),
            )?;
            sync_approval_records(
                &SystemClock,
                &verifier,
                &registration,
                &sync.client,
                &sync.store,
            )
            .await?;
        }
        connections.and(authorization)
    })
    .await
}

// One request, one line in the log: the connection's ID and how it ended. Never the request.
async fn invoke_provisioner(
    request: ProvisionerRequest,
    keys: Vec<PublishedEncryptionKey>,
    unwrapper: KmsDataKeyUnwrapper,
    recipes: Vec<Recipe>,
    setup: Option<(AwsConnectionStore, String)>,
) -> Result<ProvisionerOutcome, lambda_runtime::Error> {
    match request {
        ProvisionerRequest::Provision(request) => {
            let now = u64::try_from(jiff::Timestamp::now().as_second())
                .map_err(|_| io::Error::other("The clock is invalid."))?;
            let limits = ValueLimits::contract();
            let outcome = match &setup {
                Some((store, prefix)) => {
                    provision(
                        &request, now, &limits, &keys, &recipes, &unwrapper, store, prefix,
                    )
                    .await
                }
                None => {
                    provision(&request, now, &limits, &keys, &[], &unwrapper, &NoStore, "").await
                }
            };
            println!("{}", outcome.log_line(&request.connection_id));
            Ok(ProvisionerOutcome::Provision(outcome))
        }
        ProvisionerRequest::Delete(request) => {
            let outcome = match &setup {
                Some((store, prefix)) => delete_connection(&request, store, prefix).await,
                None => delete_connection(&request, &NoStore, "").await,
            };
            println!("{}", outcome.log_line(&request.connection_id));
            Ok(ProvisionerOutcome::Delete(outcome))
        }
    }
}

fn renewal_admission_reports(
    api_url: &str,
    dynamo: DynamoClient,
) -> Option<RenewalAdmissionReports> {
    let table_name = env::var(AUTHORITY_TABLE_ENV)
        .ok()
        .filter(|value| !value.is_empty())?;
    Some(RenewalAdmissionReports {
        reporter: HttpAdmittedRunReporter::new(api_url),
        store: DynamoAuthorityStore::new(dynamo, table_name),
    })
}

fn renewal_held_reports(api_url: &str, dynamo: DynamoClient) -> Option<RenewalHeldReports> {
    let table_name = env::var(AUTHORITY_TABLE_ENV)
        .ok()
        .filter(|value| !value.is_empty())?;
    Some(RenewalHeldReports {
        reporter: HttpHeldRunReporter::new(api_url),
        store: DynamoAuthorityStore::new(dynamo, table_name),
    })
}

fn renewal_run_stops(
    api_url: &str,
    config: &aws_config::SdkConfig,
) -> Result<Option<RenewalRunStops>, io::Error> {
    let Some(function_url) = env::var(RUN_CANCEL_URL_ENV)
        .ok()
        .filter(|value| !value.is_empty())
    else {
        return Ok(None);
    };
    Ok(Some(RenewalRunStops {
        control: HttpRunStopControl::new(api_url),
        canceller: AwsRunCanceller::new(config, function_url)
            .map_err(|_| io::Error::other("Run stop configuration is invalid."))?,
    }))
}

fn renewal_approval_sync(
    api_url: &str,
    dynamo: DynamoClient,
) -> Result<Option<RenewalApprovalSync>, io::Error> {
    let table_name = env::var(AUTHORITY_TABLE_ENV)
        .ok()
        .filter(|value| !value.is_empty());
    let keys = env::var(AUTHORITY_KEYS_ENV)
        .ok()
        .filter(|value| !value.is_empty());
    let (Some(table_name), Some(keys)) = (table_name, keys) else {
        return Ok(None);
    };
    let keys = AuthorityKeySet::from_json(&keys)
        .map_err(|_| io::Error::other("Approval sync configuration is invalid."))?;
    Ok(Some(RenewalApprovalSync {
        client: HttpApprovalRecordClient::new(api_url),
        store: DynamoAuthorityStore::new(dynamo, table_name),
        keys,
    }))
}

fn renewal_operation(invocation: &Value) -> RenewalOperation {
    if invocation.get("operation").and_then(Value::as_str)
        == Some(VALIDATE_PRIVATE_NETWORK_OPERATION)
    {
        RenewalOperation::ValidatePrivateNetwork
    } else {
        RenewalOperation::Renew
    }
}

fn renewal_private_network() -> Result<Option<PrivateNetworkBoundary>, io::Error> {
    let vpc_id = env::var(PRIVATE_NETWORK_VPC_ENV)
        .ok()
        .filter(|value| !value.is_empty());
    let runtime_arns = optional_json_string_list(RUNTIME_ARNS_ENV)?;
    match (vpc_id, runtime_arns) {
        (None, None) => Ok(None),
        (Some(vpc_id), Some(runtime_arns)) if !runtime_arns.is_empty() => {
            Ok(Some(PrivateNetworkBoundary::new(vpc_id, runtime_arns)))
        }
        _ => Err(io::Error::other(
            "Private network runtime check configuration is invalid.",
        )),
    }
}

fn optional_json_string_list(name: &str) -> Result<Option<Vec<String>>, io::Error> {
    let Some(value) = env::var(name).ok().filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    serde_json::from_str::<Vec<String>>(&value)
        .ok()
        .filter(|values| values.iter().all(|value| !value.is_empty()))
        .map(Some)
        .ok_or_else(|| io::Error::other("Private network runtime check configuration is invalid."))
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

async fn renewal_test_runs(
    api_url: &str,
    config: &aws_config::SdkConfig,
) -> Result<Option<RenewalTestRuns>, io::Error> {
    let gateway_id = env::var(ENTRY_GATEWAY_ID_ENV)
        .ok()
        .filter(|value| !value.is_empty());
    let gateway_arn = env::var(ENTRY_GATEWAY_ARN_ENV)
        .ok()
        .filter(|value| !value.is_empty());
    let gateway_url = env::var(ENTRY_GATEWAY_URL_ENV)
        .ok()
        .filter(|value| !value.is_empty());
    let dns_suffix = env::var(DNS_SUFFIX_ENV)
        .ok()
        .filter(|value| !value.is_empty());
    match (gateway_id, gateway_arn, gateway_url, dns_suffix) {
        (None, None, None, None) => Ok(None),
        (Some(gateway_id), Some(gateway_arn), Some(gateway_url), Some(dns_suffix)) => {
            let caller = aws_sdk_sts::Client::new(config)
                .get_caller_identity()
                .send()
                .await
                .map_err(|_| io::Error::other("The backend invoker identity is not available."))?
                .arn()
                .map(str::to_owned)
                .and_then(|arn| normalize_iam_principal(&arn))
                .ok_or_else(|| io::Error::other("The backend invoker identity is not valid."))?;
            Ok(Some(RenewalTestRuns {
                control: HttpTestRunControl::new(api_url),
                invoker: AwsTestRunInvoker::new(
                    config,
                    gateway_id,
                    gateway_arn,
                    gateway_url,
                    dns_suffix,
                )
                .map_err(|_| io::Error::other("Test run configuration is invalid."))?,
                principal: caller,
            }))
        }
        _ => Err(io::Error::other("Test run configuration is invalid.")),
    }
}

fn required_env(name: &str) -> Result<String, io::Error> {
    env::var(name)
        .ok()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| io::Error::other("Required Governor configuration is missing."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_only_the_private_network_check_operation() {
        assert_eq!(
            renewal_operation(&serde_json::json!({
                "operation": "validatePrivateNetwork"
            })),
            RenewalOperation::ValidatePrivateNetwork
        );
        assert_eq!(
            renewal_operation(&serde_json::json!({})),
            RenewalOperation::Renew
        );
        assert_eq!(
            renewal_operation(&serde_json::json!({ "operation": "unknown" })),
            RenewalOperation::Renew
        );
    }
}
