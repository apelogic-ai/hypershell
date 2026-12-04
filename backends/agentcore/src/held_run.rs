use crate::{
    run_status::{RunRecord, RunState},
    startup::RegistrationSecret,
};
use hypershell_governor_core::{
    authority::BackendClock,
    envelope::{
        ComparisonOutcome, EnvelopeParameters, ParameterDifference, RequestedParameters,
        compare_request_to_envelope,
    },
    generated::{
        HeldRunCaller, HeldRunDifference, HeldRunReport, HeldRunRequestDigest,
        StrictObjectReference,
    },
};
use reqwest::{Client as HttpClient, Url};
use std::{
    collections::{BTreeMap, HashMap},
    error::Error,
    fmt,
    future::Future,
};

const NANOS_PER_SECOND: i128 = 1_000_000_000;

#[derive(Clone, Debug)]
pub struct StartDecisionInput {
    pub run_id: String,
    pub agent_ref: String,
    pub caller: BTreeMap<String, String>,
    pub request_digest: String,
    pub requested: RequestedParameters,
    pub envelope: EnvelopeParameters,
    pub hold_expires_at: i64,
}

#[derive(Clone, Debug)]
pub enum StartDecision {
    Inside,
    Held(HeldRunReport),
    Refused(Vec<ParameterDifference>),
}

pub trait HeldRunStore: Send + Sync {
    fn create_or_replay(
        &self,
        run_id: &str,
        candidate: RunRecord,
    ) -> impl Future<Output = Result<RunRecord, HeldRunError>> + Send;

    fn pending_held_reports(
        &self,
        now: i64,
    ) -> impl Future<Output = Result<Vec<(String, HeldRunReport)>, HeldRunError>> + Send;
}

pub async fn decide_start<C, S>(
    clock: &C,
    store: &S,
    input: StartDecisionInput,
) -> Result<StartDecision, HeldRunError>
where
    C: BackendClock,
    S: HeldRunStore,
{
    let now = i64::try_from(clock.unix_nanoseconds().div_euclid(NANOS_PER_SECOND))
        .map_err(|_| HeldRunError::invalid())?;
    if input.run_id.is_empty()
        || input.agent_ref.is_empty()
        || input.hold_expires_at <= now
        || !valid_digest(&input.request_digest)
        || input.caller.get("principal").is_none_or(String::is_empty)
        || input.caller.values().any(String::is_empty)
    {
        return Err(HeldRunError::invalid());
    }
    let comparison = compare_request_to_envelope(&input.requested, &input.envelope);
    if comparison.outcome == ComparisonOutcome::Inside {
        return Ok(StartDecision::Inside);
    }
    let state = if comparison.outcome == ComparisonOutcome::Approvable {
        RunState::Held
    } else {
        RunState::Refused
    };
    let candidate = RunRecord {
        agent_ref: input.agent_ref,
        caller_principal: input.caller["principal"].clone(),
        state,
        created_at: now,
        updated_at: now,
        expires_at: (state == RunState::Held).then_some(input.hold_expires_at),
        caller: input.caller,
        request_digest: Some(input.request_digest),
        differences: comparison.differences,
        approval: None,
    };
    let stored = store.create_or_replay(&input.run_id, candidate).await?;
    match stored.state {
        RunState::Held => Ok(StartDecision::Held(stored.held_run_report()?)),
        RunState::Refused => Ok(StartDecision::Refused(stored.differences)),
        _ => Err(HeldRunError::conflict()),
    }
}

impl RunRecord {
    #[must_use]
    pub fn same_start_as(&self, other: &Self) -> bool {
        self.agent_ref == other.agent_ref
            && self.caller_principal == other.caller_principal
            && self.state == other.state
            && self.caller == other.caller
            && self.request_digest == other.request_digest
            && self.differences == other.differences
    }

    pub fn held_run_report(&self) -> Result<HeldRunReport, HeldRunError> {
        if self.state != RunState::Held {
            return Err(HeldRunError::invalid());
        }
        let expires_at = self.expires_at.ok_or_else(HeldRunError::invalid)?;
        let principal = self
            .caller
            .get("principal")
            .cloned()
            .filter(|value| !value.is_empty())
            .ok_or_else(HeldRunError::invalid)?;
        let differences = self
            .differences
            .iter()
            .map(|difference| {
                serde_json::from_value::<HeldRunDifference>(
                    serde_json::to_value(difference).map_err(|_| HeldRunError::invalid())?,
                )
                .map_err(|_| HeldRunError::invalid())
            })
            .collect::<Result<Vec<_>, _>>()?;
        if differences.is_empty() {
            return Err(HeldRunError::invalid());
        }
        let mut extra = HashMap::from_iter(self.caller.clone());
        extra.remove("principal");
        Ok(HeldRunReport {
            agent_ref: StrictObjectReference {
                generation: None,
                id: self.agent_ref.clone(),
                resource_version: None,
            },
            caller: HeldRunCaller {
                principal: Some(principal),
                extra,
            },
            differences,
            hold_expires_at: jiff::Timestamp::from_second(expires_at)
                .map_err(|_| HeldRunError::invalid())?
                .to_string(),
            request_digest: HeldRunRequestDigest(
                self.request_digest
                    .clone()
                    .ok_or_else(HeldRunError::invalid)?,
            ),
        })
    }
}

fn valid_digest(value: &str) -> bool {
    value.strip_prefix("sha256:").is_some_and(|digest| {
        digest.len() == 64
            && digest
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    })
}

pub trait HeldRunReporter: Send + Sync {
    type Error: Error + Send + Sync + 'static;

    fn report(
        &self,
        registration: &RegistrationSecret,
        run_id: &str,
        report: &HeldRunReport,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
}

pub async fn report_held_runs<C, S, R>(
    clock: &C,
    registration: &RegistrationSecret,
    store: &S,
    reporter: &R,
) -> Result<(), HeldRunError>
where
    C: BackendClock,
    S: HeldRunStore,
    R: HeldRunReporter,
{
    let now = i64::try_from(clock.unix_nanoseconds().div_euclid(NANOS_PER_SECOND))
        .map_err(|_| HeldRunError::invalid())?;
    for (run_id, report) in store.pending_held_reports(now).await? {
        reporter
            .report(registration, &run_id, &report)
            .await
            .map_err(|_| HeldRunError::unavailable())?;
    }
    Ok(())
}

#[derive(Clone)]
pub struct HttpHeldRunReporter {
    base_url: String,
    client: HttpClient,
}

impl HttpHeldRunReporter {
    #[must_use]
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into().trim_end_matches('/').to_owned(),
            client: HttpClient::new(),
        }
    }
}

impl HeldRunReporter for HttpHeldRunReporter {
    type Error = HeldRunReporterError;

    fn report(
        &self,
        registration: &RegistrationSecret,
        run_id: &str,
        report: &HeldRunReport,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send {
        let base_url = self.base_url.clone();
        let client = self.client.clone();
        let registration = registration.clone();
        let run_id = run_id.to_owned();
        let report = serde_json::to_value(report).map_err(|_| HeldRunReporterError);
        async move {
            let report = report?;
            let mut url = Url::parse(&base_url).map_err(|_| HeldRunReporterError)?;
            url.path_segments_mut()
                .map_err(|()| HeldRunReporterError)?
                .extend(["api", "v1", "governor", "runs", &run_id, "hold"]);
            let response = client
                .put(url)
                .bearer_auth(registration.backend_credential)
                .header("X-Request-Id", format!("{run_id}-held-run"))
                .header("X-Governor-Session", registration.session_id)
                .header("X-Governor-Lease-Generation", registration.lease_generation)
                .json(&report)
                .send()
                .await
                .map_err(|_| HeldRunReporterError)?;
            if response.status().is_success() {
                Ok(())
            } else {
                Err(HeldRunReporterError)
            }
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct HeldRunReporterError;

impl fmt::Display for HeldRunReporterError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("The held run could not be reported.")
    }
}

impl Error for HeldRunReporterError {}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct HeldRunError(HeldRunErrorKind);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum HeldRunErrorKind {
    Invalid,
    Conflict,
    Unavailable,
}

impl HeldRunError {
    #[must_use]
    pub const fn invalid() -> Self {
        Self(HeldRunErrorKind::Invalid)
    }
    #[must_use]
    pub const fn conflict() -> Self {
        Self(HeldRunErrorKind::Conflict)
    }
    #[must_use]
    pub const fn unavailable() -> Self {
        Self(HeldRunErrorKind::Unavailable)
    }
}

impl fmt::Display for HeldRunError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("The held run could not be recorded.")
    }
}

impl Error for HeldRunError {}
