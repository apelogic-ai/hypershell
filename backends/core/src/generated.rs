// Generated from contract/governor/v0. Do not edit by hand.
#[doc = "`AgentInventory`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AgentInventory {
    pub findings: ::std::vec::Vec<AgentInventoryFinding>,
    pub gateways: ::std::vec::Vec<AgentInventoryGateway>,
    #[serde(rename = "policyEngines")]
    pub policy_engines: ::std::vec::Vec<AgentInventoryPolicyEngine>,
    pub runtimes: ::std::vec::Vec<AgentInventoryRuntime>,
    #[serde(rename = "workloadIdentities")]
    pub workload_identities: ::std::vec::Vec<AgentInventoryWorkloadIdentity>,
}
#[doc = "`AgentInventoryFinding`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AgentInventoryFinding {
    pub code: AgentInventoryFindingCode,
    pub evidence: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    #[serde(rename = "resourceRef")]
    pub resource_ref: std::string::String,
}
#[doc = "`AgentInventoryFindingCode`"]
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
pub enum AgentInventoryFindingCode {
    #[serde(rename = "gateway.interceptor.missing")]
    GatewayInterceptorMissing,
    #[serde(rename = "gateway.authorizer.none")]
    GatewayAuthorizerNone,
    #[serde(rename = "runtime.resource-policy.unrestricted")]
    RuntimeResourcePolicyUnrestricted,
    #[serde(rename = "gateway.policy-engine.missing")]
    GatewayPolicyEngineMissing,
}
impl ::std::fmt::Display for AgentInventoryFindingCode {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match *self {
            Self::GatewayInterceptorMissing => f.write_str("gateway.interceptor.missing"),
            Self::GatewayAuthorizerNone => f.write_str("gateway.authorizer.none"),
            Self::RuntimeResourcePolicyUnrestricted => {
                f.write_str("runtime.resource-policy.unrestricted")
            }
            Self::GatewayPolicyEngineMissing => f.write_str("gateway.policy-engine.missing"),
        }
    }
}
impl ::std::str::FromStr for AgentInventoryFindingCode {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        match value {
            "gateway.interceptor.missing" => Ok(Self::GatewayInterceptorMissing),
            "gateway.authorizer.none" => Ok(Self::GatewayAuthorizerNone),
            "runtime.resource-policy.unrestricted" => Ok(Self::RuntimeResourcePolicyUnrestricted),
            "gateway.policy-engine.missing" => Ok(Self::GatewayPolicyEngineMissing),
            _ => Err("invalid value".into()),
        }
    }
}
impl ::std::convert::TryFrom<&str> for AgentInventoryFindingCode {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String> for AgentInventoryFindingCode {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
#[doc = "`AgentInventoryGateway`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AgentInventoryGateway {
    #[serde(rename = "authorizerType")]
    pub authorizer_type: std::string::String,
    #[serde(rename = "gatewayArn")]
    pub gateway_arn: std::string::String,
    #[serde(rename = "gatewayId")]
    pub gateway_id: std::string::String,
    pub interceptors: ::std::vec::Vec<AgentInventoryGatewayInterceptor>,
    pub name: std::string::String,
    #[serde(
        rename = "policyEngine",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub policy_engine: ::std::option::Option<AgentInventoryGatewayPolicyEngine>,
    pub status: std::string::String,
    pub targets: ::std::vec::Vec<AgentInventoryGatewayTarget>,
    #[serde(
        rename = "workloadIdentityArn",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub workload_identity_arn: ::std::option::Option<std::string::String>,
}
#[doc = "`AgentInventoryGatewayInterceptor`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AgentInventoryGatewayInterceptor {
    #[serde(rename = "interceptionPoints")]
    pub interception_points: ::std::vec::Vec<std::string::String>,
    #[serde(rename = "lambdaArn")]
    pub lambda_arn: std::string::String,
}
#[doc = "`AgentInventoryGatewayPolicyEngine`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AgentInventoryGatewayPolicyEngine {
    pub arn: std::string::String,
    pub mode: std::string::String,
}
#[doc = "`AgentInventoryGatewayTarget`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AgentInventoryGatewayTarget {
    pub name: std::string::String,
    pub status: std::string::String,
    #[serde(rename = "targetId")]
    pub target_id: std::string::String,
    #[serde(rename = "targetType")]
    pub target_type: std::string::String,
}
#[doc = "`AgentInventoryPolicyEngine`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AgentInventoryPolicyEngine {
    pub name: std::string::String,
    #[serde(rename = "policyEngineArn")]
    pub policy_engine_arn: std::string::String,
    #[serde(rename = "policyEngineId")]
    pub policy_engine_id: std::string::String,
    pub status: std::string::String,
}
#[doc = "`AgentInventoryResourcePolicySummary`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AgentInventoryResourcePolicySummary {
    #[serde(rename = "callerRestricted")]
    pub caller_restricted: bool,
    pub present: bool,
}
#[doc = "`AgentInventoryRuntime`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AgentInventoryRuntime {
    #[serde(rename = "agentRuntimeArn")]
    pub agent_runtime_arn: std::string::String,
    #[serde(rename = "agentRuntimeId")]
    pub agent_runtime_id: std::string::String,
    #[serde(rename = "agentRuntimeName")]
    pub agent_runtime_name: std::string::String,
    #[serde(rename = "agentRuntimeVersion")]
    pub agent_runtime_version: std::string::String,
    pub endpoints: ::std::vec::Vec<AgentInventoryRuntimeEndpoint>,
    #[serde(rename = "resourcePolicy")]
    pub resource_policy: AgentInventoryResourcePolicySummary,
    pub status: std::string::String,
    #[serde(
        rename = "workloadIdentityArn",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub workload_identity_arn: ::std::option::Option<std::string::String>,
}
#[doc = "`AgentInventoryRuntimeEndpoint`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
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
#[doc = "`AgentInventoryWorkloadIdentity`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AgentInventoryWorkloadIdentity {
    pub name: std::string::String,
    #[serde(rename = "workloadIdentityArn")]
    pub workload_identity_arn: std::string::String,
}
#[doc = "`ApprovalRecord`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct ApprovalRecord {
    #[serde(rename = "apiVersion")]
    pub api_version: ::serde_json::Value,
    pub kind: ::serde_json::Value,
    pub metadata: Metadata,
    pub spec: ApprovalRecordSpec,
    pub status: ResourceStatus,
}
#[doc = "`ApprovalRecordSigned`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct ApprovalRecordSigned {
    #[serde(rename = "approvalId")]
    pub approval_id: std::string::String,
    #[serde(rename = "backendRef")]
    pub backend_ref: ObjectReference,
    pub decision: ApprovalRecordSignedDecision,
    #[serde(rename = "decisionRequestId")]
    pub decision_request_id: std::string::String,
    #[serde(rename = "notAfter")]
    pub not_after: std::string::String,
    #[serde(rename = "runRef")]
    pub run_ref: ObjectReference,
    #[serde(rename = "subjectRef")]
    pub subject_ref: std::string::String,
}
#[doc = "`ApprovalRecordSignedDecision`"]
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
#[serde(deny_unknown_fields)]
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
#[serde(deny_unknown_fields)]
pub struct AuthorityRenewResponse {
    pub freshness: AuthorityRenewResponseFreshness,
}
#[doc = "The signature is Ed25519 over the RFC 8785 JCS canonical UTF-8 bytes of this freshness object with signature excluded, encoded as unpadded base64url. Authority that is missing or no longer matches the request is omitted."]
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
#[doc = "`AuthorityRenewResponseFreshnessBudgetLease`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AuthorityRenewResponseFreshnessBudgetLease {
    #[doc = "A SHA-256 authority digest in `sha256:` followed by 64 lowercase hexadecimal characters."]
    pub digest: ::std::string::String,
    pub id: ::std::string::String,
}
#[doc = "`AuthorityRenewResponseFreshnessFlowGrantsItem`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AuthorityRenewResponseFreshnessFlowGrantsItem {
    #[doc = "A SHA-256 authority digest in `sha256:` followed by 64 lowercase hexadecimal characters."]
    pub digest: ::std::string::String,
    pub id: ::std::string::String,
}
#[doc = "`AuthorityRenewResponseFreshnessPolicySnapshot`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AuthorityRenewResponseFreshnessPolicySnapshot {
    #[doc = "A SHA-256 authority digest in `sha256:` followed by 64 lowercase hexadecimal characters."]
    pub digest: ::std::string::String,
    pub id: ::std::string::String,
    pub sequence: ::std::num::NonZeroU64,
}
#[doc = "Ed25519 over the RFC 8785 JSON Canonicalization Scheme UTF-8 bytes of the sibling signed object. The signature object is excluded. The value is unpadded base64url."]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct AuthoritySignature {
    pub algorithm: ::serde_json::Value,
    #[serde(rename = "keyId")]
    pub key_id: std::string::String,
    pub value: std::string::String,
}
#[doc = "`Backend`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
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
#[serde(deny_unknown_fields)]
pub struct BackendSpec {
    pub capabilities: BackendSpecCapabilities,
    #[serde(rename = "displayName")]
    pub display_name: ::std::string::String,
}
#[doc = "`BackendSpecCapabilities`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct BackendSpecCapabilities {
    #[serde(rename = "modelGateway")]
    pub model_gateway: BackendSpecCapabilitiesModelGateway,
    #[serde(rename = "runtimeContainment")]
    pub runtime_containment: BackendSpecCapabilitiesRuntimeContainment,
    #[serde(rename = "supportedFeatures")]
    pub supported_features: ::std::vec::Vec<::std::string::String>,
}
#[doc = "`BackendSpecCapabilitiesModelGateway`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct BackendSpecCapabilitiesModelGateway {
    pub kind: ::std::string::String,
    #[serde(rename = "spendLevel")]
    pub spend_level: BackendSpecCapabilitiesModelGatewaySpendLevel,
}
#[doc = "`BackendSpecCapabilitiesModelGatewaySpendLevel`"]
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
pub enum BackendSpecCapabilitiesModelGatewaySpendLevel {
    #[serde(rename = "enforced")]
    Enforced,
    #[serde(rename = "observed")]
    Observed,
    #[serde(rename = "none")]
    None,
}
impl ::std::fmt::Display for BackendSpecCapabilitiesModelGatewaySpendLevel {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match *self {
            Self::Enforced => f.write_str("enforced"),
            Self::Observed => f.write_str("observed"),
            Self::None => f.write_str("none"),
        }
    }
}
impl ::std::str::FromStr for BackendSpecCapabilitiesModelGatewaySpendLevel {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        match value {
            "enforced" => Ok(Self::Enforced),
            "observed" => Ok(Self::Observed),
            "none" => Ok(Self::None),
            _ => Err("invalid value".into()),
        }
    }
}
impl ::std::convert::TryFrom<&str> for BackendSpecCapabilitiesModelGatewaySpendLevel {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String>
    for BackendSpecCapabilitiesModelGatewaySpendLevel
{
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
#[doc = "`BackendSpecCapabilitiesRuntimeContainment`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct BackendSpecCapabilitiesRuntimeContainment {
    pub controls: ::std::vec::Vec<BackendSpecCapabilitiesRuntimeContainmentControlsItem>,
    pub description: ::std::string::String,
}
#[doc = "`BackendSpecCapabilitiesRuntimeContainmentControlsItem`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct BackendSpecCapabilitiesRuntimeContainmentControlsItem {
    pub description: ::std::string::String,
    pub kind: ::std::string::String,
    #[serde(default, skip_serializing_if = "::serde_json::Map::is_empty")]
    pub parameters: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
}
#[doc = "`BudgetLease`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct BudgetLease {
    #[serde(rename = "apiVersion")]
    pub api_version: ::serde_json::Value,
    pub kind: ::serde_json::Value,
    pub metadata: Metadata,
    pub spec: BudgetLeaseSpec,
    pub status: ResourceStatus,
}
#[doc = "`BudgetLeaseSigned`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct BudgetLeaseSigned {
    #[doc = "The leased amount. It must not exceed cap and must use the same currency."]
    pub amount: Money,
    #[serde(rename = "backendRef")]
    pub backend_ref: ObjectReference,
    pub cap: Money,
    #[serde(rename = "leaseId")]
    pub lease_id: std::string::String,
    #[serde(rename = "notAfter")]
    pub not_after: std::string::String,
}
#[doc = "`BudgetLeaseSpec`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct BudgetLeaseSpec {
    pub signature: AuthoritySignature,
    pub signed: BudgetLeaseSigned,
}
#[doc = "`Condition`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Condition {
    #[serde(default, skip_serializing_if = "::serde_json::Map::is_empty")]
    pub details: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    #[serde(rename = "lastTransitionTime")]
    pub last_transition_time: std::string::String,
    pub reason: ::std::string::String,
    pub status: ConditionStatus,
    #[serde(rename = "type")]
    pub type_: ::std::string::String,
}
#[doc = "`ConditionStatus`"]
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
pub enum ConditionStatus {
    True,
    False,
    Unknown,
}
impl ::std::fmt::Display for ConditionStatus {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match *self {
            Self::True => f.write_str("True"),
            Self::False => f.write_str("False"),
            Self::Unknown => f.write_str("Unknown"),
        }
    }
}
impl ::std::str::FromStr for ConditionStatus {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        match value {
            "True" => Ok(Self::True),
            "False" => Ok(Self::False),
            "Unknown" => Ok(Self::Unknown),
            _ => Err("invalid value".into()),
        }
    }
}
impl ::std::convert::TryFrom<&str> for ConditionStatus {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String> for ConditionStatus {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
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
#[serde(deny_unknown_fields)]
pub struct FlowGrant {
    #[serde(rename = "apiVersion")]
    pub api_version: ::serde_json::Value,
    pub kind: ::serde_json::Value,
    pub metadata: Metadata,
    pub spec: FlowGrantSpec,
    pub status: ResourceStatus,
}
#[doc = "`FlowGrantSigned`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct FlowGrantSigned {
    #[serde(rename = "backendRef")]
    pub backend_ref: ObjectReference,
    #[serde(rename = "grantId")]
    pub grant_id: std::string::String,
    #[serde(rename = "loopBounds")]
    pub loop_bounds:
        ::std::collections::HashMap<::std::string::String, FlowGrantSignedLoopBoundsValue>,
    #[serde(rename = "notAfter")]
    pub not_after: std::string::String,
    #[serde(rename = "policySequence")]
    pub policy_sequence: ::std::num::NonZeroU64,
    #[doc = "The admitted principal. Its exact identity shape remains open."]
    pub principal: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    #[serde(rename = "spendCap")]
    pub spend_cap: Money,
    #[doc = "The signed tool ceiling keyed by workflow step."]
    #[serde(rename = "toolsByStep")]
    pub tools_by_step: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    #[serde(rename = "workflowDigest")]
    pub workflow_digest: std::string::String,
}
#[doc = "`FlowGrantSignedLoopBoundsValue`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct FlowGrantSignedLoopBoundsValue {
    #[serde(rename = "maxTraversals")]
    pub max_traversals: ::std::num::NonZeroU64,
}
#[doc = "`FlowGrantSpec`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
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
#[serde(deny_unknown_fields)]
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
#[doc = "`Money`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Money {
    #[doc = "A non-negative decimal amount represented as a string without exponent notation."]
    pub amount: std::string::String,
    pub currency: std::string::String,
}
#[doc = "`ObjectReference`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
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
    #[serde(
        rename = "connectionKinds",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub connection_kinds: ::std::vec::Vec<::serde_json::Value>,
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
#[serde(deny_unknown_fields)]
pub struct ResourceStatus {
    pub conditions: ::std::vec::Vec<Condition>,
    #[serde(rename = "observedGeneration")]
    pub observed_generation: u64,
}
#[doc = "`RunEvent`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct RunEvent {
    #[serde(rename = "apiVersion")]
    pub api_version: ::serde_json::Value,
    #[serde(rename = "attemptId")]
    pub attempt_id: ::std::string::String,
    #[serde(rename = "eventId")]
    pub event_id: ::std::string::String,
    #[serde(rename = "eventType")]
    pub event_type: RunEventEventType,
    pub kind: ::serde_json::Value,
    #[serde(rename = "occurredAt")]
    pub occurred_at: std::string::String,
    pub payload: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    #[serde(rename = "runRef")]
    pub run_ref: ObjectReference,
    pub sequence: ::std::num::NonZeroU64,
}
#[doc = "`RunEventBatch`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct RunEventBatch {
    #[serde(
        rename = "attemptId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub attempt_id: ::std::option::Option<::std::string::String>,
    #[serde(default, skip_serializing_if = "::std::vec::Vec::is_empty")]
    pub events: ::std::vec::Vec<RunEventBatchEventsItem>,
}
#[doc = "`RunEventBatchEventsItem`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
pub struct RunEventBatchEventsItem {
    #[serde(
        rename = "apiVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub api_version: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "attemptId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub attempt_id: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "eventId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub event_id: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "eventType",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub event_type: ::std::option::Option<::std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub kind: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "occurredAt",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub occurred_at: ::std::option::Option<std::string::String>,
    #[serde(default, skip_serializing_if = "::serde_json::Map::is_empty")]
    pub payload: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    #[serde(
        rename = "runRef",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub run_ref: ::std::option::Option<ObjectReference>,
    pub sequence: ::std::num::NonZeroU64,
}
#[doc = "`RunEventBatchResponse`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct RunEventBatchResponse {
    #[serde(rename = "acceptedEventIds")]
    pub accepted_event_ids: ::std::vec::Vec<::std::string::String>,
}
#[doc = "`RunEventEventType`"]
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
}
impl ::std::fmt::Display for RunEventEventType {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match *self {
            Self::Step => f.write_str("step"),
            Self::ToolCall => f.write_str("toolCall"),
            Self::ModelUsage => f.write_str("modelUsage"),
            Self::LogChunk => f.write_str("logChunk"),
            Self::Output => f.write_str("output"),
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
