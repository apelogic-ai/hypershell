use crate::{
    run_status::{RunRecord, RunState},
    startup::RegistrationSecret,
};
use hypershell_governor_core::{
    authority::{AuthorityVerifier, BackendClock},
    envelope::DifferenceClassification,
    generated::{ApprovalRecord, ApprovalRecordSignedDecision},
};
use reqwest::{Client as HttpClient, Url};
use serde::Deserialize;
use serde_json::Value;
use std::{collections::BTreeMap, error::Error, fmt, future::Future};

const NANOS_PER_SECOND: i128 = 1_000_000_000;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StoredApproval {
    pub id: String,
    pub digest: String,
    pub document: Value,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ApprovalApplication {
    pub request_digest: String,
    pub state: RunState,
    pub updated_at: i64,
    pub expires_at: i64,
    pub approval: StoredApproval,
}

pub trait ApprovalStore: Send + Sync {
    fn approval_run(
        &self,
        run_id: &str,
    ) -> impl Future<Output = Result<Option<RunRecord>, ApprovalError>> + Send;

    fn apply_or_replay(
        &self,
        run_id: &str,
        application: ApprovalApplication,
    ) -> impl Future<Output = Result<(), ApprovalError>> + Send;
}

pub trait ApprovalRecordClient: Send + Sync {
    type Error: Error + Send + Sync + 'static;

    fn approval_records(
        &self,
        registration: &RegistrationSecret,
    ) -> impl Future<Output = Result<Vec<Value>, Self::Error>> + Send;
}

pub async fn sync_approval_records<C, V, A, S>(
    clock: &C,
    verifier: &AuthorityVerifier<V>,
    registration: &RegistrationSecret,
    client: &A,
    store: &S,
) -> Result<usize, ApprovalError>
where
    C: BackendClock,
    V: BackendClock,
    A: ApprovalRecordClient,
    S: ApprovalStore,
{
    let records = client
        .approval_records(registration)
        .await
        .map_err(|_| ApprovalError::unavailable())?;
    let mut applied = 0;
    for record in records {
        match apply_approval_record(clock, verifier, store, record).await {
            Ok(_) => applied += 1,
            Err(error) if error.is_unavailable() => return Err(error),
            Err(error) if error.is_invalid() => eprintln!("{error}"),
            Err(_) => {}
        }
    }
    Ok(applied)
}

pub async fn complete_renewal<F>(
    discovery_result: Result<(), lambda_runtime::Error>,
    approval_sync: F,
) -> Result<(), lambda_runtime::Error>
where
    F: Future<Output = Result<(), lambda_runtime::Error>>,
{
    let approval_result = approval_sync.await;
    if let Err(discovery_error) = discovery_result {
        eprintln!("{discovery_error}");
        if let Err(approval_error) = approval_result {
            eprintln!("{approval_error}");
        }
        return Err(discovery_error);
    }
    approval_result
}

pub async fn apply_approval_record<C, V, S>(
    clock: &C,
    verifier: &AuthorityVerifier<V>,
    store: &S,
    received: Value,
) -> Result<RunRecord, ApprovalError>
where
    C: BackendClock,
    V: BackendClock,
    S: ApprovalStore,
{
    if received.get("kind").and_then(Value::as_str) != Some("ApprovalRecord") {
        return Err(ApprovalError::invalid());
    }
    let resource = serde_json::from_value::<ApprovalRecord>(received.clone())
        .map_err(|_| ApprovalError::invalid())?;
    let signed = &resource.spec.signed;
    let run_id = signed.subject_ref.as_str();
    if run_id.is_empty() || signed.approval_id.is_empty() {
        return Err(ApprovalError::invalid());
    }
    let expected_state = match signed.decision {
        ApprovalRecordSignedDecision::Approved => RunState::Approved,
        ApprovalRecordSignedDecision::Denied => RunState::Refused,
    };
    let stored = store
        .approval_run(run_id)
        .await?
        .ok_or_else(ApprovalError::conflict)?;
    if stored.state == expected_state
        && stored.approval.as_ref().is_some_and(|approval| {
            approval.id == signed.approval_id && approval.document == received
        })
    {
        return Ok(stored);
    }
    if stored.state != RunState::Held {
        return Err(ApprovalError::conflict());
    }

    let now_ns = clock.unix_nanoseconds();
    let now =
        i64::try_from(now_ns.div_euclid(NANOS_PER_SECOND)).map_err(|_| ApprovalError::invalid())?;
    if stored.expires_at.is_none_or(|expires_at| expires_at <= now) {
        return Err(ApprovalError::conflict());
    }
    let held = verifier
        .verify_approval_record(&received, run_id, run_id)
        .map_err(|_| ApprovalError::invalid())?;
    let held_run = signed
        .held_run
        .as_ref()
        .ok_or_else(ApprovalError::invalid)?;
    if held_run.approver_ref.is_empty()
        || !held_run.single_use
        || stored.request_digest.as_deref() != Some(held_run.request_digest.0.as_str())
    {
        return Err(ApprovalError::invalid());
    }
    validate_grants(&stored, signed.decision, held_run)?;

    let use_by = held_run
        .use_by
        .parse::<jiff::Timestamp>()
        .map_err(|_| ApprovalError::invalid())?;
    if use_by.as_nanosecond() <= now_ns {
        return Err(ApprovalError::invalid());
    }
    let expires_at = use_by
        .as_second()
        .min(i64::try_from(held.not_after()).map_err(|_| ApprovalError::invalid())?);
    if expires_at <= now {
        return Err(ApprovalError::invalid());
    }
    let application = ApprovalApplication {
        request_digest: held_run.request_digest.0.clone(),
        state: expected_state,
        updated_at: now,
        expires_at,
        approval: StoredApproval {
            id: held.id().to_owned(),
            digest: held.digest().to_owned(),
            document: received,
        },
    };
    store.apply_or_replay(run_id, application.clone()).await?;
    let mut applied = stored;
    applied.state = application.state;
    applied.updated_at = application.updated_at;
    applied.expires_at = Some(application.expires_at);
    applied.approval = Some(application.approval);
    Ok(applied)
}

fn validate_grants(
    stored: &RunRecord,
    decision: ApprovalRecordSignedDecision,
    held_run: &hypershell_governor_core::generated::ApprovalRecordHeldRun,
) -> Result<(), ApprovalError> {
    let mut expected = BTreeMap::new();
    for difference in &stored.differences {
        if difference.classification != DifferenceClassification::Approvable
            || !difference.approvers.contains(&held_run.approver_ref)
        {
            return Err(ApprovalError::invalid());
        }
        let grant = difference
            .grant
            .as_ref()
            .ok_or_else(ApprovalError::invalid)?;
        if expected
            .insert(
                difference.parameter.clone(),
                serde_json::to_value(grant).map_err(|_| ApprovalError::invalid())?,
            )
            .is_some()
        {
            return Err(ApprovalError::invalid());
        }
    }
    if decision == ApprovalRecordSignedDecision::Denied {
        return held_run
            .granted_differences
            .is_empty()
            .then_some(())
            .ok_or_else(ApprovalError::invalid);
    }
    let mut granted = BTreeMap::new();
    for difference in &held_run.granted_differences {
        if difference.parameter.is_empty()
            || granted
                .insert(
                    difference.parameter.clone(),
                    serde_json::to_value(&difference.grant)
                        .map_err(|_| ApprovalError::invalid())?,
                )
                .is_some()
        {
            return Err(ApprovalError::invalid());
        }
    }
    (granted == expected)
        .then_some(())
        .ok_or_else(ApprovalError::invalid)
}

#[derive(Clone)]
pub struct HttpApprovalRecordClient {
    base_url: String,
    client: HttpClient,
}

impl HttpApprovalRecordClient {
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
    ) -> Result<Vec<Value>, ApprovalRecordClientError> {
        let mut approvals = Vec::new();
        let mut continue_token: Option<String> = None;
        loop {
            let mut url = Url::parse(&self.base_url).map_err(|_| ApprovalRecordClientError)?;
            url.path_segments_mut()
                .map_err(|()| ApprovalRecordClientError)?
                .extend(["api", "v1", "governor", "resources"]);
            {
                let mut query = url.query_pairs_mut();
                query.append_pair("limit", "100");
                if let Some(token) = &continue_token {
                    query.append_pair("continue", token);
                }
            }
            let response = self
                .client
                .get(url)
                .bearer_auth(&registration.backend_credential)
                .header(
                    "X-Request-Id",
                    format!("{}-approval-sync", registration.backend_id),
                )
                .header("X-Governor-Session", &registration.session_id)
                .header(
                    "X-Governor-Lease-Generation",
                    &registration.lease_generation,
                )
                .send()
                .await
                .map_err(|_| ApprovalRecordClientError)?;
            if !response.status().is_success() {
                return Err(ApprovalRecordClientError);
            }
            let page = response
                .json::<ResourceList>()
                .await
                .map_err(|_| ApprovalRecordClientError)?;
            approvals.extend(page.items.into_iter().filter(|item| {
                item.get("kind").and_then(Value::as_str) == Some("ApprovalRecord")
                    && item.pointer("/spec/signed/heldRun").is_some()
            }));
            continue_token = page.continue_;
            if continue_token.is_none() {
                return Ok(approvals);
            }
        }
    }
}

impl ApprovalRecordClient for HttpApprovalRecordClient {
    type Error = ApprovalRecordClientError;

    fn approval_records(
        &self,
        registration: &RegistrationSecret,
    ) -> impl Future<Output = Result<Vec<Value>, Self::Error>> + Send {
        self.fetch(registration)
    }
}

#[derive(Deserialize)]
struct ResourceList {
    items: Vec<Value>,
    #[serde(rename = "continue")]
    continue_: Option<String>,
}

#[derive(Clone, Copy, Debug)]
pub struct ApprovalRecordClientError;

impl fmt::Display for ApprovalRecordClientError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("The approval records could not be read.")
    }
}

impl Error for ApprovalRecordClientError {}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ApprovalError(ApprovalErrorKind);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ApprovalErrorKind {
    Invalid,
    Conflict,
    Unavailable,
}

impl ApprovalError {
    #[must_use]
    pub const fn invalid() -> Self {
        Self(ApprovalErrorKind::Invalid)
    }

    #[must_use]
    pub const fn conflict() -> Self {
        Self(ApprovalErrorKind::Conflict)
    }

    #[must_use]
    pub const fn unavailable() -> Self {
        Self(ApprovalErrorKind::Unavailable)
    }

    const fn is_unavailable(self) -> bool {
        matches!(self.0, ApprovalErrorKind::Unavailable)
    }

    const fn is_invalid(self) -> bool {
        matches!(self.0, ApprovalErrorKind::Invalid)
    }
}

impl fmt::Display for ApprovalError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("The approval record could not be applied.")
    }
}

impl Error for ApprovalError {}
