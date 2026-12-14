use aws_config::BehaviorVersion;
use aws_sdk_bedrockagentcore::Client as RuntimeClient;
use aws_sdk_dynamodb::Client as DynamoClient;
use aws_sdk_kms::{
    Client as KmsClient,
    types::{KeySpec, KeyUsageType, SigningAlgorithmSpec},
};
use hypershell_agentcore::{
    admission::{RunAdmitter, cancel_run},
    aws::{AwsRuntimeSessionStopper, DynamoAuthorityStore, DynamoGrantStore, KmsRunTokenSigner},
    entry::{EntryAdmission, EntryAdmissionResult, SecureRunIdGenerator},
    entry_identity::{IamIdentityVerifier, ReqwestStsIdentityClient, SystemIdentityClock},
    grant_source::FreshGrantSource,
    interceptor::Interceptor,
    run_status::{RunStatus, RunStatusReader, RunStatusService},
    run_token_settings::{RunTokenAudienceCardinality, RunTokenSettings, parse_run_token_settings},
};
use hypershell_governor_core::authority::{
    AuthorityKeySet, AuthorityVerifier, SystemClock, normalize_iam_principal,
};
use lambda_runtime::{Error, LambdaEvent, service_fn};
use serde_json::{Value, json};
use std::{collections::HashMap, env, io, sync::Arc};

const MODE_ENV: &str = "HYPERSHELL_INTERCEPTOR_MODE";
const AUTHORITY_TABLE_ENV: &str = "HYPERSHELL_AUTHORITY_TABLE";
const AUTHORITY_KEYS_ENV: &str = "HYPERSHELL_AUTHORITY_KEYS";
const BACKEND_ID_ENV: &str = "HYPERSHELL_BACKEND_ID";
const GRANT_TABLE_ENV: &str = "HYPERSHELL_GRANT_TABLE";
const RUN_TOKEN_KEY_ID_ENV: &str = "HYPERSHELL_RUN_TOKEN_KEY_ID";
const RUN_TOKEN_TTL_ENV: &str = "HYPERSHELL_RUN_TOKEN_VALID_FOR_SECONDS";
const LONGEST_CALL_ENV: &str = "HYPERSHELL_LONGEST_CALL_SECONDS";
const GOVERNED_RUNTIMES_ENV: &str = "HYPERSHELL_GOVERNED_RUNTIMES";
const RUNTIME_ENDPOINTS_ENV: &str = "HYPERSHELL_RUNTIME_ENDPOINTS";
const RUN_CONTROLLER_PRINCIPAL_ENV: &str = "HYPERSHELL_RUN_CONTROLLER_PRINCIPAL";
const STS_DNS_SUFFIX_ENV: &str = "HYPERSHELL_STS_DNS_SUFFIX";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum InterceptorMode {
    Tool,
    Admission,
    RunApi,
}

impl InterceptorMode {
    fn from_value(value: Option<&str>) -> Result<Self, io::Error> {
        match value {
            Some("tool") => Ok(Self::Tool),
            Some("admission") => Ok(Self::Admission),
            Some("run-api") => Ok(Self::RunApi),
            _ => Err(io::Error::other("The interceptor mode is invalid.")),
        }
    }
}

#[tokio::main]
async fn main() -> Result<(), Error> {
    lambda_runtime::tracing::init_default_subscriber();
    let mode = InterceptorMode::from_value(env::var(MODE_ENV).ok().as_deref())?;
    let sdk_config = aws_config::load_defaults(BehaviorVersion::latest()).await;
    match mode {
        InterceptorMode::Tool => run_tool(&sdk_config).await,
        InterceptorMode::Admission => run_admission(&sdk_config).await,
        InterceptorMode::RunApi => run_run_api(&sdk_config).await,
    }
}

async fn run_tool(sdk_config: &aws_config::SdkConfig) -> Result<(), Error> {
    let key_id = required_env(RUN_TOKEN_KEY_ID_ENV)?;
    let settings = required_run_token_settings(RunTokenAudienceCardinality::Single)?;
    let audience = settings.audiences[0].clone();
    let table_name = required_env(AUTHORITY_TABLE_ENV)?;
    let store = DynamoAuthorityStore::new(DynamoClient::new(sdk_config), table_name);
    let public_key = load_public_key(&KmsClient::new(sdk_config), &key_id).await?;
    // Each verdict is kept on its run's row, best-effort, for the renewal to report.
    let interceptor = Arc::new(
        Interceptor::new(key_id, public_key, settings.issuer, audience, store.clone())
            .map_err(|_| io::Error::other("The interceptor configuration is invalid."))?
            .with_recorder(store),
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

async fn run_admission(sdk_config: &aws_config::SdkConfig) -> Result<(), Error> {
    let region = sdk_config
        .region()
        .map(|region| region.as_ref().to_owned())
        .ok_or_else(|| io::Error::other("The AWS Region is unavailable."))?;
    let dns_suffix = required_env(STS_DNS_SUFFIX_ENV)?;
    let governed_runtimes = required_json_string_map(GOVERNED_RUNTIMES_ENV)?;
    let authority_table = required_env(AUTHORITY_TABLE_ENV)?;
    let grant_table = required_env(GRANT_TABLE_ENV)?;
    let key_id = required_env(RUN_TOKEN_KEY_ID_ENV)?;
    let settings = required_run_token_settings(RunTokenAudienceCardinality::OneOrMore)?;
    let ttl = required_u64(RUN_TOKEN_TTL_ENV)?;
    let longest_call = required_u64(LONGEST_CALL_ENV)?;
    let keys = AuthorityKeySet::from_json(&required_env(AUTHORITY_KEYS_ENV)?)
        .map_err(|_| io::Error::other("The authority key configuration is invalid."))?;
    let verifier = AuthorityVerifier::new(keys, SystemClock, required_env(BACKEND_ID_ENV)?)
        .map_err(|_| io::Error::other("The authority verifier configuration is invalid."))?;
    let dynamo = DynamoClient::new(sdk_config);
    let authority = DynamoAuthorityStore::new(dynamo.clone(), authority_table);
    let response_status = Arc::new(RunStatusService::new(SystemClock, authority.clone()));
    let service = Arc::new(EntryAdmission::new(
        governed_runtimes,
        IamIdentityVerifier::new(
            &region,
            &dns_suffix,
            SystemIdentityClock,
            ReqwestStsIdentityClient::new()?,
        ),
        FreshGrantSource::new(SystemClock, DynamoGrantStore::new(dynamo, grant_table)),
        authority.clone(),
        SecureRunIdGenerator,
        RunAdmitter::new(
            verifier,
            SystemClock,
            KmsRunTokenSigner::new(KmsClient::new(sdk_config), key_id),
            authority,
            settings.issuer,
            settings.audiences,
            ttl,
            longest_call,
        ),
    ));
    lambda_runtime::run(service_fn(move |event: LambdaEvent<Value>| {
        let service = Arc::clone(&service);
        let response_status = Arc::clone(&response_status);
        async move {
            if is_response_event(&event.payload) {
                let output = response_status
                    .record_response(event.payload)
                    .await
                    .map_err(|error| -> Error { Box::new(error) })?;
                let result = EntryAdmissionResult::passed_through(output);
                eprintln!("{}", result.safe_diagnostic());
                return Ok(result.into_output());
            }
            let (_, gateway_arn) = entry_coordinates(
                &event.context.request_id,
                event
                    .context
                    .client_context
                    .as_ref()
                    .map(|value| &value.custom),
            )?;
            let result = service
                .handle_with_outcome(event.payload, &gateway_arn)
                .await;
            eprintln!("{}", result.safe_diagnostic());
            Ok::<_, Error>(result.into_output())
        }
    }))
    .await
}

fn is_response_event(event: &Value) -> bool {
    event
        .pointer("/http/gatewayResponse")
        .is_some_and(|response| !response.is_null())
}

async fn run_run_api(sdk_config: &aws_config::SdkConfig) -> Result<(), Error> {
    let runtime_endpoints = Arc::new(required_json_string_map(RUNTIME_ENDPOINTS_ENV)?);
    let controller_principal = env::var(RUN_CONTROLLER_PRINCIPAL_ENV)
        .ok()
        .filter(|value| !value.is_empty())
        .map(|value| {
            normalize_iam_principal(&value)
                .ok_or_else(|| io::Error::other("The run controller identity is invalid."))
        })
        .transpose()?;
    let authority = DynamoAuthorityStore::new(
        DynamoClient::new(sdk_config),
        required_env(AUTHORITY_TABLE_ENV)?,
    );
    let status = RunStatusService::new(SystemClock, authority.clone());
    let stopper = AwsRuntimeSessionStopper::new(RuntimeClient::new(sdk_config));
    lambda_runtime::run(service_fn(move |event: LambdaEvent<Value>| {
        let authority = authority.clone();
        let runtime_endpoints = Arc::clone(&runtime_endpoints);
        let status = status.clone();
        let stopper = stopper.clone();
        let controller_principal = controller_principal.clone();
        async move {
            let request = match run_api_request(&event.payload) {
                Ok(request) => request,
                Err(_) => return Ok::<_, Error>(run_api_refusal()),
            };
            let (run_id, caller_principal) = request.coordinates();
            let stored_caller = if matches!(request, RunApiRequest::Cancel { .. })
                && is_run_controller(caller_principal, controller_principal.as_deref())
            {
                match authority.run_record(run_id).await {
                    Ok(Some(record)) => Some(record.caller_principal),
                    _ => return Ok(run_api_refusal()),
                }
            } else {
                None
            };
            let Some(effective_caller) = select_run_api_caller(
                &request,
                controller_principal.as_deref(),
                stored_caller.as_deref(),
            ) else {
                return Ok(run_api_refusal());
            };
            let current = match status.read(run_id, effective_caller).await {
                Ok(current) => current,
                Err(_) => return Ok(run_api_refusal()),
            };
            if matches!(request, RunApiRequest::Cancel { .. }) {
                if cancel_run(
                    &authority,
                    &stopper,
                    run_id,
                    &current.agent_ref.id,
                    None,
                    effective_caller,
                    runtime_endpoints.as_ref(),
                )
                .await
                .is_err()
                {
                    return Ok(run_api_refusal());
                }
                let cancelled = match status.read(run_id, effective_caller).await {
                    Ok(cancelled) => cancelled,
                    Err(_) => return Ok(run_api_refusal()),
                };
                return Ok(run_status_response(&cancelled));
            }
            Ok(run_status_response(&current))
        }
    }))
    .await
}

fn is_run_controller(caller_principal: &str, expected: Option<&str>) -> bool {
    expected.is_some_and(|expected| {
        normalize_iam_principal(caller_principal).as_deref() == Some(expected)
    })
}

fn select_run_api_caller<'a>(
    request: &'a RunApiRequest,
    expected_controller: Option<&str>,
    stored_caller: Option<&'a str>,
) -> Option<&'a str> {
    let (_, caller_principal) = request.coordinates();
    if matches!(request, RunApiRequest::Cancel { .. })
        && is_run_controller(caller_principal, expected_controller)
    {
        stored_caller
    } else {
        Some(caller_principal)
    }
}

fn entry_coordinates(
    request_id: &str,
    custom: Option<&HashMap<String, String>>,
) -> Result<(String, String), io::Error> {
    let gateway_arn = custom
        .and_then(|custom| custom.get("GATEWAY_ARN"))
        .filter(|value| !value.is_empty())
        .ok_or_else(|| io::Error::other("The entry Gateway identity is unavailable."))?;
    if request_id.is_empty() {
        return Err(io::Error::other(
            "The Lambda request identity is unavailable.",
        ));
    }
    Ok((request_id.to_owned(), gateway_arn.to_owned()))
}

#[derive(Clone, Debug, Eq, PartialEq)]
enum RunApiRequest {
    Read {
        run_id: String,
        caller_principal: String,
    },
    Cancel {
        run_id: String,
        caller_principal: String,
    },
}

impl RunApiRequest {
    fn coordinates(&self) -> (&str, &str) {
        match self {
            Self::Read {
                run_id,
                caller_principal,
            }
            | Self::Cancel {
                run_id,
                caller_principal,
            } => (run_id, caller_principal),
        }
    }
}

fn run_api_request(event: &Value) -> Result<RunApiRequest, io::Error> {
    let method = event
        .pointer("/requestContext/http/method")
        .and_then(Value::as_str)
        .ok_or_else(|| io::Error::other("The run request is invalid."))?;
    let path = event
        .get("rawPath")
        .and_then(Value::as_str)
        .ok_or_else(|| io::Error::other("The run request is invalid."))?;
    let caller = event
        .pointer("/requestContext/authorizer/iam/userArn")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| io::Error::other("The run caller is unavailable."))?;
    let suffix = path
        .strip_prefix("/api/v1/runs/")
        .filter(|suffix| !suffix.is_empty())
        .ok_or_else(|| io::Error::other("The run request is invalid."))?;
    match method {
        "GET" if !suffix.contains('/') => Ok(RunApiRequest::Read {
            run_id: suffix.to_owned(),
            caller_principal: caller.to_owned(),
        }),
        "POST" => {
            let run_id = suffix
                .strip_suffix("/cancel")
                .filter(|run_id| !run_id.is_empty() && !run_id.contains('/'))
                .ok_or_else(|| io::Error::other("The run request is invalid."))?;
            Ok(RunApiRequest::Cancel {
                run_id: run_id.to_owned(),
                caller_principal: caller.to_owned(),
            })
        }
        _ => Err(io::Error::other("The run request is invalid.")),
    }
}

fn run_status_response(status: &RunStatus) -> Value {
    json!({
        "statusCode": 200,
        "headers": { "content-type": "application/json" },
        "body": status.as_value().to_string()
    })
}

fn run_api_refusal() -> Value {
    json!({
        "statusCode": 403,
        "headers": { "content-type": "application/json" },
        "body": json!({
            "code": "PERMISSION_DENIED",
            "reason": "The run is unavailable to this caller."
        }).to_string()
    })
}

fn required_run_token_settings(
    cardinality: RunTokenAudienceCardinality,
) -> Result<RunTokenSettings, io::Error> {
    parse_run_token_settings(cardinality, |name| env::var(name).ok())
        .map_err(|_| io::Error::other("The run token configuration is invalid."))
}

fn required_json_string_map(name: &str) -> Result<HashMap<String, String>, io::Error> {
    let values = serde_json::from_str::<HashMap<String, String>>(&required_env(name)?)
        .map_err(|_| io::Error::other("Required interceptor configuration is invalid."))?;
    if values.is_empty()
        || values
            .iter()
            .any(|(target, runtime)| target.is_empty() || runtime.is_empty())
    {
        return Err(io::Error::other(
            "Required interceptor configuration is invalid.",
        ));
    }
    Ok(values)
}

fn required_u64(name: &str) -> Result<u64, io::Error> {
    required_env(name)?
        .parse()
        .ok()
        .filter(|value| *value > 0)
        .ok_or_else(|| io::Error::other("Required interceptor configuration is invalid."))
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

#[cfg(test)]
mod tests {
    use super::{
        InterceptorMode, RunApiRequest, entry_coordinates, is_response_event, is_run_controller,
        load_public_key, run_api_request, select_run_api_caller,
    };
    use aws_sdk_kms::{
        Client as KmsClient,
        config::{Credentials, Region},
    };
    use aws_smithy_http_client::test_util::capture_request;
    use aws_smithy_types::body::SdkBody;
    use http::Response;
    use serde_json::json;
    use std::collections::HashMap;

    #[test]
    fn selects_only_the_declared_handler_modes() {
        assert_eq!(
            InterceptorMode::from_value(Some("tool")).expect("tool mode"),
            InterceptorMode::Tool
        );
        assert_eq!(
            InterceptorMode::from_value(Some("admission")).expect("admission mode"),
            InterceptorMode::Admission
        );
        assert_eq!(
            InterceptorMode::from_value(Some("run-api")).expect("run API mode"),
            InterceptorMode::RunApi
        );
        assert!(InterceptorMode::from_value(Some("unknown")).is_err());
        assert!(InterceptorMode::from_value(None).is_err());
    }

    #[test]
    fn reads_entry_coordinates_only_from_lambda_context() {
        let custom = HashMap::from([(
            "GATEWAY_ARN".to_owned(),
            "arn:aws:bedrock-agentcore:us-east-2:111122223333:gateway/example".to_owned(),
        )]);

        let (request_id, gateway_arn) = entry_coordinates(
            "request-id-long-enough-for-agentcore-session",
            Some(&custom),
        )
        .expect("trusted coordinates");

        assert_eq!(request_id, "request-id-long-enough-for-agentcore-session");
        assert_eq!(
            gateway_arn,
            "arn:aws:bedrock-agentcore:us-east-2:111122223333:gateway/example"
        );
        assert!(entry_coordinates("", None).is_err());
    }

    #[test]
    fn native_runtime_request_with_null_response_routes_to_admission() {
        let event = json!({
            "interceptorInputVersion": "1.0",
            "http": {
                "gatewayRequest": {
                    "path": "/example-target/invocations",
                    "httpMethod": "POST",
                    "headers": {
                        "Authorization": "caller-authorization",
                        "Content-Type": "application/json",
                        "Host": "gateway.example.invalid",
                        "X-Forwarded-For": "192.0.2.1",
                        "x-amzn-tls-version": "TLSv1.3",
                        "x-amzn-vpc-id": "",
                        "x-amzn-vpce-id": ""
                    },
                    "body": "eyJ0YXNrIjoiZXhhbXBsZSJ9"
                },
                "gatewayResponse": null
            }
        });

        assert!(!is_response_event(&event));
    }

    #[test]
    fn native_runtime_response_routes_to_status_recording() {
        let event = json!({
            "interceptorInputVersion": "1.0",
            "http": {
                "gatewayRequest": {
                    "path": "/example-target/invocations",
                    "httpMethod": "POST",
                    "headers": {},
                    "body": "e30="
                },
                "gatewayResponse": {
                    "statusCode": 200,
                    "headers": {},
                    "body": "e30="
                }
            }
        });

        assert!(is_response_event(&event));
    }

    #[test]
    fn accepts_only_the_iam_authenticated_run_api_paths() {
        let event = json!({
            "requestContext": {
                "http": { "method": "POST" },
                "authorizer": { "iam": { "userArn": "arn:aws:iam::111122223333:role/example-caller" } }
            },
            "rawPath": "/api/v1/runs/run-example/cancel"
        });

        assert_eq!(
            run_api_request(&event).expect("cancel request"),
            RunApiRequest::Cancel {
                run_id: "run-example".to_owned(),
                caller_principal: "arn:aws:iam::111122223333:role/example-caller".to_owned()
            }
        );
        let mut read = event.clone();
        *read
            .pointer_mut("/requestContext/http/method")
            .expect("method") = json!("GET");
        *read.get_mut("rawPath").expect("path") = json!("/api/v1/runs/run-example");
        assert_eq!(
            run_api_request(&read).expect("read request"),
            RunApiRequest::Read {
                run_id: "run-example".to_owned(),
                caller_principal: "arn:aws:iam::111122223333:role/example-caller".to_owned()
            }
        );

        let mut unsigned = read.clone();
        unsigned
            .pointer_mut("/requestContext/authorizer/iam")
            .and_then(serde_json::Value::as_object_mut)
            .expect("IAM context")
            .remove("userArn");
        assert!(run_api_request(&unsigned).is_err());
        let mut malformed = read;
        *malformed.get_mut("rawPath").expect("path") = json!("/api/v1/runs/a/b");
        assert!(run_api_request(&malformed).is_err());
        assert!(run_api_request(&json!({})).is_err());
    }

    #[test]
    fn only_the_configured_controller_role_gets_privileged_cancellation() {
        let controller = "arn:aws:iam::111122223333:role/run-controller";
        assert!(is_run_controller(controller, Some(controller)));
        assert!(is_run_controller(
            "arn:aws:sts::111122223333:assumed-role/run-controller/session-one",
            Some(controller),
        ));
        assert!(!is_run_controller(
            "arn:aws:iam::111122223333:role/another-controller",
            Some(controller),
        ));
        assert!(!is_run_controller(controller, None));
    }

    #[test]
    fn controller_cancellation_keeps_the_stored_caller_for_confirmation() {
        let controller = "arn:aws:iam::111122223333:role/run-controller";
        let stored_caller = "arn:aws:iam::111122223333:role/run-caller";
        let request = RunApiRequest::Cancel {
            run_id: "run-example".to_owned(),
            caller_principal: controller.to_owned(),
        };

        assert_eq!(
            select_run_api_caller(&request, Some(controller), Some(stored_caller)),
            Some(stored_caller),
        );
        assert_eq!(
            select_run_api_caller(&request, Some(controller), None),
            None
        );
    }

    #[tokio::test]
    async fn loads_the_expected_in_account_signing_key() {
        let response = Response::builder()
            .status(200)
            .header("content-type", "application/x-amz-json-1.1")
            .body(SdkBody::from(
                br#"{"KeyId":"key-example","PublicKey":"AQID","KeySpec":"ECC_NIST_P256","KeyUsage":"SIGN_VERIFY","SigningAlgorithms":["ECDSA_SHA_256"]}"#.to_vec(),
            ))
            .expect("KMS response");
        let (http_client, request) = capture_request(Some(response));
        let kms = KmsClient::from_conf(
            aws_sdk_kms::Config::builder()
                .region(Region::new("us-east-1"))
                .credentials_provider(Credentials::new("test", "test", None, None, "test"))
                .endpoint_url("https://kms.invalid")
                .http_client(http_client)
                .build(),
        );

        let key = load_public_key(&kms, "key-example")
            .await
            .expect("valid signing key");

        assert_eq!(key, [1, 2, 3]);
        let request = request.expect_request();
        let body: serde_json::Value =
            serde_json::from_slice(request.body().bytes().expect("KMS request body"))
                .expect("KMS request JSON");
        assert_eq!(body["KeyId"], "key-example");
    }

    #[tokio::test]
    async fn refuses_a_key_without_the_expected_signing_configuration() {
        let response = Response::builder()
            .status(200)
            .header("content-type", "application/x-amz-json-1.1")
            .body(SdkBody::from(
                br#"{"KeyId":"key-example","PublicKey":"AQID","KeySpec":"RSA_2048","KeyUsage":"SIGN_VERIFY","SigningAlgorithms":["RSASSA_PSS_SHA_256"]}"#.to_vec(),
            ))
            .expect("KMS response");
        let (http_client, _) = capture_request(Some(response));
        let kms = KmsClient::from_conf(
            aws_sdk_kms::Config::builder()
                .region(Region::new("us-east-1"))
                .credentials_provider(Credentials::new("test", "test", None, None, "test"))
                .endpoint_url("https://kms.invalid")
                .http_client(http_client)
                .build(),
        );

        let error = load_public_key(&kms, "key-example")
            .await
            .expect_err("unexpected key configuration is refused");

        assert_eq!(
            error.to_string(),
            "The run token key configuration is invalid."
        );
    }
}
