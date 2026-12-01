use hypershell_agentcore::grant_source::{
    FlowGrantStore, FreshGrantSource, GrantReadError, GrantSnapshot,
};
use hypershell_governor_core::authority::BackendClock;
use serde_json::{Value, json};
use std::future::Future;

const RUNTIME_ARN: &str = "arn:aws:bedrock-agentcore:us-east-2:111122223333:runtime/example";

#[derive(Clone)]
struct FixedClock(i128);

impl BackendClock for FixedClock {
    fn unix_nanoseconds(&self) -> i128 {
        self.0 * 1_000_000_000
    }
}

#[derive(Clone)]
struct StubStore(Result<Option<GrantSnapshot>, GrantReadError>);

impl FlowGrantStore for StubStore {
    fn snapshot(
        &self,
        _runtime_arn: &str,
    ) -> impl Future<Output = Result<Option<GrantSnapshot>, GrantReadError>> + Send {
        let result = self.0.clone();
        async move { result }
    }
}

fn snapshot(synced_at: i64, valid_for_seconds: u64, grants: Vec<Value>) -> GrantSnapshot {
    GrantSnapshot {
        synced_at,
        valid_for_seconds,
        grants,
    }
}

#[tokio::test]
async fn returns_only_the_current_fresh_snapshot() {
    let grants = vec![json!({ "kind": "FlowGrant", "id": "grant-example" })];
    let source = FreshGrantSource::new(
        FixedClock(1_000),
        StubStore(Ok(Some(snapshot(950, 60, grants.clone())))),
    );

    assert_eq!(
        source
            .grants_for_runtime(RUNTIME_ARN)
            .await
            .expect("fresh grant snapshot"),
        grants
    );
}

#[tokio::test]
async fn accepts_a_fresh_snapshot_with_no_active_grants() {
    let source = FreshGrantSource::new(
        FixedClock(1_000),
        StubStore(Ok(Some(snapshot(950, 60, Vec::new())))),
    );

    assert!(
        source
            .grants_for_runtime(RUNTIME_ARN)
            .await
            .expect("fresh empty snapshot")
            .is_empty()
    );
}

#[tokio::test]
async fn refuses_a_stale_snapshot() {
    let source = FreshGrantSource::new(
        FixedClock(1_010),
        StubStore(Ok(Some(snapshot(950, 60, Vec::new())))),
    );

    assert!(source.grants_for_runtime(RUNTIME_ARN).await.is_err());
}

#[tokio::test]
async fn refuses_a_snapshot_from_the_future() {
    let source = FreshGrantSource::new(
        FixedClock(1_000),
        StubStore(Ok(Some(snapshot(1_001, 60, Vec::new())))),
    );

    assert!(source.grants_for_runtime(RUNTIME_ARN).await.is_err());
}

#[tokio::test]
async fn refuses_a_missing_snapshot() {
    let source = FreshGrantSource::new(FixedClock(1_000), StubStore(Ok(None)));

    assert!(source.grants_for_runtime(RUNTIME_ARN).await.is_err());
}

#[tokio::test]
async fn refuses_a_grant_store_error() {
    let source = FreshGrantSource::new(
        FixedClock(1_000),
        StubStore(Err(GrantReadError::unavailable())),
    );

    assert!(source.grants_for_runtime(RUNTIME_ARN).await.is_err());
}
