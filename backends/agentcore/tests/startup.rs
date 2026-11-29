use hypershell_agentcore::startup::{
    CredentialSource, StartupConfig, load_registration_credential,
};
use std::collections::HashMap;

#[derive(Clone)]
struct FakeSecret;

impl CredentialSource for FakeSecret {
    type Error = std::io::Error;

    async fn read_secret(&self, secret_arn: &str) -> Result<String, std::io::Error> {
        assert_eq!(secret_arn, "secret-arn");
        Ok("registration-credential".to_owned())
    }
}

#[test]
fn refuses_a_credential_value_from_the_environment() {
    let values = HashMap::from([(
        "HYPERSHELL_GOVERNOR_CREDENTIAL".to_owned(),
        "must-not-be-used".to_owned(),
    )]);

    assert!(StartupConfig::from_vars(|name| values.get(name).cloned()).is_err());
}

#[tokio::test]
async fn reads_the_registration_credential_from_the_configured_secret() {
    let values = HashMap::from([(
        "HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN".to_owned(),
        "secret-arn".to_owned(),
    )]);
    let config = StartupConfig::from_vars(|name| values.get(name).cloned())
        .expect("secret reference is accepted");

    let credential = load_registration_credential(&config, FakeSecret)
        .await
        .expect("secret is read");

    assert_eq!(credential, "registration-credential");
}
