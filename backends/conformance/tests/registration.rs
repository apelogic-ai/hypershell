use hypershell_governor_conformance::{FailureMode, Scenario};
use hypershell_governor_core::GovernorConfig;

#[tokio::test]
async fn registers_backend_and_reads_it_in_sync() {
    let scenario = Scenario::new();

    let registered = scenario.register().await.expect("registration succeeds");

    assert_eq!(registered.backend_id(), scenario.backend_id());
    assert_eq!(registered.observed_generation(), registered.generation());
    assert_eq!(scenario.registration_creations(), 1);
    assert_eq!(scenario.resource_reads(), 1);
}

#[tokio::test]
async fn identical_registration_retry_is_idempotent() {
    let scenario = Scenario::new();

    let first = scenario
        .register()
        .await
        .expect("first registration succeeds");
    let second = scenario.register().await.expect("retry succeeds");

    assert_eq!(first, second);
    assert_eq!(scenario.registration_creations(), 1);
    assert_eq!(scenario.registration_calls(), 2);
}

#[tokio::test]
async fn bad_enrollment_token_is_an_error_not_a_panic() {
    let scenario = Scenario::with_failure(FailureMode::BadEnrollmentToken);

    let error = scenario.register().await.expect_err("bad token is refused");

    assert!(error.is_authentication());
}

#[tokio::test]
async fn unsupported_version_is_an_error_not_a_panic() {
    let scenario = Scenario::with_failure(FailureMode::UnsupportedVersion);

    let error = scenario
        .register()
        .await
        .expect_err("unsupported version is refused");

    assert!(error.is_unsupported_version());
}

#[tokio::test]
async fn mismatched_backend_response_is_refused() {
    let scenario = Scenario::with_failure(FailureMode::MismatchedBackend);

    let error = scenario
        .register()
        .await
        .expect_err("mismatched backend is refused");

    assert!(error.is_protocol());
}

#[tokio::test]
async fn configuration_is_loaded_from_environment_values() {
    let environment = Scenario::environment();

    let config = GovernorConfig::from_vars(|name| environment.get(name).cloned())
        .expect("complete environment is accepted");

    assert_eq!(config.api_base_url(), environment.api_base_url());
    assert_eq!(
        config.backend_instance_id(),
        environment.backend_instance_id()
    );
    assert_eq!(format!("{:?}", config.enrollment_token()), "<redacted>");
}

#[tokio::test]
async fn errors_and_debug_output_never_expose_secret_material() {
    let scenario = Scenario::with_failure(FailureMode::ReadAfterCredential);
    let secrets = scenario.secret_material();

    let error = scenario
        .register()
        .await
        .expect_err("resource read is refused after credential decryption");
    let rendered = format!("{error:?}\n{error}");

    for secret in secrets.iter() {
        assert!(!rendered.contains(secret), "error exposed secret material");
    }
}

// A Governor reads its own Backend document back. A key published for an algorithm added later must not make
// that document unreadable: the key's algorithm and JWK are data.
#[test]
fn a_backend_document_with_a_key_for_a_later_algorithm_is_readable() {
    let mut document: serde_json::Value = serde_json::from_str(include_str!(
        "../../../contract/governor/v0/examples/backend.valid.json"
    ))
    .expect("backend example");
    document["spec"]["encryptionKeys"] = serde_json::json!([
        {
            "keyId": "key-1",
            "algorithm": "RSA-OAEP-256",
            "suites": ["RSA-OAEP-256+A256GCM"],
            "publicKeyJwk": { "kty": "RSA", "n": "modulus", "e": "AQAB" }
        },
        {
            "keyId": "key-2",
            "algorithm": "A-LATER-ALGORITHM",
            "suites": ["A-LATER-SUITE"],
            "publicKeyJwk": { "kty": "LATER", "pub": "value" }
        }
    ]);

    let backend: hypershell_governor_core::generated::Backend =
        serde_json::from_value(document).expect("a later algorithm is still a readable Backend");

    let algorithms = backend
        .spec
        .encryption_keys
        .iter()
        .map(|key| key.algorithm.as_str())
        .collect::<Vec<_>>();
    assert_eq!(algorithms, ["RSA-OAEP-256", "A-LATER-ALGORITHM"]);
}
