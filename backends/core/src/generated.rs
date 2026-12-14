// Generated from contract/governor/v0. Do not edit by hand.
// JSON Schema oneOf produces string-or-object enums whose variants intentionally differ in size.
#![allow(clippy::large_enum_variant)]
#[doc = "`AgentInventory`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventory {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub browsers: ::std::option::Option<::std::vec::Vec<AgentInventoryAgentCoreResource>>,
    #[serde(
        rename = "codeInterpreters",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub code_interpreters: ::std::option::Option<::std::vec::Vec<AgentInventoryAgentCoreResource>>,
    #[serde(
        rename = "credentialProviders",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub credential_providers:
        ::std::option::Option<::std::vec::Vec<AgentInventoryCredentialProvider>>,
    #[doc = "Opaque, non-secret detail owned by the driver. Generic platform behavior must not depend on its shape. During the v0 compatibility window, a driver may also repeat fields here that older consumers still read from the inventory root."]
    #[serde(
        rename = "driverDetail",
        default,
        skip_serializing_if = "::serde_json::Map::is_empty"
    )]
    pub driver_detail: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    pub findings: ::std::vec::Vec<AgentInventoryFinding>,
    pub gateways: ::std::vec::Vec<AgentInventoryGateway>,
    #[doc = "The backend-neutral governance graph. New Governors report this field; consumers treat its open role, relation, capability, and finding values as data rather than allowlists."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub graph: ::std::option::Option<AgentInventoryGovernanceGraph>,
    #[doc = "Whether the neutral graph was reported or withheld. Its absence means the Governor did not report graph status."]
    #[serde(
        rename = "graphStatus",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub graph_status: ::std::option::Option<AgentInventoryGovernanceGraphStatus>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub harnesses: ::std::option::Option<::std::vec::Vec<AgentInventoryHarness>>,
    #[serde(
        rename = "inferenceAccess",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub inference_access: ::std::option::Option<::std::vec::Vec<AgentInventoryRoleInferenceAccess>>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub memories: ::std::option::Option<::std::vec::Vec<AgentInventoryAgentCoreResource>>,
    #[serde(rename = "policyEngines")]
    pub policy_engines: ::std::vec::Vec<AgentInventoryPolicyEngine>,
    pub runtimes: ::std::vec::Vec<AgentInventoryRuntime>,
    #[serde(rename = "workloadIdentities")]
    pub workload_identities: ::std::vec::Vec<AgentInventoryWorkloadIdentity>,
}
#[doc = "`AgentInventoryAgentCoreResource`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryAgentCoreResource {
    #[serde(
        rename = "managedByResourceArn",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub managed_by_resource_arn: ::std::option::Option<std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub name: ::std::option::Option<std::string::String>,
    #[serde(rename = "resourceArn")]
    pub resource_arn: std::string::String,
    #[serde(rename = "resourceId")]
    pub resource_id: std::string::String,
    pub status: std::string::String,
}
#[doc = "`AgentInventoryCredentialProvider`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryCredentialProvider {
    #[serde(rename = "credentialProviderArn")]
    pub credential_provider_arn: std::string::String,
    pub name: std::string::String,
    #[serde(rename = "targetRefs")]
    pub target_refs: ::std::vec::Vec<std::string::String>,
    #[doc = "Known types include API_KEY, OAUTH2, and PAYMENT; consumers must handle unknown types."]
    #[serde(rename = "type")]
    pub type_: std::string::String,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub vendor: ::std::option::Option<std::string::String>,
}
#[doc = "`AgentInventoryEdgeGovernance`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryEdgeGovernance {
    #[doc = "The control node that performs or observes this check. Required for enforced, auditOnly, and failsOpen; forbidden for notChecked, bypass, and notApplicable."]
    #[serde(
        rename = "checkNodeId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub check_node_id: ::std::option::Option<std::string::String>,
    #[doc = "A plain-language explanation of the observed path state."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub note: ::std::option::Option<std::string::String>,
    pub state: AgentInventoryGovernanceState,
}
#[doc = "`AgentInventoryFinding`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryFinding {
    #[doc = "Known codes are agent.shared-runtime.high-privilege, gateway.interceptor.unapproved, gateway.authorizer.none, runtime.resource-policy.unrestricted, runtime.network.public, runtime.network.evidence-missing, runtime.network.shared-governed-vpc, connection.provisioner.network.open, gateway.policy-enforcement.log-only, gateway.policy-enforcement.evidence-missing, policy.enforcement.log-only, policy.enforcement.evidence-missing, and inventory.evidence-missing; consumers must handle unknown codes."]
    pub code: std::string::String,
    pub evidence: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    #[serde(rename = "resourceRef")]
    pub resource_ref: std::string::String,
    #[doc = "Known topics are entry, runtime, network, tools, and upgrades; consumers must handle unknown topics."]
    pub topic: std::string::String,
}
#[doc = "`AgentInventoryFixActor`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryFixActor {
    #[doc = "Who makes the change. Known kinds are customer and platform; consumers must handle unknown values."]
    pub kind: std::string::String,
    #[doc = "Names the account or system that changes and why the platform does not make the change itself."]
    pub text: std::string::String,
}
#[doc = "Optional driver-supplied steps for fixing a finding, filled with the backend's real resource identifiers. Only steps that remain are listed. Consumers without it show fix."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryFixDetail {
    pub actor: AgentInventoryFixActor,
    #[doc = "What the fix changes, what could break, and the access it needs."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub before: ::std::option::Option<std::string::String>,
    #[doc = "Ordered entries. Consecutive entries with the same title are alternative forms of one step."]
    pub playbook: ::std::vec::Vec<AgentInventoryFixStep>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub undo: ::std::option::Option<AgentInventoryFixEntry>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub verify: ::std::option::Option<AgentInventoryFixEntry>,
}
#[doc = "`AgentInventoryFixEntry`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryFixEntry {
    pub kind: AgentInventoryFixEntryKind,
    pub text: std::string::String,
}
#[doc = "Known kinds are cli, terraform, policy, console, and note; consumers must handle unknown values. A value the customer must choose appears as a marked fill-in in angle brackets."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(transparent)]
pub struct AgentInventoryFixEntryKind(pub std::string::String);
impl ::std::ops::Deref for AgentInventoryFixEntryKind {
    type Target = std::string::String;
    fn deref(&self) -> &std::string::String {
        &self.0
    }
}
impl ::std::convert::From<AgentInventoryFixEntryKind> for std::string::String {
    fn from(value: AgentInventoryFixEntryKind) -> Self {
        value.0
    }
}
impl ::std::convert::From<std::string::String> for AgentInventoryFixEntryKind {
    fn from(value: std::string::String) -> Self {
        Self(value)
    }
}
#[doc = "`AgentInventoryFixStep`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryFixStep {
    pub kind: AgentInventoryFixEntryKind,
    pub text: std::string::String,
    pub title: std::string::String,
}
#[doc = "`AgentInventoryGateway`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGateway {
    #[serde(rename = "authorizerType")]
    pub authorizer_type: std::string::String,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub callers: ::std::option::Option<AgentInventoryGatewayCallers>,
    #[serde(rename = "gatewayArn")]
    pub gateway_arn: std::string::String,
    #[serde(rename = "gatewayId")]
    pub gateway_id: std::string::String,
    #[serde(
        rename = "interceptorSlots",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub interceptor_slots: ::std::option::Option<AgentInventoryGatewayInterceptorSlots>,
    pub interceptors: ::std::vec::Vec<AgentInventoryGatewayInterceptor>,
    pub name: std::string::String,
    #[serde(
        rename = "policyEngine",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub policy_engine: ::std::option::Option<AgentInventoryGatewayPolicyEngine>,
    #[doc = "The gateway's rate limits. Absent or empty when none is set or the backend could not read them; an inventory.evidence-missing finding names an unread read. Dimension values are never reported."]
    #[serde(
        rename = "rateLimits",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub rate_limits: ::std::vec::Vec<AgentInventoryGatewayRateLimit>,
    #[doc = "The gateway's routing rules in priority order. Absent or empty when it has none or the backend could not read them; an inventory.evidence-missing finding names an unread read. A routing rule steers matching callers, paths or models to a target or configuration; it does not allow or deny calls."]
    #[serde(
        rename = "routingRules",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub routing_rules: ::std::vec::Vec<AgentInventoryGatewayRoutingRule>,
    pub status: std::string::String,
    pub targets: ::std::vec::Vec<AgentInventoryGatewayTarget>,
    #[serde(
        rename = "workloadIdentityArn",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub workload_identity_arn: ::std::option::Option<std::string::String>,
}
#[doc = "`AgentInventoryGatewayCaller`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGatewayCaller {
    #[doc = "Known kinds are iamPrincipal, jwtAudience, and jwtClient; consumers must handle unknown kinds."]
    pub kind: std::string::String,
    pub value: std::string::String,
}
#[doc = "Who may invoke the gateway, as far as its inbound authorizer and resource policy state it. Identity policies elsewhere in the account are not read."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGatewayCallers {
    #[doc = "Known evaluations are listed (the subjects name the exact IAM-principal or JWT selectors the gateway states), open (the gateway authorizer admits callers without an exact list), and unknown (the configuration or policy could not be read exactly); consumers must handle unknown evaluations."]
    pub evaluation: std::string::String,
    #[doc = "Exact caller selectors stated by the gateway. Empty unless the evaluation is listed."]
    pub subjects: ::std::vec::Vec<AgentInventoryGatewayCaller>,
}
#[doc = "`AgentInventoryGatewayInterceptor`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGatewayInterceptor {
    #[serde(rename = "interceptionPoints")]
    pub interception_points: ::std::vec::Vec<std::string::String>,
    #[serde(rename = "lambdaArn")]
    pub lambda_arn: std::string::String,
}
#[doc = "`AgentInventoryGatewayInterceptorSlot`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGatewayInterceptorSlot {
    #[doc = "Known classifications are empty, hypershell, customer, and unknown; consumers must handle unknown values. hypershell means the exact expected signed HyperShell alias for this gateway role, customer means another Lambda in the gateway's account, and unknown means the configuration could not be classified safely."]
    pub classification: std::string::String,
    #[serde(
        rename = "functionName",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub function_name: ::std::option::Option<std::string::String>,
    #[serde(
        rename = "lambdaArn",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub lambda_arn: ::std::option::Option<std::string::String>,
    #[doc = "Plain-language evidence when the slot is unknown."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub reason: ::std::option::Option<std::string::String>,
}
#[doc = "`AgentInventoryGatewayInterceptorSlots`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGatewayInterceptorSlots {
    pub request: AgentInventoryGatewayInterceptorSlot,
    pub response: AgentInventoryGatewayInterceptorSlot,
}
#[doc = "`AgentInventoryGatewayPolicyEngine`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGatewayPolicyEngine {
    pub arn: std::string::String,
    pub mode: std::string::String,
}
#[doc = "`AgentInventoryGatewayRateLimit`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGatewayRateLimit {
    #[doc = "The names a limit is counted by, such as a tool or a caller. Their values are not reported."]
    #[serde(rename = "dimensionKeys")]
    pub dimension_keys: ::std::vec::Vec<std::string::String>,
    pub limits: ::std::vec::Vec<AgentInventoryGatewayRateLimitValue>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub status: ::std::option::Option<std::string::String>,
}
#[doc = "`AgentInventoryGatewayRateLimitValue`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGatewayRateLimitValue {
    #[doc = "Known metrics are requests, tokens, and connections; consumers must handle unknown values."]
    pub metric: std::string::String,
    pub period: std::string::String,
    pub rate: f64,
}
#[doc = "`AgentInventoryGatewayRoutingAction`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGatewayRoutingAction {
    #[doc = "Known kinds are routeToTarget and configurationOverride; consumers must handle unknown values."]
    pub kind: std::string::String,
    #[doc = "Target names the action routes to: one for a static route, several for a weighted split."]
    #[serde(default, skip_serializing_if = "::std::vec::Vec::is_empty")]
    pub targets: ::std::vec::Vec<std::string::String>,
}
#[doc = "`AgentInventoryGatewayRoutingRule`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGatewayRoutingRule {
    pub actions: ::std::vec::Vec<AgentInventoryGatewayRoutingAction>,
    #[doc = "Model patterns the rule matches; empty matches every model."]
    #[serde(default, skip_serializing_if = "::std::vec::Vec::is_empty")]
    pub models: ::std::vec::Vec<std::string::String>,
    #[doc = "Request path patterns the rule matches; empty matches every path."]
    pub paths: ::std::vec::Vec<std::string::String>,
    #[doc = "Caller identity patterns the rule matches; empty matches every caller."]
    pub principals: ::std::vec::Vec<AgentInventoryGatewayRoutingRulePrincipalsItem>,
    pub priority: ::std::num::NonZeroU64,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub status: ::std::option::Option<std::string::String>,
    #[doc = "Whether the backend manages this rule itself."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub system: ::std::option::Option<bool>,
}
#[doc = "`AgentInventoryGatewayRoutingRulePrincipalsItem`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGatewayRoutingRulePrincipalsItem {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub operator: ::std::option::Option<std::string::String>,
    pub pattern: std::string::String,
}
#[doc = "`AgentInventoryGatewayTarget`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGatewayTarget {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub detail: ::std::option::Option<AgentInventoryGatewayTargetDetail>,
    pub name: std::string::String,
    pub status: std::string::String,
    #[serde(rename = "targetId")]
    pub target_id: std::string::String,
    #[serde(rename = "targetType")]
    pub target_type: std::string::String,
    #[doc = "How many tools the target defines, counted from tool definitions held inline in its configuration. Omitted when they aren't inline (for example in S3) or can't be counted."]
    #[serde(
        rename = "toolCount",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub tool_count: ::std::option::Option<u64>,
}
#[doc = "`AgentInventoryGatewayTargetDetail`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGatewayTargetDetail {
    #[serde(
        rename = "connectorId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub connector_id: ::std::option::Option<std::string::String>,
    #[serde(
        rename = "connectorVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub connector_version: ::std::option::Option<std::string::String>,
    #[serde(
        rename = "endpointHost",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub endpoint_host: ::std::option::Option<std::string::String>,
    #[doc = "Known kinds describe runtime, Lambda, API Gateway, connector, endpoint, inference, OpenAPI, and Smithy targets; consumers must handle unknown kinds."]
    pub kind: std::string::String,
    #[serde(
        rename = "lambdaArn",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub lambda_arn: ::std::option::Option<std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub qualifier: ::std::option::Option<std::string::String>,
    #[serde(
        rename = "restApiId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub rest_api_id: ::std::option::Option<std::string::String>,
    #[serde(
        rename = "runtimeArn",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub runtime_arn: ::std::option::Option<std::string::String>,
    #[doc = "Known sources include INLINE and S3; consumers must handle unknown sources."]
    #[serde(
        rename = "schemaSource",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub schema_source: ::std::option::Option<std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub stage: ::std::option::Option<std::string::String>,
}
#[doc = "`AgentInventoryGovernanceBackend`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGovernanceBackend {
    #[doc = "The backend name suitable for display."]
    pub name: std::string::String,
    #[doc = "A stable open backend type supplied by the driver."]
    #[serde(rename = "type")]
    pub type_: std::string::String,
}
#[doc = "`AgentInventoryGovernanceCapability`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGovernanceCapability {
    #[doc = "An open capability name. Known names include instanceInventory, admission, toolRequests, networkEgress, and identityAttribution; consumers must handle unknown values."]
    pub name: std::string::String,
    #[doc = "A plain-language explanation of this capability status."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub note: ::std::option::Option<std::string::String>,
    #[doc = "Known statuses are supported, notApplicable, and notReported; consumers must handle unknown values. Supported means the graph carries the capability evidence, notApplicable means the backend has no such boundary and is never itself a gap, and notReported means the driver cannot currently provide the evidence."]
    pub status: std::string::String,
}
#[doc = "`AgentInventoryGovernanceControl`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGovernanceControl {
    #[doc = "A plain-language description of what the control checks and how it behaves."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub note: ::std::option::Option<std::string::String>,
    pub state: AgentInventoryGovernanceState,
}
#[doc = "`AgentInventoryGovernanceEdge`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGovernanceEdge {
    #[doc = "Open, non-secret relation detail."]
    #[serde(default, skip_serializing_if = "::serde_json::Map::is_empty")]
    pub detail: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    pub governance: AgentInventoryEdgeGovernance,
    pub id: std::string::String,
    #[doc = "Known relations include starts, reachesToolsVia, dependsOn, runsAsIdentity, instanceOf, controls, and targets; consumers must handle unknown values."]
    pub relation: std::string::String,
    #[serde(rename = "sourceNodeId")]
    pub source_node_id: std::string::String,
    #[serde(rename = "targetNodeId")]
    pub target_node_id: std::string::String,
}
#[doc = "`AgentInventoryGovernanceGap`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGovernanceGap {
    pub evidence: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    #[doc = "Stable grouping value; consumers must handle unknown kinds."]
    pub kind: std::string::String,
    #[doc = "Plain-language explanation of what keeps the agent from its next governance state."]
    pub summary: std::string::String,
}
#[doc = "`AgentInventoryGovernanceGraph`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGovernanceGraph {
    pub backend: AgentInventoryGovernanceBackend,
    pub capabilities: ::std::vec::Vec<AgentInventoryGovernanceCapability>,
    pub edges: ::std::vec::Vec<AgentInventoryGovernanceEdge>,
    pub findings: ::std::vec::Vec<AgentInventoryNeutralFinding>,
    pub nodes: ::std::vec::Vec<AgentInventoryGovernanceNode>,
}
#[doc = "`AgentInventoryGovernanceGraphStatus`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGovernanceGraphStatus {
    #[doc = "A plain-language explanation when the graph is withheld."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub reason: ::std::option::Option<std::string::String>,
    #[doc = "Known statuses are reported, withheld, and notReported; consumers must handle unknown values. Reported means graph is present. Withheld means the driver built a graph but omitted it because semantic validation failed. NotReported means the Governor did not report a graph."]
    pub status: std::string::String,
    #[serde(
        rename = "validationError",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub validation_error: ::std::option::Option<AgentInventoryGovernanceGraphValidationError>,
}
#[doc = "`AgentInventoryGovernanceGraphValidationError`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGovernanceGraphValidationError {
    #[doc = "The validator error kind in plain language, such as duplicate edge ID or missing node."]
    pub kind: std::string::String,
    #[doc = "The non-secret node, edge, or capability identifier named by the validator."]
    #[serde(rename = "referenceId")]
    pub reference_id: std::string::String,
}
#[doc = "`AgentInventoryGovernanceIdentity`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGovernanceIdentity {
    #[doc = "Known modes are attested and vouched; consumers must handle unknown values. Attested identity is independently evidenced by the backend. Vouched identity is declared by another attested agent or control-plane registration."]
    pub mode: std::string::String,
    #[doc = "A plain-language explanation of whose identity this resource uses."]
    pub note: std::string::String,
}
#[doc = "`AgentInventoryGovernanceNode`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryGovernanceNode {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub control: ::std::option::Option<AgentInventoryGovernanceControl>,
    #[serde(rename = "displayName")]
    pub display_name: std::string::String,
    #[doc = "A stable driver-assigned identifier within this backend. It must not be a display label."]
    pub id: std::string::String,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub identity: ::std::option::Option<AgentInventoryGovernanceIdentity>,
    #[doc = "Opaque, non-secret native fields shown only as backend detail. Generic behavior must not parse this object."]
    #[serde(
        rename = "nativeDetail",
        default,
        skip_serializing_if = "::serde_json::Map::is_empty"
    )]
    pub native_detail: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    #[doc = "The driver-supplied resource kind label suitable for display."]
    #[serde(rename = "nativeKind")]
    pub native_kind: std::string::String,
    #[doc = "An optional native resource reference. Generic behavior must not parse it."]
    #[serde(
        rename = "nativeRef",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub native_ref: ::std::option::Option<std::string::String>,
    #[doc = "Known roles are caller, entry, agent, instance, dependency, toolGateway, toolTarget, identity, and control; consumers must handle unknown values. Agent is the durable definition or launcher. Instance is one execution or sandbox and is never collapsed into its agent."]
    pub role: std::string::String,
    #[doc = "An open native lifecycle status; consumers must handle unknown values."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub status: ::std::option::Option<std::string::String>,
}
#[doc = "Known states are enforced, auditOnly, failsOpen, notChecked, bypass, and notApplicable; consumers must handle unknown values. Enforced means the named check blocks refusal, auditOnly observes but does not block, failsOpen stops enforcing when its check is unavailable, notChecked has no observed check, bypass identifies an alternate path around a check, and notApplicable means this relation has no meaningful governance boundary."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(transparent)]
pub struct AgentInventoryGovernanceState(pub std::string::String);
impl ::std::ops::Deref for AgentInventoryGovernanceState {
    type Target = std::string::String;
    fn deref(&self) -> &std::string::String {
        &self.0
    }
}
impl ::std::convert::From<AgentInventoryGovernanceState> for std::string::String {
    fn from(value: AgentInventoryGovernanceState) -> Self {
        value.0
    }
}
impl ::std::convert::From<std::string::String> for AgentInventoryGovernanceState {
    fn from(value: std::string::String) -> Self {
        Self(value)
    }
}
#[doc = "`AgentInventoryHarness`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryHarness {
    pub endpoints: ::std::vec::Vec<AgentInventoryHarnessEndpoint>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub environment: ::std::option::Option<AgentInventoryHarnessEnvironment>,
    #[serde(rename = "executionRoleArn")]
    pub execution_role_arn: std::string::String,
    #[serde(rename = "harnessArn")]
    pub harness_arn: std::string::String,
    #[serde(rename = "harnessId")]
    pub harness_id: std::string::String,
    #[serde(rename = "harnessName")]
    pub harness_name: std::string::String,
    #[serde(
        rename = "harnessVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub harness_version: ::std::option::Option<std::string::String>,
    pub hooks: ::std::vec::Vec<AgentInventoryHarnessHook>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub memory: ::std::option::Option<AgentInventoryHarnessMemory>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub model: ::std::option::Option<AgentInventoryHarnessModel>,
    pub status: std::string::String,
    pub tools: ::std::vec::Vec<AgentInventoryHarnessTool>,
    pub versions: ::std::vec::Vec<AgentInventoryHarnessVersion>,
}
#[doc = "`AgentInventoryHarnessEndpoint`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryHarnessEndpoint {
    #[serde(rename = "harnessEndpointArn")]
    pub harness_endpoint_arn: std::string::String,
    #[serde(
        rename = "liveVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub live_version: ::std::option::Option<std::string::String>,
    pub name: std::string::String,
    pub status: std::string::String,
    #[serde(
        rename = "targetVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub target_version: ::std::option::Option<std::string::String>,
}
#[doc = "`AgentInventoryHarnessEnvironment`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryHarnessEnvironment {
    #[serde(
        rename = "runtimeArn",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub runtime_arn: ::std::option::Option<std::string::String>,
    #[serde(
        rename = "runtimeId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub runtime_id: ::std::option::Option<std::string::String>,
    #[serde(
        rename = "runtimeName",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub runtime_name: ::std::option::Option<std::string::String>,
    #[doc = "Known types include AGENTCORE_RUNTIME and UNKNOWN; consumers must handle unknown values."]
    #[serde(rename = "type")]
    pub type_: std::string::String,
}
#[doc = "`AgentInventoryHarnessHook`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryHarnessHook {
    #[doc = "Known events include BEFORE_INVOCATION, AFTER_INVOCATION, BEFORE_TOOL_CALL, AFTER_TOOL_CALL, and UNKNOWN; consumers must handle unknown values."]
    pub event: std::string::String,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub name: ::std::option::Option<std::string::String>,
    #[serde(
        rename = "targetArn",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub target_arn: ::std::option::Option<std::string::String>,
    #[doc = "Known target types include LAMBDA, SNS, EVENTBRIDGE, NONE, and UNKNOWN; consumers must handle unknown values."]
    #[serde(rename = "targetType")]
    pub target_type: std::string::String,
}
#[doc = "`AgentInventoryHarnessMemory`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryHarnessMemory {
    #[serde(
        rename = "memoryArn",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub memory_arn: ::std::option::Option<std::string::String>,
    #[doc = "Known types include AGENTCORE_MEMORY, MANAGED, DISABLED, and UNKNOWN; consumers must handle unknown values."]
    #[serde(rename = "type")]
    pub type_: std::string::String,
}
#[doc = "`AgentInventoryHarnessModel`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryHarnessModel {
    #[doc = "The custom model endpoint's host only. Credentials, scheme, port, path, query, and fragment are never reported."]
    #[serde(
        rename = "endpointHost",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub endpoint_host: ::std::option::Option<::std::string::String>,
    #[serde(rename = "modelId")]
    pub model_id: std::string::String,
    #[doc = "Known providers include BEDROCK, OPENAI, GEMINI, LITELLM, and UNKNOWN; consumers must handle unknown values."]
    pub provider: std::string::String,
}
#[doc = "`AgentInventoryHarnessTool`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryHarnessTool {
    #[doc = "The remote MCP endpoint's host only. Headers, credentials, scheme, port, path, query, and fragment are never reported."]
    #[serde(
        rename = "endpointHost",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub endpoint_host: ::std::option::Option<::std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub name: ::std::option::Option<std::string::String>,
    #[serde(
        rename = "resourceArn",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub resource_arn: ::std::option::Option<std::string::String>,
    #[doc = "Known types include AGENTCORE_GATEWAY, REMOTE_MCP, AGENTCORE_BROWSER, AGENTCORE_CODE_INTERPRETER, INLINE_FUNCTION, and UNKNOWN; consumers must handle unknown values."]
    #[serde(rename = "type")]
    pub type_: std::string::String,
}
#[doc = "`AgentInventoryHarnessVersion`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryHarnessVersion {
    #[serde(rename = "harnessVersion")]
    pub harness_version: std::string::String,
    pub status: std::string::String,
}
#[doc = "`AgentInventoryInferenceResourceAccess`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryInferenceResourceAccess {
    pub actions: ::std::vec::Vec<std::string::String>,
    #[doc = "Known effects include ALLOW and DENY; consumers must handle unknown effects."]
    pub effect: std::string::String,
    #[serde(rename = "resourceArn")]
    pub resource_arn: std::string::String,
    #[serde(rename = "resourceId")]
    pub resource_id: std::string::String,
    #[doc = "Known types include FOUNDATION_MODEL and INFERENCE_PROFILE; consumers must handle unknown types."]
    #[serde(rename = "resourceType")]
    pub resource_type: std::string::String,
}
#[doc = "`AgentInventoryNeutralFinding`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryNeutralFinding {
    #[doc = "The open capability name whose supported or not-reported evidence produced this finding. A capability reported as notApplicable must not produce a finding."]
    pub capability: std::string::String,
    #[doc = "A harness-neutral open finding code. Known codes include start_not_governed, admission_fails_open, admission_not_verified, entry_unauthenticated, egress_audit_only, unattended_policy_widening, credential_reflection_risk, admin_without_roles, evidence_loss_risk, high_privilege_on_shared_identity, cluster_internal_reachable, network_not_restricted, tool_policy_audit_only, rate_limit_missing, and governance_gap; consumers must handle unknown values."]
    pub code: std::string::String,
    #[doc = "Open, non-secret evidence. Native fields remain driver-owned data."]
    pub evidence: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    #[doc = "A driver-supplied plain-language action that fits this backend."]
    pub fix: std::string::String,
    #[serde(
        rename = "fixDetail",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub fix_detail: ::std::option::Option<AgentInventoryFixDetail>,
    #[doc = "Stable IDs of affected graph nodes."]
    #[serde(rename = "nodeIds")]
    pub node_ids: ::std::vec::Vec<std::string::String>,
    #[doc = "Known severities are info, low, medium, high, and critical; consumers must handle unknown values."]
    pub severity: std::string::String,
    #[doc = "Known states are open, waiting, observing, fixed, and accepted; consumers must handle unknown values."]
    pub state: std::string::String,
    pub summary: std::string::String,
}
#[doc = "`AgentInventoryPolicyEngine`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryPolicyEngine {
    pub name: std::string::String,
    #[doc = "The engine's policies: name, status, and enforcement mode only, never the policy text."]
    #[serde(default, skip_serializing_if = "::std::vec::Vec::is_empty")]
    pub policies: ::std::vec::Vec<AgentInventoryPolicyEngineMember>,
    #[serde(rename = "policyEngineArn")]
    pub policy_engine_arn: std::string::String,
    #[serde(rename = "policyEngineId")]
    pub policy_engine_id: std::string::String,
    pub status: std::string::String,
}
#[doc = "`AgentInventoryPolicyEngineMember`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryPolicyEngineMember {
    #[serde(rename = "enforcementMode")]
    pub enforcement_mode: std::string::String,
    pub name: std::string::String,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub status: ::std::option::Option<std::string::String>,
}
#[doc = "`AgentInventoryResourcePolicySummary`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryResourcePolicySummary {
    #[serde(rename = "callerRestricted")]
    pub caller_restricted: bool,
    pub present: bool,
}
#[doc = "`AgentInventoryRoleInferenceAccess`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryRoleInferenceAccess {
    #[serde(rename = "executionRoleArn")]
    pub execution_role_arn: std::string::String,
    pub resources: ::std::vec::Vec<AgentInventoryInferenceResourceAccess>,
}
#[doc = "`AgentInventoryRuntime`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryRuntime {
    #[serde(rename = "agentRuntimeArn")]
    pub agent_runtime_arn: std::string::String,
    #[serde(rename = "agentRuntimeId")]
    pub agent_runtime_id: std::string::String,
    #[serde(rename = "agentRuntimeName")]
    pub agent_runtime_name: std::string::String,
    #[serde(rename = "agentRuntimeVersion")]
    pub agent_runtime_version: std::string::String,
    #[doc = "Known types include IAM and CUSTOM_JWT; consumers must handle unknown types."]
    #[serde(
        rename = "authorizerType",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub authorizer_type: ::std::option::Option<std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub callers: ::std::option::Option<AgentInventoryRuntimeCallers>,
    pub endpoints: ::std::vec::Vec<AgentInventoryRuntimeEndpoint>,
    #[serde(
        rename = "executionRoleArn",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub execution_role_arn: ::std::option::Option<std::string::String>,
    #[serde(rename = "governanceGaps")]
    pub governance_gaps: ::std::vec::Vec<AgentInventoryGovernanceGap>,
    #[doc = "Known states are ungoverned, closed, governed-tools, and governed; consumers must handle unknown states."]
    #[serde(rename = "governanceState")]
    pub governance_state: std::string::String,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub inference: ::std::option::Option<AgentInventoryRuntimeInference>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub network: ::std::option::Option<AgentInventoryRuntimeNetwork>,
    #[serde(rename = "resourcePolicy")]
    pub resource_policy: AgentInventoryResourcePolicySummary,
    pub status: std::string::String,
    #[doc = "Gateways in the same account whose URL host equals the host of an http(s) URL in the runtime's environment. Only the gateway is named, never a variable name or value. A gateway the runtime reaches through code, parameters or secrets is not listed, so an empty or absent list does not mean the runtime calls none."]
    #[serde(
        rename = "toolGatewayArns",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub tool_gateway_arns: ::std::vec::Vec<std::string::String>,
    #[serde(
        rename = "workloadIdentityArn",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub workload_identity_arn: ::std::option::Option<std::string::String>,
}
#[doc = "`AgentInventoryRuntimeCaller`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryRuntimeCaller {
    #[doc = "The gateway whose role this is, when the route is entryGateway."]
    #[serde(
        rename = "gatewayArn",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub gateway_arn: ::std::option::Option<std::string::String>,
    #[serde(rename = "principalArn")]
    pub principal_arn: std::string::String,
    #[doc = "Known routes are entryGateway (the principal is the role of a gateway that targets this runtime) and direct (any other principal: it reaches the runtime without passing a gateway); consumers must handle unknown routes."]
    pub route: std::string::String,
}
#[doc = "Who may invoke the runtime, as far as the runtime's own authorizer and resource policy state it. Identity policies elsewhere in the account are not read."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryRuntimeCallers {
    #[doc = "Known evaluations are listed (on a runtime that accepts IAM principals, the resource policy denies the whole invoke action family to every principal except those in principals), open (no such denial: any principal that the account's IAM allows may invoke, and none are listed), tokenOnly (a runtime that accepts tokens, not IAM principals, with no caller denial: any holder of an accepted token may invoke) and unknown (the policy could not be read exactly, denies only part of the invoke action family, or denies callers on a token runtime); consumers must handle unknown evaluations."]
    pub evaluation: std::string::String,
    #[doc = "The principals the resource policy excepts from its denial. Empty unless the evaluation is listed."]
    pub principals: ::std::vec::Vec<AgentInventoryRuntimeCaller>,
}
#[doc = "`AgentInventoryRuntimeEndpoint`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryRuntimeEndpoint {
    #[serde(rename = "agentRuntimeEndpointArn")]
    pub agent_runtime_endpoint_arn: std::string::String,
    pub id: std::string::String,
    #[serde(
        rename = "liveVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub live_version: ::std::option::Option<std::string::String>,
    pub name: std::string::String,
    pub status: std::string::String,
    #[serde(
        rename = "targetVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub target_version: ::std::option::Option<std::string::String>,
}
#[doc = "Where the runtime's model calls go, from its configuration. A Governor reports only the names of environment variables whose value is an http(s) URL, with that URL's host when it is safe to report; it never reports a value."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryRuntimeInference {
    pub endpoints: ::std::vec::Vec<AgentInventoryRuntimeInferenceEndpoint>,
    #[doc = "Set by the control plane, not the Governor. Known routes are bedrock, gateway and unknown, or the label of a configured model gateway; consumers must handle unknown routes."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub route: ::std::option::Option<std::string::String>,
}
#[doc = "`AgentInventoryRuntimeInferenceEndpoint`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryRuntimeInferenceEndpoint {
    #[doc = "The URL's host only: no scheme, user information, port, path or query, so no credential can be carried. Absent when the value contains an @ anywhere (it may hold a credential) or does not parse cleanly."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub host: ::std::option::Option<::std::string::String>,
    #[serde(rename = "variableName")]
    pub variable_name: std::string::String,
}
#[doc = "`AgentInventoryRuntimeNetwork`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryRuntimeNetwork {
    #[doc = "Known modes include PUBLIC and VPC; consumers must handle unknown modes."]
    pub mode: std::string::String,
    #[serde(
        rename = "requiresServiceS3Endpoint",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub requires_service_s3_endpoint: ::std::option::Option<bool>,
    #[serde(
        rename = "securityGroupIds",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub security_group_ids: ::std::option::Option<::std::vec::Vec<std::string::String>>,
    #[serde(
        rename = "subnetIds",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub subnet_ids: ::std::option::Option<::std::vec::Vec<std::string::String>>,
}
#[doc = "`AgentInventoryWorkloadIdentity`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AgentInventoryWorkloadIdentity {
    pub name: std::string::String,
    #[serde(rename = "workloadIdentityArn")]
    pub workload_identity_arn: std::string::String,
}
#[doc = "`ApprovalRecord`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct ApprovalRecord {
    #[serde(rename = "apiVersion")]
    pub api_version: ::serde_json::Value,
    pub kind: ::serde_json::Value,
    pub metadata: Metadata,
    pub spec: ApprovalRecordSpec,
    pub status: ResourceStatus,
}
#[doc = "Strict because unknown fields would change signed approval authority."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct ApprovalRecordGrantedDifference {
    pub grant: HeldRunValue,
    pub parameter: std::string::String,
}
#[doc = "Strict because unknown fields would change signed approval authority. Present only on a decision about a held run; every field is then required. A denial must grant nothing: authority validation refuses a denied record with granted differences."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct ApprovalRecordHeldRun {
    #[doc = "The stable control-plane user ID of the deciding user."]
    #[serde(rename = "approverRef")]
    pub approver_ref: std::string::String,
    #[doc = "The exact exceptions granted beyond the envelope, each copied unchanged from the held-run report's grant."]
    #[serde(rename = "grantedDifferences")]
    pub granted_differences: ::std::vec::Vec<ApprovalRecordGrantedDifference>,
    #[serde(rename = "requestDigest")]
    pub request_digest: HeldRunRequestDigest,
    #[doc = "Strict because a held-run approval applies to exactly one start of the held run."]
    #[serde(rename = "singleUse")]
    pub single_use: bool,
    #[doc = "The time by which the Governor must apply the approval to the held run."]
    #[serde(rename = "useBy")]
    pub use_by: std::string::String,
}
#[doc = "Strict because unknown fields would change the canonical signed approval authority."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct ApprovalRecordSigned {
    #[serde(rename = "approvalId")]
    pub approval_id: std::string::String,
    #[serde(rename = "backendRef")]
    pub backend_ref: StrictObjectReference,
    #[doc = "Strict because any other decision value would change signed approval authority."]
    pub decision: ApprovalRecordSignedDecision,
    #[serde(rename = "decisionRequestId")]
    pub decision_request_id: std::string::String,
    #[serde(
        rename = "heldRun",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub held_run: ::std::option::Option<ApprovalRecordHeldRun>,
    #[serde(rename = "notAfter")]
    pub not_after: std::string::String,
    #[serde(rename = "runRef")]
    pub run_ref: StrictObjectReference,
    #[serde(rename = "subjectRef")]
    pub subject_ref: std::string::String,
}
#[doc = "Strict because any other decision value would change signed approval authority."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Copy,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
pub enum ApprovalRecordSignedDecision {
    #[serde(rename = "approved")]
    Approved,
    #[serde(rename = "denied")]
    Denied,
}
impl ::std::fmt::Display for ApprovalRecordSignedDecision {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match *self {
            Self::Approved => f.write_str("approved"),
            Self::Denied => f.write_str("denied"),
        }
    }
}
impl ::std::str::FromStr for ApprovalRecordSignedDecision {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        match value {
            "approved" => Ok(Self::Approved),
            "denied" => Ok(Self::Denied),
            _ => Err("invalid value".into()),
        }
    }
}
impl ::std::convert::TryFrom<&str> for ApprovalRecordSignedDecision {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String> for ApprovalRecordSignedDecision {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
#[doc = "`ApprovalRecordSpec`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct ApprovalRecordSpec {
    pub signature: AuthoritySignature,
    pub signed: ApprovalRecordSigned,
}
#[doc = "`AuthorityReference`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct AuthorityReference {
    #[doc = "A SHA-256 authority digest in `sha256:` followed by 64 lowercase hexadecimal characters."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub digest: ::std::option::Option<::std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub id: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "resourceVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub resource_version: ::std::option::Option<::std::string::String>,
}
#[doc = "`AuthorityRenewRequest`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct AuthorityRenewRequest {
    #[serde(
        rename = "budgetLease",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub budget_lease: ::std::option::Option<AuthorityReference>,
    #[serde(
        rename = "flowGrants",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub flow_grants: ::std::vec::Vec<AuthorityReference>,
    #[serde(
        rename = "policySnapshot",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub policy_snapshot: ::std::option::Option<AuthorityRenewRequestPolicySnapshot>,
}
#[doc = "`AuthorityRenewRequestPolicySnapshot`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct AuthorityRenewRequestPolicySnapshot {
    #[doc = "A SHA-256 authority digest in `sha256:` followed by 64 lowercase hexadecimal characters."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub digest: ::std::option::Option<::std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub id: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "resourceVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub resource_version: ::std::option::Option<::std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub sequence: ::std::option::Option<::std::num::NonZeroU64>,
}
#[doc = "`AuthorityRenewResponse`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AuthorityRenewResponse {
    pub freshness: AuthorityRenewResponseFreshness,
}
#[doc = "Strict because unknown fields would change the canonical signed freshness payload. The signature is Ed25519 over the RFC 8785 JCS canonical UTF-8 bytes of this object with signature excluded, encoded as unpadded base64url; authority that is missing or no longer matches the request is omitted."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AuthorityRenewResponseFreshness {
    #[serde(rename = "backendId")]
    pub backend_id: ::std::string::String,
    #[serde(
        rename = "budgetLease",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub budget_lease: ::std::option::Option<AuthorityRenewResponseFreshnessBudgetLease>,
    #[serde(
        rename = "flowGrants",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub flow_grants: ::std::vec::Vec<AuthorityRenewResponseFreshnessFlowGrantsItem>,
    #[serde(rename = "keyId")]
    pub key_id: std::string::String,
    #[serde(
        rename = "policySnapshot",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub policy_snapshot: ::std::option::Option<AuthorityRenewResponseFreshnessPolicySnapshot>,
    pub signature: std::string::String,
    #[serde(rename = "validForSeconds")]
    pub valid_for_seconds: ::std::num::NonZeroU64,
}
#[doc = "Strict because unknown lease fields would change the signed freshness payload."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AuthorityRenewResponseFreshnessBudgetLease {
    #[doc = "A SHA-256 authority digest in `sha256:` followed by 64 lowercase hexadecimal characters."]
    pub digest: ::std::string::String,
    pub id: ::std::string::String,
}
#[doc = "Strict because unknown grant fields would change the signed freshness payload."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AuthorityRenewResponseFreshnessFlowGrantsItem {
    #[doc = "A SHA-256 authority digest in `sha256:` followed by 64 lowercase hexadecimal characters."]
    pub digest: ::std::string::String,
    pub id: ::std::string::String,
}
#[doc = "Strict because unknown policy fields would change the signed freshness payload."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AuthorityRenewResponseFreshnessPolicySnapshot {
    #[doc = "A SHA-256 authority digest in `sha256:` followed by 64 lowercase hexadecimal characters."]
    pub digest: ::std::string::String,
    pub id: ::std::string::String,
    pub sequence: ::std::num::NonZeroU64,
}
#[doc = "Strict because unknown signature fields could change authority verification. Ed25519 covers the RFC 8785 JSON Canonicalization Scheme UTF-8 bytes of the sibling signed object, excluding this signature object; value is unpadded base64url."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AuthoritySignature {
    pub algorithm: ::serde_json::Value,
    #[serde(rename = "keyId")]
    pub key_id: std::string::String,
    pub value: std::string::String,
}
#[doc = "Strict because unknown resolution fields could select different provider authorization material."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AuthorizationCodeResolveRequest {
    #[serde(rename = "authorizationRequestId")]
    pub authorization_request_id: std::string::String,
    #[serde(rename = "resourceVersion")]
    pub resource_version: std::string::String,
}
#[doc = "Strict because unknown handoff fields could change the subject or provider authorization material the backend receives."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AuthorizationCodeResolveResponse {
    #[serde(rename = "authorizationCode")]
    pub authorization_code: EncryptedAuthorizationMaterial,
    #[serde(rename = "authorizationRequestId")]
    pub authorization_request_id: std::string::String,
    #[serde(rename = "connectionId")]
    pub connection_id: std::string::String,
    #[serde(rename = "pkceVerifier")]
    pub pkce_verifier: EncryptedAuthorizationMaterial,
    #[serde(rename = "subjectRef")]
    pub subject_ref: std::string::String,
}
#[doc = "Strict because unknown request fields could change which connection or subject receives provider authorization material."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AuthorizationRequest {
    #[serde(rename = "apiVersion")]
    pub api_version: ::serde_json::Value,
    pub kind: ::serde_json::Value,
    pub metadata: Metadata,
    pub spec: AuthorizationRequestSpec,
    pub status: AuthorizationRequestStatus,
}
#[doc = "Strict because unknown request fields could change which connection or subject receives provider authorization material."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AuthorizationRequestSpec {
    #[serde(rename = "connectionRef")]
    pub connection_ref: StrictObjectReference,
    #[doc = "Present only when the backend vault owns the provider consent session and callback."]
    #[serde(
        rename = "consentOwner",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub consent_owner: ::std::option::Option<::serde_json::Value>,
    #[serde(
        rename = "identityChecks",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub identity_checks: ::std::option::Option<AuthorizationRequestSpecIdentityChecks>,
    #[doc = "The subject's normalized provider-verified sign-in email, present only for backend-owned consent and only while the connection compares the consenting provider account with it (its sameAsSignIn identity check, on unless the admin turned it off)."]
    #[serde(
        rename = "subjectEmail",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub subject_email: ::std::option::Option<AuthorizationRequestSpecSubjectEmail>,
    #[doc = "The one tenant user this request acts for."]
    #[serde(rename = "subjectRef")]
    pub subject_ref: std::string::String,
}
#[doc = "Strict because the backend holds consent to exactly these checks: the connection's identity checks as the control plane applied them when it created this request, each true or false. Present only for backend-owned consent; the backend refuses a request whose checks are not its connection's, and one that carries subjectEmail while sameAsSignIn is false or lacks it while true. Absent on a request made before these checks existed, which means every check is on."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AuthorizationRequestSpecIdentityChecks {
    #[serde(rename = "accountEmail")]
    pub account_email: bool,
    #[serde(rename = "sameAsSignIn")]
    pub same_as_sign_in: bool,
    #[serde(rename = "verifiedSignInEmail")]
    pub verified_sign_in_email: bool,
}
#[doc = "The subject's normalized provider-verified sign-in email, present only for backend-owned consent and only while the connection compares the consenting provider account with it (its sameAsSignIn identity check, on unless the admin turned it off)."]
#[derive(:: serde :: Serialize, Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[serde(transparent)]
pub struct AuthorizationRequestSpecSubjectEmail(::std::string::String);
impl ::std::ops::Deref for AuthorizationRequestSpecSubjectEmail {
    type Target = ::std::string::String;
    fn deref(&self) -> &::std::string::String {
        &self.0
    }
}
impl ::std::convert::From<AuthorizationRequestSpecSubjectEmail> for ::std::string::String {
    fn from(value: AuthorizationRequestSpecSubjectEmail) -> Self {
        value.0
    }
}
impl ::std::str::FromStr for AuthorizationRequestSpecSubjectEmail {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        if value.chars().count() > 320usize {
            return Err("longer than 320 characters".into());
        }
        if value.chars().count() < 3usize {
            return Err("shorter than 3 characters".into());
        }
        Ok(Self(value.to_string()))
    }
}
impl ::std::convert::TryFrom<&str> for AuthorizationRequestSpecSubjectEmail {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String> for AuthorizationRequestSpecSubjectEmail {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl<'de> ::serde::Deserialize<'de> for AuthorizationRequestSpecSubjectEmail {
    fn deserialize<D>(deserializer: D) -> ::std::result::Result<Self, D::Error>
    where
        D: ::serde::Deserializer<'de>,
    {
        ::std::string::String::deserialize(deserializer)?
            .parse()
            .map_err(|e: self::error::ConversionError| {
                <D::Error as ::serde::de::Error>::custom(e.to_string())
            })
    }
}
#[doc = "`AuthorizationRequestStatus`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct AuthorizationRequestStatus {
    #[doc = "The backend vault's authorization URL. It is present only while this request is waiting for the person."]
    #[serde(
        rename = "authorizationUrl",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub authorization_url: ::std::option::Option<::std::string::String>,
    pub conditions: ::std::vec::Vec<Condition>,
    #[serde(rename = "observedGeneration")]
    pub observed_generation: u64,
    #[doc = "Known values are Pending, AwaitingConfirmation, Confirmed, CodeReceived, Completed and Cancelled; consumers must handle unknown values."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub phase: ::std::option::Option<std::string::String>,
    #[doc = "The backend vault's opaque consent-session reference. It is returned only to the backend and the consent browser, never by the subject read."]
    #[serde(
        rename = "sessionUri",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub session_uri: ::std::option::Option<AuthorizationRequestStatusSessionUri>,
}
#[doc = "The backend vault's opaque consent-session reference. It is returned only to the backend and the consent browser, never by the subject read."]
#[derive(:: serde :: Serialize, Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[serde(transparent)]
pub struct AuthorizationRequestStatusSessionUri(::std::string::String);
impl ::std::ops::Deref for AuthorizationRequestStatusSessionUri {
    type Target = ::std::string::String;
    fn deref(&self) -> &::std::string::String {
        &self.0
    }
}
impl ::std::convert::From<AuthorizationRequestStatusSessionUri> for ::std::string::String {
    fn from(value: AuthorizationRequestStatusSessionUri) -> Self {
        value.0
    }
}
impl ::std::str::FromStr for AuthorizationRequestStatusSessionUri {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        if value.chars().count() > 2048usize {
            return Err("longer than 2048 characters".into());
        }
        if value.chars().count() < 1usize {
            return Err("shorter than 1 characters".into());
        }
        Ok(Self(value.to_string()))
    }
}
impl ::std::convert::TryFrom<&str> for AuthorizationRequestStatusSessionUri {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String> for AuthorizationRequestStatusSessionUri {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl<'de> ::serde::Deserialize<'de> for AuthorizationRequestStatusSessionUri {
    fn deserialize<D>(deserializer: D) -> ::std::result::Result<Self, D::Error>
    where
        D: ::serde::Deserializer<'de>,
    {
        ::std::string::String::deserialize(deserializer)?
            .parse()
            .map_err(|e: self::error::ConversionError| {
                <D::Error as ::serde::de::Error>::custom(e.to_string())
            })
    }
}
#[doc = "`Backend`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct Backend {
    #[serde(rename = "apiVersion")]
    pub api_version: ::serde_json::Value,
    pub kind: ::serde_json::Value,
    pub metadata: Metadata,
    pub spec: BackendSpec,
    pub status: ResourceStatus,
}
#[doc = "`BackendSpec`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct BackendSpec {
    pub capabilities: BackendSpecCapabilities,
    #[serde(rename = "displayName")]
    pub display_name: ::std::string::String,
    #[doc = "Public keys the browser may use to encrypt connection values for this backend. Private key material is never published."]
    #[serde(
        rename = "encryptionKeys",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub encryption_keys: ::std::vec::Vec<BackendSpecEncryptionKeysItem>,
    #[doc = "The opaque authenticated principal this backend currently uses to start runs. It is separate from the backend instance identity and absent until the backend reports it."]
    #[serde(
        rename = "invokerPrincipal",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub invoker_principal: ::std::option::Option<BackendSpecInvokerPrincipal>,
}
#[doc = "`BackendSpecCapabilities`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct BackendSpecCapabilities {
    #[doc = "The systems this backend's driver can provision and use."]
    #[serde(
        rename = "connectionKinds",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub connection_kinds: ::std::vec::Vec<BackendSpecCapabilitiesConnectionKindsItem>,
    #[doc = "How the function that sets up connections can reach the network. Known values are open, no-route, and no-route-with-dns-firewall; consumers must handle unknown values."]
    #[serde(
        rename = "connectionProvisionerNetwork",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub connection_provisioner_network:
        ::std::option::Option<BackendSpecCapabilitiesConnectionProvisionerNetwork>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub driver: ::std::option::Option<BackendSpecCapabilitiesDriver>,
    #[serde(rename = "modelGateway")]
    pub model_gateway: BackendSpecCapabilitiesModelGateway,
    #[serde(rename = "runtimeContainment")]
    pub runtime_containment: BackendSpecCapabilitiesRuntimeContainment,
    #[serde(rename = "supportedFeatures")]
    pub supported_features: ::std::vec::Vec<::std::string::String>,
}
#[doc = "`BackendSpecCapabilitiesConnectionKindsItem`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(untagged)]
pub enum BackendSpecCapabilitiesConnectionKindsItem {
    String(std::string::String),
    Object {
        #[doc = "Each mode's suggested scopes, by mode: they only prefill the admin's choice. A connection asks for the scopes in its own requestedScopes; delegatedAuthorization.scopes is the suggestion for delegated consent."]
        #[serde(
            rename = "defaultScopes",
            default,
            skip_serializing_if = ":: std :: collections :: HashMap::is_empty"
        )]
        default_scopes: ::std::collections::HashMap<
            ::std::string::String,
            ::std::vec::Vec<std::string::String>,
        >,
        #[doc = "Strict because unknown authorization fields could change who owns delegated consent. A backend with a token vault owns consent and returns only its authorization URL and opaque session reference; otherwise the HyperShell API owns the provider callback and PKCE exchange."]
        #[serde(
            rename = "delegatedAuthorization",
            skip_serializing_if = "::std::option::Option::is_none"
        )]
        delegated_authorization: ::std::option::Option<
            BackendSpecCapabilitiesConnectionKindsItemObjectDelegatedAuthorization,
        >,
        kind: std::string::String,
        #[serde(skip_serializing_if = "::std::option::Option::is_none")]
        modes: ::std::option::Option<::std::vec::Vec<std::string::String>>,
        #[doc = "The non-secret values a connection to this system needs besides its secret, such as which site of the system it reaches. A connection request must carry exactly these, by name. Never a credential."]
        #[serde(default, skip_serializing_if = "::std::vec::Vec::is_empty")]
        parameters: ::std::vec::Vec<BackendSpecCapabilitiesConnectionKindsItemObjectParametersItem>,
        #[doc = "Field names only; never values."]
        #[serde(
            rename = "secretFields",
            skip_serializing_if = "::std::option::Option::is_none"
        )]
        secret_fields: ::std::option::Option<::std::vec::Vec<std::string::String>>,
        #[doc = "The recipe tools this backend exposes and each tool's effect. An unlisted tool is treated as high privilege."]
        #[serde(skip_serializing_if = "::std::option::Option::is_none")]
        tools: ::std::option::Option<
            ::std::vec::Vec<BackendSpecCapabilitiesConnectionKindsItemObjectToolsItem>,
        >,
    },
}
impl ::std::convert::From<std::string::String> for BackendSpecCapabilitiesConnectionKindsItem {
    fn from(value: std::string::String) -> Self {
        Self::String(value)
    }
}
#[doc = "Strict because unknown authorization fields could change who owns delegated consent. A backend with a token vault owns consent and returns only its authorization URL and opaque session reference; otherwise the HyperShell API owns the provider callback and PKCE exchange."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(untagged, deny_unknown_fields)]
pub enum BackendSpecCapabilitiesConnectionKindsItemObjectDelegatedAuthorization {
    Variant0 {
        #[doc = "The provider's HTTPS authorization endpoint."]
        #[serde(rename = "authorizationEndpoint")]
        authorization_endpoint: ::std::string::String,
        #[doc = "The connection parameter that contains the customer-owned OAuth application's client ID."]
        #[serde(rename = "clientIdParameter")]
        client_id_parameter: ::std::string::String,
        #[doc = "Fixed provider query parameters. Reserved OAuth and PKCE parameters cannot be declared here."]
        #[serde(
            rename = "queryParameters",
            default,
            skip_serializing_if = ":: std :: collections :: HashMap::is_empty"
        )]
        query_parameters: ::std::collections::HashMap<::std::string::String, ::std::string::String>,
        #[doc = "The fixed scopes requested for this definition."]
        scopes: ::std::vec::Vec<std::string::String>,
    },
    Variant1 {
        #[doc = "The backend's token vault starts, completes, stores and refreshes this person's authorization."]
        owner: ::serde_json::Value,
        #[doc = "The fixed scopes requested through the backend's token vault."]
        scopes: ::std::vec::Vec<std::string::String>,
    },
}
#[doc = "`BackendSpecCapabilitiesConnectionKindsItemObjectParametersItem`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct BackendSpecCapabilitiesConnectionKindsItemObjectParametersItem {
    #[doc = "What the value is, for the person who enters it."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub description: ::std::option::Option<
        BackendSpecCapabilitiesConnectionKindsItemObjectParametersItemDescription,
    >,
    #[doc = "The shape the value must have. Known values are uuid and text; a value of an unknown format is held to the rules for text. Consumers must handle unknown values."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub format: ::std::option::Option<std::string::String>,
    pub name: ::std::string::String,
}
#[doc = "What the value is, for the person who enters it."]
#[derive(:: serde :: Serialize, Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[serde(transparent)]
pub struct BackendSpecCapabilitiesConnectionKindsItemObjectParametersItemDescription(
    ::std::string::String,
);
impl ::std::ops::Deref
    for BackendSpecCapabilitiesConnectionKindsItemObjectParametersItemDescription
{
    type Target = ::std::string::String;
    fn deref(&self) -> &::std::string::String {
        &self.0
    }
}
impl ::std::convert::From<BackendSpecCapabilitiesConnectionKindsItemObjectParametersItemDescription>
    for ::std::string::String
{
    fn from(
        value: BackendSpecCapabilitiesConnectionKindsItemObjectParametersItemDescription,
    ) -> Self {
        value.0
    }
}
impl ::std::str::FromStr
    for BackendSpecCapabilitiesConnectionKindsItemObjectParametersItemDescription
{
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        if value.chars().count() > 256usize {
            return Err("longer than 256 characters".into());
        }
        Ok(Self(value.to_string()))
    }
}
impl ::std::convert::TryFrom<&str>
    for BackendSpecCapabilitiesConnectionKindsItemObjectParametersItemDescription
{
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String>
    for BackendSpecCapabilitiesConnectionKindsItemObjectParametersItemDescription
{
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl<'de> ::serde::Deserialize<'de>
    for BackendSpecCapabilitiesConnectionKindsItemObjectParametersItemDescription
{
    fn deserialize<D>(deserializer: D) -> ::std::result::Result<Self, D::Error>
    where
        D: ::serde::Deserializer<'de>,
    {
        ::std::string::String::deserialize(deserializer)?
            .parse()
            .map_err(|e: self::error::ConversionError| {
                <D::Error as ::serde::de::Error>::custom(e.to_string())
            })
    }
}
#[doc = "Strict because a tool declaration carries only its name and effect classification."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct BackendSpecCapabilitiesConnectionKindsItemObjectToolsItem {
    #[doc = "Strict because every recipe tool must be classified as read, write, or delete."]
    pub action: BackendSpecCapabilitiesConnectionKindsItemObjectToolsItemAction,
    pub name: std::string::String,
}
#[doc = "Strict because every recipe tool must be classified as read, write, or delete."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Copy,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
pub enum BackendSpecCapabilitiesConnectionKindsItemObjectToolsItemAction {
    #[serde(rename = "read")]
    Read,
    #[serde(rename = "write")]
    Write,
    #[serde(rename = "delete")]
    Delete,
}
impl ::std::fmt::Display for BackendSpecCapabilitiesConnectionKindsItemObjectToolsItemAction {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match *self {
            Self::Read => f.write_str("read"),
            Self::Write => f.write_str("write"),
            Self::Delete => f.write_str("delete"),
        }
    }
}
impl ::std::str::FromStr for BackendSpecCapabilitiesConnectionKindsItemObjectToolsItemAction {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        match value {
            "read" => Ok(Self::Read),
            "write" => Ok(Self::Write),
            "delete" => Ok(Self::Delete),
            _ => Err("invalid value".into()),
        }
    }
}
impl ::std::convert::TryFrom<&str>
    for BackendSpecCapabilitiesConnectionKindsItemObjectToolsItemAction
{
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String>
    for BackendSpecCapabilitiesConnectionKindsItemObjectToolsItemAction
{
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
#[doc = "How the function that sets up connections can reach the network. Known values are open, no-route, and no-route-with-dns-firewall; consumers must handle unknown values."]
#[derive(:: serde :: Serialize, Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[serde(transparent)]
pub struct BackendSpecCapabilitiesConnectionProvisionerNetwork(::std::string::String);
impl ::std::ops::Deref for BackendSpecCapabilitiesConnectionProvisionerNetwork {
    type Target = ::std::string::String;
    fn deref(&self) -> &::std::string::String {
        &self.0
    }
}
impl ::std::convert::From<BackendSpecCapabilitiesConnectionProvisionerNetwork>
    for ::std::string::String
{
    fn from(value: BackendSpecCapabilitiesConnectionProvisionerNetwork) -> Self {
        value.0
    }
}
impl ::std::str::FromStr for BackendSpecCapabilitiesConnectionProvisionerNetwork {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        if value.chars().count() > 64usize {
            return Err("longer than 64 characters".into());
        }
        if value.chars().count() < 1usize {
            return Err("shorter than 1 characters".into());
        }
        Ok(Self(value.to_string()))
    }
}
impl ::std::convert::TryFrom<&str> for BackendSpecCapabilitiesConnectionProvisionerNetwork {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String>
    for BackendSpecCapabilitiesConnectionProvisionerNetwork
{
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl<'de> ::serde::Deserialize<'de> for BackendSpecCapabilitiesConnectionProvisionerNetwork {
    fn deserialize<D>(deserializer: D) -> ::std::result::Result<Self, D::Error>
    where
        D: ::serde::Deserializer<'de>,
    {
        ::std::string::String::deserialize(deserializer)?
            .parse()
            .map_err(|e: self::error::ConversionError| {
                <D::Error as ::serde::de::Error>::custom(e.to_string())
            })
    }
}
#[doc = "The driver the Governor runs, as its registration reported it."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct BackendSpecCapabilitiesDriver {
    #[serde(
        rename = "interfaceVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub interface_version: ::std::option::Option<std::string::String>,
    #[doc = "Known kinds include agentcore; consumers must handle unknown kinds."]
    pub kind: std::string::String,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub version: ::std::option::Option<std::string::String>,
}
#[doc = "`BackendSpecCapabilitiesModelGateway`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct BackendSpecCapabilitiesModelGateway {
    pub kind: ::std::string::String,
    #[doc = "Known values are enforced, observed, and none; consumers must handle unknown values."]
    #[serde(rename = "spendLevel")]
    pub spend_level: std::string::String,
}
#[doc = "`BackendSpecCapabilitiesRuntimeContainment`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct BackendSpecCapabilitiesRuntimeContainment {
    pub controls: ::std::vec::Vec<BackendSpecCapabilitiesRuntimeContainmentControlsItem>,
    pub description: ::std::string::String,
}
#[doc = "`BackendSpecCapabilitiesRuntimeContainmentControlsItem`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct BackendSpecCapabilitiesRuntimeContainmentControlsItem {
    pub description: ::std::string::String,
    pub kind: ::std::string::String,
    #[serde(default, skip_serializing_if = "::serde_json::Map::is_empty")]
    pub parameters: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
}
#[doc = "Strict because only the declared public-key fields may be published."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct BackendSpecEncryptionKeysItem {
    #[doc = "What this key does inside a suite: how a value's data key is wrapped or encapsulated to it. The known value is RSA-OAEP-256. Consumers must ignore a key whose algorithm they do not know."]
    pub algorithm: std::string::String,
    #[serde(rename = "keyId")]
    pub key_id: std::string::String,
    #[doc = "The public key as a JWK for the named algorithm. Its members depend on the algorithm; for a known algorithm only its public members are allowed."]
    #[serde(rename = "publicKeyJwk")]
    pub public_key_jwk: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    #[doc = "The encryption suites the backend accepts with this key. The known suite is RSA-OAEP-256+A256GCM; consumers must ignore suites they do not know. Absent on keys published before suites existed."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub suites: ::std::option::Option<::std::vec::Vec<std::string::String>>,
}
#[doc = "The opaque authenticated principal this backend currently uses to start runs. It is separate from the backend instance identity and absent until the backend reports it."]
#[derive(:: serde :: Serialize, Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[serde(transparent)]
pub struct BackendSpecInvokerPrincipal(::std::string::String);
impl ::std::ops::Deref for BackendSpecInvokerPrincipal {
    type Target = ::std::string::String;
    fn deref(&self) -> &::std::string::String {
        &self.0
    }
}
impl ::std::convert::From<BackendSpecInvokerPrincipal> for ::std::string::String {
    fn from(value: BackendSpecInvokerPrincipal) -> Self {
        value.0
    }
}
impl ::std::str::FromStr for BackendSpecInvokerPrincipal {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        if value.chars().count() > 2048usize {
            return Err("longer than 2048 characters".into());
        }
        if value.chars().count() < 1usize {
            return Err("shorter than 1 characters".into());
        }
        Ok(Self(value.to_string()))
    }
}
impl ::std::convert::TryFrom<&str> for BackendSpecInvokerPrincipal {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String> for BackendSpecInvokerPrincipal {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl<'de> ::serde::Deserialize<'de> for BackendSpecInvokerPrincipal {
    fn deserialize<D>(deserializer: D) -> ::std::result::Result<Self, D::Error>
    where
        D: ::serde::Deserializer<'de>,
    {
        ::std::string::String::deserialize(deserializer)?
            .parse()
            .map_err(|e: self::error::ConversionError| {
                <D::Error as ::serde::de::Error>::custom(e.to_string())
            })
    }
}
#[doc = "`BudgetLease`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct BudgetLease {
    #[serde(rename = "apiVersion")]
    pub api_version: ::serde_json::Value,
    pub kind: ::serde_json::Value,
    pub metadata: Metadata,
    pub spec: BudgetLeaseSpec,
    pub status: ResourceStatus,
}
#[doc = "Strict because unknown fields would change the canonical signed budget authority."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct BudgetLeaseSigned {
    #[doc = "The leased amount. It must not exceed cap and must use the same currency."]
    pub amount: Money,
    #[serde(rename = "backendRef")]
    pub backend_ref: StrictObjectReference,
    pub cap: Money,
    #[serde(rename = "leaseId")]
    pub lease_id: std::string::String,
    #[serde(rename = "notAfter")]
    pub not_after: std::string::String,
}
#[doc = "`BudgetLeaseSpec`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct BudgetLeaseSpec {
    pub signature: AuthoritySignature,
    pub signed: BudgetLeaseSigned,
}
#[doc = "`Condition`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct Condition {
    #[serde(default, skip_serializing_if = "::serde_json::Map::is_empty")]
    pub details: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    #[serde(rename = "lastTransitionTime")]
    pub last_transition_time: std::string::String,
    pub reason: ::std::string::String,
    #[doc = "Known values are True, False, and Unknown; consumers must handle unknown values."]
    pub status: std::string::String,
    #[serde(rename = "type")]
    pub type_: ::std::string::String,
}
#[doc = "`Connection`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct Connection {
    #[serde(rename = "apiVersion")]
    pub api_version: ::serde_json::Value,
    pub kind: ::serde_json::Value,
    pub metadata: Metadata,
    pub spec: ConnectionSpec,
    pub status: ConnectionStatus,
}
#[doc = "Strict because unknown connection fields could change credential use by a Governor."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct ConnectionSpec {
    pub authorization: ConnectionSpecAuthorization,
    #[serde(rename = "backendRef")]
    pub backend_ref: StrictObjectReference,
    #[doc = "The system the connection reaches as a lower-case slug. An open set: a system is supported where a backend's driver declares it in its connectionKinds capability."]
    #[serde(rename = "connectionKind")]
    pub connection_kind: ::std::string::String,
    #[doc = "Opaque reference into the backend secret store; never a credential value."]
    #[serde(
        rename = "credentialRef",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub credential_ref: ::std::option::Option<::std::string::String>,
    #[serde(rename = "displayName")]
    pub display_name: ::std::string::String,
    #[doc = "Names this connection among the tenant's connections to the same system: unique per tenant and connectionKind, so several connections to one system stay apart. It never changes once the connection exists; agents bind to the connection by its ID."]
    pub name: ::std::string::String,
    #[doc = "The non-secret values this connection's system needs, by the names its backend declares for the system, such as the site a connection reaches. Never a credential: they are stored and returned with the connection. They are part of what a submitted value is bound to."]
    #[serde(
        default,
        skip_serializing_if = ":: std :: collections :: HashMap::is_empty"
    )]
    pub parameters:
        ::std::collections::HashMap<::std::string::String, ConnectionSpecParametersValue>,
}
#[doc = "Strict because unknown authorization fields could change delegated access."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct ConnectionSpecAuthorization {
    #[serde(
        rename = "identityChecks",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub identity_checks: ::std::option::Option<ConnectionSpecAuthorizationIdentityChecks>,
    #[doc = "Known values are service, the bound agent's own credential with its own identity, which never names a user; and delegated, a user's authorization, which names that contributing user in subjectRef. Consumers must handle unknown values."]
    pub mode: ::std::string::String,
    #[doc = "The scopes the connection's credential asks for, chosen by the admin and asked for exactly, in this order. Each is scope text: printable ASCII without spaces, listed once. Absent on a connection made before admins chose scopes, which uses its backend's defaultScopes for its mode."]
    #[serde(
        rename = "requestedScopes",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub requested_scopes: ::std::option::Option<::std::vec::Vec<::std::string::String>>,
    #[doc = "The contributing user a delegated connection acts for."]
    #[serde(
        rename = "subjectRef",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub subject_ref: ::std::option::Option<::std::string::String>,
}
#[doc = "Strict because each member relaxes how a delegated connection's consenting account is checked. Each check is on unless the admin set it to false. accountEmail: the consenting account must show an email. sameAsSignIn: that email must be the person's sign-in email, which needs the other two checks. verifiedSignInEmail: the person's sign-in email must be verified by their identity provider."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
#[serde(deny_unknown_fields)]
pub struct ConnectionSpecAuthorizationIdentityChecks {
    #[serde(
        rename = "accountEmail",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub account_email: ::std::option::Option<bool>,
    #[serde(
        rename = "sameAsSignIn",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub same_as_sign_in: ::std::option::Option<bool>,
    #[serde(
        rename = "verifiedSignInEmail",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub verified_sign_in_email: ::std::option::Option<bool>,
}
#[doc = "`ConnectionSpecParametersValue`"]
#[derive(:: serde :: Serialize, Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[serde(transparent)]
pub struct ConnectionSpecParametersValue(::std::string::String);
impl ::std::ops::Deref for ConnectionSpecParametersValue {
    type Target = ::std::string::String;
    fn deref(&self) -> &::std::string::String {
        &self.0
    }
}
impl ::std::convert::From<ConnectionSpecParametersValue> for ::std::string::String {
    fn from(value: ConnectionSpecParametersValue) -> Self {
        value.0
    }
}
impl ::std::str::FromStr for ConnectionSpecParametersValue {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        if value.chars().count() > 256usize {
            return Err("longer than 256 characters".into());
        }
        if value.chars().count() < 1usize {
            return Err("shorter than 1 characters".into());
        }
        Ok(Self(value.to_string()))
    }
}
impl ::std::convert::TryFrom<&str> for ConnectionSpecParametersValue {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String> for ConnectionSpecParametersValue {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl<'de> ::serde::Deserialize<'de> for ConnectionSpecParametersValue {
    fn deserialize<D>(deserializer: D) -> ::std::result::Result<Self, D::Error>
    where
        D: ::serde::Deserializer<'de>,
    {
        ::std::string::String::deserialize(deserializer)?
            .parse()
            .map_err(|e: self::error::ConversionError| {
                <D::Error as ::serde::de::Error>::custom(e.to_string())
            })
    }
}
#[doc = "`ConnectionStatus`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct ConnectionStatus {
    #[doc = "The non-secret HTTPS callback URL to register in the external OAuth application for this backend-owned provider."]
    #[serde(
        rename = "authorizationCallbackUrl",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub authorization_callback_url: ::std::option::Option<::std::string::String>,
    pub conditions: ::std::vec::Vec<Condition>,
    #[doc = "Opaque backend reference to the provisioned credential provider; never credential material."]
    #[serde(
        rename = "credentialProviderRef",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub credential_provider_ref: ::std::option::Option<std::string::String>,
    #[serde(rename = "observedGeneration")]
    pub observed_generation: u64,
    #[doc = "Known values are Unverified (backend resources are not ready), AwaitingAuthorization (delegated resources are ready but the named person has not completed consent), Active, Revoking while backend resources are being removed, and Revoked after removal; consumers must handle unknown values."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub phase: ::std::option::Option<std::string::String>,
    #[doc = "Opaque backend reference to the provisioned target."]
    #[serde(
        rename = "targetRef",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub target_ref: ::std::option::Option<std::string::String>,
    #[serde(
        rename = "verifiedIdentity",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub verified_identity: ::std::option::Option<ConnectionStatusVerifiedIdentity>,
}
#[doc = "Strict because the provisioning result may change the connection's usable backend resources."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct ConnectionStatusUpdate {
    #[serde(rename = "resourceVersion")]
    pub resource_version: std::string::String,
    pub status: ConnectionStatusUpdateStatus,
    #[serde(rename = "updateId")]
    pub update_id: std::string::String,
}
#[doc = "Strict because only plain provisioning status and opaque backend references may be reported."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct ConnectionStatusUpdateStatus {
    #[doc = "The non-secret HTTPS callback URL to register in the external OAuth application for this backend-owned provider."]
    #[serde(
        rename = "authorizationCallbackUrl",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub authorization_callback_url: ::std::option::Option<::std::string::String>,
    pub conditions: ::std::vec::Vec<Condition>,
    #[serde(
        rename = "credentialProviderRef",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub credential_provider_ref: ::std::option::Option<std::string::String>,
    #[serde(rename = "observedGeneration")]
    pub observed_generation: u64,
    #[doc = "Includes Revoking while backend resources are being removed and Revoked only after removal completes."]
    pub phase: std::string::String,
    #[serde(
        rename = "targetRef",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub target_ref: ::std::option::Option<std::string::String>,
}
#[doc = "The identity the connection's system confirmed when the backend last verified its credential, kept apart from anything declared."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct ConnectionStatusVerifiedIdentity {
    #[doc = "Whether the system confirmed the scopes; false means the scope is unknown or only declared."]
    #[serde(rename = "scopeVerified")]
    pub scope_verified: bool,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub scopes: ::std::option::Option<::std::vec::Vec<::std::string::String>>,
    #[doc = "Who the system says the credential belongs to."]
    pub subject: std::string::String,
    #[serde(rename = "verifiedAt")]
    pub verified_at: std::string::String,
}
#[doc = "`DiscoveryRequest`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct DiscoveryRequest {
    #[serde(rename = "apiVersion")]
    pub api_version: ::serde_json::Value,
    pub kind: ::serde_json::Value,
    pub metadata: Metadata,
    pub spec: DiscoveryRequestSpec,
    pub status: DiscoveryRequestStatus,
}
#[doc = "Known values are pending, running, done, and failed. Clients accept unknown values."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(transparent)]
pub struct DiscoveryRequestPhase(pub std::string::String);
impl ::std::ops::Deref for DiscoveryRequestPhase {
    type Target = std::string::String;
    fn deref(&self) -> &std::string::String {
        &self.0
    }
}
impl ::std::convert::From<DiscoveryRequestPhase> for std::string::String {
    fn from(value: DiscoveryRequestPhase) -> Self {
        value.0
    }
}
impl ::std::convert::From<std::string::String> for DiscoveryRequestPhase {
    fn from(value: std::string::String) -> Self {
        Self(value)
    }
}
#[doc = "`DiscoveryRequestSpec`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct DiscoveryRequestSpec {
    #[serde(rename = "backendRef")]
    pub backend_ref: ObjectReference,
}
#[doc = "`DiscoveryRequestStatus`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct DiscoveryRequestStatus {
    pub conditions: ::std::vec::Vec<Condition>,
    #[doc = "A plain-language, non-sensitive reason for a failed discovery. Provider error details are not included."]
    #[serde(
        rename = "failureReason",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub failure_reason: ::std::option::Option<std::string::String>,
    #[serde(
        rename = "inventoryReportedAt",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub inventory_reported_at: ::std::option::Option<std::string::String>,
    #[serde(rename = "observedGeneration")]
    pub observed_generation: u64,
    pub phase: DiscoveryRequestPhase,
}
#[doc = "Strict because the browser-encrypted envelope must not admit a plaintext credential field. Version 2: a random data key encrypts the value, and each recipient entry protects that data key for one of the backend's published keys. The value is bound through the authenticated data, which is the RFC 8785 canonical JSON of an object with the members version, suite, keyIds (the recipients' key names in order), backendId, connectionKind, name, mode (the connection's authorization mode), issuedAt, only when the mode is delegated, subjectRef (the user the connection acts for) and, only when the connection has parameters, parameters (the request's parameters object). It therefore decrypts only for that backend, that connection slot, that mode, those parameters and, when delegated, that user, and only while it is fresh. The limits, the freshness window and the suite parameters are in connection-value.json. A value is accepted only for a service connection until a backend can provision a delegated one from a submitted value. Omitted by clients that create connection metadata before collecting a credential."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct EncryptedAuthorizationMaterial {
    #[doc = "The encrypted value with its authentication tag appended, base64url without padding. The length limit follows from maxPlaintextBytes in connection-value.json."]
    pub ciphertext: EncryptedAuthorizationMaterialCiphertext,
    pub format: ::std::string::String,
    #[doc = "When the value was encrypted, in whole seconds since the Unix epoch, from the clock of the device that encrypted it. It is part of the authenticated data, so it cannot be changed afterwards. A value is refused when the checker's clock is more than freshnessSeconds plus clockToleranceSeconds past it, or when it is more than clockToleranceSeconds ahead of the checker's clock. The control plane applies this rule when the value is submitted and the backend applies exactly the same rule on its own clock before it uses the value; the backend's check is the one that counts."]
    #[serde(rename = "issuedAt")]
    pub issued_at: u64,
    #[doc = "The value cipher's nonce, base64url without padding."]
    pub nonce: ::std::string::String,
    pub recipients: ::std::vec::Vec<EncryptedAuthorizationMaterialRecipientsItem>,
    #[doc = "The encryption suite, an open name. The known suite is RSA-OAEP-256+A256GCM: one recipient whose key wraps a random 32-byte data key with RSA-OAEP-256, and the value encrypted with AES-256-GCM under that data key. A value is refused unless the selected backend publishes a key that lists its suite."]
    pub suite: std::string::String,
    pub version: i64,
}
#[doc = "The encrypted value with its authentication tag appended, base64url without padding. The length limit follows from maxPlaintextBytes in connection-value.json."]
#[derive(:: serde :: Serialize, Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[serde(transparent)]
pub struct EncryptedAuthorizationMaterialCiphertext(::std::string::String);
impl ::std::ops::Deref for EncryptedAuthorizationMaterialCiphertext {
    type Target = ::std::string::String;
    fn deref(&self) -> &::std::string::String {
        &self.0
    }
}
impl ::std::convert::From<EncryptedAuthorizationMaterialCiphertext> for ::std::string::String {
    fn from(value: EncryptedAuthorizationMaterialCiphertext) -> Self {
        value.0
    }
}
impl ::std::str::FromStr for EncryptedAuthorizationMaterialCiphertext {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        if value.chars().count() > 21867usize {
            return Err("longer than 21867 characters".into());
        }
        if value.chars().count() < 1usize {
            return Err("shorter than 1 characters".into());
        }
        Ok(Self(value.to_string()))
    }
}
impl ::std::convert::TryFrom<&str> for EncryptedAuthorizationMaterialCiphertext {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String> for EncryptedAuthorizationMaterialCiphertext {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl<'de> ::serde::Deserialize<'de> for EncryptedAuthorizationMaterialCiphertext {
    fn deserialize<D>(deserializer: D) -> ::std::result::Result<Self, D::Error>
    where
        D: ::serde::Deserializer<'de>,
    {
        ::std::string::String::deserialize(deserializer)?
            .parse()
            .map_err(|e: self::error::ConversionError| {
                <D::Error as ::serde::de::Error>::custom(e.to_string())
            })
    }
}
#[doc = "Strict because a recipient entry carries only the protected data key for one published key."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct EncryptedAuthorizationMaterialRecipientsItem {
    #[doc = "The published key's algorithm, such as RSA-OAEP-256."]
    pub algorithm: std::string::String,
    #[doc = "The data key protected for this key, base64url without padding."]
    pub encapsulation: ::std::string::String,
    #[serde(rename = "keyId")]
    pub key_id: std::string::String,
}
#[doc = "Strict because this private delivery contains only its connection identity and opaque encrypted value."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct EncryptedConnectionValue {
    #[serde(rename = "connectionId")]
    pub connection_id: std::string::String,
    #[serde(rename = "encryptedValue")]
    pub encrypted_value: EncryptedConnectionValueEncryptedValue,
}
#[doc = "Strict because the browser-encrypted envelope must not admit a plaintext credential field. Version 2: a random data key encrypts the value, and each recipient entry protects that data key for one of the backend's published keys. The value is bound through the authenticated data, which is the RFC 8785 canonical JSON of an object with the members version, suite, keyIds (the recipients' key names in order), backendId, connectionKind, name, mode (the connection's authorization mode), issuedAt, only when the mode is delegated, subjectRef (the user the connection acts for) and, only when the connection has parameters, parameters (the request's parameters object). It therefore decrypts only for that backend, that connection slot, that mode, those parameters and, when delegated, that user, and only while it is fresh. The limits, the freshness window and the suite parameters are in connection-value.json. A value is accepted only for a service connection until a backend can provision a delegated one from a submitted value. Omitted by clients that create connection metadata before collecting a credential."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct EncryptedConnectionValueEncryptedValue {
    #[doc = "The encrypted value with its authentication tag appended, base64url without padding. The length limit follows from maxPlaintextBytes in connection-value.json."]
    pub ciphertext: EncryptedConnectionValueEncryptedValueCiphertext,
    pub format: ::std::string::String,
    #[doc = "When the value was encrypted, in whole seconds since the Unix epoch, from the clock of the device that encrypted it. It is part of the authenticated data, so it cannot be changed afterwards. A value is refused when the checker's clock is more than freshnessSeconds plus clockToleranceSeconds past it, or when it is more than clockToleranceSeconds ahead of the checker's clock. The control plane applies this rule when the value is submitted and the backend applies exactly the same rule on its own clock before it uses the value; the backend's check is the one that counts."]
    #[serde(rename = "issuedAt")]
    pub issued_at: u64,
    #[doc = "The value cipher's nonce, base64url without padding."]
    pub nonce: ::std::string::String,
    pub recipients: ::std::vec::Vec<EncryptedConnectionValueEncryptedValueRecipientsItem>,
    #[doc = "The encryption suite, an open name. The known suite is RSA-OAEP-256+A256GCM: one recipient whose key wraps a random 32-byte data key with RSA-OAEP-256, and the value encrypted with AES-256-GCM under that data key. A value is refused unless the selected backend publishes a key that lists its suite."]
    pub suite: std::string::String,
    pub version: i64,
}
#[doc = "The encrypted value with its authentication tag appended, base64url without padding. The length limit follows from maxPlaintextBytes in connection-value.json."]
#[derive(:: serde :: Serialize, Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[serde(transparent)]
pub struct EncryptedConnectionValueEncryptedValueCiphertext(::std::string::String);
impl ::std::ops::Deref for EncryptedConnectionValueEncryptedValueCiphertext {
    type Target = ::std::string::String;
    fn deref(&self) -> &::std::string::String {
        &self.0
    }
}
impl ::std::convert::From<EncryptedConnectionValueEncryptedValueCiphertext>
    for ::std::string::String
{
    fn from(value: EncryptedConnectionValueEncryptedValueCiphertext) -> Self {
        value.0
    }
}
impl ::std::str::FromStr for EncryptedConnectionValueEncryptedValueCiphertext {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        if value.chars().count() > 21867usize {
            return Err("longer than 21867 characters".into());
        }
        if value.chars().count() < 1usize {
            return Err("shorter than 1 characters".into());
        }
        Ok(Self(value.to_string()))
    }
}
impl ::std::convert::TryFrom<&str> for EncryptedConnectionValueEncryptedValueCiphertext {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String>
    for EncryptedConnectionValueEncryptedValueCiphertext
{
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl<'de> ::serde::Deserialize<'de> for EncryptedConnectionValueEncryptedValueCiphertext {
    fn deserialize<D>(deserializer: D) -> ::std::result::Result<Self, D::Error>
    where
        D: ::serde::Deserializer<'de>,
    {
        ::std::string::String::deserialize(deserializer)?
            .parse()
            .map_err(|e: self::error::ConversionError| {
                <D::Error as ::serde::de::Error>::custom(e.to_string())
            })
    }
}
#[doc = "Strict because a recipient entry carries only the protected data key for one published key."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct EncryptedConnectionValueEncryptedValueRecipientsItem {
    #[doc = "The published key's algorithm, such as RSA-OAEP-256."]
    pub algorithm: std::string::String,
    #[doc = "The data key protected for this key, base64url without padding."]
    pub encapsulation: ::std::string::String,
    #[serde(rename = "keyId")]
    pub key_id: std::string::String,
}
#[doc = "`EncryptedCredential`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct EncryptedCredential {
    #[serde(
        rename = "credentialId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub credential_id: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "expiresAt",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub expires_at: ::std::option::Option<std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub material: ::std::option::Option<EncryptedCredentialMaterial>,
}
#[doc = "`EncryptedCredentialMaterial`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct EncryptedCredentialMaterial {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub algorithm: ::std::option::Option<::std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub ciphertext: ::std::option::Option<::std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub format: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "keyId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub key_id: ::std::option::Option<::std::string::String>,
}
#[doc = "`FlowGrant`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct FlowGrant {
    #[serde(rename = "apiVersion")]
    pub api_version: ::serde_json::Value,
    pub kind: ::serde_json::Value,
    pub metadata: Metadata,
    pub spec: FlowGrantSpec,
    pub status: ResourceStatus,
}
#[doc = "Strict because unknown fields would change the canonical signed flow authority."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct FlowGrantSigned {
    #[serde(rename = "backendRef")]
    pub backend_ref: StrictObjectReference,
    #[serde(rename = "grantId")]
    pub grant_id: std::string::String,
    #[doc = "The signed launcher tool ceiling keyed by workflow step. Required by admission for a launcher agent and omitted for a direct runtime agent."]
    #[serde(
        rename = "launcherToolsByStep",
        default,
        skip_serializing_if = "::serde_json::Map::is_empty"
    )]
    pub launcher_tools_by_step: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    #[serde(rename = "loopBounds")]
    pub loop_bounds:
        ::std::collections::HashMap<::std::string::String, FlowGrantSignedLoopBoundsValue>,
    #[serde(rename = "notAfter")]
    pub not_after: std::string::String,
    #[serde(rename = "policySequence")]
    pub policy_sequence: ::std::num::NonZeroU64,
    pub principal: FlowGrantSignedPrincipal,
    #[serde(rename = "spendCap")]
    pub spend_cap: Money,
    #[doc = "The signed tool ceiling keyed by workflow step."]
    #[serde(rename = "toolsByStep")]
    pub tools_by_step: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    #[serde(rename = "workflowDigest")]
    pub workflow_digest: std::string::String,
}
#[doc = "Strict because unknown loop-bound fields would change signed traversal authority."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct FlowGrantSignedLoopBoundsValue {
    #[serde(rename = "maxTraversals")]
    pub max_traversals: ::std::num::NonZeroU64,
}
#[doc = "The admitted principal. The documented entry fields do not close its identity shape."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct FlowGrantSignedPrincipal {
    #[doc = "The admitted agent object reference. For a direct runtime agent its id is the runtime ARN; for a launcher agent it is the platform agent id."]
    #[serde(
        rename = "agentRef",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub agent_ref: ::std::option::Option<StrictObjectReference>,
    #[doc = "Opaque harness ids the registered agent may use through its launcher. Omitted for a direct runtime agent."]
    #[serde(
        rename = "allowedHarnesses",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub allowed_harnesses: ::std::option::Option<::std::vec::Vec<std::string::String>>,
    #[doc = "IAM role ARN strings permitted to start the agent through the entry gateway. When an assumed-role caller is matched, any IAM path is ignored; the partition, account, and final role name must match exactly."]
    #[serde(
        rename = "callerPrincipals",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub caller_principals: ::std::vec::Vec<std::string::String>,
    #[doc = "The shared launcher runtime ARN for a registered agent. Omitted for a direct runtime agent."]
    #[serde(
        rename = "launcherRef",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub launcher_ref: ::std::option::Option<StrictObjectReference>,
    #[doc = "The signed-in person who requested this task. It is separate from the backend transport caller."]
    #[serde(
        rename = "userRef",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub user_ref: ::std::option::Option<StrictObjectReference>,
}
#[doc = "`FlowGrantSpec`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct FlowGrantSpec {
    pub signature: AuthoritySignature,
    pub signed: FlowGrantSigned,
}
#[doc = "`GovernorContract`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(transparent)]
pub struct GovernorContract(pub ::serde_json::Map<::std::string::String, ::serde_json::Value>);
impl ::std::ops::Deref for GovernorContract {
    type Target = ::serde_json::Map<::std::string::String, ::serde_json::Value>;
    fn deref(&self) -> &::serde_json::Map<::std::string::String, ::serde_json::Value> {
        &self.0
    }
}
impl ::std::convert::From<GovernorContract>
    for ::serde_json::Map<::std::string::String, ::serde_json::Value>
{
    fn from(value: GovernorContract) -> Self {
        value.0
    }
}
impl ::std::convert::From<::serde_json::Map<::std::string::String, ::serde_json::Value>>
    for GovernorContract
{
    fn from(value: ::serde_json::Map<::std::string::String, ::serde_json::Value>) -> Self {
        Self(value)
    }
}
#[doc = "Harness-neutral identity and reference fields of the caller that started the run. Known field: principal. Values are flat strings so no structured task content can be carried."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct HeldRunCaller {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub principal: ::std::option::Option<std::string::String>,
    #[serde(flatten)]
    pub extra: ::std::collections::HashMap<::std::string::String, ::std::string::String>,
}
#[doc = "Strict because the grant is signed unchanged into an ApprovalRecord and applied by the Governor."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct HeldRunDifference {
    pub allowed: HeldRunValue,
    #[doc = "Stable control-plane user IDs the envelope names as approvers for this difference."]
    pub approvers: ::std::vec::Vec<std::string::String>,
    pub ceiling: HeldRunValue,
    #[doc = "Known values: approvable, aboveCeiling. A held run reports only approvable differences. Clients handle unknown values."]
    pub classification: std::string::String,
    #[doc = "The exact exception an approval adds for this difference: the requested value. The control plane signs it unchanged."]
    pub grant: HeldRunValue,
    #[doc = "The envelope parameter name. Open: parameters are declared by the envelope."]
    pub parameter: std::string::String,
    pub requested: HeldRunValue,
}
#[doc = "Strict because unknown fields would change the meaning of a signed grant."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct HeldRunQuantity {
    #[doc = "Strict because the kind selects how the value is compared with the envelope."]
    pub kind: HeldRunQuantityKind,
    #[doc = "Open unit name, such as a currency code."]
    pub unit: std::string::String,
    #[doc = "A non-negative decimal represented as a string without exponent notation."]
    pub value: std::string::String,
}
#[doc = "Strict because the kind selects how the value is compared with the envelope."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Copy,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
pub enum HeldRunQuantityKind {
    #[serde(rename = "quantity")]
    Quantity,
}
impl ::std::fmt::Display for HeldRunQuantityKind {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match *self {
            Self::Quantity => f.write_str("quantity"),
        }
    }
}
impl ::std::str::FromStr for HeldRunQuantityKind {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        match value {
            "quantity" => Ok(Self::Quantity),
            _ => Err("invalid value".into()),
        }
    }
}
impl ::std::convert::TryFrom<&str> for HeldRunQuantityKind {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String> for HeldRunQuantityKind {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
#[doc = "Strict because no task content, tenant, backend, channel or other undeclared data may ride along with a held-run report. The run ID in the request path is the idempotency key; the tenant and backend come only from the authenticated Governor session."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct HeldRunReport {
    #[serde(rename = "agentRef")]
    pub agent_ref: StrictObjectReference,
    pub caller: HeldRunCaller,
    #[doc = "Each way the start request goes beyond the envelope, in the Governor's order. A run is held only when every difference is approvable; a request with any difference above the ceiling is refused, not held."]
    pub differences: ::std::vec::Vec<HeldRunDifference>,
    #[serde(rename = "holdExpiresAt")]
    pub hold_expires_at: std::string::String,
    #[serde(rename = "requestDigest")]
    pub request_digest: HeldRunRequestDigest,
}
#[doc = "SHA-256 of the held start request, as lowercase hex."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(transparent)]
pub struct HeldRunRequestDigest(pub std::string::String);
impl ::std::ops::Deref for HeldRunRequestDigest {
    type Target = std::string::String;
    fn deref(&self) -> &std::string::String {
        &self.0
    }
}
impl ::std::convert::From<HeldRunRequestDigest> for std::string::String {
    fn from(value: HeldRunRequestDigest) -> Self {
        value.0
    }
}
impl ::std::convert::From<std::string::String> for HeldRunRequestDigest {
    fn from(value: std::string::String) -> Self {
        Self(value)
    }
}
#[doc = "Strict because unknown fields would change the meaning of a signed grant."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct HeldRunSet {
    #[doc = "Strict because the kind selects how the value is compared with the envelope."]
    pub kind: HeldRunSetKind,
    pub values: ::std::vec::Vec<std::string::String>,
}
#[doc = "Strict because the kind selects how the value is compared with the envelope."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Copy,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
pub enum HeldRunSetKind {
    #[serde(rename = "set")]
    Set,
}
impl ::std::fmt::Display for HeldRunSetKind {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match *self {
            Self::Set => f.write_str("set"),
        }
    }
}
impl ::std::str::FromStr for HeldRunSetKind {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        match value {
            "set" => Ok(Self::Set),
            _ => Err("invalid value".into()),
        }
    }
}
impl ::std::convert::TryFrom<&str> for HeldRunSetKind {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String> for HeldRunSetKind {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
#[doc = "`HeldRunValue`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(untagged)]
pub enum HeldRunValue {
    Quantity(HeldRunQuantity),
    Set(HeldRunSet),
}
impl ::std::convert::From<HeldRunQuantity> for HeldRunValue {
    fn from(value: HeldRunQuantity) -> Self {
        Self::Quantity(value)
    }
}
impl ::std::convert::From<HeldRunSet> for HeldRunValue {
    fn from(value: HeldRunSet) -> Self {
        Self::Set(value)
    }
}
#[doc = "`InventoryReport`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct InventoryReport {
    pub inventory: AgentInventory,
    #[serde(
        rename = "requestId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub request_id: ::std::option::Option<std::string::String>,
}
#[doc = "`Metadata`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct Metadata {
    #[serde(
        rename = "createdAt",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub created_at: ::std::option::Option<std::string::String>,
    pub generation: ::std::num::NonZeroU64,
    pub id: ::std::string::String,
    #[serde(
        default,
        skip_serializing_if = ":: std :: collections :: HashMap::is_empty"
    )]
    pub labels: ::std::collections::HashMap<::std::string::String, ::std::string::String>,
    #[serde(rename = "resourceVersion")]
    pub resource_version: ::std::string::String,
    #[serde(
        rename = "updatedAt",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub updated_at: ::std::option::Option<std::string::String>,
}
#[doc = "Strict because unknown monetary fields would change canonical signed spending authority."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Money {
    #[doc = "A non-negative decimal amount represented as a string without exponent notation."]
    pub amount: std::string::String,
    pub currency: std::string::String,
}
#[doc = "`ObjectReference`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct ObjectReference {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub generation: ::std::option::Option<::std::num::NonZeroU64>,
    pub id: ::std::string::String,
    #[serde(
        rename = "resourceVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub resource_version: ::std::option::Option<::std::string::String>,
}
#[doc = "`ProtocolError`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct ProtocolError {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub code: ::std::option::Option<::std::string::String>,
    #[serde(default, skip_serializing_if = "::serde_json::Map::is_empty")]
    pub details: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub reason: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "requestId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub request_id: ::std::option::Option<::std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub retryable: ::std::option::Option<bool>,
}
#[doc = "`RegistrationRequest`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct RegistrationRequest {
    #[serde(
        rename = "backendEncryptionKeys",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub backend_encryption_keys: ::std::vec::Vec<RegistrationRequestBackendEncryptionKeysItem>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub capabilities: ::std::option::Option<RegistrationRequestCapabilities>,
    #[serde(
        rename = "governorVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub governor_version: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "instanceId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub instance_id: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "leaseGeneration",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub lease_generation: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "supportedProtocolVersions",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub supported_protocol_versions: ::std::vec::Vec<::std::string::String>,
    #[serde(
        rename = "supportedResourceApiVersions",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub supported_resource_api_versions: ::std::vec::Vec<::std::string::String>,
}
#[doc = "`RegistrationRequestBackendEncryptionKeysItem`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct RegistrationRequestBackendEncryptionKeysItem {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub algorithm: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "keyId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub key_id: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "publicKeyJwk",
        default,
        skip_serializing_if = "::serde_json::Map::is_empty"
    )]
    pub public_key_jwk: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
}
#[doc = "`RegistrationRequestCapabilities`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct RegistrationRequestCapabilities {
    #[doc = "The systems this backend's driver can verify and use connections for: each item is a system's name alone, or an object describing it."]
    #[serde(
        rename = "connectionKinds",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub connection_kinds: ::std::vec::Vec<RegistrationRequestCapabilitiesConnectionKindsItem>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub driver: ::std::option::Option<RegistrationRequestCapabilitiesDriver>,
    #[serde(
        rename = "modelGateway",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub model_gateway: ::std::option::Option<RegistrationRequestCapabilitiesModelGateway>,
    #[serde(
        rename = "runtimeAdapters",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub runtime_adapters: ::std::vec::Vec<::serde_json::Value>,
    #[serde(
        rename = "runtimeContainment",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub runtime_containment:
        ::std::option::Option<RegistrationRequestCapabilitiesRuntimeContainment>,
    #[serde(
        rename = "supportedFeatures",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub supported_features: ::std::vec::Vec<::std::string::String>,
    #[serde(
        rename = "toolEnforcement",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub tool_enforcement: ::std::option::Option<RegistrationRequestCapabilitiesToolEnforcement>,
    #[serde(
        rename = "webhookSources",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub webhook_sources: ::std::vec::Vec<::serde_json::Value>,
}
#[doc = "`RegistrationRequestCapabilitiesConnectionKindsItem`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(untagged)]
pub enum RegistrationRequestCapabilitiesConnectionKindsItem {
    String(std::string::String),
    Object {
        #[doc = "Each mode's suggested scopes, by mode: they only prefill the admin's choice. A connection asks for the scopes in its own requestedScopes; delegatedAuthorization.scopes is the suggestion for delegated consent."]
        #[serde(
            rename = "defaultScopes",
            default,
            skip_serializing_if = ":: std :: collections :: HashMap::is_empty"
        )]
        default_scopes: ::std::collections::HashMap<
            ::std::string::String,
            ::std::vec::Vec<std::string::String>,
        >,
        #[doc = "Strict because unknown authorization fields could change who owns delegated consent. A backend with a token vault owns consent and returns only its authorization URL and opaque session reference; otherwise the HyperShell API owns the provider callback and PKCE exchange."]
        #[serde(
            rename = "delegatedAuthorization",
            skip_serializing_if = "::std::option::Option::is_none"
        )]
        delegated_authorization: ::std::option::Option<
            RegistrationRequestCapabilitiesConnectionKindsItemObjectDelegatedAuthorization,
        >,
        #[doc = "The system, matching a Connection's connectionKind."]
        kind: std::string::String,
        #[doc = "The authorization modes the driver supports for this system, such as service and delegated."]
        #[serde(skip_serializing_if = "::std::option::Option::is_none")]
        modes: ::std::option::Option<::std::vec::Vec<::std::string::String>>,
        #[doc = "The non-secret values a connection to this system needs besides its secret, such as which site of the system it reaches. A connection request must carry exactly these, by name. Never a credential."]
        #[serde(default, skip_serializing_if = "::std::vec::Vec::is_empty")]
        parameters:
            ::std::vec::Vec<RegistrationRequestCapabilitiesConnectionKindsItemObjectParametersItem>,
        #[doc = "The fields an admin supplies for this system's credential, by names only, such as email and api_token; never values."]
        #[serde(
            rename = "secretFields",
            skip_serializing_if = "::std::option::Option::is_none"
        )]
        secret_fields: ::std::option::Option<::std::vec::Vec<::std::string::String>>,
        #[doc = "The recipe tools this backend exposes and each tool's effect. An unlisted tool is treated as high privilege."]
        #[serde(skip_serializing_if = "::std::option::Option::is_none")]
        tools: ::std::option::Option<
            ::std::vec::Vec<RegistrationRequestCapabilitiesConnectionKindsItemObjectToolsItem>,
        >,
    },
}
impl ::std::convert::From<std::string::String>
    for RegistrationRequestCapabilitiesConnectionKindsItem
{
    fn from(value: std::string::String) -> Self {
        Self::String(value)
    }
}
#[doc = "Strict because unknown authorization fields could change who owns delegated consent. A backend with a token vault owns consent and returns only its authorization URL and opaque session reference; otherwise the HyperShell API owns the provider callback and PKCE exchange."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(untagged, deny_unknown_fields)]
pub enum RegistrationRequestCapabilitiesConnectionKindsItemObjectDelegatedAuthorization {
    Variant0 {
        #[serde(rename = "authorizationEndpoint")]
        authorization_endpoint: ::std::string::String,
        #[serde(rename = "clientIdParameter")]
        client_id_parameter: ::std::string::String,
        #[serde(
            rename = "queryParameters",
            default,
            skip_serializing_if = ":: std :: collections :: HashMap::is_empty"
        )]
        query_parameters: ::std::collections::HashMap<::std::string::String, ::std::string::String>,
        scopes: ::std::vec::Vec<std::string::String>,
    },
    Variant1 {
        owner: ::serde_json::Value,
        scopes: ::std::vec::Vec<std::string::String>,
    },
}
#[doc = "`RegistrationRequestCapabilitiesConnectionKindsItemObjectParametersItem`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct RegistrationRequestCapabilitiesConnectionKindsItemObjectParametersItem {
    #[doc = "What the value is, for the person who enters it."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub description: ::std::option::Option<
        RegistrationRequestCapabilitiesConnectionKindsItemObjectParametersItemDescription,
    >,
    #[doc = "The shape the value must have. Known values are uuid and text; a value of an unknown format is held to the rules for text. Consumers must handle unknown values."]
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub format: ::std::option::Option<std::string::String>,
    pub name: ::std::string::String,
}
#[doc = "What the value is, for the person who enters it."]
#[derive(:: serde :: Serialize, Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[serde(transparent)]
pub struct RegistrationRequestCapabilitiesConnectionKindsItemObjectParametersItemDescription(
    ::std::string::String,
);
impl ::std::ops::Deref
    for RegistrationRequestCapabilitiesConnectionKindsItemObjectParametersItemDescription
{
    type Target = ::std::string::String;
    fn deref(&self) -> &::std::string::String {
        &self.0
    }
}
impl
    ::std::convert::From<
        RegistrationRequestCapabilitiesConnectionKindsItemObjectParametersItemDescription,
    > for ::std::string::String
{
    fn from(
        value: RegistrationRequestCapabilitiesConnectionKindsItemObjectParametersItemDescription,
    ) -> Self {
        value.0
    }
}
impl ::std::str::FromStr
    for RegistrationRequestCapabilitiesConnectionKindsItemObjectParametersItemDescription
{
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        if value.chars().count() > 256usize {
            return Err("longer than 256 characters".into());
        }
        Ok(Self(value.to_string()))
    }
}
impl ::std::convert::TryFrom<&str>
    for RegistrationRequestCapabilitiesConnectionKindsItemObjectParametersItemDescription
{
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String>
    for RegistrationRequestCapabilitiesConnectionKindsItemObjectParametersItemDescription
{
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl<'de> ::serde::Deserialize<'de>
    for RegistrationRequestCapabilitiesConnectionKindsItemObjectParametersItemDescription
{
    fn deserialize<D>(deserializer: D) -> ::std::result::Result<Self, D::Error>
    where
        D: ::serde::Deserializer<'de>,
    {
        ::std::string::String::deserialize(deserializer)?
            .parse()
            .map_err(|e: self::error::ConversionError| {
                <D::Error as ::serde::de::Error>::custom(e.to_string())
            })
    }
}
#[doc = "Strict because a tool declaration carries only its name and effect classification."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct RegistrationRequestCapabilitiesConnectionKindsItemObjectToolsItem {
    #[doc = "Strict because every recipe tool must be classified as read, write, or delete."]
    pub action: RegistrationRequestCapabilitiesConnectionKindsItemObjectToolsItemAction,
    pub name: std::string::String,
}
#[doc = "Strict because every recipe tool must be classified as read, write, or delete."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Copy,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
pub enum RegistrationRequestCapabilitiesConnectionKindsItemObjectToolsItemAction {
    #[serde(rename = "read")]
    Read,
    #[serde(rename = "write")]
    Write,
    #[serde(rename = "delete")]
    Delete,
}
impl ::std::fmt::Display
    for RegistrationRequestCapabilitiesConnectionKindsItemObjectToolsItemAction
{
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match *self {
            Self::Read => f.write_str("read"),
            Self::Write => f.write_str("write"),
            Self::Delete => f.write_str("delete"),
        }
    }
}
impl ::std::str::FromStr
    for RegistrationRequestCapabilitiesConnectionKindsItemObjectToolsItemAction
{
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        match value {
            "read" => Ok(Self::Read),
            "write" => Ok(Self::Write),
            "delete" => Ok(Self::Delete),
            _ => Err("invalid value".into()),
        }
    }
}
impl ::std::convert::TryFrom<&str>
    for RegistrationRequestCapabilitiesConnectionKindsItemObjectToolsItemAction
{
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String>
    for RegistrationRequestCapabilitiesConnectionKindsItemObjectToolsItemAction
{
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
#[doc = "`RegistrationRequestCapabilitiesDriver`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct RegistrationRequestCapabilitiesDriver {
    #[serde(
        rename = "interfaceVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub interface_version: ::std::option::Option<::std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub kind: ::std::option::Option<::std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub version: ::std::option::Option<::std::string::String>,
}
#[doc = "`RegistrationRequestCapabilitiesModelGateway`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct RegistrationRequestCapabilitiesModelGateway {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub kind: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "spendLevel",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub spend_level: ::std::option::Option<::std::string::String>,
}
#[doc = "`RegistrationRequestCapabilitiesRuntimeContainment`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct RegistrationRequestCapabilitiesRuntimeContainment {
    #[serde(default, skip_serializing_if = "::std::vec::Vec::is_empty")]
    pub controls: ::std::vec::Vec<::serde_json::Value>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub description: ::std::option::Option<::std::string::String>,
}
#[doc = "`RegistrationRequestCapabilitiesToolEnforcement`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct RegistrationRequestCapabilitiesToolEnforcement {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub kind: ::std::option::Option<::std::string::String>,
}
#[doc = "`RegistrationResponse`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct RegistrationResponse {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub backend: ::std::option::Option<Backend>,
    #[serde(
        rename = "backendCredential",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub backend_credential: ::std::option::Option<EncryptedCredential>,
    #[serde(
        rename = "backendId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub backend_id: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "leaseDurationSeconds",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub lease_duration_seconds: ::std::option::Option<::std::num::NonZeroU64>,
    #[serde(
        rename = "leaseGeneration",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub lease_generation: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "registrationResourceVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub registration_resource_version: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "selectedProtocolVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub selected_protocol_version: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "selectedResourceApiVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub selected_resource_api_version: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "serverTime",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub server_time: ::std::option::Option<std::string::String>,
    #[serde(
        rename = "sessionId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub session_id: ::std::option::Option<::std::string::String>,
}
#[doc = "`ResourceList`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct ResourceList {
    #[serde(
        rename = "apiVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub api_version: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "continue",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub continue_: ::std::option::Option<::std::string::String>,
    #[serde(default, skip_serializing_if = "::std::vec::Vec::is_empty")]
    pub items: ::std::vec::Vec<::serde_json::Map<::std::string::String, ::serde_json::Value>>,
    #[serde(
        rename = "resourceVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub resource_version: ::std::option::Option<::std::string::String>,
}
#[doc = "`ResourceStatus`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct ResourceStatus {
    pub conditions: ::std::vec::Vec<Condition>,
    #[serde(rename = "observedGeneration")]
    pub observed_generation: u64,
}
#[doc = "Strict because unknown event fields could change the meaning of a Governor control input."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct RunEvent {
    #[serde(rename = "apiVersion")]
    pub api_version: ::serde_json::Value,
    #[serde(rename = "attemptId")]
    pub attempt_id: ::std::string::String,
    #[serde(rename = "eventId")]
    pub event_id: ::std::string::String,
    #[doc = "Strict because any other event type lacks a defined Governor payload interpretation."]
    #[serde(rename = "eventType")]
    pub event_type: RunEventEventType,
    pub kind: ::serde_json::Value,
    #[serde(rename = "occurredAt")]
    pub occurred_at: std::string::String,
    pub payload: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    #[serde(rename = "runRef")]
    pub run_ref: StrictObjectReference,
    pub sequence: ::std::num::NonZeroU64,
}
#[doc = "Strict because unknown batch fields could change ordered event ingestion."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct RunEventBatch {
    #[serde(rename = "attemptId")]
    pub attempt_id: ::std::string::String,
    pub events: ::std::vec::Vec<RunEvent>,
}
#[doc = "`RunEventBatchResponse`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct RunEventBatchResponse {
    #[serde(rename = "acceptedEventIds")]
    pub accepted_event_ids: ::std::vec::Vec<::std::string::String>,
}
#[doc = "Strict because any other event type lacks a defined Governor payload interpretation."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Copy,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
pub enum RunEventEventType {
    #[serde(rename = "step")]
    Step,
    #[serde(rename = "toolCall")]
    ToolCall,
    #[serde(rename = "modelUsage")]
    ModelUsage,
    #[serde(rename = "logChunk")]
    LogChunk,
    #[serde(rename = "output")]
    Output,
    #[serde(rename = "answer")]
    Answer,
}
impl ::std::fmt::Display for RunEventEventType {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match *self {
            Self::Step => f.write_str("step"),
            Self::ToolCall => f.write_str("toolCall"),
            Self::ModelUsage => f.write_str("modelUsage"),
            Self::LogChunk => f.write_str("logChunk"),
            Self::Output => f.write_str("output"),
            Self::Answer => f.write_str("answer"),
        }
    }
}
impl ::std::str::FromStr for RunEventEventType {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        match value {
            "step" => Ok(Self::Step),
            "toolCall" => Ok(Self::ToolCall),
            "modelUsage" => Ok(Self::ModelUsage),
            "logChunk" => Ok(Self::LogChunk),
            "output" => Ok(Self::Output),
            "answer" => Ok(Self::Answer),
            _ => Err("invalid value".into()),
        }
    }
}
impl ::std::convert::TryFrom<&str> for RunEventEventType {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String> for RunEventEventType {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
#[doc = "Strict because unknown fields could change the person-requested task delivered to one authenticated backend. The prompt is user content and is never copied to status, events, errors, or logs."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct RunRequest {
    #[serde(rename = "apiVersion")]
    pub api_version: ::serde_json::Value,
    pub kind: ::serde_json::Value,
    pub metadata: Metadata,
    pub spec: RunRequestSpec,
    pub status: RunRequestStatus,
}
#[doc = "Strict because unknown fields could change the requested task or its authority."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct RunRequestSpec {
    #[serde(rename = "agentRef")]
    pub agent_ref: StrictObjectReference,
    #[serde(rename = "backendRef")]
    pub backend_ref: StrictObjectReference,
    #[serde(
        rename = "flowGrantRef",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub flow_grant_ref: ::std::option::Option<RunRequestSpecFlowGrantRef>,
    #[serde(rename = "launcherRef")]
    pub launcher_ref: StrictObjectReference,
    #[serde(rename = "notAfter")]
    pub not_after: std::string::String,
    pub principal: RunRequestSpecPrincipal,
    #[doc = "User content delivered only to the selected backend and runtime. It is never copied to status, events, errors, or logs."]
    pub prompt: std::string::String,
    #[serde(rename = "spendCap")]
    pub spend_cap: Money,
    #[doc = "The complete requested tool set. It is refused rather than trimmed when any tool is outside the launcher ceiling or agent envelope. An empty set is a prompt-only run: every tool call is refused."]
    pub tools: ::std::vec::Vec<std::string::String>,
}
#[doc = "Strict because only the short-lived grant identity added after authenticated backend preparation may be returned."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct RunRequestSpecFlowGrantRef {
    pub digest: std::string::String,
    pub id: std::string::String,
    #[serde(rename = "resourceVersion")]
    pub resource_version: std::string::String,
}
#[doc = "Strict because only the signed-in person's reference may identify who requested the run."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct RunRequestSpecPrincipal {
    #[serde(rename = "userRef")]
    pub user_ref: StrictObjectReference,
}
#[doc = "Strict because status may carry only non-sensitive lifecycle observations and the requesting person's result."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct RunRequestStatus {
    #[doc = "The exact invoker principal the authenticated backend reported and will use to call the entry gateway."]
    #[serde(
        rename = "callerPrincipal",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub caller_principal: ::std::option::Option<std::string::String>,
    pub conditions: ::std::vec::Vec<Condition>,
    #[doc = "A plain, non-sensitive reason. It never includes the prompt or provider details."]
    #[serde(
        rename = "failureReason",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub failure_reason: ::std::option::Option<std::string::String>,
    #[doc = "The opaque harness ID the backend will bind into the run token. Absent when the request starts a runtime as itself (agentRef equals launcherRef), which has no harness."]
    #[serde(
        rename = "harnessId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub harness_id: ::std::option::Option<std::string::String>,
    #[serde(rename = "observedGeneration")]
    pub observed_generation: u64,
    #[doc = "Known values are Pending, Prepared, Running, Succeeded, Failed, Refused, and Expired; consumers must handle unknown values."]
    pub phase: std::string::String,
    #[serde(
        rename = "runRef",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub run_ref: ::std::option::Option<ObjectReference>,
}
#[doc = "`StatusUpdate`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct StatusUpdate {
    #[serde(
        rename = "resourceVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub resource_version: ::std::option::Option<::std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub status: ::std::option::Option<StatusUpdateStatus>,
    #[serde(
        rename = "updateId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub update_id: ::std::option::Option<::std::string::String>,
}
#[doc = "`StatusUpdateStatus`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct StatusUpdateStatus {
    #[serde(default, skip_serializing_if = "::std::vec::Vec::is_empty")]
    pub conditions: ::std::vec::Vec<Condition>,
    #[doc = "A plain-language, non-sensitive reason for a failed discovery. Provider error details are not included."]
    #[serde(
        rename = "failureReason",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub failure_reason: ::std::option::Option<std::string::String>,
    #[serde(
        rename = "inventoryReportedAt",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub inventory_reported_at: ::std::option::Option<std::string::String>,
    #[serde(
        rename = "observedGeneration",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub observed_generation: ::std::option::Option<u64>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub phase: ::std::option::Option<DiscoveryRequestPhase>,
}
#[doc = "Strict because unknown digest fields would change the meaning of a Governor control input."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct StrictDigest {
    pub algorithm: ::std::string::String,
    pub value: ::std::string::String,
}
#[doc = "Strict because unknown reference fields would change canonical authority or a meaning-sensitive Governor input."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct StrictObjectReference {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub generation: ::std::option::Option<::std::num::NonZeroU64>,
    pub id: ::std::string::String,
    #[serde(
        rename = "resourceVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub resource_version: ::std::option::Option<::std::string::String>,
}
#[doc = " Error types."]
pub mod error {
    #[doc = r" Error from a `TryFrom` or `FromStr` implementation."]
    pub struct ConversionError(::std::borrow::Cow<'static, str>);
    impl ::std::error::Error for ConversionError {}
    impl ::std::fmt::Display for ConversionError {
        fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> Result<(), ::std::fmt::Error> {
            ::std::fmt::Display::fmt(&self.0, f)
        }
    }
    impl ::std::fmt::Debug for ConversionError {
        fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> Result<(), ::std::fmt::Error> {
            ::std::fmt::Debug::fmt(&self.0, f)
        }
    }
    impl From<&'static str> for ConversionError {
        fn from(value: &'static str) -> Self {
            Self(value.into())
        }
    }
    impl From<String> for ConversionError {
        fn from(value: String) -> Self {
            Self(value.into())
        }
    }
}
