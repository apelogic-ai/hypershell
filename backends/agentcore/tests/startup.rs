use hypershell_agentcore::startup::{
    CredentialSource, LeaseClient, RegistrationSecret, StartupConfig, load_registration_credential,
    renew_registration,
};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

#[derive(Clone)]
struct FakeSecret;

#[derive(Clone)]
struct FakeLease {
    sessions: Arc<Mutex<Vec<String>>>,
    fenced: bool,
}

impl LeaseClient for FakeLease {
    type Error = std::io::Error;

    async fn renew(&self, registration: &RegistrationSecret) -> Result<(), Self::Error> {
        self.sessions
            .lock()
            .expect("sessions")
            .push(registration.session_id.clone());
        if self.fenced {
            Err(std::io::Error::other("session fenced"))
        } else {
            Ok(())
        }
    }
}

fn registration() -> RegistrationSecret {
    RegistrationSecret {
        backend_credential: "credential".into(),
        session_id: "session-1".into(),
        lease_generation: "1".into(),
        backend_id: "backend-1".into(),
    }
}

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

#[tokio::test]
async fn renewal_sends_the_stored_session() {
    let sessions = Arc::new(Mutex::new(Vec::new()));
    renew_registration(
        &registration(),
        FakeLease {
            sessions: sessions.clone(),
            fenced: false,
        },
    )
    .await
    .expect("renewed");
    assert_eq!(*sessions.lock().expect("sessions"), ["session-1"]);
}

#[tokio::test]
async fn fenced_renewal_is_surfaced() {
    let result = renew_registration(
        &registration(),
        FakeLease {
            sessions: Arc::new(Mutex::new(Vec::new())),
            fenced: true,
        },
    )
    .await;
    assert!(result.is_err());
}
