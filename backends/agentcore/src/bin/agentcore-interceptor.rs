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
const RUN_TOKEN_ISSUER_ENV: &str = "HYPERSHELL_RUN_TOKEN_ISSUER";
const RUN_TOKEN_AUDIENCE_ENV: &str = "HYPERSHELL_RUN_TOKEN_AUDIENCE";

#[tokio::main]
async fn main() -> Result<(), Error> {
    lambda_runtime::tracing::init_default_subscriber();
    let key_id = required_env(RUN_TOKEN_KEY_ID_ENV)?;
    let issuer = required_env(RUN_TOKEN_ISSUER_ENV)?;
    let audience = required_env(RUN_TOKEN_AUDIENCE_ENV)?;
    let table_name = required_env(AUTHORITY_TABLE_ENV)?;
    let sdk_config = aws_config::load_defaults(BehaviorVersion::latest()).await;
    let store = DynamoAuthorityStore::new(DynamoClient::new(&sdk_config), table_name);
    let public_key = load_public_key(&KmsClient::new(&sdk_config), &key_id).await?;
    let interceptor = Arc::new(
        Interceptor::new(key_id, public_key, issuer, audience, store)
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

#[cfg(test)]
mod tests {
    use super::{InterceptorMode, cancel_request, entry_coordinates, load_public_key};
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
            InterceptorMode::from_value(Some("cancel")).expect("cancel mode"),
            InterceptorMode::Cancel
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
    fn accepts_only_the_iam_authenticated_cancel_path() {
        let event = json!({
            "requestContext": {
                "http": { "method": "POST" },
                "authorizer": { "iam": { "userArn": "arn:aws:iam::111122223333:role/example-caller" } }
            },
            "rawPath": "/api/v1/runs/run-example/cancel"
        });

        assert_eq!(
            cancel_request(&event).expect("cancel request"),
            (
                "run-example",
                "arn:aws:iam::111122223333:role/example-caller"
            )
        );
        let mut wrong_method = event.clone();
        *wrong_method
            .pointer_mut("/requestContext/http/method")
            .expect("method") = json!("GET");
        assert!(cancel_request(&wrong_method).is_err());
        assert!(cancel_request(&json!({})).is_err());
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
