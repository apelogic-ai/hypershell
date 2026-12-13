use crate::startup::RegistrationSecret;
use aws_credential_types::provider::{ProvideCredentials, SharedCredentialsProvider};
use reqwest::{Client as HttpClient, RequestBuilder, Url};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{error::Error, fmt, future::Future, time::SystemTime};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RunStop {
    pub run_id: String,
    pub generation: u64,
    pub resource_version: String,
}

pub trait RunStopControl: Clone + Send + Sync {
    fn pending_stops(
        &self,
        registration: &RegistrationSecret,
    ) -> impl Future<Output = Result<Vec<RunStop>, RunStopError>> + Send;

    fn report_revoked(
        &self,
        registration: &RegistrationSecret,
        stop: &RunStop,
        confirmed_at: &str,
    ) -> impl Future<Output = Result<(), RunStopError>> + Send;
}

pub trait RunCanceller: Clone + Send + Sync {
    fn cancel(&self, run_id: &str) -> impl Future<Output = Result<(), RunStopError>> + Send;
}

pub async fn reconcile_run_stops<C, R>(
    registration: &RegistrationSecret,
    confirmed_at: &str,
    control: &C,
    canceller: &R,
) -> Result<(), RunStopError>
where
    C: RunStopControl,
    R: RunCanceller,
{
    for stop in control.pending_stops(registration).await? {
        // A cancellation the backend does not confirm leaves the run Stopping and is tried again next time. It must
        // not end the renewal: every later step would stall behind one run the backend cannot cancel.
        if canceller.cancel(&stop.run_id).await.is_err() {
            eprintln!(
                "run stop not confirmed for run {}; it stays stopping",
                stop.run_id
            );
            continue;
        }
        control
            .report_revoked(registration, &stop, confirmed_at)
            .await?;
    }
    Ok(())
}

#[derive(Clone)]
pub struct HttpRunStopControl {
    base_url: String,
    client: HttpClient,
}

impl HttpRunStopControl {
    #[must_use]
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into().trim_end_matches('/').to_owned(),
            client: HttpClient::new(),
        }
    }

    fn authenticated(
        &self,
        request: RequestBuilder,
        registration: &RegistrationSecret,
        request_id: impl fmt::Display,
    ) -> RequestBuilder {
        request
            .bearer_auth(&registration.backend_credential)
            .header("X-Request-Id", request_id.to_string())
            .header("X-Governor-Session", &registration.session_id)
            .header(
                "X-Governor-Lease-Generation",
                &registration.lease_generation,
            )
    }

    fn url(&self, segments: &[&str]) -> Result<Url, RunStopError> {
        let mut url = Url::parse(&self.base_url).map_err(|_| RunStopError)?;
        url.path_segments_mut()
            .map_err(|()| RunStopError)?
            .extend(segments);
        Ok(url)
    }

    async fn fetch_pending(
        &self,
        registration: &RegistrationSecret,
    ) -> Result<Vec<RunStop>, RunStopError> {
        let mut pending = Vec::new();
        let mut continue_token: Option<String> = None;
        loop {
            let mut url = self.url(&["api", "v1", "governor", "resources"])?;
            {
                let mut query = url.query_pairs_mut();
                query.append_pair("limit", "100");
                if let Some(token) = &continue_token {
                    query.append_pair("continue", token);
                }
            }
            let response = self
                .authenticated(
                    self.client.get(url),
                    registration,
                    format!("{}-run-stops", registration.backend_id),
                )
                .send()
                .await
                .map_err(|_| RunStopError)?;
            if !response.status().is_success() {
                return Err(RunStopError);
            }
            let page = response
                .json::<ResourceList>()
                .await
                .map_err(|_| RunStopError)?;
            pending.extend(page.items.iter().filter_map(pending_run_stop));
            continue_token = page.continue_;
            if continue_token.is_none() {
                return Ok(pending);
            }
        }
    }
}

impl RunStopControl for HttpRunStopControl {
    fn pending_stops(
        &self,
        registration: &RegistrationSecret,
    ) -> impl Future<Output = Result<Vec<RunStop>, RunStopError>> + Send {
        self.fetch_pending(registration)
    }

    async fn report_revoked(
        &self,
        registration: &RegistrationSecret,
        stop: &RunStop,
        confirmed_at: &str,
    ) -> Result<(), RunStopError> {
        let url = self.url(&[
            "api",
            "v1",
            "governor",
            "resources",
            "Run",
            &stop.run_id,
            "status",
        ])?;
        let update_id = format!("{}-generation-{}-revoked", stop.run_id, stop.generation);
        let response = self
            .authenticated(self.client.put(url), registration, &update_id)
            .json(&json!({
                "updateId": update_id,
                "resourceVersion": stop.resource_version,
                "status": {
                    "observedGeneration": stop.generation,
                    "conditions": [{
                        "type": "Revoked",
                        "status": "True",
                        "reason": "BackendConfirmed",
                        "lastTransitionTime": confirmed_at,
                    }],
                    "phase": "Cancelled",
                    "finishedAt": confirmed_at,
                },
            }))
            .send()
            .await
            .map_err(|_| RunStopError)?;
        if response.status().is_success() {
            Ok(())
        } else {
            Err(RunStopError)
        }
    }
}

fn pending_run_stop(value: &Value) -> Option<RunStop> {
    if value.get("kind")?.as_str()? != "Run"
        || value.pointer("/spec/desiredState")?.as_str()? != "Cancelled"
    {
        return None;
    }
    if value
        .pointer("/status/conditions")
        .and_then(Value::as_array)
        .is_some_and(|conditions| {
            conditions.iter().any(|condition| {
                condition.get("type").and_then(Value::as_str) == Some("Revoked")
                    && condition.get("status").and_then(Value::as_str) == Some("True")
            })
        })
    {
        return None;
    }
    Some(RunStop {
        run_id: value.pointer("/metadata/id")?.as_str()?.to_owned(),
        generation: value.pointer("/metadata/generation")?.as_u64()?,
        resource_version: value
            .pointer("/metadata/resourceVersion")?
            .as_str()?
            .to_owned(),
    })
}

#[derive(Deserialize)]
struct ResourceList {
    items: Vec<Value>,
    #[serde(rename = "continue")]
    continue_: Option<String>,
}

#[derive(Clone)]
pub struct AwsRunCanceller {
    credentials: SharedCredentialsProvider,
    region: String,
    function_url: String,
    client: HttpClient,
}

impl AwsRunCanceller {
    pub fn new(
        config: &aws_config::SdkConfig,
        function_url: impl Into<String>,
    ) -> Result<Self, RunStopError> {
        Ok(Self {
            credentials: config.credentials_provider().ok_or(RunStopError)?,
            region: config
                .region()
                .map(ToString::to_string)
                .ok_or(RunStopError)?,
            function_url: function_url.into(),
            client: HttpClient::new(),
        })
    }
}

impl RunCanceller for AwsRunCanceller {
    async fn cancel(&self, run_id: &str) -> Result<(), RunStopError> {
        let credentials = self
            .credentials
            .provide_credentials()
            .await
            .map_err(|_| RunStopError)?;
        let mut url = Url::parse(&self.function_url).map_err(|_| RunStopError)?;
        url.path_segments_mut()
            .map_err(|()| RunStopError)?
            .extend(["api", "v1", "runs", run_id, "cancel"]);
        let mut request = http::Request::builder()
            .method("POST")
            .uri(url.as_str())
            .header("accept", "application/json")
            .body(Vec::new())
            .map_err(|_| RunStopError)?;
        sign_request(&mut request, &credentials, &self.region)?;
        let (parts, body) = request.into_parts();
        let response = self
            .client
            .post(url)
            .headers(parts.headers)
            .body(body)
            .send()
            .await
            .map_err(|_| RunStopError)?;
        if !response.status().is_success() {
            return Err(RunStopError);
        }
        let status = response
            .json::<CancelledRun>()
            .await
            .map_err(|_| RunStopError)?;
        if status.run_id == run_id && status.state == "cancelled" {
            Ok(())
        } else {
            Err(RunStopError)
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CancelledRun {
    run_id: String,
    state: String,
}

fn sign_request(
    request: &mut http::Request<Vec<u8>>,
    credentials: &aws_credential_types::Credentials,
    region: &str,
) -> Result<(), RunStopError> {
    use aws_sigv4::http_request::{SignableBody, SignableRequest, sign};
    let identity: aws_smithy_runtime_api::client::identity::Identity = credentials.clone().into();
    let params: aws_sigv4::http_request::SigningParams<'_> =
        aws_sigv4::sign::v4::SigningParams::builder()
            .identity(&identity)
            .region(region)
            .name("lambda")
            .time(SystemTime::now())
            .settings(Default::default())
            .build()
            .map(Into::into)
            .map_err(|_| RunStopError)?;
    let signable = SignableRequest::new(
        request.method().as_str(),
        request.uri().to_string(),
        request
            .headers()
            .iter()
            .filter_map(|(name, value)| value.to_str().ok().map(|value| (name.as_str(), value))),
        SignableBody::Bytes(request.body()),
    )
    .map_err(|_| RunStopError)?;
    let (instructions, _) = sign(signable, &params)
        .map_err(|_| RunStopError)?
        .into_parts();
    instructions.apply_to_request_http1x(request);
    Ok(())
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RunStopError;

impl fmt::Display for RunStopError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("The run stop could not be confirmed.")
    }
}

impl Error for RunStopError {}

#[cfg(test)]
mod tests {
    use super::pending_run_stop;
    use serde_json::json;

    #[test]
    fn selects_only_unconfirmed_cancelled_runs() {
        let pending = json!({
            "kind": "Run",
            "metadata": { "id": "run-one", "generation": 2, "resourceVersion": "version-two" },
            "spec": { "desiredState": "Cancelled" },
            "status": { "conditions": [] }
        });
        assert_eq!(
            pending_run_stop(&pending).expect("pending").run_id,
            "run-one"
        );

        let mut active = pending.clone();
        *active
            .pointer_mut("/spec/desiredState")
            .expect("desired state") = json!("Active");
        assert!(pending_run_stop(&active).is_none());
        let mut confirmed = pending;
        *confirmed
            .pointer_mut("/status/conditions")
            .expect("conditions") = json!([{ "type": "Revoked", "status": "True" }]);
        assert!(pending_run_stop(&confirmed).is_none());
    }
}
