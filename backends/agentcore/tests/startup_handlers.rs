use hypershell_agentcore::startup::{
    CredentialSource, LeaseClient, LeaseRenewalError, RegistrationSecretWriter, StartupConfig,
    StartupHandlerError, register_handler, renew_handler,
};
use hypershell_governor_core::{
    ControlPlane, Driver, GovernorError, RegistrationSession, SecretString,
    generated::{
        Backend, RegistrationRequest, RegistrationRequestCapabilities, RegistrationResponse,
    },
};
use serde_json::json;
use std::sync::{Arc, Mutex};

#[derive(Clone, Default)]
struct FakeSecretStore {
    reads: Arc<Mutex<Vec<String>>>,
    value: Arc<Mutex<String>>,
    writes: Arc<Mutex<Vec<(String, String)>>>,
}

impl FakeSecretStore {
    fn with_value(value: impl Into<String>) -> Self {
        Self {
            value: Arc::new(Mutex::new(value.into())),
            ..Self::default()
        }
    }
}

impl CredentialSource for FakeSecretStore {
    type Error = std::io::Error;

    async fn read_secret(&self, secret_arn: &str) -> Result<String, Self::Error> {
        self.reads
            .lock()
            .expect("reads")
            .push(secret_arn.to_owned());
        Ok(self.value.lock().expect("value").clone())
    }
}

impl RegistrationSecretWriter for FakeSecretStore {
    type Error = std::io::Error;

    async fn write_secret(&self, secret_arn: &str, value: &str) -> Result<(), Self::Error> {
        self.writes
            .lock()
            .expect("writes")
            .push((secret_arn.to_owned(), value.to_owned()));
        Ok(())
    }
}

#[derive(Clone, Default)]
struct FakeControlPlane {
    registrations: Arc<Mutex<Vec<(String, String)>>>,
    backend_reads: Arc<Mutex<usize>>,
}

impl ControlPlane for FakeControlPlane {
    async fn register(
        &self,
        enrollment_token: &SecretString,
        request: &RegistrationRequest,
    ) -> Result<RegistrationSession, GovernorError> {
        self.registrations.lock().expect("registrations").push((
            enrollment_token.expose().to_owned(),
            request.instance_id.clone().unwrap_or_default(),
        ));
        Ok(RegistrationSession::new(
            RegistrationResponse {
                backend: None,
                backend_credential: None,
                backend_id: Some("backend-1".to_owned()),
                lease_duration_seconds: std::num::NonZeroU64::new(60),
                lease_generation: Some("1".to_owned()),
                registration_resource_version: Some("version-1".to_owned()),
                selected_protocol_version: Some("1".to_owned()),
                selected_resource_api_version: Some("v0".to_owned()),
                server_time: None,
                session_id: Some("session-1".to_owned()),
            },
            SecretString::new("backend-credential".to_owned()),
        ))
    }

    async fn read_backend(&self, _session: &RegistrationSession) -> Result<Backend, GovernorError> {
        *self.backend_reads.lock().expect("backend reads") += 1;
        serde_json::from_value(json!({
            "apiVersion": "v0",
            "kind": "Backend",
            "metadata": {
                "id": "backend-1",
                "generation": 1,
                "resourceVersion": "version-1"
            },
            "spec": {
                "displayName": "Example backend",
                "capabilities": {
                    "supportedFeatures": ["registration"],
                    "runtimeContainment": {
                        "description": "No runtime is attached.",
                        "controls": []
                    },
                    "modelGateway": { "kind": "none", "spendLevel": "none" }
                }
            },
            "status": { "observedGeneration": 1, "conditions": [] }
        }))
        .map_err(|_| GovernorError::protocol("The fake Backend resource is invalid."))
    }
}

struct FakeDriver;

impl Driver for FakeDriver {
    fn capabilities(&self) -> RegistrationRequestCapabilities {
        RegistrationRequestCapabilities::default()
    }
}

#[derive(Clone)]
struct FakeLeaseClient {
    result: Result<(), LeaseRenewalError>,
    sessions: Arc<Mutex<Vec<String>>>,
}

impl LeaseClient for FakeLeaseClient {
    async fn renew(
        &self,
        registration: &hypershell_agentcore::startup::RegistrationSecret,
    ) -> Result<(), LeaseRenewalError> {
        self.sessions
            .lock()
            .expect("sessions")
            .push(registration.session_id.clone());
        self.result.clone()
    }
}

fn startup_config() -> StartupConfig {
    StartupConfig::from_vars(|name| {
        (name == "HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN").then(|| "secret-arn".to_owned())
    })
    .expect("startup config")
}

fn stored_registration() -> &'static str {
    r#"{"backendCredential":"stored-credential","sessionId":"stored-session","leaseGeneration":"7","backendId":"backend-1"}"#
}

#[tokio::test]
async fn register_handler_stores_exact_secret_and_returns_only_backend_id() {
    let store = FakeSecretStore::with_value("enr_example.Y29kZQ");
    let control_plane = FakeControlPlane::default();

    let result = register_handler(
        &startup_config(),
        store.clone(),
        "https://api.example.test".to_owned(),
        "instance-1".to_owned(),
        FakeDriver,
        control_plane.clone(),
    )
    .await
    .expect("registration succeeds");

    assert_eq!(
        serde_json::to_value(result).expect("result JSON"),
        json!({ "backendId": "backend-1" })
    );
    assert_eq!(
        *store.reads.lock().expect("reads"),
        ["secret-arn".to_owned()]
    );
    assert_eq!(
        *control_plane.registrations.lock().expect("registrations"),
        [("enr_example.Y29kZQ".to_owned(), "instance-1".to_owned())]
    );
    assert_eq!(*control_plane.backend_reads.lock().expect("reads"), 1);
    assert_eq!(
        *store.writes.lock().expect("writes"),
        [(
            "secret-arn".to_owned(),
            r#"{"backendCredential":"backend-credential","sessionId":"session-1","leaseGeneration":"1","backendId":"backend-1"}"#.to_owned()
        )]
    );
}

// Registration runs during every first apply, including the next apply of an install that already
// registered. A secret that already holds the account credential must never be sent as a code again.
#[tokio::test]
async fn register_handler_returns_the_stored_backend_id_without_registering_again() {
    let store = FakeSecretStore::with_value(stored_registration());
    let control_plane = FakeControlPlane::default();

    let result = register_handler(
        &startup_config(),
        store.clone(),
        "https://api.example.test".to_owned(),
        "instance-1".to_owned(),
        FakeDriver,
        control_plane.clone(),
    )
    .await
    .expect("an already registered secret succeeds");

    assert_eq!(
        serde_json::to_value(result).expect("result JSON"),
        json!({ "backendId": "backend-1" })
    );
    assert_eq!(
        *store.reads.lock().expect("reads"),
        ["secret-arn".to_owned()]
    );
    assert!(
        control_plane
            .registrations
            .lock()
            .expect("registrations")
            .is_empty(),
        "the stored credential must never be sent as a registration"
    );
    assert_eq!(*control_plane.backend_reads.lock().expect("reads"), 0);
    assert!(
        store.writes.lock().expect("writes").is_empty(),
        "the stored credential must not be rewritten"
    );
}

// A partly written or corrupted registration can hold the live account credential: refuse it locally,
// never send it as an enrollment code.
#[tokio::test]
async fn register_handler_refuses_an_incomplete_registration_without_sending_it() {
    for stored in [
        r#"{"backendCredential":"stored-credential","sessionId":"stored-session","leaseGeneration":"7"}"#,
        r#"{"backendCredential":"stored-credential","sessionId":"","leaseGeneration":"7","backendId":"backend-1"}"#,
        r#"  {"backendCredential":"stored-cred"#,
    ] {
        let store = FakeSecretStore::with_value(stored);
        let control_plane = FakeControlPlane::default();

        let error = register_handler(
            &startup_config(),
            store.clone(),
            "https://api.example.test".to_owned(),
            "instance-1".to_owned(),
            FakeDriver,
            control_plane.clone(),
        )
        .await
        .expect_err("an incomplete registration is refused");

        assert_eq!(
            error.to_string(),
            "The credential secret holds an incomplete registration; replace it with a new enrollment code."
        );
        assert!(
            !error.to_string().contains("stored"),
            "the error names no secret value"
        );
        assert!(
            control_plane
                .registrations
                .lock()
                .expect("registrations")
                .is_empty(),
            "an incomplete registration must never be sent"
        );
        assert_eq!(*control_plane.backend_reads.lock().expect("reads"), 0);
        assert!(store.writes.lock().expect("writes").is_empty());
    }
}

// Only an enrollment code (enr_...) is ever sent to register; anything else stays in the account.
#[tokio::test]
async fn register_handler_sends_only_an_enrollment_code() {
    // An empty secret is already refused earlier as an unavailable credential.
    for stored in ["not-a-code", "stored-credential", " enr_leading-space"] {
        let store = FakeSecretStore::with_value(stored);
        let control_plane = FakeControlPlane::default();

        let error = register_handler(
            &startup_config(),
            store.clone(),
            "https://api.example.test".to_owned(),
            "instance-1".to_owned(),
            FakeDriver,
            control_plane.clone(),
        )
        .await
        .expect_err("a value that is not an enrollment code is refused");

        assert_eq!(
            error.to_string(),
            "The credential secret holds no enrollment code; put the code from the Register page in it."
        );
        assert!(
            control_plane
                .registrations
                .lock()
                .expect("registrations")
                .is_empty(),
            "only an enrollment code may be sent"
        );
        assert_eq!(*control_plane.backend_reads.lock().expect("reads"), 0);
        assert!(store.writes.lock().expect("writes").is_empty());
    }
}

#[tokio::test]
async fn renew_handler_calls_control_plane_with_stored_session() {
    let store = FakeSecretStore::with_value(stored_registration());
    let sessions = Arc::new(Mutex::new(Vec::new()));

    renew_handler(
        &startup_config(),
        store.clone(),
        FakeLeaseClient {
            result: Ok(()),
            sessions: sessions.clone(),
        },
    )
    .await
    .expect("renewal succeeds");

    assert_eq!(
        *store.reads.lock().expect("reads"),
        ["secret-arn".to_owned()]
    );
    assert_eq!(*sessions.lock().expect("sessions"), ["stored-session"]);
}

#[tokio::test]
async fn renew_handler_surfaces_session_fenced() {
    assert_renewal_error(LeaseRenewalError::SessionFenced {
        status: 409,
        code: "SESSION_FENCED".to_owned(),
    })
    .await;
}

#[tokio::test]
async fn renew_handler_surfaces_unavailable_error() {
    assert_renewal_error(LeaseRenewalError::Unavailable {
        status: None,
        code: None,
    })
    .await;
}

async fn assert_renewal_error(expected: LeaseRenewalError) {
    let sessions = Arc::new(Mutex::new(Vec::new()));
    let result = renew_handler(
        &startup_config(),
        FakeSecretStore::with_value(stored_registration()),
        FakeLeaseClient {
            result: Err(expected.clone()),
            sessions: sessions.clone(),
        },
    )
    .await;

    assert_eq!(result, Err(StartupHandlerError::Renewal(expected)));
    assert_eq!(*sessions.lock().expect("sessions"), ["stored-session"]);
}
