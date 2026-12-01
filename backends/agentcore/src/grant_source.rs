use hypershell_governor_core::authority::BackendClock;
use serde_json::Value;
use std::{error::Error, fmt, future::Future};

#[derive(Clone, Debug, PartialEq)]
pub struct GrantSnapshot {
    pub synced_at: i64,
    pub valid_for_seconds: u64,
    pub grants: Vec<Value>,
}

pub trait FlowGrantStore: Clone + Send + Sync {
    fn snapshot(
        &self,
        runtime_arn: &str,
    ) -> impl Future<Output = Result<Option<GrantSnapshot>, GrantReadError>> + Send;
}

pub struct FreshGrantSource<C, S> {
    clock: C,
    store: S,
}

impl<C, S> FreshGrantSource<C, S>
where
    C: BackendClock,
    S: FlowGrantStore,
{
    #[must_use]
    pub fn new(clock: C, store: S) -> Self {
        Self { clock, store }
    }

    pub async fn grants_for_runtime(
        &self,
        runtime_arn: &str,
    ) -> Result<Vec<Value>, GrantReadError> {
        let snapshot = self
            .store
            .snapshot(runtime_arn)
            .await?
            .ok_or_else(GrantReadError::unavailable)?;
        let now = self.clock.unix_nanoseconds().div_euclid(1_000_000_000);
        let synced_at = i128::from(snapshot.synced_at);
        let valid_for_seconds = i128::from(snapshot.valid_for_seconds);
        let age = now
            .checked_sub(synced_at)
            .filter(|age| *age >= 0)
            .ok_or_else(GrantReadError::unavailable)?;
        if valid_for_seconds == 0 || age >= valid_for_seconds {
            return Err(GrantReadError::unavailable());
        }
        Ok(snapshot.grants)
    }
}

#[derive(Clone, Debug)]
pub struct GrantReadError;

impl GrantReadError {
    #[must_use]
    pub fn unavailable() -> Self {
        Self
    }
}

impl fmt::Display for GrantReadError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Fresh local run authority is unavailable.")
    }
}

impl Error for GrantReadError {}
