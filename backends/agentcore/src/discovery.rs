use crate::startup::RegistrationSecret;
use aws_sdk_bedrockagentcorecontrol::{Client as ControlClient, types::InterceptorConfiguration};
use hypershell_governor_core::generated::{
    AgentInventory, AgentInventoryFinding, AgentInventoryGateway, AgentInventoryGatewayInterceptor,
    AgentInventoryGatewayPolicyEngine, AgentInventoryGatewayTarget, AgentInventoryPolicyEngine,
    AgentInventoryResourcePolicySummary, AgentInventoryRuntime, AgentInventoryRuntimeEndpoint,
    AgentInventoryWorkloadIdentity, DiscoveryRequest, DiscoveryRequestPhase, InventoryReport,
    ResourceList, StatusUpdate, StatusUpdateStatus,
};
use reqwest::{Client as HttpClient, RequestBuilder, Url};
use serde_json::{Map, Value, json};
use std::{collections::HashMap, error::Error, fmt, future::Future, time::Duration};

pub const GATEWAY_INTERCEPTOR_MISSING: &str = "gateway.interceptor.missing";
pub const GATEWAY_AUTHORIZER_NONE: &str = "gateway.authorizer.none";
pub const RUNTIME_RESOURCE_POLICY_UNRESTRICTED: &str = "runtime.resource-policy.unrestricted";
pub const GATEWAY_POLICY_ENGINE_MISSING: &str = "gateway.policy-engine.missing";

const POLICY_MISSING: &str = "The resource policy is missing.";
const POLICY_UNPARSEABLE: &str = "The resource policy could not be evaluated unambiguously.";
const POLICY_NO_DENY: &str =
    "The resource policy does not establish an explicit deny for every unlisted caller.";
const POLICY_OPEN_ALLOW: &str =
    "The resource policy allows an unconditioned wildcard caller to invoke the runtime.";
const POLICY_WRONG_RESOURCE: &str = "The caller deny does not cover this runtime resource.";
const POLICY_UNBOUNDED_EXCEPTION: &str = "The caller deny uses an unbounded principal exception.";
const POLICY_DENY_NOT_ACTION: &str =
    "The caller deny uses NotAction, which does not prove an invocation boundary.";

struct ResourcePolicyAssessment {
    summary: AgentInventoryResourcePolicySummary,
    failure_reason: Option<&'static str>,
}

pub trait DiscoveryScanner: Send + Sync {
    type Error: Error + Send + Sync + 'static;

    fn scan(
        &self,
        expected_interceptor_arn: Option<&str>,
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
        expected_interceptor_arn: Option<&str>,
    ) -> Result<AgentInventory, DiscoveryError> {
        let mut runtimes = Vec::new();
        let mut policy_failure_reasons = HashMap::new();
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
            if let Some(reason) = resource_policy.failure_reason {
                policy_failure_reasons.insert(runtime.agent_runtime_arn().to_owned(), reason);
            }
            runtimes.push(AgentInventoryRuntime {
                agent_runtime_arn: runtime.agent_runtime_arn().to_owned(),
                agent_runtime_id: runtime.agent_runtime_id().to_owned(),
                agent_runtime_name: runtime.agent_runtime_name().to_owned(),
                agent_runtime_version: runtime.agent_runtime_version().to_owned(),
                status: runtime.status().as_str().to_owned(),
                endpoints,
                resource_policy: resource_policy.summary,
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
        evaluate_findings_with_policy_reasons(
            &mut inventory,
            expected_interceptor_arn,
            &policy_failure_reasons,
        );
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
    ) -> Result<ResourcePolicyAssessment, DiscoveryError> {
        match self
            .client
            .get_resource_policy()
            .resource_arn(runtime_arn)
            .send()
            .await
        {
            Ok(output) => Ok(assess_resource_policy(output.policy(), runtime_arn)),
            Err(error)
                if error
                    .as_service_error()
                    .is_some_and(|error| error.is_resource_not_found_exception()) =>
            {
                Ok(assess_resource_policy(None, runtime_arn))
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
        expected_interceptor_arn: Option<&str>,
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
    expected_interceptor_arn: Option<&str>,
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

pub fn evaluate_findings(inventory: &mut AgentInventory, expected_interceptor_arn: Option<&str>) {
    evaluate_findings_with_policy_reasons(inventory, expected_interceptor_arn, &HashMap::new());
}

fn evaluate_findings_with_policy_reasons(
    inventory: &mut AgentInventory,
    expected_interceptor_arn: Option<&str>,
    policy_failure_reasons: &HashMap<String, &'static str>,
) {
    let mut findings = Vec::new();
    for runtime in &inventory.runtimes {
        if !runtime.resource_policy.caller_restricted {
            let reason = policy_failure_reasons
                .get(&runtime.agent_runtime_arn)
                .copied()
                .unwrap_or(if runtime.resource_policy.present {
                    POLICY_NO_DENY
                } else {
                    POLICY_MISSING
                });
            findings.push(finding(
                RUNTIME_RESOURCE_POLICY_UNRESTRICTED,
                runtime.agent_runtime_arn.clone(),
                json!({
                    "present": runtime.resource_policy.present,
                    "callerRestricted": runtime.resource_policy.caller_restricted,
                    "reason": reason,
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
        if !expected_interceptor_arn.is_some_and(|expected_interceptor_arn| {
            gateway.interceptors.iter().any(|interceptor| {
                interceptor.lambda_arn == expected_interceptor_arn
                    && interceptor
                        .interception_points
                        .iter()
                        .any(|point| point == "REQUEST")
            })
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

fn assess_resource_policy(policy: Option<&str>, runtime_arn: &str) -> ResourcePolicyAssessment {
    let Some(policy) = policy.filter(|policy| !policy.is_empty()) else {
        return ResourcePolicyAssessment {
            summary: AgentInventoryResourcePolicySummary {
                present: false,
                caller_restricted: false,
            },
            failure_reason: Some(POLICY_MISSING),
        };
    };
    let Ok(policy) = serde_json::from_str::<Value>(policy) else {
        return failed_policy_assessment(POLICY_UNPARSEABLE);
    };
    let Some(statements) = policy.get("Statement").cloned() else {
        return failed_policy_assessment(POLICY_UNPARSEABLE);
    };
    let statements = statements
        .as_array()
        .cloned()
        .unwrap_or_else(|| vec![statements]);
    if statements.is_empty() || !statements.iter().all(statement_is_unambiguous) {
        return failed_policy_assessment(POLICY_UNPARSEABLE);
    }
    if statements
        .iter()
        .any(statement_allows_unrestricted_runtime_invocation)
    {
        return failed_policy_assessment(POLICY_OPEN_ALLOW);
    }

    let deny_uses_not_action = statements.iter().any(statement_is_deny_with_not_action);
    let deny_candidates = statements
        .iter()
        .filter(|statement| statement_is_unlisted_caller_deny(statement))
        .collect::<Vec<_>>();
    if deny_candidates.is_empty() {
        return failed_policy_assessment(if deny_uses_not_action {
            POLICY_DENY_NOT_ACTION
        } else {
            POLICY_NO_DENY
        });
    }
    let mut wrong_resource = false;
    let mut unbounded_exception = false;
    for statement in deny_candidates {
        if !statement_resource_covers_runtime(statement, runtime_arn) {
            wrong_resource = true;
            continue;
        }
        if !statement
            .get("Condition")
            .is_none_or(condition_is_bounded_principal_exception_list)
        {
            unbounded_exception = true;
            continue;
        }
        return ResourcePolicyAssessment {
            summary: AgentInventoryResourcePolicySummary {
                present: true,
                caller_restricted: true,
            },
            failure_reason: None,
        };
    }
    if unbounded_exception {
        failed_policy_assessment(POLICY_UNBOUNDED_EXCEPTION)
    } else if wrong_resource {
        failed_policy_assessment(POLICY_WRONG_RESOURCE)
    } else {
        failed_policy_assessment(POLICY_NO_DENY)
    }
}

fn failed_policy_assessment(reason: &'static str) -> ResourcePolicyAssessment {
    ResourcePolicyAssessment {
        summary: AgentInventoryResourcePolicySummary {
            present: true,
            caller_restricted: false,
        },
        failure_reason: Some(reason),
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

fn statement_is_unlisted_caller_deny(statement: &Value) -> bool {
    statement
        .get("Effect")
        .and_then(Value::as_str)
        .is_some_and(|effect| effect.eq_ignore_ascii_case("Deny"))
        && statement
            .get("Action")
            .is_some_and(value_allows_runtime_invocation)
        && statement.get("NotAction").is_none()
        && statement.get("Principal").is_some_and(principal_allows_all)
}

fn statement_is_deny_with_not_action(statement: &Value) -> bool {
    statement
        .get("Effect")
        .and_then(Value::as_str)
        .is_some_and(|effect| effect.eq_ignore_ascii_case("Deny"))
        && statement.get("NotAction").is_some()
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
    let condition_is_well_formed = statement
        .get("Condition")
        .is_none_or(condition_is_well_formed);
    effect_is_known && action_is_explicit && principal_is_explicit && condition_is_well_formed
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
        Value::String(action) => iam_action_matches(action, "bedrock-agentcore:InvokeAgentRuntime"),
        Value::Array(actions) => actions.iter().any(value_allows_runtime_invocation),
        _ => false,
    }
}

fn iam_action_matches(pattern: &str, action: &str) -> bool {
    wildcard_matches(&pattern.to_ascii_lowercase(), &action.to_ascii_lowercase())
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
                    clauses.iter().any(|(key, values)| {
                        is_principal_condition_key(key) && condition_values_are_bounded(key, values)
                    })
                })
        })
    })
}

fn condition_operator_is_allowlist(operator: &str) -> bool {
    matches!(
        operator.to_ascii_lowercase().as_str(),
        "arnequals" | "arnlike" | "stringequals" | "stringequalsignorecase" | "stringlike"
    )
}

fn condition_is_well_formed(condition: &Value) -> bool {
    condition.as_object().is_some_and(|operators| {
        !operators.is_empty()
            && operators.values().all(|clauses| {
                clauses.as_object().is_some_and(|clauses| {
                    !clauses.is_empty() && clauses.values().all(condition_values_are_well_formed)
                })
            })
    })
}

fn condition_values_are_well_formed(values: &Value) -> bool {
    match values {
        Value::String(value) => !value.is_empty(),
        Value::Array(values) => {
            !values.is_empty() && values.iter().all(condition_values_are_well_formed)
        }
        _ => false,
    }
}

fn condition_is_bounded_principal_exception_list(condition: &Value) -> bool {
    condition.as_object().is_some_and(|operators| {
        !operators.is_empty()
            && operators.iter().all(|(operator, clauses)| {
                condition_operator_is_deny_unless(operator)
                    && clauses.as_object().is_some_and(|clauses| {
                        !clauses.is_empty()
                            && clauses.iter().all(|(key, values)| {
                                is_principal_condition_key(key)
                                    && condition_values_are_bounded(key, values)
                            })
                    })
            })
    })
}

fn condition_operator_is_deny_unless(operator: &str) -> bool {
    matches!(
        operator.to_ascii_lowercase().as_str(),
        "arnnotequals" | "arnnotlike" | "stringnotequals" | "stringnotlike"
    )
}

fn is_principal_condition_key(key: &str) -> bool {
    matches!(
        key.to_ascii_lowercase().as_str(),
        "aws:principalarn" | "aws:principalaccount" | "aws:principalorgid"
    )
}

fn condition_values_are_bounded(key: &str, values: &Value) -> bool {
    match values {
        Value::String(value) => principal_exception_is_bounded(key, value),
        Value::Array(values) => {
            !values.is_empty()
                && values
                    .iter()
                    .all(|value| condition_values_are_bounded(key, value))
        }
        _ => false,
    }
}

fn principal_exception_is_bounded(key: &str, value: &str) -> bool {
    if value.contains(['*', '?']) || value.contains("${") {
        return false;
    }
    match key.to_ascii_lowercase().as_str() {
        "aws:principalarn" => {
            let parts = value.splitn(6, ':').collect::<Vec<_>>();
            parts.len() == 6
                && parts[0] == "arn"
                && !parts[1].is_empty()
                && !parts[2].is_empty()
                && parts[4].len() == 12
                && parts[4].bytes().all(|byte| byte.is_ascii_digit())
                && !parts[5].is_empty()
        }
        "aws:principalaccount" => {
            value.len() == 12 && value.bytes().all(|byte| byte.is_ascii_digit())
        }
        "aws:principalorgid" => value.strip_prefix("o-").is_some_and(|id| {
            (10..=32).contains(&id.len())
                && id
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
        }),
        _ => false,
    }
}

fn statement_resource_covers_runtime(statement: &Value, runtime_arn: &str) -> bool {
    if statement.get("NotResource").is_some() {
        return false;
    }
    statement
        .get("Resource")
        .is_some_and(|resources| resource_value_covers_runtime(resources, runtime_arn))
}

fn resource_value_covers_runtime(resources: &Value, runtime_arn: &str) -> bool {
    match resources {
        Value::String(pattern) => wildcard_matches(pattern, runtime_arn),
        Value::Array(patterns) => patterns
            .iter()
            .any(|pattern| resource_value_covers_runtime(pattern, runtime_arn)),
        _ => false,
    }
}

fn wildcard_matches(pattern: &str, value: &str) -> bool {
    let pattern = pattern.as_bytes();
    let value = value.as_bytes();
    let (mut pattern_index, mut value_index) = (0, 0);
    let (mut star_index, mut star_value_index) = (None, 0);
    while value_index < value.len() {
        if pattern_index < pattern.len()
            && (pattern[pattern_index] == b'?' || pattern[pattern_index] == value[value_index])
        {
            pattern_index += 1;
            value_index += 1;
        } else if pattern_index < pattern.len() && pattern[pattern_index] == b'*' {
            star_index = Some(pattern_index);
            pattern_index += 1;
            star_value_index = value_index;
        } else if let Some(star) = star_index {
            pattern_index = star + 1;
            star_value_index += 1;
            value_index = star_value_index;
        } else {
            return false;
        }
    }
    while pattern_index < pattern.len() && pattern[pattern_index] == b'*' {
        pattern_index += 1;
    }
    pattern_index == pattern.len()
}

fn finding(code: &'static str, resource_ref: String, evidence: Value) -> AgentInventoryFinding {
    AgentInventoryFinding {
        code: code.to_owned(),
        resource_ref,
        evidence: evidence.as_object().cloned().unwrap_or_else(Map::new),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RUNTIME_ARN: &str = "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/example";

    fn summarize_resource_policy(
        policy: Option<&str>,
    ) -> super::AgentInventoryResourcePolicySummary {
        assess_resource_policy(policy, RUNTIME_ARN).summary
    }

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
                "Resource": "*",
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
    fn deny_with_not_action_does_not_prove_the_caller_boundary() {
        let policy = serde_json::json!({
            "Version": "2012-10-17",
            "Statement": [{
                "Effect": "Deny",
                "NotAction": "bedrock-agentcore:Invoke*Runtime",
                "Principal": "*",
                "Resource": "*",
                "Condition": {
                    "ArnNotEquals": {
                        "aws:PrincipalArn": "arn:aws:iam::123456789012:role/example"
                    }
                }
            }]
        });

        let assessment = assess_resource_policy(Some(&policy.to_string()), RUNTIME_ARN);

        assert!(assessment.summary.present);
        assert!(!assessment.summary.caller_restricted);
        assert_eq!(assessment.failure_reason, Some(POLICY_DENY_NOT_ACTION));
    }

    #[test]
    fn interior_action_wildcard_can_prove_the_caller_boundary() {
        let policy = serde_json::json!({
            "Version": "2012-10-17",
            "Statement": [{
                "Effect": "Deny",
                "Action": "bedrock-agentcore:Invoke?gentRuntime",
                "Principal": "*",
                "Resource": RUNTIME_ARN,
                "Condition": {
                    "ArnNotEquals": {
                        "aws:PrincipalArn": "arn:aws:iam::123456789012:role/example"
                    }
                }
            }]
        });

        let assessment = assess_resource_policy(Some(&policy.to_string()), RUNTIME_ARN);

        assert!(assessment.summary.present);
        assert!(assessment.summary.caller_restricted);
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

        let assessment = assess_resource_policy(Some(&policy.to_string()), RUNTIME_ARN);

        assert!(assessment.summary.present);
        assert!(!assessment.summary.caller_restricted);
        assert_eq!(assessment.failure_reason, Some(POLICY_UNPARSEABLE));
    }

    #[test]
    fn deny_for_a_different_runtime_does_not_prove_the_caller_boundary() {
        let policy = serde_json::json!({
            "Version": "2012-10-17",
            "Statement": [{
                "Effect": "Deny",
                "Action": "bedrock-agentcore:InvokeAgentRuntime*",
                "Principal": "*",
                "Resource": "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/different",
                "Condition": {
                    "ArnNotEquals": {
                        "aws:PrincipalArn": "arn:aws:iam::123456789012:role/example"
                    }
                }
            }]
        });

        let assessment = assess_resource_policy(Some(&policy.to_string()), RUNTIME_ARN);

        assert!(assessment.summary.present);
        assert!(!assessment.summary.caller_restricted);
        assert_eq!(assessment.failure_reason, Some(POLICY_WRONG_RESOURCE));
    }

    #[test]
    fn wildcard_principal_exception_does_not_prove_the_caller_boundary() {
        let policy = serde_json::json!({
            "Version": "2012-10-17",
            "Statement": [{
                "Effect": "Deny",
                "Action": "bedrock-agentcore:InvokeAgentRuntime*",
                "Principal": "*",
                "Resource": "*",
                "Condition": {
                    "ArnNotLike": {
                        "aws:PrincipalArn": "arn:aws:iam::*:role/*"
                    }
                }
            }]
        });

        let assessment = assess_resource_policy(Some(&policy.to_string()), RUNTIME_ARN);

        assert!(assessment.summary.present);
        assert!(!assessment.summary.caller_restricted);
        assert_eq!(assessment.failure_reason, Some(POLICY_UNBOUNDED_EXCEPTION));
    }

    #[test]
    fn wildcard_allow_condition_does_not_hide_an_unrestricted_invocation_path() {
        let policy = serde_json::json!({
            "Version": "2012-10-17",
            "Statement": [
                {
                    "Effect": "Deny",
                    "Action": "bedrock-agentcore:InvokeAgentRuntime*",
                    "Principal": "*",
                    "Resource": "*",
                    "Condition": {
                        "ArnNotEquals": {
                            "aws:PrincipalArn": "arn:aws:iam::123456789012:role/example"
                        }
                    }
                },
                {
                    "Effect": "Allow",
                    "Action": "bedrock-agentcore:InvokeAgentRuntime",
                    "Principal": "*",
                    "Resource": "*",
                    "Condition": {
                        "ArnLike": {
                            "aws:PrincipalArn": "arn:aws:iam::*:role/*"
                        }
                    }
                }
            ]
        });

        let summary = summarize_resource_policy(Some(&policy.to_string()));

        assert!(summary.present);
        assert!(!summary.caller_restricted);
    }

    #[test]
    fn policy_assessment_reason_is_emitted_in_the_runtime_finding() {
        for reason in [
            POLICY_WRONG_RESOURCE,
            POLICY_UNBOUNDED_EXCEPTION,
            POLICY_DENY_NOT_ACTION,
        ] {
            let mut inventory: AgentInventory = serde_json::from_value(serde_json::json!({
                "runtimes": [{
                    "agentRuntimeArn": RUNTIME_ARN,
                    "agentRuntimeId": "example",
                    "agentRuntimeName": "example",
                    "agentRuntimeVersion": "1",
                    "status": "READY",
                    "endpoints": [],
                    "resourcePolicy": { "present": true, "callerRestricted": false }
                }],
                "gateways": [],
                "policyEngines": [],
                "workloadIdentities": [],
                "findings": []
            }))
            .expect("inventory");
            let reasons = HashMap::from([(RUNTIME_ARN.to_owned(), reason)]);

            evaluate_findings_with_policy_reasons(&mut inventory, "unused", &reasons);

            assert_eq!(
                inventory.findings[0]
                    .evidence
                    .get("reason")
                    .and_then(Value::as_str),
                Some(reason)
            );
        }
    }
}
