use crate::startup::RegistrationSecret;
use aws_sdk_bedrockagentcorecontrol::{Client as ControlClient, types::InterceptorConfiguration};
use hypershell_governor_core::generated::{
    AgentInventory, AgentInventoryFinding, AgentInventoryFindingCode, AgentInventoryGateway,
    AgentInventoryGatewayInterceptor, AgentInventoryGatewayPolicyEngine,
    AgentInventoryGatewayTarget, AgentInventoryPolicyEngine, AgentInventoryResourcePolicySummary,
    AgentInventoryRuntime, AgentInventoryRuntimeEndpoint, AgentInventoryWorkloadIdentity,
    DiscoveryRequest, DiscoveryRequestPhase, InventoryReport, ResourceList, StatusUpdate,
    StatusUpdateStatus,
};
use reqwest::{Client as HttpClient, RequestBuilder, Url};
use serde_json::{Map, Value, json};
use std::{error::Error, fmt, future::Future, time::Duration};

pub const GATEWAY_INTERCEPTOR_MISSING: &str = "gateway.interceptor.missing";
pub const GATEWAY_AUTHORIZER_NONE: &str = "gateway.authorizer.none";
pub const RUNTIME_RESOURCE_POLICY_UNRESTRICTED: &str = "runtime.resource-policy.unrestricted";
pub const GATEWAY_POLICY_ENGINE_MISSING: &str = "gateway.policy-engine.missing";

pub trait DiscoveryScanner: Send + Sync {
    type Error: Error + Send + Sync + 'static;

    fn scan(
        &self,
        expected_interceptor_arn: &str,
    ) -> impl Future<Output = Result<AgentInventory, Self::Error>> + Send;
}

pub trait DiscoveryControl: Send + Sync {
    type Error: Error + Send + Sync + 'static;

    fn pending_requests(
        &self,
        registration: &RegistrationSecret,
    ) -> impl Future<Output = Result<Vec<DiscoveryRequest>, Self::Error>> + Send;

    fn report_inventory(
        &self,
        registration: &RegistrationSecret,
        request_id: Option<&str>,
        inventory: AgentInventory,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;

    fn complete_request(
        &self,
        registration: &RegistrationSecret,
        request: &DiscoveryRequest,
        reported_at: &str,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;

    fn fail_request(
        &self,
        registration: &RegistrationSecret,
        request: &DiscoveryRequest,
        failure: DiscoveryFailure,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
}

#[derive(Clone)]
pub struct AwsDiscoveryScanner {
    client: ControlClient,
}

#[derive(Clone)]
pub struct HttpDiscoveryControl {
    base_url: String,
    client: HttpClient,
}

impl HttpDiscoveryControl {
    #[must_use]
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into().trim_end_matches('/').to_owned(),
            client: HttpClient::new(),
        }
    }

    pub async fn pending_requests(
        &self,
        registration: &RegistrationSecret,
    ) -> Result<Vec<DiscoveryRequest>, DiscoveryControlError> {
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
                    format!("{}-discovery-resources", registration.backend_id),
                )
                .send()
                .await
                .map_err(|_| DiscoveryControlError)?;
            if !response.status().is_success() {
                return Err(DiscoveryControlError);
            }
            let page = response
                .json::<ResourceList>()
                .await
                .map_err(|_| DiscoveryControlError)?;
            for item in page.items {
                if item.get("kind").and_then(Value::as_str) != Some("DiscoveryRequest") {
                    continue;
                }
                let request = serde_json::from_value::<DiscoveryRequest>(Value::Object(item))
                    .map_err(|_| DiscoveryControlError)?;
                if request.status.phase.0 == "pending" {
                    pending.push(request);
                }
            }
            continue_token = page.continue_;
            if continue_token.is_none() {
                return Ok(pending);
            }
        }
    }

    pub async fn report_inventory(
        &self,
        registration: &RegistrationSecret,
        request_id: Option<&str>,
        inventory: AgentInventory,
    ) -> Result<(), DiscoveryControlError> {
        let url = self.url(&["api", "v1", "governor", "inventory"])?;
        let request_id_header = request_id.map_or_else(
            || format!("{}-scheduled-inventory", registration.backend_id),
            |request_id| format!("{request_id}-inventory"),
        );
        let response = self
            .authenticated(self.client.put(url), registration, request_id_header)
            .json(&InventoryReport {
                request_id: request_id.map(str::to_owned),
                inventory,
            })
            .send()
            .await
            .map_err(|_| DiscoveryControlError)?;
        if response.status().is_success() {
            Ok(())
        } else {
            Err(DiscoveryControlError)
        }
    }

    pub async fn complete_request(
        &self,
        registration: &RegistrationSecret,
        request: &DiscoveryRequest,
        reported_at: &str,
    ) -> Result<(), DiscoveryControlError> {
        self.update_request(
            registration,
            request,
            "done",
            None,
            Some(reported_at.to_owned()),
        )
        .await
    }

    pub async fn fail_request(
        &self,
        registration: &RegistrationSecret,
        request: &DiscoveryRequest,
        failure: DiscoveryFailure,
    ) -> Result<(), DiscoveryControlError> {
        self.update_request(
            registration,
            request,
            "failed",
            Some(failure.reason().to_owned()),
            None,
        )
        .await
    }

    async fn update_request(
        &self,
        registration: &RegistrationSecret,
        request: &DiscoveryRequest,
        phase: &str,
        failure_reason: Option<String>,
        inventory_reported_at: Option<String>,
    ) -> Result<(), DiscoveryControlError> {
        let url = self.url(&[
            "api",
            "v1",
            "governor",
            "resources",
            "DiscoveryRequest",
            &request.metadata.id,
            "status",
        ])?;
        let update_id = format!("{}-{phase}", request.metadata.id);
        let response = self
            .authenticated(self.client.put(url), registration, update_id.clone())
            .json(&StatusUpdate {
                update_id: Some(update_id),
                resource_version: Some(request.metadata.resource_version.clone()),
                status: Some(StatusUpdateStatus {
                    observed_generation: Some(request.metadata.generation.get()),
                    conditions: Vec::new(),
                    phase: Some(DiscoveryRequestPhase(phase.to_owned())),
                    failure_reason,
                    inventory_reported_at,
                }),
            })
            .send()
            .await
            .map_err(|_| DiscoveryControlError)?;
        if response.status().is_success() {
            Ok(())
        } else {
            Err(DiscoveryControlError)
        }
    }

    fn authenticated(
        &self,
        request: RequestBuilder,
        registration: &RegistrationSecret,
        request_id: String,
    ) -> RequestBuilder {
        request
            .bearer_auth(&registration.backend_credential)
            .header("X-Request-Id", request_id)
            .header("X-Governor-Session", &registration.session_id)
            .header(
                "X-Governor-Lease-Generation",
                &registration.lease_generation,
            )
    }

    fn url(&self, segments: &[&str]) -> Result<Url, DiscoveryControlError> {
        let mut url = Url::parse(&self.base_url).map_err(|_| DiscoveryControlError)?;
        url.path_segments_mut()
            .map_err(|()| DiscoveryControlError)?
            .extend(segments);
        Ok(url)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DiscoveryFailure {
    Report,
    Scan,
}

impl DiscoveryFailure {
    const fn reason(self) -> &'static str {
        match self {
            Self::Report => "The inventory report could not be accepted.",
            Self::Scan => "The inventory scan could not be completed.",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct DiscoveryControlError;

impl fmt::Display for DiscoveryControlError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Inventory coordination failed.")
    }
}

impl Error for DiscoveryControlError {}

impl DiscoveryControl for HttpDiscoveryControl {
    type Error = DiscoveryControlError;

    fn pending_requests(
        &self,
        registration: &RegistrationSecret,
    ) -> impl Future<Output = Result<Vec<DiscoveryRequest>, Self::Error>> + Send {
        HttpDiscoveryControl::pending_requests(self, registration)
    }

    fn report_inventory(
        &self,
        registration: &RegistrationSecret,
        request_id: Option<&str>,
        inventory: AgentInventory,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send {
        HttpDiscoveryControl::report_inventory(self, registration, request_id, inventory)
    }

    fn complete_request(
        &self,
        registration: &RegistrationSecret,
        request: &DiscoveryRequest,
        reported_at: &str,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send {
        HttpDiscoveryControl::complete_request(self, registration, request, reported_at)
    }

    fn fail_request(
        &self,
        registration: &RegistrationSecret,
        request: &DiscoveryRequest,
        failure: DiscoveryFailure,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send {
        HttpDiscoveryControl::fail_request(self, registration, request, failure)
    }
}

impl AwsDiscoveryScanner {
    #[must_use]
    pub fn new(client: ControlClient) -> Self {
        Self { client }
    }

    #[must_use]
    pub const fn required_iam_actions() -> &'static [&'static str] {
        &[
            "bedrock-agentcore:GetAgentRuntime",
            "bedrock-agentcore:GetGateway",
            "bedrock-agentcore:GetResourcePolicy",
            "bedrock-agentcore:ListAgentRuntimeEndpoints",
            "bedrock-agentcore:ListAgentRuntimes",
            "bedrock-agentcore:ListGatewayTargets",
            "bedrock-agentcore:ListGateways",
            "bedrock-agentcore:ListPolicyEngines",
            "bedrock-agentcore:ListWorkloadIdentities",
        ]
    }

    pub async fn scan(
        &self,
        expected_interceptor_arn: &str,
    ) -> Result<AgentInventory, DiscoveryError> {
        let mut runtimes = Vec::new();
        for runtime in self.list_runtimes().await? {
            let details = self
                .client
                .get_agent_runtime()
                .agent_runtime_id(runtime.agent_runtime_id())
                .agent_runtime_version(runtime.agent_runtime_version())
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            let endpoints = self
                .list_runtime_endpoints(runtime.agent_runtime_id())
                .await?;
            let resource_policy = self.resource_policy(runtime.agent_runtime_arn()).await?;
            runtimes.push(AgentInventoryRuntime {
                agent_runtime_arn: runtime.agent_runtime_arn().to_owned(),
                agent_runtime_id: runtime.agent_runtime_id().to_owned(),
                agent_runtime_name: runtime.agent_runtime_name().to_owned(),
                agent_runtime_version: runtime.agent_runtime_version().to_owned(),
                status: runtime.status().as_str().to_owned(),
                endpoints,
                resource_policy,
                workload_identity_arn: details
                    .workload_identity_details()
                    .map(|identity| identity.workload_identity_arn().to_owned()),
            });
        }

        let mut gateways = Vec::new();
        for gateway in self.list_gateways().await? {
            let details = self
                .client
                .get_gateway()
                .gateway_identifier(gateway.gateway_id())
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            let targets = self.list_gateway_targets(gateway.gateway_id()).await?;
            let interceptors = details
                .interceptor_configurations()
                .iter()
                .filter_map(|configuration| {
                    let InterceptorConfiguration::Lambda(lambda) = configuration.interceptor()?
                    else {
                        return None;
                    };
                    Some(AgentInventoryGatewayInterceptor {
                        interception_points: configuration
                            .interception_points()
                            .iter()
                            .map(|point| point.as_str().to_owned())
                            .collect(),
                        lambda_arn: lambda.arn().to_owned(),
                    })
                })
                .collect();
            gateways.push(AgentInventoryGateway {
                gateway_arn: details.gateway_arn().to_owned(),
                gateway_id: details.gateway_id().to_owned(),
                name: details.name().to_owned(),
                status: details.status().as_str().to_owned(),
                authorizer_type: details.authorizer_type().as_str().to_owned(),
                targets,
                interceptors,
                policy_engine: details.policy_engine_configuration().map(|policy| {
                    AgentInventoryGatewayPolicyEngine {
                        arn: policy.arn().to_owned(),
                        mode: policy.mode().as_str().to_owned(),
                    }
                }),
                workload_identity_arn: details
                    .workload_identity_details()
                    .map(|identity| identity.workload_identity_arn().to_owned()),
            });
        }

        let mut inventory = AgentInventory {
            runtimes,
            gateways,
            policy_engines: self.list_policy_engines().await?,
            workload_identities: self.list_workload_identities().await?,
            findings: Vec::new(),
        };
        evaluate_findings(&mut inventory, expected_interceptor_arn);
        Ok(inventory)
    }

    async fn list_runtimes(
        &self,
    ) -> Result<Vec<aws_sdk_bedrockagentcorecontrol::types::AgentRuntime>, DiscoveryError> {
        let mut items = Vec::new();
        let mut next_token = None;
        loop {
            let output = self
                .client
                .list_agent_runtimes()
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            items.extend_from_slice(output.agent_runtimes());
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                return Ok(items);
            }
        }
    }

    async fn list_runtime_endpoints(
        &self,
        runtime_id: &str,
    ) -> Result<Vec<AgentInventoryRuntimeEndpoint>, DiscoveryError> {
        let mut items = Vec::new();
        let mut next_token = None;
        loop {
            let output = self
                .client
                .list_agent_runtime_endpoints()
                .agent_runtime_id(runtime_id)
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            items.extend(output.runtime_endpoints().iter().map(|endpoint| {
                AgentInventoryRuntimeEndpoint {
                    agent_runtime_endpoint_arn: endpoint.agent_runtime_endpoint_arn().to_owned(),
                    id: endpoint.id().to_owned(),
                    name: endpoint.name().to_owned(),
                    status: endpoint.status().as_str().to_owned(),
                    live_version: endpoint.live_version().map(str::to_owned),
                    target_version: endpoint.target_version().map(str::to_owned),
                }
            }));
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                return Ok(items);
            }
        }
    }

    async fn resource_policy(
        &self,
        runtime_arn: &str,
    ) -> Result<AgentInventoryResourcePolicySummary, DiscoveryError> {
        match self
            .client
            .get_resource_policy()
            .resource_arn(runtime_arn)
            .send()
            .await
        {
            Ok(output) => Ok(summarize_resource_policy(output.policy())),
            Err(error)
                if error
                    .as_service_error()
                    .is_some_and(|error| error.is_resource_not_found_exception()) =>
            {
                Ok(AgentInventoryResourcePolicySummary {
                    present: false,
                    caller_restricted: false,
                })
            }
            Err(_) => Err(DiscoveryError),
        }
    }

    async fn list_gateways(
        &self,
    ) -> Result<Vec<aws_sdk_bedrockagentcorecontrol::types::GatewaySummary>, DiscoveryError> {
        let mut items = Vec::new();
        let mut next_token = None;
        loop {
            let output = self
                .client
                .list_gateways()
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            items.extend_from_slice(output.items());
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                return Ok(items);
            }
        }
    }

    async fn list_gateway_targets(
        &self,
        gateway_id: &str,
    ) -> Result<Vec<AgentInventoryGatewayTarget>, DiscoveryError> {
        let mut items = Vec::new();
        let mut next_token = None;
        loop {
            let output = self
                .client
                .list_gateway_targets()
                .gateway_identifier(gateway_id)
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            items.extend(output.items().iter().map(|target| {
                AgentInventoryGatewayTarget {
                    target_id: target.target_id().to_owned(),
                    name: target.name().to_owned(),
                    status: target.status().as_str().to_owned(),
                    target_type: target
                        .target_type()
                        .map_or("UNSPECIFIED", |kind| kind.as_str())
                        .to_owned(),
                }
            }));
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                return Ok(items);
            }
        }
    }

    async fn list_policy_engines(&self) -> Result<Vec<AgentInventoryPolicyEngine>, DiscoveryError> {
        let mut items = Vec::new();
        let mut next_token = None;
        loop {
            let output = self
                .client
                .list_policy_engines()
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            items.extend(
                output
                    .policy_engines()
                    .iter()
                    .map(|policy| AgentInventoryPolicyEngine {
                        policy_engine_arn: policy.policy_engine_arn().to_owned(),
                        policy_engine_id: policy.policy_engine_id().to_owned(),
                        name: policy.name().to_owned(),
                        status: policy.status().as_str().to_owned(),
                    }),
            );
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                return Ok(items);
            }
        }
    }

    async fn list_workload_identities(
        &self,
    ) -> Result<Vec<AgentInventoryWorkloadIdentity>, DiscoveryError> {
        let mut items = Vec::new();
        let mut next_token = None;
        loop {
            let output = self
                .client
                .list_workload_identities()
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            items.extend(output.workload_identities().iter().map(|identity| {
                AgentInventoryWorkloadIdentity {
                    workload_identity_arn: identity.workload_identity_arn().to_owned(),
                    name: identity.name().to_owned(),
                }
            }));
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                return Ok(items);
            }
        }
    }
}

impl DiscoveryScanner for AwsDiscoveryScanner {
    type Error = DiscoveryError;

    fn scan(
        &self,
        expected_interceptor_arn: &str,
    ) -> impl Future<Output = Result<AgentInventory, Self::Error>> + Send {
        AwsDiscoveryScanner::scan(self, expected_interceptor_arn)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct DiscoveryError;

impl fmt::Display for DiscoveryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Agent inventory discovery failed.")
    }
}

impl Error for DiscoveryError {}

#[derive(Clone, Debug)]
pub struct DiscoverySchedule {
    interval: Duration,
    last_success: Option<Duration>,
}

impl DiscoverySchedule {
    #[must_use]
    pub fn new(interval_minutes: u64) -> Self {
        Self {
            interval: Duration::from_secs(interval_minutes.saturating_mul(60)),
            last_success: None,
        }
    }

    #[must_use]
    pub fn should_scan(&self, now: Duration, request_pending: bool) -> bool {
        request_pending
            || (!self.interval.is_zero()
                && self
                    .last_success
                    .is_none_or(|last| now.saturating_sub(last) >= self.interval))
    }

    pub fn record_success(&mut self, now: Duration) {
        self.last_success = Some(now);
    }
}

pub async fn run_discovery<S, C>(
    schedule: &mut DiscoverySchedule,
    now: Duration,
    reported_at: &str,
    registration: &RegistrationSecret,
    expected_interceptor_arn: &str,
    scanner: &S,
    control: &C,
) -> Result<(), DiscoveryRunError>
where
    S: DiscoveryScanner,
    C: DiscoveryControl,
{
    let pending = control
        .pending_requests(registration)
        .await
        .map_err(|_| DiscoveryRunError)?;
    if !schedule.should_scan(now, !pending.is_empty()) {
        return Ok(());
    }
    let inventory = match scanner.scan(expected_interceptor_arn).await {
        Ok(inventory) => inventory,
        Err(_) => {
            for request in &pending {
                control
                    .fail_request(registration, request, DiscoveryFailure::Scan)
                    .await
                    .map_err(|_| DiscoveryRunError)?;
            }
            return Err(DiscoveryRunError);
        }
    };
    if pending.is_empty() {
        control
            .report_inventory(registration, None, inventory)
            .await
            .map_err(|_| DiscoveryRunError)?;
        schedule.record_success(now);
        return Ok(());
    }

    let mut failed = false;
    for request in &pending {
        if control
            .report_inventory(registration, Some(&request.metadata.id), inventory.clone())
            .await
            .is_err()
        {
            control
                .fail_request(registration, request, DiscoveryFailure::Report)
                .await
                .map_err(|_| DiscoveryRunError)?;
            failed = true;
            continue;
        }
        if control
            .complete_request(registration, request, reported_at)
            .await
            .is_err()
        {
            failed = true;
        }
    }
    if failed {
        Err(DiscoveryRunError)
    } else {
        schedule.record_success(now);
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct DiscoveryRunError;

impl fmt::Display for DiscoveryRunError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Inventory discovery did not complete.")
    }
}

impl Error for DiscoveryRunError {}

pub fn evaluate_findings(inventory: &mut AgentInventory, expected_interceptor_arn: &str) {
    let mut findings = Vec::new();
    for runtime in &inventory.runtimes {
        if !runtime.resource_policy.caller_restricted {
            findings.push(finding(
                RUNTIME_RESOURCE_POLICY_UNRESTRICTED,
                runtime.agent_runtime_arn.clone(),
                json!({
                    "present": runtime.resource_policy.present,
                    "callerRestricted": runtime.resource_policy.caller_restricted,
                    "reason": if runtime.resource_policy.present {
                        "The resource policy does not establish an explicit deny for every unlisted caller."
                    } else {
                        "The resource policy is missing."
                    },
                }),
            ));
        }
    }
    for gateway in &inventory.gateways {
        let configured_interceptors = gateway
            .interceptors
            .iter()
            .map(|interceptor| {
                json!({
                    "lambdaArn": interceptor.lambda_arn,
                    "interceptionPoints": interceptor.interception_points,
                })
            })
            .collect::<Vec<_>>();
        if !gateway.interceptors.iter().any(|interceptor| {
            interceptor.lambda_arn == expected_interceptor_arn
                && interceptor
                    .interception_points
                    .iter()
                    .any(|point| point == "REQUEST")
        }) {
            findings.push(finding(
                GATEWAY_INTERCEPTOR_MISSING,
                gateway.gateway_arn.clone(),
                json!({
                    "expectedInterceptorArn": expected_interceptor_arn,
                    "configuredInterceptors": configured_interceptors,
                }),
            ));
        }
        if gateway.authorizer_type == "NONE" {
            findings.push(finding(
                GATEWAY_AUTHORIZER_NONE,
                gateway.gateway_arn.clone(),
                json!({ "authorizerType": gateway.authorizer_type }),
            ));
        }
        if gateway.policy_engine.is_none() {
            findings.push(finding(
                GATEWAY_POLICY_ENGINE_MISSING,
                gateway.gateway_arn.clone(),
                json!({ "policyEnginePresent": false }),
            ));
        }
    }
    inventory.findings = findings;
}

fn summarize_resource_policy(policy: Option<&str>) -> AgentInventoryResourcePolicySummary {
    let Some(policy) = policy.filter(|policy| !policy.is_empty()) else {
        return AgentInventoryResourcePolicySummary {
            present: false,
            caller_restricted: false,
        };
    };
    let caller_restricted = serde_json::from_str::<Value>(policy)
        .ok()
        .and_then(|policy| policy.get("Statement").cloned())
        .is_some_and(|statements| {
            let statements = statements
                .as_array()
                .cloned()
                .unwrap_or_else(|| vec![statements]);
            statements.iter().all(statement_is_unambiguous)
                && statements
                    .iter()
                    .any(statement_denies_unlisted_runtime_invocation)
                && !statements
                    .iter()
                    .any(statement_allows_unrestricted_runtime_invocation)
        });
    AgentInventoryResourcePolicySummary {
        present: true,
        caller_restricted,
    }
}

fn statement_allows_unrestricted_runtime_invocation(statement: &Value) -> bool {
    statement
        .get("Effect")
        .and_then(Value::as_str)
        .is_some_and(|effect| effect.eq_ignore_ascii_case("Allow"))
        && statement_action_allows_runtime_invocation(statement)
        && statement.get("Principal").is_none_or(principal_allows_all)
        && !statement
            .get("Condition")
            .is_some_and(condition_restricts_caller)
}

fn statement_denies_unlisted_runtime_invocation(statement: &Value) -> bool {
    statement
        .get("Effect")
        .and_then(Value::as_str)
        .is_some_and(|effect| effect.eq_ignore_ascii_case("Deny"))
        && statement_action_allows_runtime_invocation(statement)
        && statement.get("Principal").is_some_and(principal_allows_all)
        && statement
            .get("Condition")
            .is_none_or(condition_is_principal_exception_list)
}

fn statement_action_allows_runtime_invocation(statement: &Value) -> bool {
    if let Some(action) = statement.get("Action") {
        return value_allows_runtime_invocation(action);
    }
    statement
        .get("NotAction")
        .is_some_and(|action| !value_allows_runtime_invocation(action))
}

fn statement_is_unambiguous(statement: &Value) -> bool {
    let Some(statement) = statement.as_object() else {
        return false;
    };
    let effect_is_known = statement
        .get("Effect")
        .and_then(Value::as_str)
        .is_some_and(|effect| {
            effect.eq_ignore_ascii_case("Allow") || effect.eq_ignore_ascii_case("Deny")
        });
    let action_is_explicit = match (statement.get("Action"), statement.get("NotAction")) {
        (Some(action), None) | (None, Some(action)) => action_values_are_explicit(action),
        _ => false,
    };
    let principal_is_explicit = match (statement.get("Principal"), statement.get("NotPrincipal")) {
        (Some(principal), None) | (None, Some(principal)) => {
            principal_values_are_explicit(principal)
        }
        _ => false,
    };
    let condition_is_understood = statement.get("Condition").is_none_or(|condition| {
        condition_restricts_caller(condition) || condition_is_principal_exception_list(condition)
    });
    effect_is_known && action_is_explicit && principal_is_explicit && condition_is_understood
}

fn action_values_are_explicit(actions: &Value) -> bool {
    match actions {
        Value::String(action) => !action.is_empty(),
        Value::Array(actions) => {
            !actions.is_empty() && actions.iter().all(action_values_are_explicit)
        }
        _ => false,
    }
}

fn principal_values_are_explicit(principals: &Value) -> bool {
    match principals {
        Value::String(principal) => !principal.is_empty(),
        Value::Array(principals) => {
            !principals.is_empty() && principals.iter().all(principal_values_are_explicit)
        }
        Value::Object(principals) => {
            !principals.is_empty() && principals.values().all(principal_values_are_explicit)
        }
        _ => false,
    }
}

fn value_allows_runtime_invocation(value: &Value) -> bool {
    match value {
        Value::String(action) => {
            let action = action.to_ascii_lowercase();
            let invocation = "bedrock-agentcore:invokeagentruntime";
            action == invocation
                || action == "*"
                || action
                    .strip_suffix('*')
                    .is_some_and(|prefix| invocation.starts_with(prefix))
        }
        Value::Array(actions) => actions.iter().any(value_allows_runtime_invocation),
        _ => false,
    }
}

fn principal_allows_all(principal: &Value) -> bool {
    match principal {
        Value::String(value) => value == "*",
        Value::Array(values) => values.iter().any(principal_allows_all),
        Value::Object(principals) => principals.values().any(principal_allows_all),
        _ => false,
    }
}

fn condition_restricts_caller(condition: &Value) -> bool {
    condition.as_object().is_some_and(|operators| {
        operators.iter().any(|(operator, clauses)| {
            condition_operator_is_allowlist(operator)
                && clauses.as_object().is_some_and(|clauses| {
                    clauses.keys().any(|key| is_principal_condition_key(key))
                })
        })
    })
}

fn condition_operator_is_allowlist(operator: &str) -> bool {
    matches!(
        operator
            .to_ascii_lowercase()
            .rsplit(':')
            .next()
            .unwrap_or_default(),
        "arnequals" | "arnlike" | "stringequals" | "stringequalsignorecase" | "stringlike"
    )
}

fn condition_is_principal_exception_list(condition: &Value) -> bool {
    condition.as_object().is_some_and(|operators| {
        !operators.is_empty()
            && operators.iter().all(|(operator, clauses)| {
                condition_operator_is_deny_unless(operator)
                    && clauses.as_object().is_some_and(|clauses| {
                        !clauses.is_empty()
                            && clauses.iter().all(|(key, values)| {
                                is_principal_condition_key(key)
                                    && condition_values_are_explicit(values)
                            })
                    })
            })
    })
}

fn condition_operator_is_deny_unless(operator: &str) -> bool {
    matches!(
        operator
            .to_ascii_lowercase()
            .rsplit(':')
            .next()
            .unwrap_or_default(),
        "arnnotequals"
            | "arnnotlike"
            | "stringnotequals"
            | "stringnotequalsignorecase"
            | "stringnotlike"
    )
}

fn is_principal_condition_key(key: &str) -> bool {
    matches!(
        key.to_ascii_lowercase().as_str(),
        "aws:principalarn" | "aws:principalaccount" | "aws:principalorgid"
    )
}

fn condition_values_are_explicit(values: &Value) -> bool {
    match values {
        Value::String(value) => !value.is_empty() && value != "*",
        Value::Array(values) => {
            !values.is_empty() && values.iter().all(condition_values_are_explicit)
        }
        _ => false,
    }
}

fn finding(code: &'static str, resource_ref: String, evidence: Value) -> AgentInventoryFinding {
    AgentInventoryFinding {
        code: AgentInventoryFindingCode::try_from(code)
            .expect("scanner finding codes are part of the current contract"),
        resource_ref,
        evidence: evidence.as_object().cloned().unwrap_or_else(Map::new),
    }
}

#[cfg(test)]
mod tests {
    use super::summarize_resource_policy;

    #[test]
    fn unrestricted_invocation_allow_wins_over_a_restricted_looking_statement() {
        let policy = serde_json::json!({
            "Version": "2012-10-17",
            "Statement": [
                {
                    "Effect": "Allow",
                    "Action": "bedrock-agentcore:InvokeAgentRuntime",
                    "Principal": { "AWS": "arn:aws:iam::123456789012:role/example" }
                },
                {
                    "Effect": "Allow",
                    "Action": "bedrock-agentcore:InvokeAgentRuntime",
                    "Principal": "*"
                }
            ]
        });

        let summary = summarize_resource_policy(Some(&policy.to_string()));

        assert!(summary.present);
        assert!(!summary.caller_restricted);
    }

    #[test]
    fn inverse_principal_condition_is_not_treated_as_a_caller_allowlist() {
        let policy = serde_json::json!({
            "Version": "2012-10-17",
            "Statement": [{
                "Effect": "Allow",
                "Action": "bedrock-agentcore:InvokeAgentRuntime",
                "Principal": "*",
                "Condition": {
                    "ArnNotEquals": {
                        "aws:PrincipalArn": "arn:aws:iam::123456789012:role/example"
                    }
                }
            }]
        });

        let summary = summarize_resource_policy(Some(&policy.to_string()));

        assert!(summary.present);
        assert!(!summary.caller_restricted);
    }

    #[test]
    fn role_specific_allow_without_a_deny_boundary_is_not_proven_restricted() {
        let policy = serde_json::json!({
            "Version": "2012-10-17",
            "Statement": [{
                "Effect": "Allow",
                "Action": "bedrock-agentcore:InvokeAgentRuntime",
                "Principal": { "AWS": "arn:aws:iam::123456789012:role/example" }
            }]
        });

        let summary = summarize_resource_policy(Some(&policy.to_string()));

        assert!(summary.present);
        assert!(!summary.caller_restricted);
    }

    #[test]
    fn deny_unless_listed_principal_proves_the_caller_boundary() {
        let policy = serde_json::json!({
            "Version": "2012-10-17",
            "Statement": [{
                "Effect": "Deny",
                "Action": "bedrock-agentcore:InvokeAgentRuntime*",
                "Principal": "*",
                "Condition": {
                    "ArnNotEquals": {
                        "aws:PrincipalArn": "arn:aws:iam::123456789012:role/example"
                    }
                }
            }]
        });

        let summary = summarize_resource_policy(Some(&policy.to_string()));

        assert!(summary.present);
        assert!(summary.caller_restricted);
    }

    #[test]
    fn missing_or_unparseable_policy_is_not_proven_restricted() {
        let missing = summarize_resource_policy(None);
        let malformed = summarize_resource_policy(Some("not-json"));

        assert!(!missing.present);
        assert!(!missing.caller_restricted);
        assert!(malformed.present);
        assert!(!malformed.caller_restricted);
    }

    #[test]
    fn ambiguous_statement_does_not_prove_the_caller_boundary() {
        let policy = serde_json::json!({
            "Version": "2012-10-17",
            "Statement": [{
                "Effect": "Deny",
                "Principal": "*"
            }]
        });

        let summary = summarize_resource_policy(Some(&policy.to_string()));

        assert!(summary.present);
        assert!(!summary.caller_restricted);
    }
}
