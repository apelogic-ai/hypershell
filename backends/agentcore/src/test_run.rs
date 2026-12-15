use crate::startup::RegistrationSecret;
use hypershell_governor_core::generated::RunRequest;
use jiff::Timestamp;
use reqwest::{Client as HttpClient, StatusCode, Url};
use serde::Deserialize;
use serde_json::Value;
use std::{error::Error, fmt, fmt::Write as _, future::Future};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RunTarget {
    /// The managed harness behind a launcher; empty for a runtime run as itself.
    pub harness_id: String,
    pub invocation_path: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct EntryRunResult {
    pub run_id: String,
    pub result: Value,
    /// The agent's answer, exactly as it returned it: its `answer` text, or its whole response when that is not an
    /// event batch.
    pub answer: Option<String>,
}

/// The most characters one answer part carries; a longer answer is sent as ordered parts.
pub const ANSWER_PART_CHARS: usize = 64 * 1024;

/// Reads an agent's response: the JSON it returned, if any, and its answer kept exactly as given.
#[must_use]
pub fn entry_result(run_id: String, body: &str) -> EntryRunResult {
    let result = serde_json::from_str::<Value>(body).unwrap_or(Value::Null);
    let answer = match result.get("answer") {
        Some(Value::String(answer)) => Some(answer.clone()),
        _ if result.get("events").is_some() || body.trim().is_empty() => None,
        _ => Some(body.to_owned()),
    };
    EntryRunResult {
        run_id,
        result,
        answer,
    }
}

/// An answer as ordered parts of at most [`ANSWER_PART_CHARS`] characters, which join back to it exactly.
#[must_use]
pub fn answer_parts(answer: &str) -> Vec<String> {
    let chars = answer.chars().collect::<Vec<_>>();
    if chars.is_empty() {
        return vec![String::new()];
    }
    chars
        .chunks(ANSWER_PART_CHARS)
        .map(|part| part.iter().collect())
        .collect()
}

pub trait TestRunControl: Send + Sync {
    type Error: Error + Send + Sync + 'static;

    fn requests(
        &self,
        registration: &RegistrationSecret,
    ) -> impl Future<Output = Result<Vec<RunRequest>, Self::Error>> + Send;

    fn prepare(
        &self,
        registration: &RegistrationSecret,
        request: &RunRequest,
        caller_principal: &str,
        harness_id: Option<&str>,
    ) -> impl Future<Output = Result<RunRequest, Self::Error>> + Send;

    /// Atomically changes Prepared to Running. A concurrent or replayed claim returns None.
    fn claim(
        &self,
        registration: &RegistrationSecret,
        request: &RunRequest,
    ) -> impl Future<Output = Result<Option<RunRequest>, Self::Error>> + Send;

    fn complete(
        &self,
        registration: &RegistrationSecret,
        request: &RunRequest,
        _result: &EntryRunResult,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;

    fn report(
        &self,
        registration: &RegistrationSecret,
        request: &RunRequest,
        result: &EntryRunResult,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;

    /// Ends a request that can't run: its status becomes Failed with a plain reason the person sees.
    fn fail(
        &self,
        registration: &RegistrationSecret,
        request: &RunRequest,
        reason: &str,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
}

pub trait TestRunInvoker: Send + Sync {
    type Error: Error + Send + Sync + 'static;

    /// The entry target for the launcher, and its harness when `with_harness` (a registered agent's run).
    fn target(
        &self,
        launcher_id: &str,
        with_harness: bool,
    ) -> impl Future<Output = Result<RunTarget, Self::Error>> + Send;

    /// Starts the run through the entry. A registered agent's run names its agent (and the target's harness); a
    /// runtime run as itself names neither, so the entry admits it against a direct-runtime grant.
    fn invoke(
        &self,
        target: &RunTarget,
        agent_id: Option<&str>,
        prompt: &str,
    ) -> impl Future<Output = Result<EntryRunResult, Self::Error>> + Send;
}

pub async fn reconcile_test_runs<C, I>(
    registration: &RegistrationSecret,
    invoker_principal: &str,
    control: &C,
    invoker: &I,
) -> Result<(), TestRunReconcileError>
where
    C: TestRunControl,
    I: TestRunInvoker,
{
    if invoker_principal.is_empty() {
        return Err(TestRunReconcileError::identity());
    }
    let requests = control
        .requests(registration)
        .await
        .map_err(|_| TestRunReconcileError::control())?;
    for request in requests {
        if request.spec.backend_ref.id != registration.backend_id {
            return Err(TestRunReconcileError::authority());
        }
        // A request that can't run ends Failed with a plain reason, and the others still run; only a failure to reach
        // the control plane stops the pass.
        if let Err(error) =
            reconcile_request(registration, invoker_principal, control, invoker, &request).await
        {
            let Some(reason) = error.person_reason() else {
                return Err(error);
            };
            control
                .fail(registration, &request, reason)
                .await
                .map_err(|_| TestRunReconcileError::control())?;
        }
    }
    Ok(())
}

async fn reconcile_request<C, I>(
    registration: &RegistrationSecret,
    invoker_principal: &str,
    control: &C,
    invoker: &I,
    request: &RunRequest,
) -> Result<(), TestRunReconcileError>
where
    C: TestRunControl,
    I: TestRunInvoker,
{
    // A discovered runtime run as itself names the same runtime as agent and launcher and has no harness.
    let direct = request.spec.agent_ref.id == request.spec.launcher_ref.id;
    match request.status.phase.as_str() {
        "Pending" => {
            require_fresh(request)?;
            let target = invoker
                .target(&request.spec.launcher_ref.id, !direct)
                .await
                .map_err(|_| TestRunReconcileError::catalog())?;
            if target.invocation_path.is_empty() || target.harness_id.is_empty() != direct {
                return Err(TestRunReconcileError::catalog());
            }
            control
                .prepare(
                    registration,
                    request,
                    invoker_principal,
                    (!direct).then_some(target.harness_id.as_str()),
                )
                .await
                .map_err(|_| TestRunReconcileError::control())?;
        }
        "Prepared" => {
            require_fresh(request)?;
            if request.spec.flow_grant_ref.is_none()
                || request.status.caller_principal.as_deref() != Some(invoker_principal)
            {
                return Err(TestRunReconcileError::authority());
            }
            let target = invoker
                .target(&request.spec.launcher_ref.id, !direct)
                .await
                .map_err(|_| TestRunReconcileError::catalog())?;
            let expected_harness = (!direct).then_some(target.harness_id.as_str());
            if request.status.harness_id.as_deref() != expected_harness
                || target.harness_id.is_empty() != direct
            {
                return Err(TestRunReconcileError::authority());
            }
            let Some(claimed) = control
                .claim(registration, request)
                .await
                .map_err(|_| TestRunReconcileError::control())?
            else {
                return Ok(());
            };
            // A start that fails ends the claimed request, under the version the claim returned.
            let Ok(result) = invoker
                .invoke(
                    &target,
                    (!direct).then_some(claimed.spec.agent_ref.id.as_str()),
                    &claimed.spec.prompt,
                )
                .await
            else {
                return control
                    .fail(registration, &claimed, INVOCATION_FAILED)
                    .await
                    .map_err(|_| TestRunReconcileError::control());
            };
            control
                .report(registration, &claimed, &result)
                .await
                .map_err(|_| TestRunReconcileError::control())?;
            control
                .complete(registration, &claimed, &result)
                .await
                .map_err(|_| TestRunReconcileError::control())?;
        }
        _ => {}
    }
    Ok(())
}

fn require_fresh(request: &RunRequest) -> Result<(), TestRunReconcileError> {
    let expiry = request
        .spec
        .not_after
        .parse::<Timestamp>()
        .map_err(|_| TestRunReconcileError::authority())?;
    if expiry <= Timestamp::now() {
        return Err(TestRunReconcileError::expired());
    }
    Ok(())
}

// The reasons a person sees when a test run ends before it runs. Never a provider's error text.
const AUTHORITY_MISMATCH: &str = "The test run's authority didn't match its request.";
const NO_ENTRY: &str = "The backend has no checked entry for this agent.";
const EXPIRED: &str = "The test run expired before it started.";
const INVOCATION_FAILED: &str = "The agent didn't start.";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TestRunReconcileError {
    message: &'static str,
    /// Set when the request itself can't run: it then ends Failed with this reason, and the pass goes on.
    person_reason: Option<&'static str>,
}

impl TestRunReconcileError {
    const fn authority() -> Self {
        Self {
            message: "The test run authority is invalid.",
            person_reason: Some(AUTHORITY_MISMATCH),
        }
    }
    const fn catalog() -> Self {
        Self {
            message: "The test run launcher is not available.",
            person_reason: Some(NO_ENTRY),
        }
    }
    const fn control() -> Self {
        Self {
            message: "The test run request could not be updated.",
            person_reason: None,
        }
    }
    const fn expired() -> Self {
        Self {
            message: "The test run request has expired.",
            person_reason: Some(EXPIRED),
        }
    }
    const fn identity() -> Self {
        Self {
            message: "The backend invoker is not available.",
            person_reason: None,
        }
    }
}

impl TestRunReconcileError {
    /// The plain reason a request that can't run ends Failed with; None when the pass itself must stop.
    #[must_use]
    pub const fn person_reason(&self) -> Option<&'static str> {
        self.person_reason
    }
}

impl fmt::Display for TestRunReconcileError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.message)
    }
}

impl Error for TestRunReconcileError {}

#[derive(Clone)]
pub struct HttpTestRunControl {
    base_url: String,
    client: HttpClient,
}

impl HttpTestRunControl {
    #[must_use]
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into().trim_end_matches('/').to_owned(),
            client: HttpClient::new(),
        }
    }

    fn resource_url(&self, request_id: &str) -> Result<Url, HttpTestRunError> {
        let mut url = Url::parse(&self.base_url).map_err(|_| HttpTestRunError)?;
        url.path_segments_mut()
            .map_err(|()| HttpTestRunError)?
            .extend([
                "api",
                "v1",
                "governor",
                "resources",
                "RunRequest",
                request_id,
                "status",
            ]);
        Ok(url)
    }

    fn run_url(&self, request_id: &str, events: bool) -> Result<Url, HttpTestRunError> {
        let mut url = Url::parse(&self.base_url).map_err(|_| HttpTestRunError)?;
        let mut path = vec!["api", "v1", "governor", "runs", request_id];
        if events {
            path.push("events");
        }
        url.path_segments_mut()
            .map_err(|()| HttpTestRunError)?
            .extend(path);
        Ok(url)
    }

    async fn update(
        &self,
        registration: &RegistrationSecret,
        request: &RunRequest,
        update_id: String,
        status: Value,
    ) -> Result<Option<RunRequest>, HttpTestRunError> {
        let response = self
            .client
            .put(self.resource_url(&request.metadata.id)?)
            .bearer_auth(&registration.backend_credential)
            .header("X-Request-Id", &update_id)
            .header("X-Governor-Session", &registration.session_id)
            .header(
                "X-Governor-Lease-Generation",
                &registration.lease_generation,
            )
            .json(&serde_json::json!({
                "updateId": update_id,
                "resourceVersion": request.metadata.resource_version,
                "status": status,
            }))
            .send()
            .await
            .map_err(|_| HttpTestRunError)?;
        if response.status() == StatusCode::CONFLICT {
            return Ok(None);
        }
        if !response.status().is_success() {
            return Err(HttpTestRunError);
        }
        response
            .json()
            .await
            .map(Some)
            .map_err(|_| HttpTestRunError)
    }
}

impl TestRunControl for HttpTestRunControl {
    type Error = HttpTestRunError;

    fn requests(
        &self,
        registration: &RegistrationSecret,
    ) -> impl Future<Output = Result<Vec<RunRequest>, Self::Error>> + Send {
        let base_url = self.base_url.clone();
        let client = self.client.clone();
        let registration = registration.clone();
        async move {
            let mut requests = Vec::new();
            let mut cursor: Option<String> = None;
            loop {
                let mut url = Url::parse(&base_url).map_err(|_| HttpTestRunError)?;
                url.path_segments_mut()
                    .map_err(|()| HttpTestRunError)?
                    .extend(["api", "v1", "governor", "resources"]);
                url.query_pairs_mut().append_pair("limit", "100");
                if let Some(cursor) = &cursor {
                    url.query_pairs_mut().append_pair("cursor", cursor);
                }
                let response = client
                    .get(url)
                    .bearer_auth(&registration.backend_credential)
                    .header(
                        "X-Request-Id",
                        format!("{}-test-runs", registration.backend_id),
                    )
                    .header("X-Governor-Session", &registration.session_id)
                    .header(
                        "X-Governor-Lease-Generation",
                        &registration.lease_generation,
                    )
                    .send()
                    .await
                    .map_err(|_| HttpTestRunError)?;
                if !response.status().is_success() {
                    return Err(HttpTestRunError);
                }
                let page: TestRunResourcePage =
                    response.json().await.map_err(|_| HttpTestRunError)?;
                for item in page.items {
                    if item.get("kind").and_then(Value::as_str) == Some("RunRequest") {
                        requests.push(serde_json::from_value(item).map_err(|_| HttpTestRunError)?);
                    }
                }
                let Some(next) = page.continue_ else {
                    break;
                };
                cursor = Some(next);
            }
            Ok(requests)
        }
    }

    fn prepare(
        &self,
        registration: &RegistrationSecret,
        request: &RunRequest,
        caller: &str,
        harness: Option<&str>,
    ) -> impl Future<Output = Result<RunRequest, Self::Error>> + Send {
        let status = without_absent_harness(serde_json::json!({
            "observedGeneration": request.metadata.generation.get(), "conditions": [], "phase": "Prepared",
            "callerPrincipal": caller, "harnessId": harness,
        }));
        let update_id = format!(
            "{}-{}-prepared",
            request.metadata.id, request.metadata.resource_version
        );
        async move {
            self.update(registration, request, update_id, status)
                .await?
                .ok_or(HttpTestRunError)
        }
    }

    fn claim(
        &self,
        registration: &RegistrationSecret,
        request: &RunRequest,
    ) -> impl Future<Output = Result<Option<RunRequest>, Self::Error>> + Send {
        let status = without_absent_harness(serde_json::json!({
            "observedGeneration": request.metadata.generation.get(), "conditions": [], "phase": "Running",
            "callerPrincipal": request.status.caller_principal, "harnessId": request.status.harness_id,
        }));
        async move {
            self.update(
                registration,
                request,
                random_update_id(&request.metadata.id)?,
                status,
            )
            .await
        }
    }

    fn complete(
        &self,
        registration: &RegistrationSecret,
        request: &RunRequest,
        _result: &EntryRunResult,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send {
        let status = without_absent_harness(serde_json::json!({
            "observedGeneration": request.metadata.generation.get(), "conditions": [], "phase": "Succeeded",
            "callerPrincipal": request.status.caller_principal, "harnessId": request.status.harness_id,
            "runRef": { "id": request.metadata.id },
        }));
        let update_id = format!(
            "{}-{}-succeeded",
            request.metadata.id, request.metadata.resource_version
        );
        async move {
            self.update(registration, request, update_id, status)
                .await?
                .map(|_| ())
                .ok_or(HttpTestRunError)
        }
    }

    fn fail(
        &self,
        registration: &RegistrationSecret,
        request: &RunRequest,
        reason: &str,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send {
        // A Failed update claims no authority: no caller and no harness. A request whose recorded caller is no longer the
        // backend's invoker must still end, and the control plane refuses any caller that isn't the current one.
        let status = serde_json::json!({
            "observedGeneration": request.metadata.generation.get(), "conditions": [], "phase": "Failed",
            "failureReason": reason,
        });
        let update_id = format!(
            "{}-{}-failed",
            request.metadata.id, request.metadata.resource_version
        );
        async move {
            self.update(registration, request, update_id, status)
                .await?
                .map(|_| ())
                .ok_or(HttpTestRunError)
        }
    }

    async fn report(
        &self,
        registration: &RegistrationSecret,
        request: &RunRequest,
        result: &EntryRunResult,
    ) -> Result<(), Self::Error> {
        let headers = |builder: reqwest::RequestBuilder, request_id: String| {
            builder
                .bearer_auth(&registration.backend_credential)
                .header("X-Request-Id", request_id)
                .header("X-Governor-Session", &registration.session_id)
                .header(
                    "X-Governor-Lease-Generation",
                    &registration.lease_generation,
                )
        };
        let response = headers(
            self.client.put(self.run_url(&request.metadata.id, false)?),
            format!("{}-run", request.metadata.id),
        )
        .json(&serde_json::json!({}))
        .send()
        .await
        .map_err(|_| HttpTestRunError)?;
        if !response.status().is_success() {
            return Err(HttpTestRunError);
        }
        let batch = normalized_event_batch(result, &request.metadata.id, &request.spec.prompt)?;
        let event_count = batch["events"].as_array().map_or(0, Vec::len);
        // The gateway's events first, then each answer part in its own batch, continuing the sequence.
        let mut batches = Vec::new();
        if event_count > 0 {
            batches.push((format!("{}-events", request.metadata.id), batch));
        }
        if let Some(answer) = &result.answer {
            let parts = answer_parts(answer);
            let count = parts.len();
            let occurred_at = jiff::Timestamp::now().to_string();
            for (index, text) in parts.into_iter().enumerate() {
                let run_id = &request.metadata.id;
                batches.push((
                    format!("{run_id}-answer-{}", index + 1),
                    serde_json::json!({
                        "attemptId": run_id,
                        "events": [{
                            "apiVersion": "v0",
                            "kind": "RunEvent",
                            "eventId": format!("{run_id}-answer-{}", index + 1),
                            "sequence": event_count + index + 1,
                            "eventType": "answer",
                            "runRef": { "id": run_id },
                            "attemptId": run_id,
                            "occurredAt": occurred_at,
                            "payload": { "text": text, "part": index + 1, "parts": count },
                        }],
                    }),
                ));
            }
        }
        if batches.is_empty() {
            return Err(HttpTestRunError);
        }
        for (request_id, batch) in batches {
            let response = headers(
                self.client.post(self.run_url(&request.metadata.id, true)?),
                request_id,
            )
            .json(&batch)
            .send()
            .await
            .map_err(|_| HttpTestRunError)?;
            if !response.status().is_success() {
                return Err(HttpTestRunError);
            }
        }
        Ok(())
    }
}

// A runtime run as itself has no harness, and the status leaves the field out rather than sending null.
fn without_absent_harness(mut status: Value) -> Value {
    if let Some(fields) = status.as_object_mut()
        && fields.get("harnessId").is_some_and(Value::is_null)
    {
        fields.remove("harnessId");
    }
    status
}

fn normalized_event_batch(
    result: &EntryRunResult,
    run_id: &str,
    prompt: &str,
) -> Result<Value, HttpTestRunError> {
    // An agent that reports no events, or an empty list of them, has only its answer to report. With no answer
    // either, the report refuses: a run must leave something to show.
    let events = match result.result.get("events") {
        None => return Ok(serde_json::json!({ "attemptId": run_id, "events": [] })),
        Some(Value::Array(events)) if events.is_empty() => {
            return Ok(serde_json::json!({ "attemptId": run_id, "events": [] }));
        }
        Some(events) => events,
    };
    // The events never repeat the prompt; the answer may, since it answers it.
    if contains_text(events, prompt) {
        return Err(HttpTestRunError);
    }
    let mut batch = result.result.clone();
    let batch = batch.as_object_mut().ok_or(HttpTestRunError)?;
    batch.remove("answer");
    batch.insert("attemptId".to_owned(), Value::String(run_id.to_owned()));
    let events = batch
        .get_mut("events")
        .and_then(Value::as_array_mut)
        .filter(|events| !events.is_empty())
        .ok_or(HttpTestRunError)?;
    for event in events {
        let event = event.as_object_mut().ok_or(HttpTestRunError)?;
        if event
            .get("runRef")
            .and_then(Value::as_object)
            .and_then(|reference| reference.get("id"))
            .and_then(Value::as_str)
            != Some(result.run_id.as_str())
        {
            return Err(HttpTestRunError);
        }
        event.insert("runRef".to_owned(), serde_json::json!({ "id": run_id }));
        event.insert("attemptId".to_owned(), Value::String(run_id.to_owned()));
    }
    Ok(Value::Object(batch.clone()))
}

fn contains_text(value: &Value, text: &str) -> bool {
    match value {
        Value::String(value) => value.contains(text),
        Value::Array(values) => values.iter().any(|value| contains_text(value, text)),
        Value::Object(values) => values.values().any(|value| contains_text(value, text)),
        _ => false,
    }
}

fn random_update_id(request_id: &str) -> Result<String, HttpTestRunError> {
    use aws_lc_rs::rand::{SecureRandom, SystemRandom};
    let mut bytes = [0_u8; 16];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| HttpTestRunError)?;
    let mut id = format!("{request_id}-running-");
    for byte in bytes {
        write!(id, "{byte:02x}").map_err(|_| HttpTestRunError)?;
    }
    Ok(id)
}

#[derive(Deserialize)]
struct TestRunResourcePage {
    items: Vec<Value>,
    #[serde(rename = "continue")]
    continue_: Option<String>,
}

#[derive(Clone, Copy, Debug)]
pub struct HttpTestRunError;

impl fmt::Display for HttpTestRunError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Test run coordination failed.")
    }
}

impl Error for HttpTestRunError {}

#[derive(Clone)]
pub struct AwsTestRunInvoker {
    control: aws_sdk_bedrockagentcorecontrol::Client,
    credentials: aws_credential_types::provider::SharedCredentialsProvider,
    region: String,
    dns_suffix: String,
    gateway_id: String,
    gateway_arn: String,
    gateway_url: String,
    client: HttpClient,
}

impl AwsTestRunInvoker {
    pub fn new(
        config: &aws_config::SdkConfig,
        gateway_id: impl Into<String>,
        gateway_arn: impl Into<String>,
        gateway_url: impl Into<String>,
        dns_suffix: impl Into<String>,
    ) -> Result<Self, AwsTestRunError> {
        Ok(Self {
            control: aws_sdk_bedrockagentcorecontrol::Client::new(config),
            credentials: config.credentials_provider().ok_or(AwsTestRunError)?,
            region: config
                .region()
                .map(ToString::to_string)
                .ok_or(AwsTestRunError)?,
            dns_suffix: dns_suffix.into(),
            gateway_id: gateway_id.into(),
            gateway_arn: gateway_arn.into(),
            gateway_url: gateway_url.into(),
            client: HttpClient::new(),
        })
    }

    async fn matching_target(&self, launcher_id: &str) -> Result<String, AwsTestRunError> {
        use aws_sdk_bedrockagentcorecontrol::types::{
            HttpTargetConfiguration, TargetConfiguration,
        };
        let mut names = Vec::new();
        let mut next_token = None;
        loop {
            let page = self
                .control
                .list_gateway_targets()
                .gateway_identifier(&self.gateway_id)
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| AwsTestRunError)?;
            for item in page.items() {
                let detail = self
                    .control
                    .get_gateway_target()
                    .gateway_identifier(&self.gateway_id)
                    .target_id(item.target_id())
                    .send()
                    .await
                    .map_err(|_| AwsTestRunError)?;
                if matches!(detail.target_configuration(), Some(TargetConfiguration::Http(
                    HttpTargetConfiguration::AgentcoreRuntime(runtime)
                )) if runtime.arn() == launcher_id)
                {
                    names.push(item.name().to_owned());
                }
            }
            next_token = page.next_token().map(str::to_owned);
            if next_token.is_none() {
                break;
            }
        }
        if names.len() != 1 {
            return Err(AwsTestRunError);
        }
        Ok(format!("/{}/invocations", names.remove(0)))
    }

    async fn matching_harness(&self, launcher_id: &str) -> Result<String, AwsTestRunError> {
        use aws_sdk_bedrockagentcorecontrol::types::HarnessEnvironmentProvider;
        let mut ids = Vec::new();
        let mut next_token = None;
        loop {
            let page = self
                .control
                .list_harnesses()
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| AwsTestRunError)?;
            for item in page.harnesses() {
                let detail = self
                    .control
                    .get_harness()
                    .harness_id(item.harness_id())
                    .send()
                    .await
                    .map_err(|_| AwsTestRunError)?;
                let harness = detail.harness().ok_or(AwsTestRunError)?;
                if matches!(harness.environment(), Some(HarnessEnvironmentProvider::AgentCoreRuntimeEnvironment(
                    runtime
                )) if runtime.agent_runtime_arn() == launcher_id)
                {
                    ids.push(harness.harness_id().to_owned());
                }
            }
            next_token = page.next_token().map(str::to_owned);
            if next_token.is_none() {
                break;
            }
        }
        if ids.len() != 1 {
            return Err(AwsTestRunError);
        }
        Ok(ids.remove(0))
    }
}

impl TestRunInvoker for AwsTestRunInvoker {
    type Error = AwsTestRunError;

    fn target(
        &self,
        launcher_id: &str,
        with_harness: bool,
    ) -> impl Future<Output = Result<RunTarget, Self::Error>> + Send {
        let launcher_id = launcher_id.to_owned();
        async move {
            if !with_harness {
                return Ok(RunTarget {
                    harness_id: String::new(),
                    invocation_path: self.matching_target(&launcher_id).await?,
                });
            }
            let (invocation_path, harness_id) = tokio::try_join!(
                self.matching_target(&launcher_id),
                self.matching_harness(&launcher_id)
            )?;
            Ok(RunTarget {
                harness_id,
                invocation_path,
            })
        }
    }

    fn invoke(
        &self,
        target: &RunTarget,
        agent_id: Option<&str>,
        prompt: &str,
    ) -> impl Future<Output = Result<EntryRunResult, Self::Error>> + Send {
        let target = target.clone();
        let agent_id = agent_id.map(str::to_owned);
        let prompt = prompt.to_owned();
        async move {
            use aws_credential_types::provider::ProvideCredentials;
            let credentials = self
                .credentials
                .provide_credentials()
                .await
                .map_err(|_| AwsTestRunError)?;
            let identity_url = presigned_identity_url(
                &credentials,
                &self.region,
                &self.dns_suffix,
                &self.gateway_arn,
            )?;
            let url = format!(
                "{}/{}",
                self.gateway_url.trim_end_matches('/'),
                target.invocation_path.trim_start_matches('/')
            );
            let body = serde_json::to_vec(&serde_json::json!({ "prompt": prompt }))
                .map_err(|_| AwsTestRunError)?;
            let mut builder = http::Request::builder()
                .method("POST")
                .uri(&url)
                .header("accept", "application/json")
                .header("content-type", "application/json")
                .header("x-hypershell-entry", &self.gateway_arn)
                .header("x-hypershell-aws-identity", identity_url);
            // A registered agent's run names its agent and harness; a runtime run as itself sends neither, so the
            // entry admits it against the direct-runtime grant. A half-named launcher subject is never sent.
            match agent_id {
                Some(agent_id) if !target.harness_id.is_empty() => {
                    builder = builder
                        .header("x-hypershell-agent-id", agent_id)
                        .header("x-hypershell-harness-id", &target.harness_id);
                }
                None if target.harness_id.is_empty() => {}
                _ => return Err(AwsTestRunError),
            }
            let mut request = builder.body(body).map_err(|_| AwsTestRunError)?;
            sign_request(
                &mut request,
                &credentials,
                &self.region,
                "bedrock-agentcore",
            )?;
            let (parts, body) = request.into_parts();
            let response = self
                .client
                .post(url)
                .headers(parts.headers)
                .body(body)
                .send()
                .await
                .map_err(|_| AwsTestRunError)?;
            if !response.status().is_success() {
                return Err(AwsTestRunError);
            }
            let run_id = response
                .headers()
                .get("x-amzn-bedrock-agentcore-runtime-session-id")
                .and_then(|value| value.to_str().ok())
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
                .ok_or(AwsTestRunError)?;
            let body = response.text().await.map_err(|_| AwsTestRunError)?;
            Ok(entry_result(run_id, &body))
        }
    }
}

fn signing_params<'a>(
    identity: &'a aws_smithy_runtime_api::client::identity::Identity,
    region: &'a str,
    service: &'a str,
    settings: aws_sigv4::http_request::SigningSettings,
) -> Result<aws_sigv4::http_request::SigningParams<'a>, AwsTestRunError> {
    aws_sigv4::sign::v4::SigningParams::builder()
        .identity(identity)
        .region(region)
        .name(service)
        .time(std::time::SystemTime::now())
        .settings(settings)
        .build()
        .map(Into::into)
        .map_err(|_| AwsTestRunError)
}

fn sign_request(
    request: &mut http::Request<Vec<u8>>,
    credentials: &aws_credential_types::Credentials,
    region: &str,
    service: &str,
) -> Result<(), AwsTestRunError> {
    use aws_sigv4::http_request::{SignableBody, SignableRequest, sign};
    let identity: aws_smithy_runtime_api::client::identity::Identity = credentials.clone().into();
    let params = signing_params(&identity, region, service, Default::default())?;
    let signable = SignableRequest::new(
        request.method().as_str(),
        request.uri().to_string(),
        request
            .headers()
            .iter()
            .filter_map(|(name, value)| value.to_str().ok().map(|value| (name.as_str(), value))),
        SignableBody::Bytes(request.body()),
    )
    .map_err(|_| AwsTestRunError)?;
    let (instructions, _) = sign(signable, &params)
        .map_err(|_| AwsTestRunError)?
        .into_parts();
    instructions.apply_to_request_http1x(request);
    Ok(())
}

fn presigned_identity_url(
    credentials: &aws_credential_types::Credentials,
    region: &str,
    dns_suffix: &str,
    gateway_arn: &str,
) -> Result<String, AwsTestRunError> {
    use aws_sigv4::http_request::{
        SignableBody, SignableRequest, SignatureLocation, SigningSettings, sign,
    };
    let url =
        format!("https://sts.{region}.{dns_suffix}/?Action=GetCallerIdentity&Version=2011-06-15");
    let mut settings = SigningSettings::default();
    settings.signature_location = SignatureLocation::QueryParams;
    settings.expires_in = Some(std::time::Duration::from_secs(60));
    let identity: aws_smithy_runtime_api::client::identity::Identity = credentials.clone().into();
    let params = signing_params(&identity, region, "sts", settings)?;
    let headers = [("x-hypershell-entry", gateway_arn)];
    let signable = SignableRequest::new("GET", &url, headers.into_iter(), SignableBody::Bytes(&[]))
        .map_err(|_| AwsTestRunError)?;
    let (instructions, _) = sign(signable, &params)
        .map_err(|_| AwsTestRunError)?
        .into_parts();
    let mut request = http::Request::builder()
        .method("GET")
        .uri(&url)
        .header("x-hypershell-entry", gateway_arn)
        .body(())
        .map_err(|_| AwsTestRunError)?;
    instructions.apply_to_request_http1x(&mut request);
    Ok(request.uri().to_string())
}

#[derive(Clone, Copy, Debug)]
pub struct AwsTestRunError;

impl fmt::Display for AwsTestRunError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("The test run entry gateway is not available.")
    }
}

impl Error for AwsTestRunError {}

#[cfg(test)]
mod tests {
    use super::{
        ANSWER_PART_CHARS, EntryRunResult, answer_parts, entry_result, normalized_event_batch,
    };
    use serde_json::json;

    #[test]
    fn gateway_events_are_bound_to_the_request_run_without_changing_verdicts() {
        let result = EntryRunResult {
            run_id: "provider-session".into(),
            answer: None,
            result: json!({
                "attemptId": "provider-attempt",
                "events": [{
                    "eventId": "event-one", "sequence": 1, "attemptId": "provider-attempt",
                    "runRef": { "id": "provider-session" },
                    "payload": { "decision": { "effect": "allow" } }
                }]
            }),
        };

        let batch = normalized_event_batch(&result, "request-one", "private prompt").unwrap();

        assert_eq!(batch["attemptId"], "request-one");
        assert_eq!(batch["events"][0]["runRef"]["id"], "request-one");
        assert_eq!(batch["events"][0]["attemptId"], "request-one");
        assert_eq!(batch["events"][0]["payload"]["decision"]["effect"], "allow");
    }

    #[test]
    fn an_event_from_another_provider_session_is_refused() {
        let result = EntryRunResult {
            run_id: "provider-session".into(),
            answer: None,
            result: json!({
                "attemptId": "provider-attempt",
                "events": [{ "runRef": { "id": "another-session" } }]
            }),
        };

        assert!(normalized_event_batch(&result, "request-one", "private prompt").is_err());
    }

    #[test]
    fn the_answer_is_kept_exactly_as_the_agent_returned_it() {
        // Its answer field, verbatim.
        let body = r#"{ "answer": "  Two items:\n• one\n• two  " }"#;
        assert_eq!(
            entry_result("run".into(), body).answer.as_deref(),
            Some("  Two items:\n• one\n• two  ")
        );
        // A response that is not an event batch: the whole body, byte for byte.
        for body in [r#"{"reply":  "Hello."}"#, "Plain text answer.\n"] {
            assert_eq!(
                entry_result("run".into(), body).answer.as_deref(),
                Some(body)
            );
        }
        // An event batch without an answer, or nothing at all: no answer.
        assert_eq!(entry_result("run".into(), r#"{"events": []}"#).answer, None);
        assert_eq!(entry_result("run".into(), "  ").answer, None);
    }

    #[test]
    fn a_long_answer_splits_into_parts_that_join_back_exactly() {
        let answer = format!("{}{}", "é".repeat(ANSWER_PART_CHARS), "x".repeat(3));
        let parts = answer_parts(&answer);
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0].chars().count(), ANSWER_PART_CHARS);
        assert_eq!(parts.concat(), answer);
        assert_eq!(answer_parts("short"), ["short"]);
    }

    #[test]
    fn an_answer_alone_needs_no_events() {
        let result = entry_result("provider-session".into(), "Hello, private prompt.");
        let batch = normalized_event_batch(&result, "request-one", "private prompt").unwrap();
        assert_eq!(batch["events"], json!([]));
        assert_eq!(batch["attemptId"], "request-one");
    }

    #[test]
    fn an_event_that_repeats_the_prompt_is_refused() {
        let result = EntryRunResult {
            run_id: "provider-session".into(),
            answer: None,
            result: json!({
                "attemptId": "provider-attempt",
                "events": [{
                    "runRef": { "id": "provider-session" },
                    "payload": { "reason": "The private prompt was repeated." }
                }]
            }),
        };

        assert!(normalized_event_batch(&result, "request-one", "private prompt").is_err());
    }
}
