use hypershell_agentcore::{
    aws::HttpLeaseClient,
    startup::{
        CredentialSource, LeaseClient, LeaseRenewalError, RegistrationSecret,
        RegistrationSecretWriter, StartupConfig, StartupMode, load_registration_credential,
        renew_registration, store_registration_secret,
    },
};
use std::{
    collections::HashMap,
    io::{Read, Write},
    net::TcpListener,
    sync::{Arc, Mutex},
    thread,
};

#[derive(Clone)]
struct FakeSecret;

#[derive(Clone)]
struct FakeLease {
    sessions: Arc<Mutex<Vec<String>>>,
    fenced: bool,
}

impl LeaseClient for FakeLease {
    async fn renew(&self, registration: &RegistrationSecret) -> Result<(), LeaseRenewalError> {
        self.sessions
            .lock()
            .expect("sessions")
            .push(registration.session_id.clone());
        if self.fenced {
            Err(LeaseRenewalError::SessionFenced {
                status: 409,
                code: "SESSION_FENCED".to_owned(),
            })
        } else {
            Ok(())
        }
    }
}

#[derive(Clone, Default)]
struct FakeWriter {
    writes: Arc<Mutex<Vec<(String, String)>>>,
}

impl RegistrationSecretWriter for FakeWriter {
    type Error = std::io::Error;

    async fn write_secret(&self, secret_arn: &str, value: &str) -> Result<(), Self::Error> {
        self.writes
            .lock()
            .expect("writes")
            .push((secret_arn.to_owned(), value.to_owned()));
        Ok(())
    }
}

fn startup_config() -> StartupConfig {
    let values = HashMap::from([(
        "HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN".to_owned(),
        "secret-arn".to_owned(),
    )]);
    StartupConfig::from_vars(|name| values.get(name).cloned())
        .expect("secret reference is accepted")
}

fn registration() -> RegistrationSecret {
    RegistrationSecret {
        backend_credential: "credential".into(),
        session_id: "session-1".into(),
        lease_generation: "1".into(),
        backend_id: "backend-1".into(),
    }
}

#[test]
fn registration_invocation_result_exposes_only_the_backend_id() {
    let result = serde_json::to_value(registration().invocation_result()).expect("result JSON");

    assert_eq!(result, serde_json::json!({ "backendId": "backend-1" }));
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
    assert_eq!(
        result,
        Err(LeaseRenewalError::SessionFenced {
            status: 409,
            code: "SESSION_FENCED".to_owned(),
        })
    );
    assert_eq!(
        result.expect_err("fenced").to_string(),
        "A newer Governor registration has replaced this one. API returned HTTP 409 (SESSION_FENCED)."
    );
}

#[tokio::test]
async fn fenced_http_response_keeps_its_specific_outcome() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("loopback listener");
    let address = listener.local_addr().expect("listener address");
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("request");
        let mut request = [0_u8; 4096];
        let _ = stream.read(&mut request).expect("read request");
        let body = r#"{"code":"SESSION_FENCED","reason":"A newer registration is active.","retryable":false}"#;
        write!(
            stream,
            "HTTP/1.1 409 Conflict\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        )
        .expect("write response");
    });

    let result = renew_registration(
        &registration(),
        HttpLeaseClient::new(format!("http://{address}")),
    )
    .await;

    server.join().expect("server exits");
    let error = result.expect_err("fenced response is refused");
    assert_eq!(
        error,
        LeaseRenewalError::SessionFenced {
            status: 409,
            code: "SESSION_FENCED".to_owned(),
        }
    );
    assert_eq!(
        error.to_string(),
        "A newer Governor registration has replaced this one. API returned HTTP 409 (SESSION_FENCED)."
    );
}

#[tokio::test]
async fn refused_http_response_keeps_its_safe_status_and_code() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("loopback listener");
    let address = listener.local_addr().expect("listener address");
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("request");
        let mut request = [0_u8; 4096];
        let _ = stream.read(&mut request).expect("read request");
        let body = r#"{"code":"RESOURCE_NOT_FOUND","reason":"Response detail that must not be logged.","retryable":false}"#;
        write!(
            stream,
            "HTTP/1.1 404 Not Found\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        )
        .expect("write response");
    });

    let error = renew_registration(
        &registration(),
        HttpLeaseClient::new(format!("http://{address}")),
    )
    .await
    .expect_err("missing endpoint is refused");

    server.join().expect("server exits");
    assert_eq!(
        error,
        LeaseRenewalError::Unavailable {
            status: Some(404),
            code: Some("RESOURCE_NOT_FOUND".to_owned()),
        }
    );
    assert_eq!(
        error.to_string(),
        "The Governor lease could not be renewed. API returned HTTP 404 (RESOURCE_NOT_FOUND)."
    );
    assert!(!error.to_string().contains("Response detail"));
}

#[tokio::test]
async fn register_mode_writes_the_exact_registration_secret() {
    let writer = FakeWriter::default();
    store_registration_secret(
        StartupMode::Register,
        &startup_config(),
        &registration(),
        writer.clone(),
    )
    .await
    .expect("registration is stored");

    assert_eq!(
        *writer.writes.lock().expect("writes"),
        [(
            "secret-arn".to_owned(),
            r#"{"backendCredential":"credential","sessionId":"session-1","leaseGeneration":"1","backendId":"backend-1"}"#.to_owned()
        )]
    );
}

#[tokio::test]
async fn non_register_modes_cannot_write_the_registration_secret() {
    for mode in [StartupMode::Run, StartupMode::Renew] {
        let writer = FakeWriter::default();
        assert!(
            store_registration_secret(mode, &startup_config(), &registration(), writer.clone(),)
                .await
                .is_err()
        );
        assert!(writer.writes.lock().expect("writes").is_empty());
    }
}
