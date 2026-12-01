use http::HeaderMap;
use hypershell_agentcore::{
    entry::{
        CallerIdentity, EntryAdmission, EntryError, HeldRunSource, RunIdGenerator,
        RuntimeRunAdmission,
    },
    grant_source::{FlowGrantStore, FreshGrantSource, GrantReadError, GrantSnapshot},
    grant_sync::{FlowGrantClient, GrantSnapshotWriter, sync_flow_grants},
    interceptor::HeldRunAuthority,
    startup::RegistrationSecret,
};
use hypershell_governor_core::authority::BackendClock;
use serde_json::{Value, json};
use std::{
    convert::Infallible,
    future::Future,
    sync::{Arc, atomic::{AtomicI64, Ordering}},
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
struct MemoryStore(Arc<Mutex<Option<GrantSnapshot>>>);

impl GrantSnapshotWriter for MemoryStore {
    type Error = Infallible;

    fn replace_snapshot(
        &self,
        _runtime_arn: &str,
        _snapshot_id: &str,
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
            *state.lock().await = Some(snapshot);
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
        async move { Ok(state.lock().await.clone()) }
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
        std::future::ready(Ok("arn:aws:iam::111122223333:role/example-caller".to_owned()))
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
                "body": "e30="
            }
        }
    })
}

async fn admitted(clock: MutableClock, store: MemoryStore) -> bool {
    EntryAdmission::new(
        RUNTIME_ARN,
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

    sync_flow_grants(
        &clock,
        &registration(),
        RUNTIME_ARN,
        60,
        &client,
        &store,
    )
    .await
    .expect("initial grant sync");
    assert!(admitted(clock.clone(), store.clone()).await);

    clock.set(1_060);
    assert!(!admitted(clock.clone(), store.clone()).await);

    clock.set(1_061);
    client.0.lock().await.clear();
    sync_flow_grants(
        &clock,
        &registration(),
        RUNTIME_ARN,
        60,
        &client,
        &store,
    )
    .await
    .expect("replacement grant sync");
    assert!(!admitted(clock, store).await);
}
