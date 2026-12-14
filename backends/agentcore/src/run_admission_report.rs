//! Reports the runs this backend's entry admitted to the control plane, so they appear among the tenant's Runs and
//! the existing Stop path can reach them. It runs on the renewal, after admission: the control plane is never on the
//! run path. A report carries only identifiers, the caller, the run's state and its times; never task content.

use crate::startup::RegistrationSecret;
use reqwest::{Client as HttpClient, Url};
use serde_json::{Map, Value, json};
use std::{error::Error, fmt, future::Future};

/// One run as the authority table holds it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdmittedRun {
    pub run_id: String,
    /// The admitting grant's digest: the row's own while it authorizes tools, else the one recorded when it was
    /// first reported (cancelling a run removes the row's digest).
    pub grant_digest: Option<String>,
    /// The registered agent, or the runtime for a runtime run as itself.
    pub agent_ref: String,
    pub harness_id: Option<String>,
    pub caller_principal: String,
    pub state: String,
    pub created_at: i64,
    pub updated_at: i64,
}

pub trait AdmittedRunStore: Send + Sync {
    /// At most `max` runs whose state has not been reported yet, leaving out the backend's own test runs and any row
    /// the report cannot carry, continuing after the last run the previous call returned.
    fn pending_reports(
        &self,
        own_invoker: Option<&str>,
        max: usize,
    ) -> impl Future<Output = Result<Vec<AdmittedRun>, RunReportError>> + Send;

    /// Records that this state was reported, with the grant digest used, only if the run is still in that state.
    fn mark_reported(
        &self,
        run: &AdmittedRun,
        grant_digest: &str,
    ) -> impl Future<Output = Result<(), RunReportError>> + Send;
}

pub trait AdmittedRunReporter: Send + Sync {
    fn report(
        &self,
        registration: &RegistrationSecret,
        run_id: &str,
        body: &Value,
    ) -> impl Future<Output = Result<(), RunReportError>> + Send;
}

/// The report body, exactly the control plane's RunAdmissionReport.
///
/// # Errors
/// A time the report cannot express.
pub fn report_body(run: &AdmittedRun, grant_digest: &str) -> Result<Value, RunReportError> {
    let mut body = Map::new();
    body.insert("grantDigest".into(), json!(grant_digest));
    body.insert("agentRef".into(), json!({ "id": run.agent_ref }));
    if let Some(harness_id) = &run.harness_id {
        body.insert("harnessId".into(), json!(harness_id));
    }
    body.insert(
        "caller".into(),
        json!({ "principal": run.caller_principal }),
    );
    body.insert("state".into(), json!(run.state));
    body.insert("startedAt".into(), json!(timestamp(run.created_at)?));
    body.insert("updatedAt".into(), json!(timestamp(run.updated_at)?));
    Ok(Value::Object(body))
}

fn timestamp(seconds: i64) -> Result<String, RunReportError> {
    jiff::Timestamp::from_second(seconds)
        .map(|timestamp| timestamp.to_string())
        .map_err(|_| RunReportError)
}

/// At most this many runs are reported per renewal; the rest follow on the next one.
pub const REPORTS_PER_PASS: usize = 100;

/// Reports every pending run. A run the control plane refuses is logged and tried again on the next renewal; it never
/// ends the renewal or holds back the next run. The store leaves out the backend's own test runs (the test-run path
/// reports those) and rows a report cannot carry.
///
/// # Errors
/// Only when the pending runs cannot be read.
pub async fn report_admitted_runs<S, R>(
    registration: &RegistrationSecret,
    own_invoker: Option<&str>,
    store: &S,
    reporter: &R,
) -> Result<(), RunReportError>
where
    S: AdmittedRunStore,
    R: AdmittedRunReporter,
{
    // The store returns only reportable runs, at most one pass's worth: every one of them is sent.
    for run in store.pending_reports(own_invoker, REPORTS_PER_PASS).await? {
        let Some(grant_digest) = run.grant_digest.as_deref() else {
            continue;
        };
        let reported = match report_body(&run, grant_digest) {
            Ok(body) => reporter.report(registration, &run.run_id, &body).await,
            Err(error) => Err(error),
        };
        if reported.is_err() {
            eprintln!(
                "run report not accepted for run {}; it is tried again",
                run.run_id
            );
            continue;
        }
        if store.mark_reported(&run, grant_digest).await.is_err() {
            eprintln!(
                "run report for run {} not recorded; it is sent again",
                run.run_id
            );
        }
    }
    Ok(())
}

#[derive(Clone)]
pub struct HttpAdmittedRunReporter {
    base_url: String,
    client: HttpClient,
}

impl HttpAdmittedRunReporter {
    #[must_use]
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into().trim_end_matches('/').to_owned(),
            client: HttpClient::new(),
        }
    }
}

impl AdmittedRunReporter for HttpAdmittedRunReporter {
    fn report(
        &self,
        registration: &RegistrationSecret,
        run_id: &str,
        body: &Value,
    ) -> impl Future<Output = Result<(), RunReportError>> + Send {
        let base_url = self.base_url.clone();
        let client = self.client.clone();
        let registration = registration.clone();
        let run_id = run_id.to_owned();
        let body = body.clone();
        async move {
            let mut url = Url::parse(&base_url).map_err(|_| RunReportError)?;
            url.path_segments_mut()
                .map_err(|()| RunReportError)?
                .extend(["api", "v1", "governor", "runs", &run_id, "admission"]);
            let state = body
                .get("state")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let response = client
                .put(url)
                .bearer_auth(registration.backend_credential)
                .header("X-Request-Id", format!("{run_id}-admission-{state}"))
                .header("X-Governor-Session", registration.session_id)
                .header("X-Governor-Lease-Generation", registration.lease_generation)
                .json(&body)
                .send()
                .await
                .map_err(|_| RunReportError)?;
            if response.status().is_success() {
                Ok(())
            } else {
                Err(RunReportError)
            }
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RunReportError;

impl fmt::Display for RunReportError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("The run report could not be sent.")
    }
}

impl Error for RunReportError {}
