use aws_sdk_bedrockagentcore::{
    Client as RuntimeClient,
    config::{Credentials, Region},
};
use aws_sdk_dynamodb::Client as DynamoClient;
use aws_smithy_http_client::test_util::{CaptureRequestReceiver, capture_request};
use aws_smithy_types::body::SdkBody;
use http::Response;
use hypershell_agentcore::{
    aws::{AwsGovernorConfig, AwsGovernorEffects},
    governor::{GovernorEffects, RuntimeInvocation},
};
use serde_json::json;

const EXPECTED_RUN_TOKEN_HEADER: &str = "x-amzn-bedrock-agentcore-runtime-custom-run-token";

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
