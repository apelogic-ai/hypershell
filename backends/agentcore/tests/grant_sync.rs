use http::HeaderMap;
use hypershell_agentcore::{
    entry::{
        CallerIdentity, EntryAdmission, EntryError, HeldRunSource, RunIdGenerator,
        RuntimeRunAdmission,
    },
    grant_source::{FlowGrantStore, FreshGrantSource, GrantReadError, GrantSnapshot},
    grant_sync::{FlowGrantClient, GrantSnapshotWriter, HttpFlowGrantClient, sync_flow_grants},
    interceptor::HeldRunAuthority,
    startup::RegistrationSecret,
};
use hypershell_governor_core::authority::BackendClock;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    convert::Infallible,
    future::Future,
    io::{Read, Write},
    net::TcpListener,
    sync::{
        Arc,
        atomic::{AtomicI64, Ordering},
    },
    thread,
};
use tokio::sync::Mutex;

const RUNTIME_ARN: &str = "arn:aws:bedrock-agentcore:us-east-2:111122223333:runtime/example";
const ENTRY_ARN: &str = "arn:aws:bedrock-agentcore:us-east-2:111122223333:gateway/example";

#[derive(Clone)]
struct MutableClock(Arc<AtomicI64>);

impl MutableClock {
    fn new(seconds: i64) -> Self {
        Self(Arc::new(AtomicI64::new(seconds)))
    }

    fn set(&self, seconds: i64) {
        self.0.store(seconds, Ordering::SeqCst);
    }
}

impl BackendClock for MutableClock {
    fn unix_nanoseconds(&self) -> i128 {
        i128::from(self.0.load(Ordering::SeqCst)) * 1_000_000_000
    }
}

#[derive(Clone)]
struct StubClient(Arc<Mutex<Vec<Value>>>);

impl FlowGrantClient for StubClient {
    type Error = Infallible;

    fn active_flow_grants(
        &self,
        _registration: &RegistrationSecret,
    ) -> impl Future<Output = Result<Vec<Value>, Self::Error>> + Send {
        let grants = Arc::clone(&self.0);
        async move { Ok(grants.lock().await.clone()) }
    }
}

#[derive(Clone, Default)]
struct MemoryStore(Arc<Mutex<Option<(i128, GrantSnapshot)>>>);

impl GrantSnapshotWriter for MemoryStore {
    type Error = std::io::Error;

    fn replace_snapshot(
        &self,
        _runtime_arn: &str,
        _snapshot_id: &str,
        snapshot_sequence: i128,
        synced_at: i64,
        valid_for_seconds: u64,
        grants: &[Value],
    ) -> impl Future<Output = Result<(), Self::Error>> + Send {
        let state = Arc::clone(&self.0);
        let snapshot = GrantSnapshot {
            synced_at,
            valid_for_seconds,
            grants: grants.to_vec(),
        };
        async move {
            let mut state = state.lock().await;
            if state
                .as_ref()
                .is_some_and(|(current_sequence, _)| *current_sequence >= snapshot_sequence)
            {
                return Err(std::io::Error::other("snapshot was superseded"));
            }
            *state = Some((snapshot_sequence, snapshot));
            Ok(())
        }
    }
}

impl FlowGrantStore for MemoryStore {
    fn snapshot(
        &self,
        _runtime_arn: &str,
    ) -> impl Future<Output = Result<Option<GrantSnapshot>, GrantReadError>> + Send {
        let state = Arc::clone(&self.0);
        async move {
            Ok(state
                .lock()
                .await
                .as_ref()
                .map(|(_, snapshot)| snapshot.clone()))
        }
    }
}

#[derive(Clone)]
struct StubIdentity;

impl CallerIdentity for StubIdentity {
    fn caller_principal(
        &self,
        _headers: &HeaderMap,
        _gateway_arn: &str,
    ) -> impl Future<Output = Result<String, EntryError>> + Send {
        std::future::ready(Ok(
            "arn:aws:iam::111122223333:role/example-caller".to_owned()
        ))
    }
}

#[derive(Clone)]
struct NoHeldRun;

impl HeldRunSource for NoHeldRun {
    fn held_run(
        &self,
        _run_id: &str,
    ) -> impl Future<Output = Result<Option<HeldRunAuthority>, EntryError>> + Send {
        std::future::ready(Ok(None))
    }
}

#[derive(Clone)]
struct FixedRunId;

impl RunIdGenerator for FixedRunId {
    fn new_run_id(&self) -> Result<String, EntryError> {
        Ok("11111111-1111-4111-8111-111111111111".to_owned())
    }
}

#[derive(Clone)]
struct GrantAwareAdmitter;

impl RuntimeRunAdmission for GrantAwareAdmitter {
    fn admit_run(
        &self,
        _run_id: &str,
        flow_grants: &[Value],
        _runtime_arn: &str,
        _caller_principal: &str,
    ) -> impl Future<Output = Result<String, EntryError>> + Send {
        let admitted = flow_grants
            .iter()
            .any(|grant| grant.pointer("/metadata/id") == Some(&json!("grant-example")));
        std::future::ready(if admitted {
            Ok("signed-run-token".to_owned())
        } else {
            Err(EntryError::refused())
        })
    }

    fn continue_run(
        &self,
        _run_id: &str,
        _held: &HeldRunAuthority,
        _caller_principal: &str,
    ) -> impl Future<Output = Result<String, EntryError>> + Send {
        std::future::ready(Err(EntryError::refused()))
    }
}

fn registration() -> RegistrationSecret {
    RegistrationSecret {
        backend_credential: "credential".to_owned(),
        session_id: "session".to_owned(),
        lease_generation: "1".to_owned(),
        backend_id: "backend-example".to_owned(),
    }
}

fn request() -> Value {
    json!({
        "http": {
            "gatewayRequest": {
                "headers": { "content-type": "application/json" },
                "body": "e30=",
                "path": "/runtime-example/invocations"
            }
        }
    })
}

async fn admitted(clock: MutableClock, store: MemoryStore) -> bool {
    EntryAdmission::new(
        HashMap::from([("runtime-example".to_owned(), RUNTIME_ARN.to_owned())]),
        StubIdentity,
        FreshGrantSource::new(clock, store),
        NoHeldRun,
        FixedRunId,
        GrantAwareAdmitter,
    )
    .handle(request(), ENTRY_ARN)
    .await
    .pointer("/http/transformedGatewayRequest")
    .is_some()
}

#[tokio::test]
async fn sync_controls_which_grants_can_admit_a_run() {
    let clock = MutableClock::new(1_000);
    let client = StubClient(Arc::new(Mutex::new(vec![json!({
        "kind": "FlowGrant",
        "metadata": { "id": "grant-example" }
    })])));
    let store = MemoryStore::default();

    sync_flow_grants(&clock, &registration(), RUNTIME_ARN, 60, &client, &store)
        .await
        .expect("initial grant sync");
    assert!(admitted(clock.clone(), store.clone()).await);

    clock.set(1_060);
    assert!(!admitted(clock.clone(), store.clone()).await);

    clock.set(1_061);
    client.0.lock().await.clear();
    sync_flow_grants(&clock, &registration(), RUNTIME_ARN, 60, &client, &store)
        .await
        .expect("replacement grant sync");
    assert!(!admitted(clock, store).await);
}

#[tokio::test]
async fn older_sync_cannot_replace_a_newer_snapshot() {
    let clock = MutableClock::new(2_000);
    let client = StubClient(Arc::new(Mutex::new(vec![json!({
        "kind": "FlowGrant",
        "metadata": { "id": "newer-grant" }
    })])));
    let store = MemoryStore::default();
    sync_flow_grants(&clock, &registration(), RUNTIME_ARN, 60, &client, &store)
        .await
        .expect("newer sync");

    clock.set(1_999);
    *client.0.lock().await = vec![json!({
        "kind": "FlowGrant",
        "metadata": { "id": "older-grant" }
    })];
    assert!(
        sync_flow_grants(&clock, &registration(), RUNTIME_ARN, 60, &client, &store)
            .await
            .is_err()
    );

    clock.set(2_001);
    let grants = FreshGrantSource::new(clock, store)
        .grants_for_runtime(RUNTIME_ARN)
        .await
        .expect("newer snapshot stays current");
    assert_eq!(
        grants[0].pointer("/metadata/id"),
        Some(&json!("newer-grant"))
    );
}

#[tokio::test]
async fn http_client_reads_the_backend_scoped_active_grant_operation() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("listener");
    let address = listener.local_addr().expect("listener address");
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("grant request");
        let mut request = Vec::new();
        let mut buffer = [0_u8; 1024];
        while !request.windows(4).any(|window| window == b"\r\n\r\n") {
            let read = stream.read(&mut buffer).expect("read grant request");
            if read == 0 {
                break;
            }
            request.extend_from_slice(&buffer[..read]);
        }
        let body = r#"{"items":[{"kind":"FlowGrant","metadata":{"id":"grant-example"}}]}"#;
        write!(
            stream,
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        )
        .expect("grant response");
        String::from_utf8(request).expect("request text")
    });

    let grants = HttpFlowGrantClient::new(format!("http://{address}"))
        .active_flow_grants(&registration())
        .await
        .expect("active grants");
    let request = server.join().expect("server exits").to_ascii_lowercase();

    assert_eq!(
        grants[0].pointer("/metadata/id"),
        Some(&json!("grant-example"))
    );
    assert!(request.starts_with("get /api/v1/governor/authority/flow-grants http/1.1"));
    assert!(request.contains("authorization: bearer credential"));
    assert!(request.contains("x-governor-session: session"));
    assert!(request.contains("x-governor-lease-generation: 1"));
    assert!(request.contains("x-request-id: backend-example-flow-grant-sync"));
}
