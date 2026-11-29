use aws_sdk_bedrockagentcore::{
    Client as RuntimeClient,
    config::{Credentials, Region},
};
use aws_sdk_dynamodb::Client as DynamoClient;
use aws_smithy_http_client::test_util::capture_request;
use hypershell_agentcore::{
    aws::{AwsGovernorConfig, AwsGovernorEffects},
    governor::{GovernorEffects, RuntimeInvocation},
};
use serde_json::json;

const EXPECTED_RUN_TOKEN_HEADER: &str = "x-amzn-bedrock-agentcore-runtime-custom-run-token";

#[tokio::test]
async fn runtime_invocation_sends_the_exact_run_token_header() {
    let (http_client, request) = capture_request(None);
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
    let effects = AwsGovernorEffects::new(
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
    );

    let _ = effects
        .invoke_runtime(&RuntimeInvocation {
            run_id: "run-1".to_owned(),
            run_token: "signed-run-token".to_owned(),
            payload: json!({ "task": "example" }),
        })
        .await;

    let request = request.expect_request();
    let run_token = request
        .headers()
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case(EXPECTED_RUN_TOKEN_HEADER))
        .map(|(_, value)| value);
    assert_eq!(run_token, Some("signed-run-token"));
}
