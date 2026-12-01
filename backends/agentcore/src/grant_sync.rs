use crate::startup::RegistrationSecret;
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use hypershell_governor_core::authority::BackendClock;
use reqwest::{Client as HttpClient, Url};
use serde::Deserialize;
use serde_json::Value;
use std::{error::Error, fmt, fmt::Write as _, future::Future};

pub trait FlowGrantClient: Send + Sync {
    type Error: Error + Send + Sync + 'static;

    fn active_flow_grants(
        &self,
        registration: &RegistrationSecret,
    ) -> impl Future<Output = Result<Vec<Value>, Self::Error>> + Send;
}

pub trait GrantSnapshotWriter: Send + Sync {
    type Error: Error + Send + Sync + 'static;

    fn replace_snapshot(
        &self,
        runtime_arn: &str,
        snapshot_id: &str,
        snapshot_sequence: i128,
        synced_at: i64,
        valid_for_seconds: u64,
        grants: &[Value],
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
}

pub async fn sync_flow_grants<C, A, W>(
    clock: &C,
    registration: &RegistrationSecret,
    runtime_arn: &str,
    valid_for_seconds: u64,
    client: &A,
    writer: &W,
) -> Result<(), GrantSyncError>
where
    C: BackendClock,
    A: FlowGrantClient,
    W: GrantSnapshotWriter,
{
    let now = clock.unix_nanoseconds();
    if now < 0 || runtime_arn.is_empty() || valid_for_seconds == 0 {
        return Err(GrantSyncError);
    }
    let synced_at = i64::try_from(now.div_euclid(1_000_000_000)).map_err(|_| GrantSyncError)?;
    let snapshot_id = snapshot_id(now)?;
    let grants = client
        .active_flow_grants(registration)
        .await
        .map_err(|_| GrantSyncError)?;
    writer
        .replace_snapshot(
            runtime_arn,
            &snapshot_id,
            now,
            synced_at,
            valid_for_seconds,
            &grants,
        )
        .await
        .map_err(|_| GrantSyncError)
}

fn snapshot_id(sequence: i128) -> Result<String, GrantSyncError> {
    let sequence = u128::try_from(sequence).map_err(|_| GrantSyncError)?;
    let mut suffix = [0_u8; 16];
    SystemRandom::new()
        .fill(&mut suffix)
        .map_err(|_| GrantSyncError)?;
    let mut id = format!("{sequence:032x}-");
    for byte in suffix {
        write!(id, "{byte:02x}").map_err(|_| GrantSyncError)?;
    }
    Ok(id)
}

#[derive(Clone)]
pub struct HttpFlowGrantClient {
    base_url: String,
    client: HttpClient,
}

impl HttpFlowGrantClient {
    #[must_use]
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into().trim_end_matches('/').to_owned(),
            client: HttpClient::new(),
        }
    }

    async fn fetch(
        &self,
        registration: &RegistrationSecret,
    ) -> Result<Vec<Value>, FlowGrantClientError> {
        let mut url = Url::parse(&self.base_url).map_err(|_| FlowGrantClientError)?;
        url.path_segments_mut()
            .map_err(|()| FlowGrantClientError)?
            .extend(["api", "v1", "governor", "authority", "flow-grants"]);
        let response = self
            .client
            .get(url)
            .bearer_auth(&registration.backend_credential)
            .header(
                "X-Request-Id",
                format!("{}-flow-grant-sync", registration.backend_id),
            )
            .header("X-Governor-Session", &registration.session_id)
            .header(
                "X-Governor-Lease-Generation",
                &registration.lease_generation,
            )
            .send()
            .await
            .map_err(|_| FlowGrantClientError)?;
        if !response.status().is_success() {
            return Err(FlowGrantClientError);
        }
        response
            .json::<FlowGrantList>()
            .await
            .map(|list| list.items)
            .map_err(|_| FlowGrantClientError)
    }
}

impl FlowGrantClient for HttpFlowGrantClient {
    type Error = FlowGrantClientError;

    fn active_flow_grants(
        &self,
        registration: &RegistrationSecret,
    ) -> impl Future<Output = Result<Vec<Value>, Self::Error>> + Send {
        self.fetch(registration)
    }
}

#[derive(Deserialize)]
struct FlowGrantList {
    items: Vec<Value>,
}

#[derive(Clone, Copy, Debug)]
pub struct GrantSyncError;

impl fmt::Display for GrantSyncError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("The local run authority could not be refreshed.")
    }
}

impl Error for GrantSyncError {}

#[derive(Clone, Copy, Debug)]
pub struct FlowGrantClientError;

impl fmt::Display for FlowGrantClientError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("The active run authority could not be read.")
    }
}

impl Error for FlowGrantClientError {}
