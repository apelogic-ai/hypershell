use hypershell_agentcore::{
    aws::{HeartbeatReport, HttpLeaseClient},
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
    for mode in [StartupMode::Run, StartupMode::Renew, StartupMode::Provision] {
        let writer = FakeWriter::default();
        assert!(
            store_registration_secret(mode, &startup_config(), &registration(), writer.clone(),)
                .await
                .is_err()
        );
        assert!(writer.writes.lock().expect("writes").is_empty());
    }
}

#[test]
fn the_mode_is_named_exactly_and_an_unknown_name_is_refused() {
    assert_eq!(
        StartupMode::from_value(None).expect("default"),
        StartupMode::Run
    );
    assert_eq!(
        StartupMode::from_value(Some("register")).expect("register"),
        StartupMode::Register
    );
    assert_eq!(
        StartupMode::from_value(Some("renew")).expect("renew"),
        StartupMode::Renew
    );
    assert_eq!(
        StartupMode::from_value(Some("provision")).expect("provision"),
        StartupMode::Provision
    );
    assert!(StartupMode::from_value(Some("Provision")).is_err());
    assert!(StartupMode::from_value(Some("")).is_err());
}

async fn renew_and_capture_body(
    lease: HttpLeaseClient,
    listener: TcpListener,
) -> (Result<(), LeaseRenewalError>, String) {
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("request");
        let mut request = Vec::new();
        let mut chunk = [0_u8; 4096];
        // Read the head and the whole body, as its content-length gives it.
        loop {
            let read = stream.read(&mut chunk).expect("read request");
            request.extend_from_slice(&chunk[..read]);
            let text = String::from_utf8_lossy(&request).into_owned();
            if let Some(split) = text.find("\r\n\r\n") {
                let length = text[..split]
                    .lines()
                    .find_map(|line| {
                        line.to_ascii_lowercase()
                            .strip_prefix("content-length:")
                            .map(|value| value.trim().parse::<usize>().expect("length"))
                    })
                    .unwrap_or(0);
                if request.len() >= split + 4 + length {
                    break;
                }
            }
            if read == 0 {
                break;
            }
        }
        let body = r#"{"renewedAt":"2026-12-08T00:00:00Z","expiresAt":"2026-12-08T00:01:30Z","serverTime":"2026-12-08T00:00:00Z","credentialRotation":null}"#;
        write!(
            stream,
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        )
        .expect("write response");
        let text = String::from_utf8_lossy(&request).into_owned();
        let split = text.find("\r\n\r\n").expect("request head");
        (
            text[..split].to_ascii_lowercase(),
            text[split + 4..].to_owned(),
        )
    });
    let result = renew_registration(&registration(), lease).await;
    let (head, body) = server.join().expect("server exits");
    assert!(head.contains("content-type: application/json"), "{head}");
    (result, body)
}

#[tokio::test]
async fn heartbeat_reports_the_governor_version_and_profile_it_was_given() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("loopback listener");
    let address = listener.local_addr().expect("listener address");
    let lease = HttpLeaseClient::new(format!("http://{address}")).with_report(HeartbeatReport {
        governor_version: Some("v0.1.4".to_owned()),
        profile: Some("discovery".to_owned()),
        ..HeartbeatReport::default()
    });

    let (result, body) = renew_and_capture_body(lease, listener).await;

    result.expect("renewed");
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&body).expect("json body"),
        serde_json::json!({ "governorVersion": "v0.1.4", "profile": "discovery" })
    );
}

#[tokio::test]
async fn heartbeat_reports_nothing_it_was_not_given() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("loopback listener");
    let address = listener.local_addr().expect("listener address");

    let (result, body) =
        renew_and_capture_body(HttpLeaseClient::new(format!("http://{address}")), listener).await;

    result.expect("renewed");
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&body).expect("json body"),
        serde_json::json!({}),
        "no version or profile is made up"
    );
}

#[test]
fn heartbeat_report_reads_only_non_empty_values() {
    assert_eq!(
        HeartbeatReport::from_values(Some("v0.1.4".to_owned()), Some("governance".to_owned())),
        HeartbeatReport {
            governor_version: Some("v0.1.4".to_owned()),
            profile: Some("governance".to_owned()),
            ..HeartbeatReport::default()
        }
    );
    assert_eq!(
        HeartbeatReport::from_values(Some(String::new()), None),
        HeartbeatReport::default()
    );
}

#[test]
fn heartbeat_reports_the_configured_connection_provisioner_network() {
    let report = HeartbeatReport::default()
        .with_connection_provisioner_network(Some("no-route-with-dns-firewall"));
    assert_eq!(
        serde_json::to_value(report).expect("report serializes"),
        serde_json::json!({
            "connectionProvisionerNetwork": "no-route-with-dns-firewall"
        })
    );
    assert_eq!(
        HeartbeatReport::default().with_connection_provisioner_network(Some("")),
        HeartbeatReport::default()
    );
}

const CONNECTION_KEYS: &str = r#"[{"keyId":"0b9c1f6e-7a2d-4c35-9e8f-1a2b3c4d5e6f","algorithm":"RSA-OAEP-256","suites":["RSA-OAEP-256+A256GCM"],"publicKeyJwk":{"kty":"RSA","n":"example-modulus","e":"AQAB"}}]"#;

#[tokio::test]
async fn heartbeat_publishes_the_configured_connection_keys_and_no_connection_kinds_yet() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("loopback listener");
    let address = listener.local_addr().expect("listener address");
    let report = HeartbeatReport::from_values(Some("v0.1.8".to_owned()), None)
        .with_connection_keys(Some(CONNECTION_KEYS));
    let lease = HttpLeaseClient::new(format!("http://{address}")).with_report(report);

    let (result, body) = renew_and_capture_body(lease, listener).await;

    result.expect("renewed");
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&body).expect("json body"),
        serde_json::json!({
            "governorVersion": "v0.1.8",
            "encryptionKeys": [{
                "keyId": "0b9c1f6e-7a2d-4c35-9e8f-1a2b3c4d5e6f",
                "algorithm": "RSA-OAEP-256",
                "suites": ["RSA-OAEP-256+A256GCM"],
                "publicKeyJwk": { "kty": "RSA", "n": "example-modulus", "e": "AQAB" }
            }],
            "connectionKinds": []
        })
    );
}

#[test]
fn connection_keys_that_are_not_public_keys_under_opaque_names_are_never_published() {
    let unset = HeartbeatReport::default();
    assert_eq!(HeartbeatReport::default().with_connection_keys(None), unset);
    assert_eq!(
        HeartbeatReport::default().with_connection_keys(Some("")),
        unset
    );
    for configured in [
        "not json",
        "{}",
        // A private member of any key type.
        r#"[{"keyId":"key-1","algorithm":"RSA-OAEP-256","suites":["RSA-OAEP-256+A256GCM"],"publicKeyJwk":{"kty":"RSA","n":"n","e":"AQAB","d":"private"}}]"#,
        r#"[{"keyId":"key-1","algorithm":"A-LATER-ALGORITHM","suites":["A-LATER-SUITE"],"publicKeyJwk":{"kty":"OKP","x":"x","d":"private"}}]"#,
        r#"[{"keyId":"key-1","algorithm":"A256","suites":["A-LATER-SUITE"],"publicKeyJwk":{"kty":"oct","k":"secret"}}]"#,
        // A field beside the three published ones.
        r#"[{"keyId":"key-1","algorithm":"RSA-OAEP-256","suites":["RSA-OAEP-256+A256GCM"],"publicKeyJwk":{"kty":"RSA","n":"n","e":"AQAB"},"privateKey":"x"}]"#,
        // A name that carries an account or a resource path.
        r#"[{"keyId":"arn:aws:kms:us-east-1:123456789012:key/0b9c1f6e","algorithm":"RSA-OAEP-256","suites":["RSA-OAEP-256+A256GCM"],"publicKeyJwk":{"kty":"RSA","n":"n","e":"AQAB"}}]"#,
        r#"[{"keyId":"","algorithm":"RSA-OAEP-256","suites":["RSA-OAEP-256+A256GCM"],"publicKeyJwk":{"kty":"RSA","n":"n","e":"AQAB"}}]"#,
        r#"[{"keyId":"key-1","algorithm":"","suites":["RSA-OAEP-256+A256GCM"],"publicKeyJwk":{"kty":"RSA","n":"n","e":"AQAB"}}]"#,
        r#"[{"keyId":"key-1","algorithm":"RSA-OAEP-256","suites":["RSA-OAEP-256+A256GCM"],"publicKeyJwk":{}}]"#,
        // No suite, or an empty suite name.
        r#"[{"keyId":"key-1","algorithm":"RSA-OAEP-256","suites":[],"publicKeyJwk":{"kty":"RSA","n":"n","e":"AQAB"}}]"#,
        r#"[{"keyId":"key-1","algorithm":"RSA-OAEP-256","suites":[""],"publicKeyJwk":{"kty":"RSA","n":"n","e":"AQAB"}}]"#,
        r#"[{"keyId":"key-1","algorithm":"RSA-OAEP-256","publicKeyJwk":{"kty":"RSA","n":"n","e":"AQAB"}}]"#,
        r#"[{"keyId":"key-1","algorithm":"RSA-OAEP-256"}]"#,
    ] {
        assert_eq!(
            HeartbeatReport::default().with_connection_keys(Some(configured)),
            unset,
            "{configured} must publish nothing"
        );
    }
    // The algorithm is data: a key for an algorithm added later is forwarded as configured.
    let later = HeartbeatReport::default().with_connection_keys(Some(
        r#"[{"keyId":"key-2","algorithm":"A-LATER-ALGORITHM","suites":["A-LATER-SUITE"],"publicKeyJwk":{"kty":"LATER","pub":"value"}}]"#,
    ));
    assert_eq!(later.encryption_keys.as_ref().map(Vec::len), Some(1));
}
