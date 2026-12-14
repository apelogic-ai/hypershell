//! Reports the gateway's tool verdicts to the control plane from the renewal, so each run's page lists its tool
//! calls: the tool, allowed or refused, the reason and the time. Never the call's arguments. The interceptor keeps
//! the verdicts on the run's row in the authority table; this sends the ones not reported yet, in order, and marks
//! them reported only after the control plane took them.

use crate::{interceptor::ToolVerdict, startup::RegistrationSecret};
use reqwest::{Client as HttpClient, Url};
use serde_json::{Value, json};
use std::{error::Error, fmt, future::Future};

/// A run's verdicts not reported yet: the ones from position `start` on.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingVerdicts {
    pub run_id: String,
    pub start: usize,
    pub verdicts: Vec<ToolVerdict>,
}

pub trait ToolVerdictStore: Send + Sync {
    /// Runs with verdicts not reported yet, at most `max` runs, continuing after the previous call's last run.
    fn pending_verdicts(
        &self,
        max: usize,
    ) -> impl Future<Output = Result<Vec<PendingVerdicts>, VerdictReportError>> + Send;

    /// Records that the run's verdicts `from..to` were reported, only if `from` is still where reporting stood.
    fn mark_verdicts_reported(
        &self,
        run_id: &str,
        from: usize,
        to: usize,
    ) -> impl Future<Output = Result<(), VerdictReportError>> + Send;
}

pub trait ToolVerdictReporter: Send + Sync {
    fn report(
        &self,
        registration: &RegistrationSecret,
        run_id: &str,
        request_id: &str,
        body: &Value,
    ) -> impl Future<Output = Result<(), VerdictReportError>> + Send;
}

/// The verdict batch for the run's tool-verdicts endpoint. Each call is numbered by its position on the run; the control
/// plane assigns the events' sequence, attempt and policy reference.
///
/// # Errors
/// A time the batch cannot express.
pub fn verdict_batch(pending: &PendingVerdicts) -> Result<Value, VerdictReportError> {
    let verdicts = pending
        .verdicts
        .iter()
        .enumerate()
        .map(|(index, verdict)| {
            let occurred_at = jiff::Timestamp::from_second(verdict.occurred_at)
                .map_err(|_| VerdictReportError)?
                .to_string();
            Ok(json!({
                "callId": (pending.start + index + 1).to_string(),
                "toolName": verdict.tool_name,
                "effect": if verdict.allowed { "allow" } else { "deny" },
                "reason": verdict.reason,
                "occurredAt": occurred_at,
            }))
        })
        .collect::<Result<Vec<_>, VerdictReportError>>()?;
    Ok(json!({ "verdicts": verdicts }))
}

/// At most this many runs' verdicts are reported per renewal; the rest follow on the next one.
pub const VERDICT_RUNS_PER_PASS: usize = 100;

/// Reports every run's pending verdicts. A run the control plane refuses (for one, a run it doesn't know yet) is
/// logged and tried again on the next renewal; it never ends the renewal or holds back the next run.
///
/// # Errors
/// Only when the pending verdicts cannot be read.
pub async fn report_tool_verdicts<S, R>(
    registration: &RegistrationSecret,
    store: &S,
    reporter: &R,
) -> Result<(), VerdictReportError>
where
    S: ToolVerdictStore,
    R: ToolVerdictReporter,
{
    for pending in store.pending_verdicts(VERDICT_RUNS_PER_PASS).await? {
        if pending.verdicts.is_empty() {
            continue;
        }
        let to = pending.start + pending.verdicts.len();
        let request_id = format!("{}-verdicts-{}-{to}", pending.run_id, pending.start);
        let reported = match verdict_batch(&pending) {
            Ok(body) => {
                reporter
                    .report(registration, &pending.run_id, &request_id, &body)
                    .await
            }
            Err(error) => Err(error),
        };
        if reported.is_err() {
            eprintln!(
                "tool verdicts not accepted for run {}; they are tried again",
                pending.run_id
            );
            continue;
        }
        if store
            .mark_verdicts_reported(&pending.run_id, pending.start, to)
            .await
            .is_err()
        {
            eprintln!(
                "tool verdicts for run {} not marked reported; they are sent again",
                pending.run_id
            );
        }
    }
    Ok(())
}

#[derive(Clone)]
pub struct HttpToolVerdictReporter {
    base_url: String,
    client: HttpClient,
}

impl HttpToolVerdictReporter {
    #[must_use]
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into().trim_end_matches('/').to_owned(),
            client: HttpClient::new(),
        }
    }
}

impl ToolVerdictReporter for HttpToolVerdictReporter {
    fn report(
        &self,
        registration: &RegistrationSecret,
        run_id: &str,
        request_id: &str,
        body: &Value,
    ) -> impl Future<Output = Result<(), VerdictReportError>> + Send {
        let base_url = self.base_url.clone();
        let client = self.client.clone();
        let registration = registration.clone();
        let run_id = run_id.to_owned();
        let request_id = request_id.to_owned();
        let body = body.clone();
        async move {
            let mut url = Url::parse(&base_url).map_err(|_| VerdictReportError)?;
            url.path_segments_mut()
                .map_err(|()| VerdictReportError)?
                .extend(["api", "v1", "governor", "runs", &run_id, "tool-verdicts"]);
            let response = client
                .post(url)
                .bearer_auth(registration.backend_credential)
                .header("X-Request-Id", request_id)
                .header("X-Governor-Session", registration.session_id)
                .header("X-Governor-Lease-Generation", registration.lease_generation)
                .json(&body)
                .send()
                .await
                .map_err(|_| VerdictReportError)?;
            if response.status().is_success() {
                Ok(())
            } else {
                Err(VerdictReportError)
            }
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct VerdictReportError;

impl fmt::Display for VerdictReportError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("The tool verdicts could not be reported.")
    }
}

impl Error for VerdictReportError {}
