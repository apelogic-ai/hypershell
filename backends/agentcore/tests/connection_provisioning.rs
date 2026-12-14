//! The hand-off of a submitted connection value: what the provisioner decides, what renewal reports, and that
//! neither side says anything about the value itself.

use aws_lc_rs::{
    aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey},
    rsa::{OAEP_SHA256_MGF1SHA256, OaepPrivateDecryptingKey, PrivateDecryptingKey},
};
use base64::{
    Engine as _,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use hypershell_agentcore::{
    aws::PublishedEncryptionKey,
    connection_provisioning::{
        ConnectionBatch, ConnectionControl, ConnectionSyncError, DeleteOutcome, DeleteRequest,
        HttpConnectionControl, KmsDataKeyUnwrapper, LambdaProvisioner, PendingConnection,
        ProvisionOutcome, ProvisionRequest, Provisioner, RevokingConnection, WaitingValue,
        delete_connection, is_connection_id, provision, sync_connections, unwrap_error_for,
    },
    connection_recipe::{
        ConnectionStore, JIRA_DELEGATED, JIRA_SERVICE, NoStore, ProvisionedProvider, RECIPES,
        Recipe, ResourceNames, StoreError, TargetGrant, configured_recipes,
        connection_declarations, jira_read_schema,
    },
    connection_store::{AwsConnectionStore, store_error_for},
    connection_value::{
        ConnectionSlot, DataKey, DataKeyUnwrapper, Refusal, UnwrapError, ValueLimits,
    },
    startup::RegistrationSecret,
};
use hypershell_governor_core::{SecretString, authority::canonicalize_json};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    io::{Read, Write},
    net::TcpListener,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    thread,
};

const SERVICE: &str =
    include_str!("../../../contract/governor/v0/vectors/connection-value/suite-a.json");
const SERVICE_KEY: &str = include_str!(
    "../../../contract/governor/v0/vectors/connection-value/test-only-private-key.pem"
);
const CLOUD_ID: &str = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const PREFIX: &str = "example";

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

/// A value submitted for a Jira service connection, sealed here with the shared example's data key (so its
/// recipient entry, which wraps that key, stays valid) and bound to this connection and its site.
fn jira_request(plaintext: &Value, connection: Value) -> Example {
    let vector: Value = serde_json::from_str(SERVICE).expect("vector");
    let recipient = vector["encryptedValue"]["recipients"][0].clone();
    let issued_at = vector["binding"]["issuedAt"].as_u64().expect("issuedAt");
    let mut binding = json!({
        "version": 2,
        "suite": vector["binding"]["suite"],
        "keyIds": [recipient["keyId"]],
        "backendId": "backend-1",
        "connectionKind": connection["connectionKind"],
        "name": connection["name"],
        "mode": connection["mode"],
        "issuedAt": issued_at,
    });
    if let Some(parameters) = connection.get("parameters") {
        binding["parameters"] = parameters.clone();
    }
    if let Some(subject_ref) = connection.get("subjectRef") {
        binding["subjectRef"] = subject_ref.clone();
    }
    if let Some(scopes) = connection.get("scopes") {
        binding["scopes"] = scopes.clone();
    }
    let data_key = URL_SAFE_NO_PAD
        .decode(vector["dataKey"].as_str().expect("dataKey"))
        .expect("key");
    let nonce = [7_u8; 12];
    let mut sealed = plaintext.to_string().into_bytes();
    LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &data_key).expect("data key"))
        .seal_in_place_append_tag(
            Nonce::assume_unique_for_key(nonce),
            Aad::from(canonicalize_json(&binding).expect("canonical").as_bytes()),
            &mut sealed,
        )
        .expect("seal");
    Example {
        request: serde_json::from_value(json!({
            "backendId": "backend-1",
            "connectionId": "7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01",
            "connection": connection,
            "encryptedValue": {
                "format": "encrypted",
                "version": 2,
                "suite": vector["binding"]["suite"],
                "issuedAt": issued_at,
                "recipients": [recipient],
                "nonce": URL_SAFE_NO_PAD.encode(nonce),
                "ciphertext": URL_SAFE_NO_PAD.encode(sealed),
            },
        }))
        .expect("request"),
        issued_at,
        keys: vec![serde_json::from_value(vector["publicKey"].clone()).expect("key")],
        vector,
    }
}

fn jira_connection() -> Value {
    json!({ "connectionKind": "jira", "name": "main", "mode": "service", "parameters": { "cloudId": CLOUD_ID } })
}

fn jira() -> Example {
    jira_request(
        &json!({ "clientId": "client-id-1", "clientSecret": "s3cr3t-never-shown" }),
        jira_connection(),
    )
}

fn jira_delegated() -> Example {
    jira_request(
        &json!({ "clientId": "client-id-1", "clientSecret": "s3cr3t-never-shown" }),
        json!({
            "connectionKind": "jira",
            "name": "main",
            "mode": "delegated",
            "subjectRef": "user-1",
            "parameters": { "cloudId": CLOUD_ID },
        }),
    )
}

fn example() -> Example {
    jira()
}

/// A target as it was made: its name, the provider it uses, its document and its scopes.
type MadeTarget = (String, String, String, Vec<String>, TargetGrant);

/// Stands in for AWS: remembers what exists, records every call, and can be told to fail one kind of call.
#[derive(Default)]
struct FakeStore {
    calls: Mutex<Vec<String>>,
    secrets: Mutex<Vec<(String, String)>>,
    providers: Mutex<Vec<(String, String, String)>>,
    targets: Mutex<Vec<MadeTarget>>,
    fail: Mutex<Option<(&'static str, StoreError)>>,
    omit_callback: AtomicBool,
}

impl FakeStore {
    fn failing(call: &'static str, error: StoreError) -> Self {
        let store = Self::default();
        *store.fail.lock().expect("fail") = Some((call, error));
        store
    }

    fn heal(&self) {
        *self.fail.lock().expect("fail") = None;
    }

    fn step(&self, call: &'static str, detail: &str) -> Result<(), StoreError> {
        self.calls
            .lock()
            .expect("calls")
            .push(format!("{call} {detail}"));
        match *self.fail.lock().expect("fail") {
            Some((failing, error)) if failing == call => Err(error),
            _ => Ok(()),
        }
    }

    fn calls(&self) -> Vec<String> {
        self.calls.lock().expect("calls").clone()
    }
}

impl ConnectionStore for FakeStore {
    async fn put_secret(&self, name: &str, value: &SecretString) -> Result<String, StoreError> {
        self.step("put_secret", name)?;
        let mut secrets = self.secrets.lock().expect("secrets");
        secrets.retain(|(existing, _)| existing != name);
        secrets.push((name.to_owned(), value.expose().to_owned()));
        Ok(format!("secret-ref:{name}"))
    }

    async fn find_provider(&self, name: &str) -> Result<Option<ProvisionedProvider>, StoreError> {
        self.step("find_provider", name)?;
        Ok(self
            .providers
            .lock()
            .expect("providers")
            .iter()
            .find(|(existing, _, _)| existing == name)
            .map(|(existing, _, _)| ProvisionedProvider {
                reference: format!("provider-ref:{existing}"),
                authorization_callback_url: (!self.omit_callback.load(Ordering::SeqCst))
                    .then(|| format!("https://identity.example.test/callback/{existing}")),
            }))
    }

    async fn create_provider(
        &self,
        name: &str,
        client_id: &str,
        secret_ref: &str,
    ) -> Result<ProvisionedProvider, StoreError> {
        self.step("create_provider", name)?;
        self.providers.lock().expect("providers").push((
            name.to_owned(),
            client_id.to_owned(),
            secret_ref.to_owned(),
        ));
        Ok(ProvisionedProvider {
            reference: format!("provider-ref:{name}"),
            authorization_callback_url: (!self.omit_callback.load(Ordering::SeqCst))
                .then(|| format!("https://identity.example.test/callback/{name}")),
        })
    }

    async fn find_target(&self, name: &str) -> Result<Option<String>, StoreError> {
        self.step("find_target", name)?;
        Ok(self
            .targets
            .lock()
            .expect("targets")
            .iter()
            .find(|(existing, _, _, _, _)| existing == name)
            .map(|(existing, _, _, _, _)| format!("target-ref:{existing}")))
    }

    async fn create_target(
        &self,
        name: &str,
        provider_ref: &str,
        schema: &str,
        scopes: &[&str],
        grant: TargetGrant,
    ) -> Result<String, StoreError> {
        self.step("create_target", name)?;
        self.targets.lock().expect("targets").push((
            name.to_owned(),
            provider_ref.to_owned(),
            schema.to_owned(),
            scopes.iter().map(|scope| (*scope).to_owned()).collect(),
            grant,
        ));
        Ok(format!("target-ref:{name}"))
    }

    async fn delete_target(&self, name: &str, target_ref: &str) -> Result<(), StoreError> {
        self.step("delete_target", name)?;
        if target_ref != format!("target-ref:{name}") {
            return Err(StoreError::Refused);
        }
        self.targets
            .lock()
            .expect("targets")
            .retain(|(existing, _, _, _, _)| existing != name);
        Ok(())
    }

    async fn delete_provider(&self, name: &str, provider_ref: &str) -> Result<(), StoreError> {
        self.step("delete_provider", name)?;
        if provider_ref != format!("provider-ref:{name}") {
            return Err(StoreError::Refused);
        }
        self.providers
            .lock()
            .expect("providers")
            .retain(|(existing, _, _)| existing != name);
        Ok(())
    }

    async fn delete_secret(&self, name: &str) -> Result<(), StoreError> {
        self.step("delete_secret", name)?;
        self.secrets
            .lock()
            .expect("secrets")
            .retain(|(existing, _)| existing != name);
        Ok(())
    }
}

async fn run(
    example: &Example,
    recipes: &[Recipe],
    key: &TestKey,
    store: &impl ConnectionStore,
) -> ProvisionOutcome {
    provision(
        &example.request,
        example.issued_at,
        &ValueLimits::contract(),
        &example.keys,
        recipes,
        key,
        store,
        PREFIX,
    )
    .await
}

fn failed(refusal: Refusal) -> ProvisionOutcome {
    ProvisionOutcome::Failed {
        reason: refusal.reason().to_owned(),
    }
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
            scopes: None,
        },
    }
}

fn revoking(id: &str) -> RevokingConnection {
    RevokingConnection {
        id: id.to_owned(),
        resource_version: format!("{id}-version"),
        generation: 4,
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
    ) -> Result<ConnectionBatch, ConnectionSyncError> {
        Ok(ConnectionBatch {
            pending: [
                "no-value",
                "refused",
                "unreachable",
                "later",
                "down",
                "not-an-envelope",
                "ready",
            ]
            .into_iter()
            .map(pending)
            .collect(),
            revoking: [
                "delete-ready",
                "delete-later",
                "delete-refused",
                "delete-down",
            ]
            .into_iter()
            .map(revoking)
            .collect(),
        })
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

    async fn report_active(
        &self,
        _: &RegistrationSecret,
        connection: &PendingConnection,
        credential_provider_ref: &str,
        _: Option<&str>,
        target_ref: &str,
        _: &str,
    ) -> Result<(), ConnectionSyncError> {
        self.reported.lock().expect("reported").push((
            connection.id.clone(),
            format!("active {credential_provider_ref} {target_ref}"),
        ));
        Ok(())
    }

    async fn report_awaiting_authorization(
        &self,
        _: &RegistrationSecret,
        connection: &PendingConnection,
        credential_provider_ref: &str,
        _: Option<&str>,
        target_ref: &str,
        _: &str,
    ) -> Result<(), ConnectionSyncError> {
        self.reported.lock().expect("reported").push((
            connection.id.clone(),
            format!("awaiting-authorization {credential_provider_ref} {target_ref}"),
        ));
        Ok(())
    }

    async fn report_delete_failed(
        &self,
        _: &RegistrationSecret,
        connection: &RevokingConnection,
        reason: &str,
        _: &str,
    ) -> Result<(), ConnectionSyncError> {
        self.reported
            .lock()
            .expect("reported")
            .push((connection.id.clone(), reason.to_owned()));
        Ok(())
    }

    async fn report_revoked(
        &self,
        _: &RegistrationSecret,
        connection: &RevokingConnection,
        _: &str,
    ) -> Result<(), ConnectionSyncError> {
        self.reported
            .lock()
            .expect("reported")
            .push((connection.id.clone(), "revoked".to_owned()));
        Ok(())
    }
}

#[derive(Default)]
struct FakeProvisioner {
    asked: Mutex<Vec<ProvisionRequest>>,
    deleted: Mutex<Vec<DeleteRequest>>,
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
            "ready" => Ok(ProvisionOutcome::Provisioned {
                credential_provider_ref: "provider-1".to_owned(),
                authorization_callback_url: Some(
                    "https://identity.example.test/callback/provider-1".to_owned(),
                ),
                target_ref: "target-1".to_owned(),
            }),
            _ => Err(ConnectionSyncError),
        }
    }

    async fn delete(&self, request: &DeleteRequest) -> Result<DeleteOutcome, ConnectionSyncError> {
        self.deleted.lock().expect("deleted").push(request.clone());
        match request.connection_id.as_str() {
            "delete-ready" => Ok(DeleteOutcome::Deleted),
            "delete-later" => Ok(DeleteOutcome::Retry),
            "delete-refused" => Ok(DeleteOutcome::Failed {
                reason: "A plain deletion reason.".to_owned(),
            }),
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
        ["refused", "later", "down", "ready"]
    );
    // The backend is the one this Governor registered as, and the connection is as the control plane listed it.
    assert!(asked.iter().all(
        |request| request.backend_id == "backend-1" && request.connection == pending("x").slot
    ));
    assert_eq!(
        provisioner
            .deleted
            .lock()
            .expect("deleted")
            .iter()
            .map(|request| (request.operation.as_str(), request.connection_id.as_str()))
            .collect::<Vec<_>>(),
        [
            ("delete", "delete-ready"),
            ("delete", "delete-later"),
            ("delete", "delete-refused"),
            ("delete", "delete-down"),
        ]
    );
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
            // What was set up is reported with its two references, and nothing else about it.
            ("ready".to_owned(), "active provider-1 target-1".to_owned()),
            ("delete-ready".to_owned(), "revoked".to_owned()),
            (
                "delete-refused".to_owned(),
                "A plain deletion reason.".to_owned()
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
                scopes: None,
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

#[test]
fn only_a_revoking_connection_is_ready_for_deletion() {
    let resource = |kind: &str, phase: &str| {
        json!({
            "apiVersion": "v0",
            "kind": kind,
            "metadata": { "id": "connection-1", "generation": 2, "resourceVersion": "version-1" },
            "spec": {},
            "status": { "observedGeneration": 1, "conditions": [], "phase": phase },
        })
    };
    let read = |value: Value| RevokingConnection::from_resource(value.as_object().expect("object"));
    assert_eq!(
        read(resource("Connection", "Revoking")),
        Some(RevokingConnection {
            id: "connection-1".to_owned(),
            resource_version: "version-1".to_owned(),
            generation: 2,
        })
    );
    for phase in ["Unverified", "Active", "Failed", "Revoked", "SomethingNew"] {
        assert_eq!(read(resource("Connection", phase)), None, "{phase}");
    }
    assert_eq!(read(resource("DiscoveryRequest", "Revoking")), None);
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
    assert_eq!(pending.pending.len(), 1);
    assert!(pending.revoking.is_empty());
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
            &pending.pending[0],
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
                &pending.pending[0],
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

#[tokio::test]
async fn renewal_reports_revoked_only_for_a_revoking_connection_it_finished_deleting() {
    let listed = json!({
        "apiVersion": "v0",
        "resourceVersion": "v",
        "items": [{
            "apiVersion": "v0", "kind": "Connection",
            "metadata": { "id": "connection-1", "generation": 4, "resourceVersion": "version-4" },
            "spec": {},
            "status": { "observedGeneration": 3, "conditions": [], "phase": "Revoking" },
        }],
    });
    let (base, captured, server) = serve(vec![
        ("200 OK", listed.to_string()),
        ("200 OK", "{}".to_owned()),
    ]);
    let control = HttpConnectionControl::new(base);
    let registration = registration();
    let batch = control.pending(&registration).await.expect("list");
    assert!(batch.pending.is_empty());
    assert_eq!(
        batch.revoking,
        [RevokingConnection {
            id: "connection-1".to_owned(),
            resource_version: "version-4".to_owned(),
            generation: 4,
        }]
    );
    control
        .report_revoked(&registration, &batch.revoking[0], "2026-12-10T12:00:00Z")
        .await
        .expect("report");
    server.join().expect("server");

    let requests = captured.lock().expect("captured");
    let body: Value =
        serde_json::from_str(requests[1].split_once("\r\n\r\n").expect("body").1).expect("json");
    assert_eq!(
        body,
        json!({
            "updateId": "connection-1-version-4-revoked",
            "resourceVersion": "version-4",
            "status": {
                "observedGeneration": 4,
                "phase": "Revoked",
                "conditions": [{
                    "type": "Deleted", "status": "True",
                    "reason": "The connection's backend resources were removed.",
                    "lastTransitionTime": "2026-12-10T12:00:00Z",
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
    assert_eq!(
        manifest["recipe"],
        json!(AwsConnectionStore::required_iam_actions())
    );
    // Provider creation reads the client secret through the caller's permission after it is stored.
    assert!(AwsConnectionStore::required_iam_actions().contains(&"secretsmanager:GetSecretValue"));
    assert_eq!(
        AwsConnectionStore::required_iam_actions()
            .into_iter()
            .filter(|action| action.contains("Delete"))
            .collect::<Vec<_>>(),
        [
            "secretsmanager:DeleteSecret",
            "bedrock-agentcore:DeleteOauth2CredentialProvider",
            "bedrock-agentcore:DeleteGatewayTarget",
        ]
    );
}

#[tokio::test]
async fn a_jira_service_connection_is_set_up_from_its_recipe_and_nothing_else() {
    let example = jira();
    let key = TestKey::new();
    let store = FakeStore::default();
    let outcome = run(&example, RECIPES, &key, &store).await;

    let names = ResourceNames::for_connection(PREFIX, &example.request.connection_id);
    assert_eq!(
        outcome,
        ProvisionOutcome::Provisioned {
            credential_provider_ref: format!("provider-ref:{}", names.provider),
            authorization_callback_url: Some(format!(
                "https://identity.example.test/callback/{}",
                names.provider
            )),
            target_ref: format!("target-ref:{}", names.target),
        }
    );
    // In order: the secret, then the provider (looked for first), then the target (looked for first).
    assert_eq!(
        store.calls(),
        [
            format!("put_secret {}", names.secret),
            format!("find_provider {}", names.provider),
            format!("create_provider {}", names.provider),
            format!("find_target {}", names.target),
            format!("create_target {}", names.target),
        ]
    );
    // The secret store holds only the client secret; the provider gets the client ID and a reference to it.
    assert_eq!(
        *store.secrets.lock().expect("secrets"),
        [(
            names.secret.clone(),
            r#"{"client_secret":"s3cr3t-never-shown"}"#.to_owned()
        )]
    );
    assert_eq!(
        *store.providers.lock().expect("providers"),
        [(
            names.provider.clone(),
            "client-id-1".to_owned(),
            format!("secret-ref:{}", names.secret)
        )]
    );
    let targets = store.targets.lock().expect("targets");
    assert_eq!(targets[0].1, format!("provider-ref:{}", names.provider));
    assert_eq!(targets[0].3, ["read:jira-work", "write:jira-work"]);
    assert_eq!(targets[0].2, jira_read_schema(CLOUD_ID));
    assert_eq!(targets[0].4, TargetGrant::ClientCredentials);
    // Names come from the install's prefix and the connection's ID: no word of the request is in them.
    assert_eq!(
        names,
        ResourceNames::for_connection(PREFIX, "7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01")
    );
    assert_ne!(
        names,
        ResourceNames::for_connection(PREFIX, "7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e02")
    );
    for name in [&names.secret, &names.provider, &names.target] {
        assert!(
            !name.contains("main") && !name.contains("jira") && !name.contains(CLOUD_ID),
            "{name}"
        );
    }
    assert!(
        names.secret.starts_with("example/connections/")
            && names.provider.starts_with("example-connection-")
    );
}

#[tokio::test]
async fn a_jira_delegated_connection_uses_user_federation_for_the_same_write_only_app_value() {
    let example = jira_delegated();
    let store = FakeStore::default();
    assert!(matches!(
        run(&example, RECIPES, &TestKey::new(), &store).await,
        ProvisionOutcome::Provisioned { .. }
    ));
    let targets = store.targets.lock().expect("targets");
    assert_eq!(targets.len(), 1);
    assert_eq!(
        targets[0].3,
        [
            "read:jira-work",
            "write:jira-work",
            "read:jira-user",
            "offline_access"
        ]
    );
    assert_eq!(targets[0].4, TargetGrant::UserFederation);
    assert_eq!(
        targets[0].2,
        jira_read_schema(CLOUD_ID),
        "the agent target does not expose the verifier operation"
    );
}

#[tokio::test]
async fn the_target_asks_for_exactly_the_scopes_the_admin_chose() {
    // Any list the admin chose, in its order, including one the recipe never offered, or none at all.
    for (mode, scopes) in [
        ("service", json!(["read:jira-work"])),
        (
            "delegated",
            json!(["read:jira-work", "manage:jira-project", "offline_access"]),
        ),
        ("service", json!([])),
    ] {
        let mut connection = jira_connection();
        connection["mode"] = json!(mode);
        if mode == "delegated" {
            connection["subjectRef"] = json!("user-1");
        }
        connection["scopes"] = scopes.clone();
        let example = jira_request(
            &json!({ "clientId": "client-id-1", "clientSecret": "s3cr3t-never-shown" }),
            connection,
        );
        let store = FakeStore::default();
        assert!(
            matches!(
                run(&example, RECIPES, &TestKey::new(), &store).await,
                ProvisionOutcome::Provisioned { .. }
            ),
            "{mode} {scopes}"
        );
        let targets = store.targets.lock().expect("targets");
        assert_eq!(json!(targets[0].3), scopes, "{mode}");
    }
}

#[tokio::test]
async fn scopes_that_are_not_scope_text_are_refused_before_anything_is_opened_or_made() {
    // Only syntax is checked: printable text without spaces, each listed once. What the vendor grants is its call.
    for scopes in [
        json!([""]),
        json!(["read:jira-work write:jira-work"]),
        json!(["read:jira-work\t"]),
        json!(["read:jira-work", "read:jira-work"]),
        json!(["read:jira-wörk"]),
    ] {
        let mut connection = jira_connection();
        connection["scopes"] = scopes.clone();
        let example = jira_request(&json!({ "clientId": "a", "clientSecret": "b" }), connection);
        let (key, store) = (TestKey::new(), FakeStore::default());
        assert_eq!(
            run(&example, RECIPES, &key, &store).await,
            failed(Refusal::WrongScopes),
            "{scopes}"
        );
        assert_eq!(
            (key.asked.load(Ordering::SeqCst), store.calls().len()),
            (0, 0),
            "{scopes}"
        );
    }
}

#[tokio::test]
async fn a_provider_without_a_callback_is_still_adopted_and_can_be_cleaned_up() {
    let example = jira_delegated();
    let store = FakeStore::default();
    assert!(matches!(
        run(&example, RECIPES, &TestKey::new(), &store).await,
        ProvisionOutcome::Provisioned {
            authorization_callback_url: Some(_),
            ..
        }
    ));
    store.omit_callback.store(true, Ordering::SeqCst);
    let outcome = run(&example, RECIPES, &TestKey::new(), &store).await;
    assert!(matches!(
        outcome,
        ProvisionOutcome::Provisioned {
            authorization_callback_url: None,
            ..
        }
    ));

    let request = DeleteRequest {
        operation: "delete".to_owned(),
        connection_id: example.request.connection_id,
    };
    assert_eq!(
        delete_connection(&request, &store, PREFIX).await,
        DeleteOutcome::Deleted,
    );
    assert!(store.providers.lock().expect("providers").is_empty());
}

#[test]
fn the_jira_target_reads_and_edits_work_items_and_does_nothing_else() {
    let schema: Value = serde_json::from_str(&jira_read_schema(CLOUD_ID)).expect("schema");
    let mut operations = schema["paths"]
        .as_object()
        .expect("paths")
        .iter()
        .flat_map(|(path, methods)| {
            methods
                .as_object()
                .expect("methods")
                .iter()
                .map(move |(method, operation)| {
                    format!(
                        "{method} {path} {}",
                        operation["operationId"].as_str().expect("operationId")
                    )
                })
        })
        .collect::<Vec<_>>();
    operations.sort();
    assert_eq!(
        operations,
        [
            "get /rest/api/3/issue/{issueIdOrKey} getIssue",
            "get /rest/api/3/search/jql searchIssues",
            "put /rest/api/3/issue/{issueIdOrKey} editIssue",
        ]
    );
    assert_eq!(JIRA_SERVICE.scopes, ["read:jira-work", "write:jira-work"]);
    assert_eq!(
        schema["servers"],
        json!([{ "url": format!("https://api.atlassian.com/ex/jira/{CLOUD_ID}") }])
    );
    assert_eq!(schema["openapi"], "3.0.1");
}

#[tokio::test]
async fn a_second_attempt_adopts_what_the_first_one_made() {
    let example = jira();
    let names = ResourceNames::for_connection(PREFIX, &example.request.connection_id);

    // The target could not be created: nothing is reported, and it is worth another pass.
    let store = FakeStore::failing("create_target", StoreError::Unavailable);
    assert_eq!(
        run(&example, RECIPES, &TestKey::new(), &store).await,
        ProvisionOutcome::Retry
    );
    assert_eq!(store.providers.lock().expect("providers").len(), 1);
    assert!(store.targets.lock().expect("targets").is_empty());

    // The next pass finds the provider, makes only the target, and stores the secret under the same name.
    store.heal();
    store.calls.lock().expect("calls").clear();
    let outcome = run(&example, RECIPES, &TestKey::new(), &store).await;
    assert!(matches!(outcome, ProvisionOutcome::Provisioned { .. }));
    assert_eq!(
        store.calls(),
        [
            format!("put_secret {}", names.secret),
            format!("find_provider {}", names.provider),
            format!("find_target {}", names.target),
            format!("create_target {}", names.target),
        ]
    );
    assert_eq!(store.providers.lock().expect("providers").len(), 1);
    assert_eq!(store.secrets.lock().expect("secrets").len(), 1);

    // A third pass, with everything there, makes nothing and answers the same references.
    store.calls.lock().expect("calls").clear();
    assert_eq!(
        run(&example, RECIPES, &TestKey::new(), &store).await,
        outcome
    );
    assert!(!store.calls().iter().any(|call| call.starts_with("create_")));
}

#[tokio::test]
async fn deletion_uses_only_derived_names_and_retries_from_the_first_resource_left() {
    let example = jira();
    let key = TestKey::new();
    let store = FakeStore::default();
    assert!(matches!(
        run(&example, RECIPES, &key, &store).await,
        ProvisionOutcome::Provisioned { .. }
    ));
    let names = ResourceNames::for_connection(PREFIX, &example.request.connection_id);
    store.calls.lock().expect("calls").clear();
    *store.fail.lock().expect("fail") = Some(("delete_provider", StoreError::Unavailable));

    let request = DeleteRequest {
        operation: "delete".to_owned(),
        connection_id: example.request.connection_id.clone(),
    };
    assert_eq!(
        delete_connection(&request, &store, PREFIX).await,
        DeleteOutcome::Retry,
    );
    assert_eq!(
        store.calls(),
        [
            format!("find_target {}", names.target),
            format!("delete_target {}", names.target),
            format!("find_provider {}", names.provider),
            format!("delete_provider {}", names.provider),
        ],
    );
    assert!(
        store.targets.lock().expect("targets").is_empty(),
        "the completed first step stays complete"
    );
    assert!(!store.providers.lock().expect("providers").is_empty());
    assert!(!store.secrets.lock().expect("secrets").is_empty());

    store.heal();
    store.calls.lock().expect("calls").clear();
    assert_eq!(
        delete_connection(&request, &store, PREFIX).await,
        DeleteOutcome::Deleted,
    );
    assert_eq!(
        store.calls(),
        [
            format!("find_target {}", names.target),
            format!("find_provider {}", names.provider),
            format!("delete_provider {}", names.provider),
            format!("delete_secret {}", names.secret),
        ],
    );
    assert!(store.targets.lock().expect("targets").is_empty());
    assert!(store.providers.lock().expect("providers").is_empty());
    assert!(store.secrets.lock().expect("secrets").is_empty());

    store.calls.lock().expect("calls").clear();
    assert_eq!(
        delete_connection(&request, &store, PREFIX).await,
        DeleteOutcome::Deleted,
        "missing resources are already deleted",
    );
    assert_eq!(
        store.calls(),
        [
            format!("find_target {}", names.target),
            format!("find_provider {}", names.provider),
            format!("delete_secret {}", names.secret),
        ],
    );
    assert!(
        !store
            .calls()
            .iter()
            .any(|call| call.contains(&example.request.connection.name))
    );
}

#[tokio::test]
async fn each_kind_of_failure_ends_as_a_retry_or_a_fixed_plain_reason() {
    let example = jira();
    for call in [
        "put_secret",
        "find_provider",
        "create_provider",
        "find_target",
        "create_target",
    ] {
        for (error, expected) in [
            (StoreError::Unavailable, ProvisionOutcome::Retry),
            (StoreError::NotAllowed, failed(Refusal::NotAllowed)),
            (StoreError::Refused, failed(Refusal::CannotSetUp)),
        ] {
            let store = FakeStore::failing(call, error);
            assert_eq!(
                run(&example, RECIPES, &TestKey::new(), &store).await,
                expected,
                "{call} {error:?}"
            );
        }
    }
    // By the service's error code alone.
    for code in ["AccessDeniedException", "UnauthorizedException"] {
        assert_eq!(
            store_error_for(Some(code)),
            StoreError::NotAllowed,
            "{code}"
        );
    }
    for code in [
        "ValidationException",
        "ServiceQuotaExceededException",
        "ResourceNotFoundException",
    ] {
        assert_eq!(store_error_for(Some(code)), StoreError::Refused, "{code}");
    }
    for code in [
        Some("ThrottlingException"),
        Some("InternalServerException"),
        Some("ConflictException"),
        Some("SomethingNew"),
        None,
    ] {
        assert_eq!(store_error_for(code), StoreError::Unavailable, "{code:?}");
    }
}

#[tokio::test]
async fn nothing_is_opened_or_made_for_a_connection_the_recipe_does_not_fit() {
    // No recipe for the system, or for the mode: the key service is not asked and nothing is made.
    for connection in [
        json!({ "connectionKind": "chat", "name": "main", "mode": "service", "parameters": { "cloudId": CLOUD_ID } }),
        json!({ "connectionKind": "jira", "name": "main", "mode": "unknown", "parameters": { "cloudId": CLOUD_ID } }),
    ] {
        let example = jira_request(&json!({ "clientId": "a", "clientSecret": "b" }), connection);
        let (key, store) = (TestKey::new(), FakeStore::default());
        assert_eq!(
            run(&example, RECIPES, &key, &store).await,
            failed(Refusal::NoTemplate)
        );
        assert_eq!(
            (key.asked.load(Ordering::SeqCst), store.calls().len()),
            (0, 0)
        );
    }
    // An install that lists no recipe has none, whatever this Governor knows.
    let (key, store) = (TestKey::new(), FakeStore::default());
    assert_eq!(
        run(&jira(), &configured_recipes(None), &key, &store).await,
        failed(Refusal::NoTemplate)
    );
    assert_eq!(
        configured_recipes(Some("jira")),
        [JIRA_SERVICE, JIRA_DELEGATED]
    );
    assert_eq!(configured_recipes(Some("chat, forge")), []);

    // The site is checked by the recipe itself, before any key is asked for: missing, extra, or not a UUID.
    for parameters in [
        json!({}),
        json!({ "cloudId": "my-site" }),
        json!({ "cloudId": "3F2B8C1E-5D4A-4B6F-9A7E-0C1D2E3F4A5B" }),
        json!({ "cloudId": format!("{CLOUD_ID}/../other") }),
        json!({ "cloudId": CLOUD_ID, "extra": "x" }),
        json!({ "siteId": CLOUD_ID }),
    ] {
        let example = jira_request(
            &json!({ "clientId": "a", "clientSecret": "b" }),
            json!({ "connectionKind": "jira", "name": "main", "mode": "service", "parameters": parameters }),
        );
        let (key, store) = (TestKey::new(), FakeStore::default());
        assert_eq!(
            run(&example, RECIPES, &key, &store).await,
            failed(Refusal::WrongParameters),
            "{parameters}"
        );
        assert_eq!(
            (key.asked.load(Ordering::SeqCst), store.calls().len()),
            (0, 0)
        );
    }

    // The value must have exactly the recipe's fields: it is opened, and nothing is made.
    for plaintext in [
        json!({ "clientId": "a" }),
        json!({ "clientId": "a", "clientSecret": "b", "apiToken": "c" }),
        json!({ "email": "a", "apiToken": "b" }),
    ] {
        let example = jira_request(&plaintext, jira_connection());
        let (key, store) = (TestKey::new(), FakeStore::default());
        assert_eq!(
            run(&example, RECIPES, &key, &store).await,
            failed(Refusal::WrongFields),
            "{plaintext}"
        );
        assert_eq!(
            (key.asked.load(Ordering::SeqCst), store.calls().len()),
            (1, 0)
        );
    }

    // Stale on this clock, a key the backend may not use, a key service that is down: nothing is made.
    let mut late = jira();
    late.issued_at += 1200 + 120 + 1;
    let store = FakeStore::default();
    assert_eq!(
        run(&late, RECIPES, &TestKey::new(), &store).await,
        failed(Refusal::Expired)
    );
    let unusable = TestKey {
        asked: AtomicUsize::new(0),
        unavailable: false,
        unusable: true,
    };
    assert_eq!(
        run(&jira(), RECIPES, &unusable, &store).await,
        failed(Refusal::KeyUnusable)
    );
    let down = TestKey {
        asked: AtomicUsize::new(0),
        unavailable: true,
        unusable: false,
    };
    assert_eq!(
        run(&jira(), RECIPES, &down, &store).await,
        ProvisionOutcome::Retry
    );
    assert!(store.calls().is_empty());

    // A provisioner with nowhere to make resources says it is not allowed to, and makes nothing.
    assert_eq!(
        run(&jira(), RECIPES, &TestKey::new(), &NoStore).await,
        failed(Refusal::NotAllowed)
    );
}

#[tokio::test]
async fn scopes_changed_after_the_admin_submitted_the_value_do_not_open_it() {
    let mut connection = jira_connection();
    connection["scopes"] = json!(["read:jira-work"]);
    // Widened, replaced, or dropped so the recipe's defaults would apply: the value was bound to the admin's list.
    for forged in [
        Some(vec!["read:jira-work", "write:jira-work"]),
        Some(vec!["manage:jira-configuration"]),
        None,
    ] {
        let mut example = jira_request(
            &json!({ "clientId": "client-id-1", "clientSecret": "s3cr3t-never-shown" }),
            connection.clone(),
        );
        example.request.connection.scopes =
            forged.map(|scopes| scopes.into_iter().map(str::to_owned).collect());
        let store = FakeStore::default();
        assert_eq!(
            run(&example, RECIPES, &TestKey::new(), &store).await,
            failed(Refusal::CannotOpen)
        );
        assert!(store.targets.lock().expect("targets").is_empty());
    }
}

// The connection's scopes are its own member, bound to the submitted value; anything else is not.
#[test]
fn a_request_cannot_choose_anything_but_the_connection() {
    let valid = serde_json::to_value(&jira().request).expect("request");
    assert!(serde_json::from_value::<ProvisionRequest>(valid.clone()).is_ok());
    for (place, member) in [
        ("", "gatewayId"),
        ("", "scopes"),
        ("", "resourceName"),
        ("", "template"),
        ("/connection", "gatewayId"),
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
    let example = jira();
    let envelope =
        serde_json::to_value(&example.request).expect("request")["encryptedValue"].clone();
    let forbidden = [
        "s3cr3t-never-shown".to_owned(),
        "client-id-1".to_owned(),
        example.vector["dataKey"]
            .as_str()
            .expect("dataKey")
            .to_owned(),
        envelope["ciphertext"]
            .as_str()
            .expect("ciphertext")
            .to_owned(),
        envelope["recipients"][0]["encapsulation"]
            .as_str()
            .expect("encapsulation")
            .to_owned(),
    ];
    let failing = FakeStore::failing("create_provider", StoreError::Refused);
    for (store, expected) in [
        (&FakeStore::default(), "outcome=provisioned"),
        (&failing, "outcome=failed"),
    ] {
        let outcome = run(&example, RECIPES, &TestKey::new(), store).await;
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
        assert!(said.contains(expected), "{said}");
    }
    // The answer's shape, exactly.
    assert_eq!(
        serde_json::to_value(ProvisionOutcome::Retry).expect("answer"),
        json!({ "outcome": "retry" })
    );
    assert_eq!(
        serde_json::to_value(ProvisionOutcome::Provisioned {
            credential_provider_ref: "p".to_owned(),
            authorization_callback_url: Some(
                "https://identity.example.test/callback/p".to_owned(),
            ),
            target_ref: "t".to_owned(),
        })
        .expect("answer"),
        json!({
            "outcome": "provisioned",
            "credentialProviderRef": "p",
            "authorizationCallbackUrl": "https://identity.example.test/callback/p",
            "targetRef": "t"
        })
    );
    assert_eq!(
        serde_json::to_value(ProvisionOutcome::Provisioned {
            credential_provider_ref: "p".to_owned(),
            authorization_callback_url: None,
            target_ref: "t".to_owned(),
        })
        .expect("answer"),
        json!({ "outcome": "provisioned", "credentialProviderRef": "p", "targetRef": "t" })
    );
    // The line the provisioner logs names the connection and the outcome, not the references.
    let line = ProvisionOutcome::Provisioned {
        credential_provider_ref: "p-ref".to_owned(),
        authorization_callback_url: Some("https://identity.example.test/callback/p".to_owned()),
        target_ref: "t-ref".to_owned(),
    }
    .log_line("connection-1");
    assert_eq!(line, "connection=connection-1 outcome=provisioned");
}

#[tokio::test]
async fn an_id_that_is_not_shaped_like_one_reaches_no_log_line_and_no_resource() {
    let forged = "connection-1 outcome=provisioned\nconnection=other outcome=failed";
    for id in [
        "connection-1",
        "7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01",
        "a.b:c-d",
    ] {
        assert!(is_connection_id(id), "{id}");
    }
    let long = "a".repeat(129);
    for id in ["", forged, "a b", "a/b", "a\tb", "caf\u{e9}", long.as_str()] {
        assert!(!is_connection_id(id), "{id:?}");
    }
    let mut example = jira();
    example.request.connection_id = forged.to_owned();
    let (key, store) = (TestKey::new(), FakeStore::default());
    let outcome = run(&example, RECIPES, &key, &store).await;
    assert_eq!(outcome, failed(Refusal::Malformed));
    assert_eq!(
        (key.asked.load(Ordering::SeqCst), store.calls().len()),
        (0, 0)
    );
    let line = outcome.log_line(forged);
    assert_eq!(line.lines().count(), 1);
    assert!(line.starts_with("connection=<invalid> outcome=failed"));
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

#[test]
fn key_service_failures_are_sorted_by_code() {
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
        Some("SomethingNew"),
        None,
    ] {
        assert_eq!(unwrap_error_for(code), UnwrapError::Unavailable, "{code:?}");
    }
}

#[test]
fn the_heartbeat_declares_the_recipe_by_names_only() {
    assert_eq!(
        connection_declarations(&[JIRA_SERVICE, JIRA_DELEGATED]),
        [json!({
            "kind": "jira",
            "modes": ["service", "delegated"],
            "secretFields": ["clientId", "clientSecret"],
            "parameters": [{ "name": "cloudId", "description": "The Jira site's cloud ID.", "format": "uuid" }],
            "tools": [
                { "name": "searchIssues", "action": "read" },
                { "name": "getIssue", "action": "read" },
                { "name": "editIssue", "action": "write" },
            ],
            // Only what the form starts from: the admin chooses each connection's scopes.
            "defaultScopes": {
                "service": ["read:jira-work", "write:jira-work"],
                "delegated": ["read:jira-work", "write:jira-work", "read:jira-user", "offline_access"],
            },
            "delegatedAuthorization": {
                "owner": "backend",
                "scopes": ["read:jira-work", "write:jira-work", "read:jira-user", "offline_access"],
            },
        })]
    );
}

#[test]
fn the_jira_delegated_recipe_uses_the_fixed_current_user_operation() {
    let verifier = JIRA_DELEGATED.consenter.expect("consenter verifier");
    assert_eq!(verifier.operation_id, "getCurrentUser");
    assert_eq!(verifier.email_field, "emailAddress");
    assert_eq!(
        verifier.url(&BTreeMap::from([(
            "cloudId".to_owned(),
            CLOUD_ID.to_owned()
        )])),
        Some(format!(
            "https://api.atlassian.com/ex/jira/{CLOUD_ID}/rest/api/3/myself"
        ))
    );
}

// A recipe supplies its own target document: the provisioner's shared setup names no system and builds no
// system's document itself.
fn other_target_schema(parameters: &std::collections::BTreeMap<String, String>) -> Option<String> {
    parameters
        .get("cloudId")
        .map(|site| format!(r#"{{"openapi":"3.0.1","info":{{"title":"other {site}"}}}}"#))
}

fn no_target_schema(_parameters: &std::collections::BTreeMap<String, String>) -> Option<String> {
    None
}

#[tokio::test]
async fn the_target_document_comes_from_the_recipe() {
    let example = jira();
    let key = TestKey::new();
    let store = FakeStore::default();
    let recipe = Recipe {
        target_schema: other_target_schema,
        ..JIRA_SERVICE
    };
    let outcome = run(&example, &[recipe], &key, &store).await;

    assert!(
        matches!(outcome, ProvisionOutcome::Provisioned { .. }),
        "{outcome:?}"
    );
    let targets = store.targets.lock().expect("targets");
    assert_eq!(
        targets[0].2,
        format!(r#"{{"openapi":"3.0.1","info":{{"title":"other {CLOUD_ID}"}}}}"#)
    );
}

#[tokio::test]
async fn a_recipe_that_cannot_build_its_target_document_is_refused_before_anything_is_stored() {
    let example = jira();
    let key = TestKey::new();
    let store = FakeStore::default();
    let recipe = Recipe {
        target_schema: no_target_schema,
        ..JIRA_SERVICE
    };
    let outcome = run(&example, &[recipe], &key, &store).await;

    assert_eq!(outcome, failed(Refusal::WrongFields));
    assert!(store.calls().is_empty(), "{:?}", store.calls());
}
