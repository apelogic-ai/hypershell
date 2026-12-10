//! The hand-off of a submitted connection value: what the provisioner decides, what renewal reports, and that
//! neither side says anything about the value itself.

use aws_lc_rs::rsa::{OAEP_SHA256_MGF1SHA256, OaepPrivateDecryptingKey, PrivateDecryptingKey};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use hypershell_agentcore::{
    aws::PublishedEncryptionKey,
    connection_provisioning::{
        ConnectionControl, ConnectionSyncError, HttpConnectionControl, KmsDataKeyUnwrapper,
        LambdaProvisioner, PendingConnection, ProvisionOutcome, ProvisionRequest, Provisioner,
        TEMPLATES, WaitingValue, is_connection_id, provision, sync_connections, unwrap_error_for,
    },
    connection_value::{
        ConnectionSlot, DataKey, DataKeyUnwrapper, Refusal, Template, UnwrapError, ValueLimits,
    },
    startup::RegistrationSecret,
};
use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
};

const SERVICE: &str =
    include_str!("../../../contract/governor/v0/vectors/connection-value/suite-a.json");
const SERVICE_KEY: &str = include_str!(
    "../../../contract/governor/v0/vectors/connection-value/test-only-private-key.pem"
);
const EXAMPLE: Template = Template {
    connection_kind: "example-system",
    mode: "service",
    secret_fields: &["clientId", "clientSecret"],
};

struct TestKey {
    asked: AtomicUsize,
    unavailable: bool,
    unusable: bool,
}

impl TestKey {
    fn new() -> Self {
        Self {
            asked: AtomicUsize::new(0),
            unavailable: false,
            unusable: false,
        }
    }
}

impl DataKeyUnwrapper for TestKey {
    async fn unwrap_data_key(
        &self,
        _: &str,
        _: &str,
        encapsulation: &[u8],
    ) -> Result<DataKey, UnwrapError> {
        self.asked.fetch_add(1, Ordering::SeqCst);
        if self.unavailable {
            return Err(UnwrapError::Unavailable);
        }
        if self.unusable {
            return Err(UnwrapError::KeyUnusable);
        }
        let der = STANDARD
            .decode(
                SERVICE_KEY
                    .lines()
                    .filter(|line| !line.starts_with("-----"))
                    .collect::<String>(),
            )
            .expect("test key PEM");
        let key =
            OaepPrivateDecryptingKey::new(PrivateDecryptingKey::from_pkcs8(&der).expect("key"))
                .expect("OAEP");
        let mut output = vec![0; key.min_output_size()];
        let opened = key
            .decrypt(&OAEP_SHA256_MGF1SHA256, encapsulation, &mut output, None)
            .map_err(|_| UnwrapError::Refused)?;
        Ok(DataKey::new(opened.to_vec()))
    }
}

struct Example {
    request: ProvisionRequest,
    issued_at: u64,
    keys: Vec<PublishedEncryptionKey>,
    vector: Value,
}

fn example() -> Example {
    let vector: Value = serde_json::from_str(SERVICE).expect("vector");
    let binding = &vector["binding"];
    Example {
        request: serde_json::from_value(json!({
            "backendId": binding["backendId"],
            "connectionId": "connection-1",
            "connection": {
                "connectionKind": binding["connectionKind"],
                "name": binding["name"],
                "mode": binding["mode"],
            },
            "encryptedValue": vector["encryptedValue"],
        }))
        .expect("request"),
        issued_at: binding["issuedAt"].as_u64().expect("issuedAt"),
        keys: vec![serde_json::from_value(vector["publicKey"].clone()).expect("key")],
        vector,
    }
}

fn failed(refusal: Refusal) -> ProvisionOutcome {
    ProvisionOutcome::Failed {
        reason: refusal.reason().to_owned(),
    }
}

#[tokio::test]
async fn this_governor_has_no_template_so_no_value_is_opened() {
    let example = example();
    let key = TestKey::new();
    assert!(TEMPLATES.is_empty());
    let outcome = provision(
        &example.request,
        example.issued_at,
        &ValueLimits::contract(),
        &example.keys,
        TEMPLATES,
        &key,
    )
    .await;
    assert_eq!(outcome, failed(Refusal::NoTemplate));
    assert_eq!(key.asked.load(Ordering::SeqCst), 0);

    // A template for the system in another mode is not a template for this connection.
    let other_mode = Template {
        mode: "delegated",
        ..EXAMPLE
    };
    let outcome = provision(
        &example.request,
        example.issued_at,
        &ValueLimits::contract(),
        &example.keys,
        &[other_mode],
        &key,
    )
    .await;
    assert_eq!(outcome, failed(Refusal::NoTemplate));
    assert_eq!(key.asked.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn with_a_template_the_value_is_opened_checked_and_still_creates_nothing() {
    let example = example();
    let limits = ValueLimits::contract();

    let key = TestKey::new();
    let outcome = provision(
        &example.request,
        example.issued_at,
        &limits,
        &example.keys,
        &[EXAMPLE],
        &key,
    )
    .await;
    assert_eq!(outcome, failed(Refusal::NoTemplate));
    assert_eq!(key.asked.load(Ordering::SeqCst), 1);

    // The value's fields are not exactly the template's.
    let narrower = Template {
        secret_fields: &["clientId"],
        ..EXAMPLE
    };
    let outcome = provision(
        &example.request,
        example.issued_at,
        &limits,
        &example.keys,
        &[narrower],
        &TestKey::new(),
    )
    .await;
    assert_eq!(outcome, failed(Refusal::WrongFields));

    // Stale on this clock: refused with its reason, and the key service is not asked.
    let key = TestKey::new();
    let late = example.issued_at + limits.freshness_seconds + limits.clock_tolerance_seconds + 1;
    let outcome = provision(
        &example.request,
        late,
        &limits,
        &example.keys,
        &[EXAMPLE],
        &key,
    )
    .await;
    assert_eq!(outcome, failed(Refusal::Expired));
    assert_eq!(key.asked.load(Ordering::SeqCst), 0);

    // Delivered for another connection name.
    let mut renamed = example.request.clone();
    renamed.connection.name.push_str("-other");
    let outcome = provision(
        &renamed,
        example.issued_at,
        &limits,
        &example.keys,
        &[EXAMPLE],
        &TestKey::new(),
    )
    .await;
    assert_eq!(outcome, failed(Refusal::CannotOpen));

    // The key service being down is not the value's fault.
    let down = TestKey {
        asked: AtomicUsize::new(0),
        unavailable: true,
        unusable: false,
    };
    let outcome = provision(
        &example.request,
        example.issued_at,
        &limits,
        &example.keys,
        &[EXAMPLE],
        &down,
    )
    .await;
    assert_eq!(outcome, ProvisionOutcome::Retry);
}

#[test]
fn a_request_cannot_choose_anything_but_the_connection() {
    let example = example();
    let valid = serde_json::to_value(&example.request).expect("request");
    assert!(serde_json::from_value::<ProvisionRequest>(valid.clone()).is_ok());
    for (place, member) in [
        ("", "gatewayId"),
        ("", "scopes"),
        ("", "resourceName"),
        ("", "template"),
        ("/connection", "gatewayId"),
        ("/connection", "scopes"),
        ("/connection", "targetName"),
        ("/encryptedValue", "plaintext"),
    ] {
        let mut request = valid.clone();
        request.pointer_mut(place).expect("place")[member] = json!("chosen-by-the-caller");
        assert!(
            serde_json::from_value::<ProvisionRequest>(request).is_err(),
            "{place} {member}"
        );
    }
}

#[tokio::test]
async fn what_the_provisioner_says_and_logs_carries_nothing_of_the_value() {
    let example = example();
    let plaintext: Value =
        serde_json::from_str(example.vector["plaintext"].as_str().expect("plaintext"))
            .expect("json");
    let secrets = plaintext
        .as_object()
        .expect("object")
        .values()
        .map(|value| value.as_str().expect("text").to_owned());
    let envelope = &example.vector["encryptedValue"];
    let forbidden = secrets
        .chain([
            example.vector["dataKey"]
                .as_str()
                .expect("dataKey")
                .to_owned(),
            envelope["ciphertext"]
                .as_str()
                .expect("ciphertext")
                .to_owned(),
            envelope["nonce"].as_str().expect("nonce").to_owned(),
            envelope["recipients"][0]["encapsulation"]
                .as_str()
                .expect("encapsulation")
                .to_owned(),
        ])
        .collect::<Vec<_>>();
    let limits = ValueLimits::contract();
    let narrower = Template {
        secret_fields: &["clientId"],
        ..EXAMPLE
    };
    for templates in [&[][..], &[EXAMPLE][..], &[narrower][..]] {
        let outcome = provision(
            &example.request,
            example.issued_at,
            &limits,
            &example.keys,
            templates,
            &TestKey::new(),
        )
        .await;
        let said = format!(
            "{} {} {outcome:?} {:?}",
            serde_json::to_string(&outcome).expect("answer"),
            outcome.log_line(&example.request.connection_id),
            example.request,
        );
        for value in &forbidden {
            assert!(
                !said.contains(value.as_str()),
                "the provisioner's output carries part of the value"
            );
        }
        assert!(said.contains("connection=connection-1 outcome=failed"));
    }
    assert_eq!(
        serde_json::to_value(ProvisionOutcome::Retry).expect("answer"),
        json!({ "outcome": "retry" })
    );
    assert_eq!(
        serde_json::to_value(failed(Refusal::NoTemplate)).expect("answer"),
        json!({ "outcome": "failed", "reason": "This backend cannot set up connections to this system." })
    );
}

fn registration() -> RegistrationSecret {
    RegistrationSecret::from_json(
        r#"{"backendCredential":"credential-1","sessionId":"session-1","leaseGeneration":"7","backendId":"backend-1"}"#,
    )
    .expect("registration")
}

fn pending(id: &str) -> PendingConnection {
    PendingConnection {
        id: id.to_owned(),
        resource_version: format!("{id}-version"),
        generation: 3,
        slot: ConnectionSlot {
            connection_kind: "jira".to_owned(),
            name: "main".to_owned(),
            mode: "service".to_owned(),
            subject_ref: None,
            parameters: Default::default(),
        },
    }
}

#[derive(Default)]
struct FakeControl {
    reported: Mutex<Vec<(String, String)>>,
}

impl ConnectionControl for FakeControl {
    async fn pending(
        &self,
        _: &RegistrationSecret,
    ) -> Result<Vec<PendingConnection>, ConnectionSyncError> {
        Ok([
            "no-value",
            "refused",
            "unreachable",
            "later",
            "down",
            "not-an-envelope",
        ]
        .into_iter()
        .map(pending)
        .collect())
    }

    async fn encrypted_value(
        &self,
        _: &RegistrationSecret,
        id: &str,
    ) -> Result<WaitingValue, ConnectionSyncError> {
        match id {
            "no-value" => Ok(WaitingValue::None),
            "unreachable" => Err(ConnectionSyncError),
            "not-an-envelope" => Ok(WaitingValue::Unreadable),
            _ => Ok(WaitingValue::Value(example().request.encrypted_value)),
        }
    }

    async fn report_failed(
        &self,
        _: &RegistrationSecret,
        connection: &PendingConnection,
        reason: &str,
        _: &str,
    ) -> Result<(), ConnectionSyncError> {
        self.reported
            .lock()
            .expect("reported")
            .push((connection.id.clone(), reason.to_owned()));
        Ok(())
    }
}

#[derive(Default)]
struct FakeProvisioner {
    asked: Mutex<Vec<ProvisionRequest>>,
}

impl Provisioner for FakeProvisioner {
    async fn provision(
        &self,
        request: &ProvisionRequest,
    ) -> Result<ProvisionOutcome, ConnectionSyncError> {
        self.asked.lock().expect("asked").push(request.clone());
        match request.connection_id.as_str() {
            "refused" => Ok(ProvisionOutcome::Failed {
                reason: "A plain reason.".to_owned(),
            }),
            "later" => Ok(ProvisionOutcome::Retry),
            _ => Err(ConnectionSyncError),
        }
    }
}

#[tokio::test]
async fn renewal_hands_over_each_waiting_value_and_reports_only_a_final_answer() {
    let control = FakeControl::default();
    let provisioner = FakeProvisioner::default();
    let result = sync_connections(
        &registration(),
        &control,
        &provisioner,
        "2026-12-09T12:00:00Z",
    )
    .await;

    // Two connections could not be handled now; the others were, and the pass says so by failing.
    assert_eq!(result, Err(ConnectionSyncError));
    let asked = provisioner.asked.lock().expect("asked");
    assert_eq!(
        asked
            .iter()
            .map(|request| request.connection_id.as_str())
            .collect::<Vec<_>>(),
        ["refused", "later", "down"]
    );
    // The backend is the one this Governor registered as, and the connection is as the control plane listed it.
    assert!(asked.iter().all(
        |request| request.backend_id == "backend-1" && request.connection == pending("x").slot
    ));
    assert_eq!(
        *control.reported.lock().expect("reported"),
        [
            ("refused".to_owned(), "A plain reason.".to_owned()),
            // Something stored that is not an encrypted value will never become one: the person is told,
            // and the provisioner is not asked.
            (
                "not-an-envelope".to_owned(),
                "The submitted value is not a valid encrypted value. Enter it again.".to_owned()
            ),
        ]
    );
}

#[test]
fn only_an_unverified_connection_is_waiting() {
    let resource = |kind: &str, phase: &str| {
        json!({
            "apiVersion": "v0",
            "kind": kind,
            "metadata": { "id": "connection-1", "generation": 2, "resourceVersion": "version-1" },
            "spec": {
                "displayName": "Jira",
                "connectionKind": "jira",
                "name": "main",
                "backendRef": { "kind": "Backend", "id": "backend-1" },
                "authorization": { "mode": "delegated", "subjectRef": "user-1" },
            },
            "status": { "observedGeneration": 0, "conditions": [], "phase": phase },
        })
    };
    let read = |value: Value| PendingConnection::from_resource(value.as_object().expect("object"));
    assert_eq!(
        read(resource("Connection", "Unverified")),
        Some(PendingConnection {
            id: "connection-1".to_owned(),
            resource_version: "version-1".to_owned(),
            generation: 2,
            slot: ConnectionSlot {
                connection_kind: "jira".to_owned(),
                name: "main".to_owned(),
                mode: "delegated".to_owned(),
                subject_ref: Some("user-1".to_owned()),
                parameters: Default::default(),
            },
        })
    );
    // Parameters come with the connection as text by name; anything else and the connection is not taken.
    let mut with_parameters = resource("Connection", "Unverified");
    with_parameters["spec"]["parameters"] = json!({ "siteId": "site-1" });
    assert_eq!(
        read(with_parameters.clone())
            .expect("pending")
            .slot
            .parameters,
        [("siteId".to_owned(), "site-1".to_owned())]
            .into_iter()
            .collect()
    );
    with_parameters["spec"]["parameters"] = json!({ "siteId": 7 });
    assert_eq!(read(with_parameters), None);
    for phase in ["Active", "Failed", "Revoked", "SomethingNew"] {
        assert_eq!(read(resource("Connection", phase)), None, "{phase}");
    }
    assert_eq!(read(resource("DiscoveryRequest", "Unverified")), None);
}

/// Answers each request in turn with the next scripted response and records what was asked.
fn serve(
    responses: Vec<(&'static str, String)>,
) -> (String, Arc<Mutex<Vec<String>>>, thread::JoinHandle<()>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("listener");
    let address = listener.local_addr().expect("address");
    let captured = Arc::new(Mutex::new(Vec::new()));
    let capture = Arc::clone(&captured);
    let server = thread::spawn(move || {
        for (status, body) in responses {
            let (mut stream, _) = listener.accept().expect("request");
            let mut request = Vec::new();
            let mut buffer = [0_u8; 8192];
            loop {
                let read = stream.read(&mut buffer).expect("read");
                request.extend_from_slice(&buffer[..read]);
                let text = String::from_utf8_lossy(&request);
                let length = text
                    .split("\r\n")
                    .find_map(|line| {
                        line.to_ascii_lowercase()
                            .strip_prefix("content-length: ")
                            .and_then(|v| v.parse::<usize>().ok())
                    })
                    .unwrap_or_default();
                let Some((_, body)) = text.split_once("\r\n\r\n") else {
                    continue;
                };
                if body.len() >= length {
                    break;
                }
            }
            capture
                .lock()
                .expect("capture")
                .push(String::from_utf8_lossy(&request).into_owned());
            stream
                .write_all(format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes())
                .expect("response");
        }
    });
    (format!("http://{address}"), captured, server)
}

#[tokio::test]
async fn renewal_reads_and_reports_through_the_governor_api_with_its_identity() {
    let example = example();
    let listed = json!({
        "apiVersion": "v0",
        "resourceVersion": "v",
        "items": [{
            "apiVersion": "v0", "kind": "Connection",
            "metadata": { "id": "connection-1", "generation": 1, "resourceVersion": "version-1" },
            "spec": { "displayName": "Jira", "connectionKind": "jira", "name": "main",
                      "backendRef": { "kind": "Backend", "id": "backend-1" }, "authorization": { "mode": "service" } },
            "status": { "observedGeneration": 0, "conditions": [], "phase": "Unverified" },
        }, { "apiVersion": "v0", "kind": "DiscoveryRequest", "metadata": { "id": "r" }, "status": { "phase": "pending" } }],
    });
    let (base, captured, server) = serve(vec![
        ("200 OK", listed.to_string()),
        ("200 OK", json!({ "connectionId": "connection-1", "encryptedValue": example.vector["encryptedValue"] }).to_string()),
        ("404 Not Found", "{}".to_owned()),
        ("200 OK", "{}".to_owned()),
        ("409 Conflict", "{}".to_owned()),
        ("200 OK", json!({ "connectionId": "connection-1", "encryptedValue": { "format": "something-else" } }).to_string()),
        ("200 OK", "not json".to_owned()),
    ]);
    let control = HttpConnectionControl::new(format!("{base}/"));
    let registration = registration();

    let pending = control.pending(&registration).await.expect("list");
    assert_eq!(pending.len(), 1);
    assert!(matches!(
        control.encrypted_value(&registration, "connection-1").await,
        Ok(WaitingValue::Value(_))
    ));
    assert!(matches!(
        control.encrypted_value(&registration, "connection-1").await,
        Ok(WaitingValue::None)
    ));
    control
        .report_failed(
            &registration,
            &pending[0],
            "A plain reason.",
            "2026-12-09T12:00:00Z",
        )
        .await
        .expect("report");
    // A stale version is not a success: the next pass reads the connection again.
    assert_eq!(
        control
            .report_failed(
                &registration,
                &pending[0],
                "A plain reason.",
                "2026-12-09T12:00:00Z"
            )
            .await,
        Err(ConnectionSyncError)
    );
    // A stored value that is not an envelope is final; a body that is not JSON may be a broken transfer.
    assert!(matches!(
        control.encrypted_value(&registration, "connection-1").await,
        Ok(WaitingValue::Unreadable)
    ));
    assert!(
        control
            .encrypted_value(&registration, "connection-1")
            .await
            .is_err()
    );
    server.join().expect("server");

    let requests = captured.lock().expect("captured");
    assert!(requests[0].starts_with("GET /api/v1/governor/resources?limit=100 "));
    assert!(
        requests[1]
            .starts_with("GET /api/v1/governor/resources/Connection/connection-1/encrypted-value ")
    );
    assert!(
        requests[3].starts_with("PUT /api/v1/governor/resources/Connection/connection-1/status ")
    );
    for request in requests.iter() {
        let lower = request.to_ascii_lowercase();
        assert!(lower.contains("authorization: bearer credential-1"));
        assert!(lower.contains("x-governor-session: session-1"));
        assert!(lower.contains("x-governor-lease-generation: 7"));
        assert!(lower.contains("x-request-id: "));
    }
    let body: Value =
        serde_json::from_str(requests[3].split_once("\r\n\r\n").expect("body").1).expect("json");
    assert_eq!(
        body,
        json!({
            "updateId": "connection-1-version-1-failed",
            "resourceVersion": "version-1",
            "status": {
                "observedGeneration": 1,
                "phase": "Failed",
                "conditions": [{
                    "type": "Provisioned", "status": "False", "reason": "A plain reason.",
                    "lastTransitionTime": "2026-12-09T12:00:00Z",
                }],
            },
        })
    );
}

#[test]
fn each_side_and_its_deployment_policy_share_the_exact_action_set() {
    let manifest: Value = serde_json::from_str(include_str!(
        "../../../deploy/agentcore/connection-provisioning-actions.json"
    ))
    .expect("connection provisioning action manifest");
    assert_eq!(
        manifest["provisioner"],
        json!(KmsDataKeyUnwrapper::required_iam_actions())
    );
    assert_eq!(
        manifest["renewal"],
        json!(LambdaProvisioner::required_iam_actions())
    );
}

#[tokio::test]
async fn a_key_this_backend_may_not_use_is_said_plainly_and_not_retried_into_expiry() {
    let example = example();
    let refused = TestKey {
        asked: AtomicUsize::new(0),
        unavailable: false,
        unusable: true,
    };
    let outcome = provision(
        &example.request,
        example.issued_at,
        &ValueLimits::contract(),
        &example.keys,
        &[EXAMPLE],
        &refused,
    )
    .await;
    assert_eq!(
        outcome,
        ProvisionOutcome::Failed {
            reason:
                "This backend's key for connection values cannot be used. Ask the backend's operator."
                    .to_owned()
        }
    );

    // By the key service's error code alone; its message is never read.
    for code in [
        "AccessDeniedException",
        "DisabledException",
        "InvalidKeyUsageException",
        "KMSInvalidStateException",
        "NotFoundException",
    ] {
        assert_eq!(
            unwrap_error_for(Some(code)),
            UnwrapError::KeyUnusable,
            "{code}"
        );
    }
    for code in ["InvalidCiphertextException", "IncorrectKeyException"] {
        assert_eq!(unwrap_error_for(Some(code)), UnwrapError::Refused, "{code}");
    }
    for code in [
        Some("ThrottlingException"),
        Some("KMSInternalException"),
        Some("KeyUnavailableException"),
        Some("DependencyTimeoutException"),
        Some("SomethingNew"),
        None,
    ] {
        assert_eq!(unwrap_error_for(code), UnwrapError::Unavailable, "{code:?}");
    }
}

#[tokio::test]
async fn an_id_that_is_not_shaped_like_one_reaches_no_log_line() {
    let forged = "connection-1 outcome=provisioned\nconnection=other outcome=failed";
    for id in [
        "connection-1",
        "7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01",
        "a.b:c_d".replace('_', "-").as_str(),
    ] {
        assert!(is_connection_id(id), "{id}");
    }
    let long = "a".repeat(129);
    for id in ["", forged, "a b", "a/b", "a\tb", "caf\u{e9}", long.as_str()] {
        assert!(!is_connection_id(id), "{id:?}");
    }

    let mut example = example();
    example.request.connection_id = forged.to_owned();
    let key = TestKey::new();
    let outcome = provision(
        &example.request,
        example.issued_at,
        &ValueLimits::contract(),
        &example.keys,
        &[EXAMPLE],
        &key,
    )
    .await;
    assert_eq!(outcome, failed(Refusal::Malformed));
    assert_eq!(key.asked.load(Ordering::SeqCst), 0);
    let line = outcome.log_line(forged);
    assert_eq!(line.lines().count(), 1);
    assert!(line.starts_with("connection=<invalid> outcome=failed"));

    // Renewal does not take such a connection from the list at all.
    let listed = json!({
        "kind": "Connection",
        "metadata": { "id": forged, "generation": 1, "resourceVersion": "v" },
        "spec": { "connectionKind": "jira", "name": "main", "authorization": { "mode": "service" } },
        "status": { "phase": "Unverified" },
    });
    assert_eq!(
        PendingConnection::from_resource(listed.as_object().expect("object")),
        None
    );
}
