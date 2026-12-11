use aws_sdk_bedrockagentcore::{
    Client as RuntimeClient,
    config::{Credentials, Region},
};
use aws_sdk_dynamodb::Client as DynamoClient;
use aws_sdk_kms::Client as KmsClient;
use aws_smithy_http_client::test_util::{
    CaptureRequestReceiver, ReplayEvent, StaticReplayClient, capture_request,
};
use aws_smithy_types::body::SdkBody;
use http::{Request, Response};
use hypershell_agentcore::{
    admission::{HeldAuthorityWriter, RunTokenSigner, RuntimeSessionStopper},
    approval::{ApprovalApplication, ApprovalStore, StoredApproval},
    aws::{
        AwsGovernorConfig, AwsGovernorEffects, AwsRuntimeSessionStopper, DynamoAuthorityStore,
        DynamoGrantStore, EntryGatewayUpdater, KmsRunTokenSigner,
        streaming_interceptor_configurations,
    },
    governor::{GovernorEffects, RuntimeInvocation},
    grant_source::FlowGrantStore,
    grant_sync::GrantSnapshotWriter,
    held_run::HeldRunStore,
    interceptor::{AuthorityStore, HeldRunAuthority},
    run_status::{RunRecord, RunState, RunStatusReader, RunStatusWriter},
};
use hypershell_governor_core::envelope::ParameterDifference;
use serde_json::json;

use aws_sdk_bedrockagentcorecontrol::{
    Client as ControlClient,
    types::{
        GatewayInterceptionPoint, GatewayInterceptorConfiguration, InterceptorConfiguration,
        LambdaInterceptorConfiguration, ResponseInterceptionMode,
    },
};

const EXPECTED_RUN_TOKEN_HEADER: &str = "x-amzn-bedrock-agentcore-runtime-custom-run-token";

#[test]
fn entry_response_interception_is_atomic_and_streaming() {
    let interceptor_arn = "arn:aws:lambda:us-east-1:123456789012:function:entry:live";
    let request_only = GatewayInterceptorConfiguration::builder()
        .interceptor(InterceptorConfiguration::Lambda(
            LambdaInterceptorConfiguration::builder()
                .arn(interceptor_arn)
                .build()
                .expect("Lambda interceptor"),
        ))
        .interception_points(GatewayInterceptionPoint::Request)
        .build()
        .expect("request interceptor");

    let updated = streaming_interceptor_configurations(&[request_only], interceptor_arn)
        .expect("STREAM response configuration");

    assert_eq!(updated.len(), 1);
    assert_eq!(
        updated[0].interception_points(),
        [
            GatewayInterceptionPoint::Request,
            GatewayInterceptionPoint::Response
        ]
    );
    assert_eq!(
        updated[0].response_interception_mode(),
        Some(&ResponseInterceptionMode::Stream)
    );
    assert_eq!(
        updated[0]
            .response_streaming_configuration()
            .expect("streaming batch configuration")
            .max_events_per_invocation(),
        Some(10)
    );
}

#[test]
fn gateway_updater_and_deployment_policy_share_the_exact_action_set() {
    let manifest: serde_json::Value = serde_json::from_str(include_str!(
        "../../../deploy/agentcore/entry-gateway-update-actions.json"
    ))
    .expect("entry Gateway update action manifest");
    let actions = manifest["resourceless"]
        .as_array()
        .expect("resource-less Gateway actions")
        .iter()
        .chain(manifest["gateway"].as_array().expect("Gateway actions"))
        .chain(std::iter::once(&manifest["passRole"]["action"]))
        .map(|action| action.as_str().expect("IAM action"))
        .collect::<Vec<_>>();

    assert_eq!(actions, EntryGatewayUpdater::required_iam_actions());
    assert_eq!(
        manifest["passRole"]["passedToService"],
        "bedrock-agentcore.amazonaws.com"
    );
}

#[test]
fn renewal_authority_store_and_deployment_policy_share_the_exact_action_set() {
    let manifest: Vec<String> = serde_json::from_str(include_str!(
        "../../../deploy/agentcore/renewal-authority-actions.json"
    ))
    .expect("renewal authority action manifest");

    assert_eq!(
        manifest,
        DynamoAuthorityStore::required_renewal_iam_actions()
    );
}

#[tokio::test]
async fn gateway_update_failure_keeps_only_the_aws_error_code() {
    let events = [
        ReplayEvent::new(
            Request::builder()
                .method("GET")
                .uri("https://control.invalid/gateways/example")
                .body(SdkBody::empty())
                .expect("get request"),
            Response::builder()
                .status(200)
                .header("content-type", "application/json")
                .body(SdkBody::from(
                    include_str!("fixtures/discovery/gateway.json")
                        .as_bytes()
                        .to_vec(),
                ))
                .expect("get response"),
        ),
        ReplayEvent::new(
            Request::builder()
                .method("PUT")
                .uri("https://control.invalid/gateways/example")
                .body(SdkBody::empty())
                .expect("update request"),
            Response::builder()
                .status(400)
                .header("content-type", "application/json")
                .header("x-amzn-errortype", "ValidationException")
                .body(SdkBody::from(
                    br#"{"message":"Response detail that must not be logged."}"#.to_vec(),
                ))
                .expect("update error response"),
        ),
    ];
    let http = StaticReplayClient::new(events.into());
    let client = ControlClient::from_conf(
        aws_sdk_bedrockagentcorecontrol::Config::builder()
            .region(Region::new("us-east-1"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://control.invalid")
            .http_client(http)
            .build(),
    );

    let error = EntryGatewayUpdater::new(client)
        .enable_streaming_responses(
            "example",
            "arn:aws:lambda:us-west-2:123456789012:function:governor-admission:live",
        )
        .await
        .expect_err("update must fail");
    let diagnostic = error.to_string();

    assert_eq!(
        diagnostic,
        "The entry Gateway response interceptor could not be configured (AWS error code: ValidationException)."
    );
    assert!(!diagnostic.contains("Response detail"));
}

#[tokio::test]
async fn gateway_updater_preserves_an_absent_http_protocol_type() {
    let body =
        successful_gateway_update_request(include_str!("fixtures/gateway-update-http.json")).await;

    assert_eq!(
        body,
        json!({
            "name": "example-gateway",
            "description": "Example gateway",
            "roleArn": "arn:aws:iam::123456789012:role/example-caller",
            "workloadIdentityTemplateArn": "arn:aws:iam::123456789012:workload-identity-template/example",
            "authorizerType": "NONE",
            "interceptorConfigurations": [{
                "interceptor": {
                    "lambda": {
                        "arn": "arn:aws:lambda:us-west-2:123456789012:function:governor-admission:live"
                    }
                },
                "interceptionPoints": ["REQUEST", "RESPONSE"],
                "inputConfiguration": {
                    "passRequestHeaders": true
                },
                "responseInterceptionMode": "STREAM",
                "responseStreamingConfiguration": {
                    "maxEventsPerInvocation": 10
                }
            }],
            "wafConfiguration": {
                "failureMode": "FAIL_CLOSE"
            }
        })
    );
}

#[tokio::test]
async fn gateway_updater_preserves_an_explicit_mcp_protocol_type() {
    let body =
        successful_gateway_update_request(include_str!("fixtures/gateway-update-mcp.json")).await;

    assert_eq!(
        body,
        json!({
            "name": "example-gateway",
            "roleArn": "arn:aws:iam::123456789012:role/example-caller",
            "protocolType": "MCP",
            "authorizerType": "CUSTOM_JWT",
            "authorizerConfiguration": {
                "customJWTAuthorizer": {
                    "discoveryUrl": "https://tokens.example.invalid/.well-known/openid-configuration",
                    "allowedAudience": ["runtime-audience"]
                }
            },
            "interceptorConfigurations": [{
                "interceptor": {
                    "lambda": {
                        "arn": "arn:aws:lambda:us-west-2:123456789012:function:governor-admission:live"
                    }
                },
                "interceptionPoints": ["REQUEST", "RESPONSE"],
                "responseInterceptionMode": "STREAM",
                "responseStreamingConfiguration": {
                    "maxEventsPerInvocation": 10
                }
            }],
            "policyEngineConfiguration": {
                "arn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:policy-engine/example",
                "mode": "ENFORCE"
            }
        })
    );
}

// A live HTTP connector delivers a streaming body; in-memory bodies hide reads made before buffering.
fn streamed(body: &str) -> SdkBody {
    SdkBody::from_body_1_x(http_body_util::Full::new(bytes::Bytes::from(
        body.as_bytes().to_vec(),
    )))
}

fn gateway_control_client(events: Vec<ReplayEvent>) -> (ControlClient, StaticReplayClient) {
    let http = StaticReplayClient::new(events);
    let client = ControlClient::from_conf(
        aws_sdk_bedrockagentcorecontrol::Config::builder()
            .region(Region::new("us-east-1"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://control.invalid")
            .http_client(http.clone())
            .build(),
    );
    (client, http)
}

fn streamed_get_gateway(status: u16, body: &str) -> ReplayEvent {
    ReplayEvent::new(
        Request::builder()
            .method("GET")
            .uri("https://control.invalid/gateways/example")
            .body(SdkBody::empty())
            .expect("get request"),
        Response::builder()
            .status(status)
            .header("content-type", "application/json")
            .body(streamed(body))
            .expect("get response"),
    )
}

#[tokio::test]
async fn gateway_update_failure_names_an_unmatched_interceptor() {
    let (client, _) = gateway_control_client(vec![streamed_get_gateway(
        200,
        include_str!("fixtures/gateway-update-http.json"),
    )]);

    let error = EntryGatewayUpdater::new(client)
        .enable_streaming_responses(
            "example",
            "arn:aws:lambda:us-west-2:123456789012:function:other-admission:live",
        )
        .await
        .expect_err("an unmatched interceptor must fail");

    assert_eq!(
        error.to_string(),
        "The entry Gateway response interceptor could not be configured (interceptor configuration: expected exactly one interceptor with the configured ARN, found 0)."
    );
}

#[tokio::test]
async fn gateway_update_failure_names_the_sdk_failure_kind_without_a_service_code() {
    let (client, _) = gateway_control_client(Vec::new());

    let error = EntryGatewayUpdater::new(client)
        .enable_streaming_responses(
            "",
            "arn:aws:lambda:us-west-2:123456789012:function:governor-admission:live",
        )
        .await
        .expect_err("an unbuildable request must fail");
    let diagnostic = error.to_string();

    assert!(
        diagnostic.starts_with(
            "The entry Gateway response interceptor could not be configured (GetGateway: construction failure: "
        ),
        "{diagnostic}"
    );
}

#[tokio::test]
async fn gateway_update_failure_without_a_service_code_names_the_http_status() {
    let (client, _) = gateway_control_client(vec![streamed_get_gateway(200, "{")]);

    let error = EntryGatewayUpdater::new(client)
        .enable_streaming_responses(
            "example",
            "arn:aws:lambda:us-west-2:123456789012:function:governor-admission:live",
        )
        .await
        .expect_err("an unreadable response must fail");

    assert_eq!(
        error.to_string(),
        "The entry Gateway response interceptor could not be configured (GetGateway: service failure without an AWS error code (HTTP 200))."
    );
}

async fn successful_gateway_update_request(gateway: &str) -> serde_json::Value {
    let events = [
        ReplayEvent::new(
            Request::builder()
                .method("GET")
                .uri("https://control.invalid/gateways/example")
                .body(SdkBody::empty())
                .expect("get request"),
            Response::builder()
                .status(200)
                .header("content-type", "application/json")
                .body(streamed(gateway))
                .expect("get response"),
        ),
        ReplayEvent::new(
            Request::builder()
                .method("PUT")
                .uri("https://control.invalid/gateways/example")
                .body(SdkBody::empty())
                .expect("update request"),
            Response::builder()
                .status(202)
                .header("content-type", "application/json")
                .body(SdkBody::from(gateway.as_bytes().to_vec()))
                .expect("update response"),
        ),
    ];
    let http = StaticReplayClient::new(events.into());
    let client = ControlClient::from_conf(
        aws_sdk_bedrockagentcorecontrol::Config::builder()
            .region(Region::new("us-east-1"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://control.invalid")
            .http_client(http.clone())
            .build(),
    );

    EntryGatewayUpdater::new(client)
        .enable_streaming_responses(
            "example",
            "arn:aws:lambda:us-west-2:123456789012:function:governor-admission:live",
        )
        .await
        .expect("gateway update succeeds");

    let requests = http.actual_requests().collect::<Vec<_>>();
    assert_eq!(requests.len(), 2);
    let body = requests[1].body().bytes().expect("update request body");
    assert_eq!(
        requests[1].headers().get("content-length"),
        Some(body.len().to_string().as_str())
    );
    serde_json::from_slice(body).expect("update request JSON")
}

fn effects(response: Option<Response<SdkBody>>) -> (AwsGovernorEffects, CaptureRequestReceiver) {
    let (http_client, request) = capture_request(response);
    let credentials = Credentials::new("test", "test", None, None, "test");
    let runtime = RuntimeClient::from_conf(
        aws_sdk_bedrockagentcore::Config::builder()
            .region(Region::new("us-east-1"))
            .credentials_provider(credentials.clone())
            .endpoint_url("https://runtime.invalid")
            .http_client(http_client)
            .build(),
    );
    let dynamo = DynamoClient::from_conf(
        aws_sdk_dynamodb::Config::builder()
            .region(Region::new("us-east-1"))
            .credentials_provider(credentials)
            .build(),
    );
    (
        AwsGovernorEffects::new(
            AwsGovernorConfig {
                authority_table: "authority".to_owned(),
                api_base_url: "https://api.invalid".to_owned(),
                api_credential: "credential".to_owned(),
                api_session: "session".to_owned(),
                lease_generation: "1".to_owned(),
                runtime_arn: "runtime".to_owned(),
            },
            dynamo,
            runtime,
        ),
        request,
    )
}

fn invocation() -> RuntimeInvocation {
    RuntimeInvocation {
        run_id: "run-1".to_owned(),
        run_token: "signed-run-token".to_owned(),
        payload: json!({ "task": "request-body-secret" }),
    }
}

#[tokio::test]
async fn runtime_invocation_sends_the_exact_run_token_header() {
    let (effects, request) = effects(None);

    let _ = effects.invoke_runtime(&invocation()).await;

    let request = request.expect_request();
    let run_token = request
        .headers()
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case(EXPECTED_RUN_TOKEN_HEADER))
        .map(|(_, value)| value);
    assert_eq!(run_token, Some("signed-run-token"));
}

#[tokio::test]
async fn runtime_service_error_keeps_code_and_status_without_inputs() {
    let response = Response::builder()
        .status(403)
        .header("content-type", "application/json")
        .header("x-amzn-errortype", "AccessDeniedException")
        .body(SdkBody::from(
            br#"{"message":"The runtime request was refused."}"#.to_vec(),
        ))
        .expect("service error response");
    let (effects, _) = effects(Some(response));

    let error = effects
        .invoke_runtime(&invocation())
        .await
        .expect_err("runtime invocation is refused");
    let diagnostic = error.to_string();

    assert_eq!(
        diagnostic,
        "The runtime request failed: service error AccessDeniedException (HTTP 403)."
    );
    assert!(!diagnostic.contains("signed-run-token"));
    assert!(!diagnostic.contains("request-body-secret"));
}

#[tokio::test]
async fn runtime_non_success_keeps_status_and_probe_error_without_inputs() {
    let response = Response::builder()
        .status(400)
        .header("content-type", "application/json")
        .body(SdkBody::from(
            br#"{"error":"The tool gateway call failed with HTTP 401."}"#.to_vec(),
        ))
        .expect("runtime error response");
    let (effects, _) = effects(Some(response));

    let error = effects
        .invoke_runtime(&invocation())
        .await
        .expect_err("runtime response is refused");
    let diagnostic = error.to_string();

    assert_eq!(
        diagnostic,
        "The runtime returned HTTP 400: The tool gateway call failed with HTTP 401."
    );
    assert!(!diagnostic.contains("signed-run-token"));
    assert!(!diagnostic.contains("request-body-secret"));
}

#[tokio::test]
async fn kms_signer_requests_raw_es256_and_returns_the_der_signature() {
    let response = Response::builder()
        .status(200)
        .header("content-type", "application/x-amz-json-1.1")
        .body(SdkBody::from(
            br#"{"KeyId":"key-example","Signature":"AQID","SigningAlgorithm":"ECDSA_SHA_256"}"#
                .to_vec(),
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
    let signer = KmsRunTokenSigner::new(kms, "key-example");

    let signature = signer.sign(b"header.payload").await.expect("KMS signature");

    assert_eq!(signature, [1, 2, 3]);
    let request = request.expect_request();
    let body: serde_json::Value =
        serde_json::from_slice(request.body().bytes().expect("KMS request body"))
            .expect("KMS request JSON");
    assert_eq!(body["KeyId"], "key-example");
    assert_eq!(body["Message"], "aGVhZGVyLnBheWxvYWQ=");
    assert_eq!(body["MessageType"], "RAW");
    assert_eq!(body["SigningAlgorithm"], "ECDSA_SHA_256");
}

#[tokio::test]
async fn held_authority_writes_safe_status_metadata_with_the_authority() {
    let response = Response::builder()
        .status(200)
        .header("content-type", "application/x-amz-json-1.0")
        .body(SdkBody::from(br#"{}"#.to_vec()))
        .expect("DynamoDB response");
    let (http_client, request) = capture_request(Some(response));
    let dynamo = DynamoClient::from_conf(
        aws_sdk_dynamodb::Config::builder()
            .region(Region::new("us-east-1"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://dynamodb.invalid")
            .http_client(http_client)
            .build(),
    );
    let store = DynamoAuthorityStore::new(dynamo, "authority");

    store
        .hold_authority(
            "run-example",
            HeldRunAuthority {
                grant_digest: "sha256:digest-example".to_owned(),
                runtime_arn: "arn:aws:bedrock-agentcore:us-east-2:aws:runtime/runtime-example"
                    .to_owned(),
                caller_principal: "arn:aws:iam::aws:role/example-caller".to_owned(),
                agent_id: Some("agent-example".to_owned()),
                harness_id: Some("harness-example".to_owned()),
                state: RunState::Admitted,
                created_at: 1_800_000_000,
                updated_at: 1_800_000_000,
                expires_at: 1_900_000_000,
                allowed_tools: vec!["tool-one".to_owned()],
            },
            1_900_000_000,
        )
        .await
        .expect("authority hold");

    let request = request.expect_request();
    let body: serde_json::Value =
        serde_json::from_slice(request.body().bytes().expect("DynamoDB request body"))
            .expect("DynamoDB request JSON");
    assert_eq!(body["Item"]["run_id"]["S"], "run-example");
    assert_eq!(body["Item"]["grant_digest"]["S"], "sha256:digest-example");
    assert_eq!(
        body["Item"]["runtime_arn"]["S"],
        "arn:aws:bedrock-agentcore:us-east-2:aws:runtime/runtime-example"
    );
    assert_eq!(body["Item"]["allowed_tools"]["S"], r#"["tool-one"]"#);
    assert_eq!(body["Item"]["agent_id"]["S"], "agent-example");
    assert_eq!(body["Item"]["harness_id"]["S"], "harness-example");
    assert_eq!(
        body["Item"]["caller_principal"]["S"],
        "arn:aws:iam::aws:role/example-caller"
    );
    assert_eq!(body["Item"]["expires_at"]["N"], "1900000000");
    assert_eq!(body["Item"]["state"]["S"], "admitted");
    assert_eq!(body["Item"]["created_at"]["N"], "1800000000");
    assert_eq!(body["Item"]["updated_at"]["N"], "1800000000");
    assert!(body["Item"].get("flow_grant").is_none());
    assert!(body["Item"].get("run_token").is_none());
}

fn held_run_record() -> RunRecord {
    RunRecord {
        agent_ref: "agent-example".to_owned(),
        caller_principal: "caller-example".to_owned(),
        state: RunState::Held,
        created_at: 1_800_000_000,
        updated_at: 1_800_000_000,
        expires_at: Some(1_800_000_600),
        caller: std::collections::BTreeMap::from([(
            "principal".to_owned(),
            "caller-example".to_owned(),
        )]),
        request_digest: Some(
            "sha256:1111111111111111111111111111111111111111111111111111111111111111".to_owned(),
        ),
        differences: serde_json::from_value::<Vec<ParameterDifference>>(json!([{
            "parameter": "open-parameter",
            "requested": { "kind": "quantity", "value": "15", "unit": "unit-example" },
            "allowed": { "kind": "quantity", "value": "10", "unit": "unit-example" },
            "ceiling": { "kind": "quantity", "value": "20", "unit": "unit-example" },
            "classification": "approvable",
            "approvers": ["approver-example"],
            "grant": { "kind": "quantity", "value": "15", "unit": "unit-example" }
        }]))
        .expect("differences"),
        approval: None,
    }
}

#[tokio::test]
async fn held_run_create_is_conditional_and_stores_only_reportable_evidence() {
    let response = Response::builder()
        .status(200)
        .header("content-type", "application/x-amz-json-1.0")
        .body(SdkBody::from(br#"{}"#.to_vec()))
        .expect("DynamoDB response");
    let (http_client, request) = capture_request(Some(response));
    let dynamo = DynamoClient::from_conf(
        aws_sdk_dynamodb::Config::builder()
            .region(Region::new("us-east-1"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://dynamodb.invalid")
            .http_client(http_client)
            .build(),
    );
    let store = DynamoAuthorityStore::new(dynamo, "authority");

    store
        .create_or_replay("run-example", held_run_record())
        .await
        .expect("held row");

    let request = request.expect_request();
    assert_eq!(
        request.headers().get("x-amz-target"),
        Some("DynamoDB_20120810.PutItem")
    );
    let body: serde_json::Value =
        serde_json::from_slice(request.body().bytes().expect("DynamoDB request body"))
            .expect("DynamoDB request JSON");
    assert_eq!(body["ConditionExpression"], "attribute_not_exists(run_id)");
    assert_eq!(body["Item"]["state"]["S"], "held");
    assert_eq!(body["Item"]["runtime_arn"]["S"], "agent-example");
    assert_eq!(body["Item"]["caller_principal"]["S"], "caller-example");
    assert_eq!(body["Item"]["expires_at"]["N"], "1800000600");
    assert_eq!(
        body["Item"]["request_digest"]["S"],
        "sha256:1111111111111111111111111111111111111111111111111111111111111111"
    );
    assert!(body["Item"].get("run_token").is_none());
    assert!(body["Item"].get("task").is_none());
    assert!(body["Item"].get("inputs").is_none());
}

#[tokio::test]
async fn approval_application_is_conditional_and_stores_signed_evidence() {
    let response = Response::builder()
        .status(200)
        .header("content-type", "application/x-amz-json-1.0")
        .body(SdkBody::from(br#"{}"#.to_vec()))
        .expect("DynamoDB response");
    let (http_client, request) = capture_request(Some(response));
    let dynamo = DynamoClient::from_conf(
        aws_sdk_dynamodb::Config::builder()
            .region(Region::new("us-east-1"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://dynamodb.invalid")
            .http_client(http_client)
            .build(),
    );
    let document = json!({ "kind": "ApprovalRecord", "marker": "signed" });
    DynamoAuthorityStore::new(dynamo, "authority")
        .apply_or_replay(
            "run-example",
            ApprovalApplication {
                request_digest:
                    "sha256:1111111111111111111111111111111111111111111111111111111111111111"
                        .to_owned(),
                state: RunState::Approved,
                updated_at: 1_800_000_000,
                expires_at: 1_800_000_300,
                approval: StoredApproval {
                    id: "approval-example".to_owned(),
                    digest:
                        "sha256:2222222222222222222222222222222222222222222222222222222222222222"
                            .to_owned(),
                    document: document.clone(),
                },
            },
        )
        .await
        .expect("approval stored");

    let request = request.expect_request();
    assert_eq!(
        request.headers().get("x-amz-target"),
        Some("DynamoDB_20120810.UpdateItem")
    );
    let body: serde_json::Value =
        serde_json::from_slice(request.body().bytes().expect("DynamoDB request body"))
            .expect("DynamoDB request JSON");
    assert_eq!(
        body["ConditionExpression"],
        "#state = :held AND request_digest = :request_digest AND expires_at > :updated_at"
    );
    assert_eq!(body["ExpressionAttributeValues"][":state"]["S"], "approved");
    assert_eq!(
        body["ExpressionAttributeValues"][":approval_id"]["S"],
        "approval-example"
    );
    assert_eq!(
        body["ExpressionAttributeValues"][":approval_digest"]["S"],
        "sha256:2222222222222222222222222222222222222222222222222222222222222222"
    );
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(
            body["ExpressionAttributeValues"][":approval_record"]["S"]
                .as_str()
                .expect("approval document"),
        )
        .expect("stored approval JSON"),
        document
    );
    assert!(body.to_string().find("run_token").is_none());
}

#[tokio::test]
async fn approved_run_read_restores_the_exact_signed_evidence() {
    let record = held_run_record();
    let document = json!({ "kind": "ApprovalRecord", "marker": "signed" });
    let response = Response::builder()
        .status(200)
        .header("content-type", "application/x-amz-json-1.0")
        .body(SdkBody::from(
            json!({
                "Item": {
                    "run_id": { "S": "run-example" },
                    "runtime_arn": { "S": record.agent_ref },
                    "caller_principal": { "S": record.caller_principal },
                    "caller": { "S": serde_json::to_string(&record.caller).expect("caller") },
                    "state": { "S": "approved" },
                    "created_at": { "N": "1800000000" },
                    "updated_at": { "N": "1800000000" },
                    "expires_at": { "N": "1800000300" },
                    "request_digest": { "S": record.request_digest.expect("digest") },
                    "differences": { "S": serde_json::to_string(&record.differences).expect("differences") },
                    "approval_id": { "S": "approval-example" },
                    "approval_digest": { "S": "sha256:2222222222222222222222222222222222222222222222222222222222222222" },
                    "approval_record": { "S": document.to_string() }
                }
            })
            .to_string()
            .into_bytes(),
        ))
        .expect("DynamoDB response");
    let (http_client, _) = capture_request(Some(response));
    let dynamo = DynamoClient::from_conf(
        aws_sdk_dynamodb::Config::builder()
            .region(Region::new("us-east-1"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://dynamodb.invalid")
            .http_client(http_client)
            .build(),
    );

    let stored = DynamoAuthorityStore::new(dynamo, "authority")
        .run_record("run-example")
        .await
        .expect("run read")
        .expect("run");
    assert_eq!(stored.state, RunState::Approved);
    assert!(!stored.state.authorizes_tools());
    let approval = stored.approval.expect("approval evidence");
    assert_eq!(approval.id, "approval-example");
    assert_eq!(approval.document, document);
}

#[tokio::test]
async fn approval_conflict_refuses_different_stored_signed_evidence() {
    let record = held_run_record();
    let stored_document = json!({ "kind": "ApprovalRecord", "marker": "stored" });
    let events = [
        dynamo_event_status(
            400,
            r#"{"__type":"com.amazonaws.dynamodb.v20120810#ConditionalCheckFailedException","Message":"The run changed."}"#,
        ),
        dynamo_event(
            &json!({
                "Item": {
                    "run_id": { "S": "run-example" },
                    "runtime_arn": { "S": record.agent_ref },
                    "caller_principal": { "S": record.caller_principal },
                    "caller": { "S": serde_json::to_string(&record.caller).expect("caller") },
                    "state": { "S": "approved" },
                    "created_at": { "N": "1800000000" },
                    "updated_at": { "N": "1800000000" },
                    "expires_at": { "N": "1800000300" },
                    "request_digest": { "S": record.request_digest.expect("digest") },
                    "differences": { "S": serde_json::to_string(&record.differences).expect("differences") },
                    "approval_id": { "S": "approval-example" },
                    "approval_digest": { "S": "sha256:2222222222222222222222222222222222222222222222222222222222222222" },
                    "approval_record": { "S": stored_document.to_string() }
                }
            })
            .to_string(),
        ),
    ];
    let http = StaticReplayClient::new(events.into());
    let dynamo = DynamoClient::from_conf(
        aws_sdk_dynamodb::Config::builder()
            .region(Region::new("us-east-1"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://dynamodb.invalid")
            .http_client(http.clone())
            .build(),
    );
    let result = DynamoAuthorityStore::new(dynamo, "authority")
        .apply_or_replay(
            "run-example",
            ApprovalApplication {
                request_digest:
                    "sha256:1111111111111111111111111111111111111111111111111111111111111111"
                        .to_owned(),
                state: RunState::Approved,
                updated_at: 1_800_000_000,
                expires_at: 1_800_000_300,
                approval: StoredApproval {
                    id: "approval-example".to_owned(),
                    digest:
                        "sha256:2222222222222222222222222222222222222222222222222222222222222222"
                            .to_owned(),
                    document: json!({ "kind": "ApprovalRecord", "marker": "attempted" }),
                },
            },
        )
        .await;

    assert!(result.is_err());
    let requests = http.actual_requests().collect::<Vec<_>>();
    assert_eq!(requests.len(), 2);
    assert_eq!(dynamo_target(requests[0]), "DynamoDB_20120810.UpdateItem");
    assert_eq!(dynamo_target(requests[1]), "DynamoDB_20120810.GetItem");
}

#[tokio::test]
async fn pending_report_scan_reads_only_unexpired_held_rows() {
    let record = held_run_record();
    let response = Response::builder()
        .status(200)
        .header("content-type", "application/x-amz-json-1.0")
        .body(SdkBody::from(
            json!({
                "Items": [{
                    "run_id": { "S": "run-example" },
                    "runtime_arn": { "S": record.agent_ref },
                    "caller_principal": { "S": record.caller_principal },
                    "caller": { "S": serde_json::to_string(&record.caller).expect("caller") },
                    "state": { "S": "held" },
                    "created_at": { "N": "1800000000" },
                    "updated_at": { "N": "1800000000" },
                    "expires_at": { "N": "1800000600" },
                    "request_digest": { "S": record.request_digest.expect("digest") },
                    "differences": { "S": serde_json::to_string(&record.differences).expect("differences") }
                }]
            })
            .to_string()
            .into_bytes(),
        ))
        .expect("DynamoDB response");
    let (http_client, request) = capture_request(Some(response));
    let dynamo = DynamoClient::from_conf(
        aws_sdk_dynamodb::Config::builder()
            .region(Region::new("us-east-1"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://dynamodb.invalid")
            .http_client(http_client)
            .build(),
    );
    let reports = DynamoAuthorityStore::new(dynamo, "authority")
        .pending_held_reports(1_800_000_100)
        .await
        .expect("pending reports");

    assert_eq!(reports.len(), 1);
    assert_eq!(reports[0].0, "run-example");
    let request = request.expect_request();
    assert_eq!(
        request.headers().get("x-amz-target"),
        Some("DynamoDB_20120810.Scan")
    );
    let body: serde_json::Value =
        serde_json::from_slice(request.body().bytes().expect("DynamoDB request body"))
            .expect("DynamoDB request JSON");
    assert_eq!(
        body["FilterExpression"],
        "#state = :held AND expires_at > :now"
    );
    assert_eq!(body["ExpressionAttributeValues"][":held"]["S"], "held");
    assert_eq!(body["ExpressionAttributeValues"][":now"]["N"], "1800000100");
}

fn stored_authority_response(state: &str) -> Response<SdkBody> {
    Response::builder()
        .status(200)
        .header("content-type", "application/x-amz-json-1.0")
        .body(SdkBody::from(
            json!({
                "Item": {
                    "run_id": { "S": "run-example" },
                    "grant_digest": { "S": "sha256:digest-example" },
                    "runtime_arn": { "S": "arn:aws:bedrock-agentcore:us-east-2:aws:runtime/runtime-example" },
                    "caller_principal": { "S": "arn:aws:iam::aws:role/example-caller" },
                    "agent_id": { "S": "agent-example" },
                    "harness_id": { "S": "harness-example" },
                    "state": { "S": state },
                    "created_at": { "N": "1800000000" },
                    "updated_at": { "N": "1800000000" },
                    "expires_at": { "N": "1900000000" },
                    "allowed_tools": { "S": "[\"tool-one\"]" }
                }
            })
            .to_string()
            .into_bytes(),
        ))
        .expect("DynamoDB response")
}

#[tokio::test]
async fn reads_the_launcher_subject_with_held_authority() {
    let store = authority_store(stored_authority_response("admitted"));

    let authority = store
        .held_authority("run-example")
        .await
        .expect("authority read")
        .expect("admitted authority");

    assert_eq!(authority.agent_id.as_deref(), Some("agent-example"));
    assert_eq!(authority.harness_id.as_deref(), Some("harness-example"));
}

fn authority_store(response: Response<SdkBody>) -> DynamoAuthorityStore {
    let (http_client, _) = capture_request(Some(response));
    let dynamo = DynamoClient::from_conf(
        aws_sdk_dynamodb::Config::builder()
            .region(Region::new("us-east-1"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://dynamodb.invalid")
            .http_client(http_client)
            .build(),
    );
    DynamoAuthorityStore::new(dynamo, "authority")
}

#[tokio::test]
async fn an_unknown_stored_state_never_reauthorizes_the_run() {
    let tool_store = authority_store(stored_authority_response("future-state"));
    assert!(tool_store.held_authority("run-example").await.is_err());

    let status_store = authority_store(stored_authority_response("future-state"));
    assert!(status_store.run_record("run-example").await.is_err());
}

#[tokio::test]
async fn waiting_and_refused_rows_never_return_tool_authority() {
    for state in ["held", "approved", "refused"] {
        let store = authority_store(stored_authority_response(state));
        assert!(
            store
                .held_authority("run-example")
                .await
                .expect("known non-authorizing state")
                .is_none()
        );
    }
}

#[tokio::test]
async fn cancelling_authority_keeps_status_and_removes_authorizing_fields() {
    let response = Response::builder()
        .status(200)
        .header("content-type", "application/x-amz-json-1.0")
        .body(SdkBody::from(br#"{}"#.to_vec()))
        .expect("DynamoDB response");
    let (http_client, request) = capture_request(Some(response));
    let dynamo = DynamoClient::from_conf(
        aws_sdk_dynamodb::Config::builder()
            .region(Region::new("us-east-1"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://dynamodb.invalid")
            .http_client(http_client)
            .build(),
    );
    let store = DynamoAuthorityStore::new(dynamo, "authority");

    store
        .delete_authority("run-example", "arn:aws:iam::aws:role/example-caller")
        .await
        .expect("authority cancellation");

    let request = request.expect_request();
    assert_eq!(
        request.headers().get("x-amz-target"),
        Some("DynamoDB_20120810.UpdateItem")
    );
    let body: serde_json::Value =
        serde_json::from_slice(request.body().bytes().expect("DynamoDB request body"))
            .expect("DynamoDB request JSON");
    assert_eq!(body["Key"]["run_id"]["S"], "run-example");
    assert_eq!(body["ExpressionAttributeNames"]["#state"], "state");
    assert_eq!(
        body["ExpressionAttributeValues"][":caller_principal"]["S"],
        "arn:aws:iam::aws:role/example-caller"
    );
    assert_eq!(
        body["ExpressionAttributeValues"][":cancelled"]["S"],
        "cancelled"
    );
    assert_eq!(
        body["ExpressionAttributeValues"][":responded"]["S"],
        "responded"
    );
    assert!(
        body["ConditionExpression"]
            .as_str()
            .is_some_and(|expression| expression.contains(":responded"))
    );
    assert!(
        body["UpdateExpression"]
            .as_str()
            .is_some_and(|expression| expression.contains("REMOVE grant_digest, allowed_tools"))
    );
}

#[tokio::test]
async fn response_state_updates_preserve_authority_and_only_real_changes_advance() {
    for (state, expected_condition, expected_update, expected_values) in [
        (
            RunState::Running,
            "attribute_exists(run_id) AND (attribute_not_exists(#state) OR #state = :admitted)",
            "SET #state = :state, updated_at = :updated_at",
            &[":admitted", ":state", ":updated_at"][..],
        ),
        (
            RunState::Responded,
            "attribute_exists(run_id) AND (attribute_not_exists(#state) OR #state IN (:admitted, :running))",
            "SET #state = :state, updated_at = :updated_at",
            &[":admitted", ":running", ":state", ":updated_at"][..],
        ),
        (
            RunState::Completed,
            "attribute_exists(run_id) AND (attribute_not_exists(#state) OR #state IN (:admitted, :running, :responded))",
            "SET #state = :state, updated_at = :updated_at REMOVE grant_digest, allowed_tools",
            &[
                ":admitted",
                ":responded",
                ":running",
                ":state",
                ":updated_at",
            ][..],
        ),
        (
            RunState::Failed,
            "attribute_exists(run_id) AND (attribute_not_exists(#state) OR #state IN (:admitted, :running, :responded))",
            "SET #state = :state, updated_at = :updated_at REMOVE grant_digest, allowed_tools",
            &[
                ":admitted",
                ":responded",
                ":running",
                ":state",
                ":updated_at",
            ][..],
        ),
    ] {
        let response = Response::builder()
            .status(200)
            .header("content-type", "application/x-amz-json-1.0")
            .body(SdkBody::from(br#"{}"#.to_vec()))
            .expect("DynamoDB response");
        let (http_client, request) = capture_request(Some(response));
        let dynamo = DynamoClient::from_conf(
            aws_sdk_dynamodb::Config::builder()
                .region(Region::new("us-east-1"))
                .credentials_provider(Credentials::new("test", "test", None, None, "test"))
                .endpoint_url("https://dynamodb.invalid")
                .http_client(http_client)
                .build(),
        );

        DynamoAuthorityStore::new(dynamo, "authority")
            .transition_run("run-example", state, 1_800_000_100)
            .await
            .expect("run state update");

        let request = request.expect_request();
        let body: serde_json::Value =
            serde_json::from_slice(request.body().bytes().expect("DynamoDB request body"))
                .expect("DynamoDB request JSON");
        assert_eq!(body["ConditionExpression"], expected_condition);
        assert_eq!(body["UpdateExpression"], expected_update);
        let supplied_values = body["ExpressionAttributeValues"]
            .as_object()
            .expect("expression values");
        let supplied_names = supplied_values
            .keys()
            .map(String::as_str)
            .collect::<std::collections::BTreeSet<_>>();
        assert_eq!(
            supplied_names,
            expected_values
                .iter()
                .copied()
                .collect::<std::collections::BTreeSet<_>>()
        );
        let expressions = format!("{expected_condition} {expected_update}");
        assert!(
            supplied_values
                .keys()
                .all(|placeholder| expressions.contains(placeholder))
        );
    }
}

#[tokio::test]
async fn local_grant_reads_start_from_the_current_runtime_snapshot() {
    let response = Response::builder()
        .status(200)
        .header("content-type", "application/x-amz-json-1.0")
        .body(SdkBody::from(br#"{}"#.to_vec()))
        .expect("DynamoDB response");
    let (http_client, request) = capture_request(Some(response));
    let dynamo = DynamoClient::from_conf(
        aws_sdk_dynamodb::Config::builder()
            .region(Region::new("us-east-1"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://dynamodb.invalid")
            .http_client(http_client)
            .build(),
    );
    let store = DynamoGrantStore::new(dynamo, "grants");

    assert!(
        store
            .snapshot("arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/example")
            .await
            .expect("missing current snapshot")
            .is_none()
    );

    let request = request.expect_request();
    assert_eq!(
        request.headers().get("x-amz-target"),
        Some("DynamoDB_20120810.GetItem")
    );
    let body: serde_json::Value =
        serde_json::from_slice(request.body().bytes().expect("DynamoDB request body"))
            .expect("DynamoDB request JSON");
    assert_eq!(body["TableName"], "grants");
    assert_eq!(
        body["Key"]["runtime_arn"]["S"],
        "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/example"
    );
    assert_eq!(body["Key"]["record_key"]["S"], "current");
    assert!(body["ConsistentRead"].as_bool().unwrap_or(false));
}

#[tokio::test]
async fn older_cleanup_preserves_a_newer_published_snapshot() {
    let runtime_arn = "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/example";
    let events = [
        dynamo_event("{}"),
        dynamo_event("{}"),
        dynamo_event(
            &json!({
                "Item": {
                    "runtime_arn": { "S": runtime_arn },
                    "record_key": { "S": "current" },
                    "snapshot_id": { "S": "newer" },
                    "snapshot_sequence": { "N": "200" },
                    "synced_at": { "N": "1900000001" },
                    "valid_for_seconds": { "N": "600" }
                }
            })
            .to_string(),
        ),
        dynamo_event(
            &json!({
                "Items": [
                    {
                        "runtime_arn": { "S": runtime_arn },
                        "record_key": { "S": "snapshot/older/grant/00000000000000000000" },
                        "snapshot_sequence": { "N": "100" }
                    },
                    {
                        "runtime_arn": { "S": runtime_arn },
                        "record_key": { "S": "snapshot/newer/grant/00000000000000000000" },
                        "snapshot_sequence": { "N": "200" }
                    }
                ],
                "Count": 2,
                "ScannedCount": 2
            })
            .to_string(),
        ),
        dynamo_event("{}"),
        dynamo_event(
            &json!({
                "Item": {
                    "runtime_arn": { "S": runtime_arn },
                    "record_key": { "S": "current" },
                    "snapshot_id": { "S": "newer" },
                    "snapshot_sequence": { "N": "200" },
                    "synced_at": { "N": "1900000001" },
                    "valid_for_seconds": { "N": "600" }
                }
            })
            .to_string(),
        ),
        dynamo_event(
            &json!({
                "Items": [{
                    "runtime_arn": { "S": runtime_arn },
                    "record_key": { "S": "snapshot/newer/grant/00000000000000000000" },
                    "snapshot_sequence": { "N": "200" },
                    "flow_grant": { "S": json!({
                        "kind": "FlowGrant",
                        "metadata": { "id": "newer-grant" }
                    }).to_string() }
                }],
                "Count": 1,
                "ScannedCount": 1
            })
            .to_string(),
        ),
    ];
    let http = StaticReplayClient::new(events.into());
    let dynamo = DynamoClient::from_conf(
        aws_sdk_dynamodb::Config::builder()
            .region(Region::new("us-east-1"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://dynamodb.invalid")
            .http_client(http.clone())
            .build(),
    );
    let store = DynamoGrantStore::new(dynamo, "grants");

    store
        .replace_snapshot(
            runtime_arn,
            "older",
            100,
            1_900_000_000,
            600,
            &[json!({ "kind": "FlowGrant", "metadata": { "id": "grant-example" } })],
        )
        .await
        .expect("snapshot replacement");

    let snapshot = store
        .snapshot(runtime_arn)
        .await
        .expect("newer snapshot read")
        .expect("newer snapshot remains current");
    assert_eq!(
        snapshot.grants[0].pointer("/metadata/id"),
        Some(&json!("newer-grant"))
    );

    let requests = http.actual_requests().collect::<Vec<_>>();
    assert_eq!(requests.len(), 7);
    assert_eq!(dynamo_target(requests[0]), "DynamoDB_20120810.PutItem");
    assert_eq!(
        dynamo_target(requests[1]),
        "DynamoDB_20120810.TransactWriteItems"
    );
    assert_eq!(dynamo_target(requests[2]), "DynamoDB_20120810.GetItem");
    assert_eq!(dynamo_target(requests[3]), "DynamoDB_20120810.Query");
    assert_eq!(dynamo_target(requests[4]), "DynamoDB_20120810.DeleteItem");
    assert_eq!(dynamo_target(requests[5]), "DynamoDB_20120810.GetItem");
    assert_eq!(dynamo_target(requests[6]), "DynamoDB_20120810.Query");

    let staged = dynamo_body(requests[0]);
    assert_eq!(
        staged["Item"]["record_key"]["S"],
        "snapshot/older/grant/00000000000000000000"
    );
    assert_eq!(staged["Item"]["snapshot_sequence"]["N"], "100");
    assert_eq!(
        staged["Item"]["flow_grant"]["S"],
        json!({
            "kind": "FlowGrant",
            "metadata": { "id": "grant-example" }
        })
        .to_string()
    );

    let transaction = dynamo_body(requests[1]);
    let marker = &transaction["TransactItems"][0]["Put"];
    assert_eq!(
        marker["ConditionExpression"],
        "attribute_not_exists(#snapshot_sequence) OR #snapshot_sequence < :new_sequence"
    );
    assert_eq!(
        marker["ExpressionAttributeValues"][":new_sequence"]["N"],
        "100"
    );
    assert_eq!(marker["Item"]["record_key"]["S"], "current");
    assert_eq!(marker["Item"]["snapshot_id"]["S"], "older");
    assert_eq!(marker["Item"]["snapshot_sequence"]["N"], "100");
    assert_eq!(marker["Item"]["synced_at"]["N"], "1900000000");
    assert_eq!(marker["Item"]["valid_for_seconds"]["N"], "600");

    let deleted = dynamo_body(requests[4]);
    assert_eq!(
        deleted["Key"]["record_key"]["S"],
        "snapshot/older/grant/00000000000000000000"
    );
}

#[tokio::test]
async fn older_snapshot_publish_is_refused_and_cleans_only_its_staged_rows() {
    let runtime_arn = "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/example";
    let events = [
        dynamo_event("{}"),
        dynamo_event_status(
            400,
            r#"{"__type":"com.amazonaws.dynamodb.v20120810#TransactionCanceledException","CancellationReasons":[{"Code":"ConditionalCheckFailed"}],"Message":"The snapshot was superseded."}"#,
        ),
        dynamo_event("{}"),
    ];
    let http = StaticReplayClient::new(events.into());
    let dynamo = DynamoClient::from_conf(
        aws_sdk_dynamodb::Config::builder()
            .region(Region::new("us-east-1"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://dynamodb.invalid")
            .http_client(http.clone())
            .build(),
    );

    let result = DynamoGrantStore::new(dynamo, "grants")
        .replace_snapshot(
            runtime_arn,
            "older",
            100,
            1_900_000_000,
            600,
            &[json!({ "kind": "FlowGrant" })],
        )
        .await;

    assert!(result.is_err());
    let requests = http.actual_requests().collect::<Vec<_>>();
    assert_eq!(requests.len(), 3);
    assert_eq!(dynamo_target(requests[0]), "DynamoDB_20120810.PutItem");
    assert_eq!(
        dynamo_target(requests[1]),
        "DynamoDB_20120810.TransactWriteItems"
    );
    assert_eq!(dynamo_target(requests[2]), "DynamoDB_20120810.DeleteItem");
    assert_eq!(
        dynamo_body(requests[2])["Key"]["record_key"]["S"],
        "snapshot/older/grant/00000000000000000000"
    );
}

fn dynamo_event(body: &str) -> ReplayEvent {
    dynamo_event_status(200, body)
}

fn dynamo_event_status(status: u16, body: &str) -> ReplayEvent {
    ReplayEvent::new(
        Request::builder()
            .method("POST")
            .uri("https://dynamodb.invalid/")
            .body(SdkBody::empty())
            .expect("request"),
        Response::builder()
            .status(status)
            .header("content-type", "application/x-amz-json-1.0")
            .body(SdkBody::from(body.as_bytes().to_vec()))
            .expect("response"),
    )
}

fn dynamo_target(request: &aws_smithy_runtime_api::client::orchestrator::HttpRequest) -> &str {
    request
        .headers()
        .get("x-amz-target")
        .expect("DynamoDB target")
}

fn dynamo_body(
    request: &aws_smithy_runtime_api::client::orchestrator::HttpRequest,
) -> serde_json::Value {
    serde_json::from_slice(request.body().bytes().expect("DynamoDB request body"))
        .expect("DynamoDB request JSON")
}

#[tokio::test]
async fn runtime_stopper_uses_the_documented_session_operation() {
    let run_id = "_run-with_invalid--characters-01234567890123456789";
    let (http_client, request) = capture_request(None);
    let runtime = RuntimeClient::from_conf(
        aws_sdk_bedrockagentcore::Config::builder()
            .region(Region::new("us-east-1"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://runtime.invalid")
            .http_client(http_client)
            .build(),
    );
    let stopper = AwsRuntimeSessionStopper::new(runtime);

    let _ = stopper
        .stop_session(
            "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/runtime-example",
            run_id,
            Some("endpoint-example"),
        )
        .await;

    let request = request.expect_request();
    assert!(request.uri().contains("/stopruntimesession"));
    assert!(request.uri().ends_with("?qualifier=endpoint-example"));
    assert_eq!(
        request
            .headers()
            .get("x-amzn-bedrock-agentcore-runtime-session-id"),
        Some(run_id)
    );
    let body: serde_json::Value =
        serde_json::from_slice(request.body().bytes().expect("runtime request body"))
            .expect("runtime request JSON");
    assert_eq!(
        body["clientToken"],
        "d2468639530308b29f4dfe45d5e932a10533acf95c00eb621fabb1862f2a0193"
    );
}
