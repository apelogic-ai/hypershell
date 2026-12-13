use crate::governance_graph::attach_governance_graph_with_release;
use crate::run_token_settings::{
    RUN_TOKEN_AUDIENCE_ENV, RUN_TOKEN_AUDIENCES_ENV, RunTokenAudienceCardinality,
    RunTokenSettingsError, parse_run_token_settings,
};
use crate::startup::RegistrationSecret;
use aws_sdk_bedrock::Client as BedrockClient;
use aws_sdk_bedrockagentcorecontrol::{
    Client as ControlClient,
    types::{
        ApiSchemaConfiguration, AuthorizerConfiguration, HarnessEnvironmentProvider, HarnessHook,
        HarnessHookTarget, HarnessMemoryConfiguration, HarnessModelConfiguration,
        HarnessToolConfiguration, HttpTargetConfiguration, InferenceTargetConfiguration,
        InterceptorConfiguration, McpTargetConfiguration, NetworkConfiguration,
        PassthroughTargetConfiguration, TargetConfiguration, ToolSchema,
    },
};
use aws_sdk_ec2::Client as Ec2Client;
use aws_sdk_iam::Client as IamClient;
use aws_sdk_lambda::Client as LambdaClient;
use hypershell_governor_core::generated::{
    AgentInventory, AgentInventoryAgentCoreResource, AgentInventoryCredentialProvider,
    AgentInventoryFinding, AgentInventoryGateway, AgentInventoryGatewayCaller,
    AgentInventoryGatewayCallers, AgentInventoryGatewayInterceptor,
    AgentInventoryGatewayInterceptorSlot, AgentInventoryGatewayInterceptorSlots,
    AgentInventoryGatewayPolicyEngine, AgentInventoryGatewayRateLimit,
    AgentInventoryGatewayRateLimitValue, AgentInventoryGatewayRoutingAction,
    AgentInventoryGatewayRoutingRule, AgentInventoryGatewayRoutingRulePrincipalsItem,
    AgentInventoryGatewayTarget, AgentInventoryGatewayTargetDetail, AgentInventoryGovernanceGap,
    AgentInventoryHarness, AgentInventoryHarnessEndpoint, AgentInventoryHarnessEnvironment,
    AgentInventoryHarnessHook, AgentInventoryHarnessMemory, AgentInventoryHarnessModel,
    AgentInventoryHarnessTool, AgentInventoryHarnessVersion, AgentInventoryInferenceResourceAccess,
    AgentInventoryPolicyEngine, AgentInventoryPolicyEngineMember,
    AgentInventoryResourcePolicySummary, AgentInventoryRoleInferenceAccess, AgentInventoryRuntime,
    AgentInventoryRuntimeCaller, AgentInventoryRuntimeCallers, AgentInventoryRuntimeEndpoint,
    AgentInventoryRuntimeInference, AgentInventoryRuntimeInferenceEndpoint,
    AgentInventoryRuntimeNetwork, AgentInventoryWorkloadIdentity, DiscoveryRequest,
    DiscoveryRequestPhase, InventoryReport, ResourceList, StatusUpdate, StatusUpdateStatus,
};
use reqwest::{Client as HttpClient, RequestBuilder, Url};
use serde_json::{Map, Value, json};
use std::{
    collections::{HashMap, HashSet},
    error::Error,
    fmt,
    future::Future,
    time::Duration,
};

pub const GATEWAY_INTERCEPTOR_UNAPPROVED: &str = "gateway.interceptor.unapproved";
pub const GATEWAY_AUTHORIZER_NONE: &str = "gateway.authorizer.none";
pub const RUNTIME_RESOURCE_POLICY_UNRESTRICTED: &str = "runtime.resource-policy.unrestricted";
pub const RUNTIME_NETWORK_PUBLIC: &str = "runtime.network.public";
pub const RUNTIME_NETWORK_EVIDENCE_MISSING: &str = "runtime.network.evidence-missing";
pub const RUNTIME_NETWORK_SHARED_GOVERNED_VPC: &str = "runtime.network.shared-governed-vpc";
pub const CONNECTION_PROVISIONER_NETWORK_OPEN: &str = "connection.provisioner.network.open";
pub const GATEWAY_POLICY_ENFORCEMENT_LOG_ONLY: &str = "gateway.policy-enforcement.log-only";
pub const GATEWAY_POLICY_ENFORCEMENT_EVIDENCE_MISSING: &str =
    "gateway.policy-enforcement.evidence-missing";
pub const POLICY_ENFORCEMENT_LOG_ONLY: &str = "policy.enforcement.log-only";
pub const POLICY_ENFORCEMENT_EVIDENCE_MISSING: &str = "policy.enforcement.evidence-missing";
pub const INVENTORY_EVIDENCE_MISSING: &str = "inventory.evidence-missing";
pub const GATEWAY_RATE_LIMITS_NONE: &str = "gateway.rate-limits.none";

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
const POLICY_WRONG_ENTRY_ROLE: &str =
    "The caller deny does not name the entry gateway role as its only exception.";
const POLICY_NO_ENTRY_GATEWAY: &str = "No governed entry gateway targets this runtime.";
const TOOL_GATEWAY_URL_ENV: &str = "HYPERSHELL_GATEWAY_URL";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
// There is no "could not be read" status: every read in a scan either succeeds or stops the scan, so a signal
// is always evaluated from data that was read. A shape that proves no boundary is a Fail with a plain reason.
enum GovernanceSignalStatus {
    Pass,
    Fail,
}

#[derive(Clone, Debug)]
struct GovernanceSignal {
    status: GovernanceSignalStatus,
    evidence: Map<String, Value>,
    summary: Option<String>,
}

impl GovernanceSignal {
    fn new(status: GovernanceSignalStatus, evidence: Value) -> Self {
        Self {
            status,
            evidence: evidence.as_object().cloned().unwrap_or_else(Map::new),
            summary: None,
        }
    }
}

#[derive(Clone, Debug)]
struct GovernanceSignals {
    entry_boundary: GovernanceSignal,
    runtime_authorizer: GovernanceSignal,
    tool_gateway: GovernanceSignal,
    tool_authorizer: GovernanceSignal,
    network: GovernanceSignal,
    credentials: GovernanceSignal,
}

struct GovernanceAssessment {
    state: String,
    gaps: Vec<AgentInventoryGovernanceGap>,
}

#[derive(Clone, Debug)]
struct RuntimeGovernanceEvidence {
    runtime_authorizer: Option<AuthorizerConfiguration>,
    tool_gateway_url: Option<String>,
    network: GovernanceSignal,
    // Hosts of the http(s) URLs in the runtime's environment; no variable name or value is kept.
    url_hosts: Vec<String>,
}

#[derive(Clone, Debug)]
struct GatewayGovernanceEvidence {
    gateway_url: Option<String>,
    tool_gateway: GovernanceSignal,
    authorizer: GovernanceSignal,
    credentials: GovernanceSignal,
}

fn runtime_authorizer_type(authorizer: Option<&AuthorizerConfiguration>) -> String {
    match authorizer {
        None => "IAM",
        Some(AuthorizerConfiguration::CustomJwtAuthorizer(_)) => "CUSTOM_JWT",
        Some(_) => "UNKNOWN",
    }
    .to_owned()
}

fn runtime_network(
    configuration: Option<&NetworkConfiguration>,
) -> Option<AgentInventoryRuntimeNetwork> {
    configuration.map(|configuration| {
        let vpc = configuration.network_mode_config();
        AgentInventoryRuntimeNetwork {
            mode: configuration.network_mode().as_str().to_owned(),
            requires_service_s3_endpoint: vpc.and_then(|vpc| vpc.require_service_s3_endpoint()),
            security_group_ids: vpc.map(|vpc| vpc.security_groups().to_vec()),
            subnet_ids: vpc.map(|vpc| vpc.subnets().to_vec()),
        }
    })
}

fn endpoint_host(endpoint: &str) -> Option<String> {
    Url::parse(endpoint)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
}

fn passthrough_runtime_arn(
    target: &PassthroughTargetConfiguration,
    runtimes: &[AgentInventoryRuntime],
) -> Option<String> {
    let endpoint = Url::parse(target.endpoint()).ok()?;
    if endpoint.scheme() != "https"
        || !endpoint.username().is_empty()
        || endpoint.password().is_some()
        || endpoint.port().is_some()
        || endpoint.query().is_some()
        || endpoint.fragment().is_some()
    {
        return None;
    }
    let endpoint_host = endpoint.host_str()?;

    let mut path = endpoint.path_segments()?;
    if path.next() != Some("runtimes") {
        return None;
    }
    let endpoint_runtime_id = path.next()?;
    if endpoint_runtime_id.is_empty() || path.next().is_some() {
        return None;
    }

    let parameters = target.static_query_parameters()?;
    let endpoint_account = parameters.get("accountId")?;
    let endpoint_qualifier = parameters.get("qualifier").map(String::as_str);
    if endpoint_account.is_empty() || endpoint_qualifier == Some("") {
        return None;
    }

    let mut matched = None;
    for runtime in runtimes {
        let mut arn = runtime.agent_runtime_arn.splitn(6, ':');
        if arn.next() != Some("arn") {
            continue;
        }
        let Some(partition) = arn.next().filter(|partition| !partition.is_empty()) else {
            continue;
        };
        if arn.next() != Some("bedrock-agentcore") {
            continue;
        }
        let Some(region) = arn.next().filter(|region| !region.is_empty()) else {
            continue;
        };
        let Some(account) = arn.next().filter(|account| !account.is_empty()) else {
            continue;
        };
        let Some(arn_runtime_id) = arn
            .next()
            .and_then(|resource| resource.strip_prefix("runtime/"))
        else {
            continue;
        };
        let dns_suffix = match partition {
            "aws" | "aws-us-gov" => "amazonaws.com",
            "aws-cn" => "amazonaws.com.cn",
            _ => continue,
        };
        let expected_host = format!("bedrock-agentcore.{region}.{dns_suffix}");
        if arn_runtime_id.is_empty()
            || arn_runtime_id.contains('/')
            || endpoint_host != expected_host
            || account != endpoint_account
            || arn_runtime_id != endpoint_runtime_id
            || runtime.agent_runtime_id != endpoint_runtime_id
            || endpoint_qualifier.is_some_and(|qualifier| {
                !runtime
                    .endpoints
                    .iter()
                    .any(|endpoint| endpoint.name == qualifier)
            })
        {
            continue;
        }
        if matched.is_some() {
            return None;
        }
        matched = Some(runtime.agent_runtime_arn.clone());
    }
    matched
}

fn schema_source(configuration: &ApiSchemaConfiguration) -> String {
    match configuration {
        ApiSchemaConfiguration::InlinePayload(_) => "INLINE",
        ApiSchemaConfiguration::S3(_) => "S3",
        _ => "UNKNOWN",
    }
    .to_owned()
}

/// How many tools a target defines, counted only from definitions held inline in its configuration: a Lambda
/// target's tool list, or the operations of an inline JSON OpenAPI or Smithy schema. Definitions elsewhere (S3) or
/// in a form not parsed here (YAML) give `None`: unknown, never zero. The payload is only counted, never kept.
fn inline_tool_count(configuration: &TargetConfiguration) -> Option<u64> {
    const HTTP_METHODS: [&str; 8] = [
        "get", "put", "post", "delete", "options", "head", "patch", "trace",
    ];
    let inline_json = |schema: &ApiSchemaConfiguration| match schema {
        ApiSchemaConfiguration::InlinePayload(payload) => {
            serde_json::from_str::<Value>(payload).ok()
        }
        _ => None,
    };
    let count = match configuration {
        TargetConfiguration::Mcp(McpTargetConfiguration::Lambda(lambda)) => {
            match lambda.tool_schema()? {
                ToolSchema::InlinePayload(tools) => tools.len(),
                _ => return None,
            }
        }
        TargetConfiguration::Mcp(McpTargetConfiguration::OpenApiSchema(schema)) => {
            inline_json(schema)?
                .get("paths")?
                .as_object()?
                .values()
                .filter_map(Value::as_object)
                .map(|path| {
                    path.keys()
                        .filter(|key| HTTP_METHODS.contains(&key.as_str()))
                        .count()
                })
                .sum()
        }
        TargetConfiguration::Mcp(McpTargetConfiguration::SmithyModel(schema)) => {
            inline_json(schema)?
                .get("shapes")?
                .as_object()?
                .values()
                .filter(|shape| shape.get("type").and_then(Value::as_str) == Some("operation"))
                .count()
        }
        _ => return None,
    };
    u64::try_from(count).ok()
}

fn target_detail(
    configuration: Option<&TargetConfiguration>,
    runtimes: &[AgentInventoryRuntime],
) -> Option<AgentInventoryGatewayTargetDetail> {
    let configuration = configuration?;
    let mut detail = AgentInventoryGatewayTargetDetail {
        connector_id: None,
        connector_version: None,
        endpoint_host: None,
        kind: "UNKNOWN".to_owned(),
        lambda_arn: None,
        qualifier: None,
        rest_api_id: None,
        runtime_arn: None,
        schema_source: None,
        stage: None,
    };
    match configuration {
        TargetConfiguration::Http(configuration) => match configuration {
            HttpTargetConfiguration::AgentcoreRuntime(runtime) => {
                detail.kind = "AGENTCORE_RUNTIME".to_owned();
                detail.runtime_arn = Some(runtime.arn().to_owned());
                detail.qualifier = runtime.qualifier().map(str::to_owned);
                detail.schema_source = runtime
                    .schema()
                    .and_then(|schema| schema.source())
                    .map(schema_source);
            }
            HttpTargetConfiguration::Connector(connector) => {
                detail.kind = "HTTP_CONNECTOR".to_owned();
                detail.connector_id = connector
                    .source()
                    .map(|source| source.connector_id().to_owned());
            }
            HttpTargetConfiguration::Passthrough(endpoint) => {
                detail.kind = "HTTP_ENDPOINT".to_owned();
                detail.endpoint_host = endpoint_host(endpoint.endpoint());
                detail.qualifier = endpoint
                    .static_query_parameters()
                    .and_then(|parameters| parameters.get("qualifier"))
                    .cloned();
                detail.runtime_arn = passthrough_runtime_arn(endpoint, runtimes);
                detail.schema_source = endpoint
                    .schema()
                    .and_then(|schema| schema.source())
                    .map(schema_source);
            }
            _ => detail.kind = "HTTP_UNKNOWN".to_owned(),
        },
        TargetConfiguration::Inference(configuration) => match configuration {
            InferenceTargetConfiguration::Connector(connector) => {
                detail.kind = "INFERENCE_CONNECTOR".to_owned();
                detail.connector_id = connector
                    .source()
                    .map(|source| source.connector_id().to_owned());
            }
            InferenceTargetConfiguration::Provider(provider) => {
                detail.kind = "INFERENCE_PROVIDER".to_owned();
                detail.endpoint_host = endpoint_host(provider.endpoint());
            }
            _ => detail.kind = "INFERENCE_UNKNOWN".to_owned(),
        },
        TargetConfiguration::Mcp(configuration) => match configuration {
            McpTargetConfiguration::ApiGateway(api) => {
                detail.kind = "API_GATEWAY".to_owned();
                detail.rest_api_id = Some(api.rest_api_id().to_owned());
                detail.stage = Some(api.stage().to_owned());
            }
            McpTargetConfiguration::Connector(connector) => {
                detail.kind = "MCP_CONNECTOR".to_owned();
                if let Some(source) = connector.source() {
                    detail.connector_id = Some(source.connector_id().to_owned());
                    detail.connector_version = source.version().map(str::to_owned);
                }
            }
            McpTargetConfiguration::Lambda(lambda) => {
                detail.kind = "LAMBDA".to_owned();
                detail.lambda_arn = Some(lambda.lambda_arn().to_owned());
            }
            McpTargetConfiguration::McpServer(server) => {
                detail.kind = "MCP_SERVER".to_owned();
                detail.endpoint_host = endpoint_host(server.endpoint());
            }
            McpTargetConfiguration::OpenApiSchema(schema) => {
                detail.kind = "OPENAPI".to_owned();
                detail.schema_source = Some(schema_source(schema));
            }
            McpTargetConfiguration::SmithyModel(schema) => {
                detail.kind = "SMITHY".to_owned();
                detail.schema_source = Some(schema_source(schema));
            }
            _ => detail.kind = "MCP_UNKNOWN".to_owned(),
        },
        _ => {}
    }
    Some(detail)
}

fn credential_provider_arn(
    provider: &aws_sdk_bedrockagentcorecontrol::types::CredentialProvider,
) -> Option<&str> {
    use aws_sdk_bedrockagentcorecontrol::types::CredentialProvider;
    match provider {
        CredentialProvider::ApiKeyCredentialProvider(provider) => Some(provider.provider_arn()),
        CredentialProvider::OauthCredentialProvider(provider) => Some(provider.provider_arn()),
        _ => None,
    }
}

fn assess_governance(signals: GovernanceSignals) -> GovernanceAssessment {
    let entry_gaps = [
        governance_gap(
            signals.entry_boundary,
            "entry-boundary",
            "The resource policy admits callers outside the governed entry path.",
        ),
        governance_gap(
            signals.runtime_authorizer,
            "runtime-authorizer",
            "The runtime authorizer does not accept only run tokens.",
        ),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>();
    if !entry_gaps.is_empty() {
        return GovernanceAssessment {
            state: "ungoverned".to_owned(),
            gaps: entry_gaps,
        };
    }

    let tool_gaps = [
        governance_gap(
            signals.tool_gateway,
            "tool-gateway",
            "The agent does not use a governed tool gateway.",
        ),
        governance_gap(
            signals.tool_authorizer,
            "tool-authorizer",
            "The tool gateway authorizer does not accept only run tokens.",
        ),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>();
    if !tool_gaps.is_empty() {
        return GovernanceAssessment {
            state: "closed".to_owned(),
            gaps: tool_gaps,
        };
    }

    let full_gaps = [
        governance_gap(
            signals.network,
            "network",
            "The agent uses public network mode.",
        ),
        governance_gap(
            signals.credentials,
            "direct-credential",
            "A tool target has a direct credential attached.",
        ),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>();
    if !full_gaps.is_empty() {
        return GovernanceAssessment {
            state: "governed-tools".to_owned(),
            gaps: full_gaps,
        };
    }

    GovernanceAssessment {
        state: "governed".to_owned(),
        gaps: Vec::new(),
    }
}

fn governance_gap(
    signal: GovernanceSignal,
    kind: &'static str,
    failure_summary: &'static str,
) -> Option<AgentInventoryGovernanceGap> {
    let default_summary = match signal.status {
        GovernanceSignalStatus::Pass => return None,
        GovernanceSignalStatus::Fail => failure_summary,
    };
    Some(AgentInventoryGovernanceGap {
        kind: kind.to_owned(),
        summary: signal.summary.unwrap_or_else(|| default_summary.to_owned()),
        evidence: signal.evidence,
    })
}

#[cfg(test)]
impl GovernanceSignals {
    fn from_fixture(signals: &[String; 6]) -> Self {
        fn fixture_signal(value: &str, index: usize) -> GovernanceSignal {
            let status = match value {
                "pass" => GovernanceSignalStatus::Pass,
                "fail" => GovernanceSignalStatus::Fail,
                other => panic!("unknown fixture signal {other}"),
            };
            GovernanceSignal::new(status, json!({ "fixtureSignal": index, "status": value }))
        }

        Self {
            entry_boundary: fixture_signal(&signals[0], 0),
            runtime_authorizer: fixture_signal(&signals[1], 1),
            tool_gateway: fixture_signal(&signals[2], 2),
            tool_authorizer: fixture_signal(&signals[3], 3),
            network: fixture_signal(&signals[4], 4),
            credentials: fixture_signal(&signals[5], 5),
        }
    }
}

fn authorizer_signal(
    authorizer: Option<&AuthorizerConfiguration>,
    interceptor: Option<&InterceptorVerification>,
) -> GovernanceSignal {
    let Some(authorizer) = authorizer else {
        return GovernanceSignal::new(GovernanceSignalStatus::Fail, json!({ "configured": false }));
    };
    let Ok(jwt) = authorizer.as_custom_jwt_authorizer() else {
        return non_jwt_authorizer_signal();
    };
    let discovery_url_present = !jwt.discovery_url().trim().is_empty();
    let audience_count = jwt
        .allowed_audience()
        .iter()
        .filter(|audience| !audience.trim().is_empty())
        .count();
    let expected_discovery_url = interceptor
        .and_then(|verification| verification.run_token_issuer.as_deref())
        .map(|issuer| {
            format!(
                "{}/.well-known/openid-configuration",
                issuer.trim_end_matches('/')
            )
        });
    let audience_matches = interceptor.is_some_and(|verification| {
        audience_count == 1
            && verification.run_token_audiences.iter().any(|expected| {
                jwt.allowed_audience()
                    .iter()
                    .any(|actual| actual == expected)
            })
    });
    let settings_error = interceptor.and_then(|verification| verification.run_token_settings_error);
    let audience_configuration_conflict = settings_error == Some(RunTokenSettingsError::Conflict);
    let expected_readable = expected_discovery_url.is_some()
        && interceptor.is_some_and(|verification| {
            verification.approved
                && !verification.run_token_audiences.is_empty()
                && verification.run_token_settings_error.is_none()
        });
    let matches_run_tokens = expected_readable
        && expected_discovery_url.as_deref() == Some(jwt.discovery_url())
        && audience_matches;
    let mut signal = GovernanceSignal::new(
        if discovery_url_present && matches_run_tokens {
            GovernanceSignalStatus::Pass
        } else {
            GovernanceSignalStatus::Fail
        },
        json!({
            "configured": true,
            "discoveryUrlPresent": discovery_url_present,
            "allowedAudienceCount": audience_count,
            "expectedRunTokenConfigurationReadable": expected_readable,
            "matchesRunTokenConfiguration": matches_run_tokens,
            "settingsError": settings_error.map(RunTokenSettingsError::as_str),
            "conflictingVariables": audience_configuration_conflict.then_some([
                RUN_TOKEN_AUDIENCE_ENV,
                RUN_TOKEN_AUDIENCES_ENV,
            ]),
        }),
    );
    if audience_configuration_conflict {
        signal.summary = Some(
            "The run-token audience configuration has conflicting singular and plural values."
                .to_owned(),
        );
    } else if !expected_readable {
        let approved = interceptor.is_some_and(|verification| verification.approved);
        signal.summary = Some(
            if approved {
                "The admission interceptor's run-token settings are missing or invalid, so run-token checks can't be confirmed."
            } else {
                "The admission interceptor isn't approved, so run-token checks can't be confirmed."
            }
            .to_owned(),
        );
    }
    signal
}

/// A configured authorizer of a kind other than custom JWT: it can't check run tokens, so it is a definite gap.
fn non_jwt_authorizer_signal() -> GovernanceSignal {
    definite_failure(
        json!({ "configured": true, "recognized": false }),
        "The authorizer is not a custom JWT authorizer, so it doesn't accept only run tokens.",
    )
}

/// A Fail with its own plain reason. Every read in a scan succeeds or stops the scan, so a shape of data that
/// proves no boundary is a definite gap, never "could not be read".
fn definite_failure(evidence: Value, summary: &str) -> GovernanceSignal {
    let mut signal = GovernanceSignal::new(GovernanceSignalStatus::Fail, evidence);
    signal.summary = Some(summary.to_owned());
    signal
}

fn runtime_authorizer_signal(
    authorizer: Option<&AuthorizerConfiguration>,
    interceptor: Option<&InterceptorVerification>,
    entry_boundary: &GovernanceSignal,
    entry_roles: &[String],
) -> GovernanceSignal {
    if authorizer.is_some() {
        return authorizer_signal(authorizer, interceptor);
    }
    let admission_interceptor_approved =
        interceptor.is_some_and(|verification| verification.approved);
    let status = match entry_boundary.status {
        GovernanceSignalStatus::Pass if admission_interceptor_approved => {
            GovernanceSignalStatus::Pass
        }
        // Without a JWT authorizer, only the approved admission interceptor checks run tokens.
        GovernanceSignalStatus::Pass => GovernanceSignalStatus::Fail,
        status => status,
    };
    GovernanceSignal::new(
        status,
        json!({
            "configured": false,
            "inboundAuthentication": "AWS_IAM",
            "entryBoundaryApproved": entry_boundary.status == GovernanceSignalStatus::Pass,
            "admissionInterceptorApproved": admission_interceptor_approved,
            "entryGatewayRoleArns": entry_roles,
        }),
    )
}

// Where the runtime's model calls go, from its configuration: each environment variable whose value is an
// http(s) URL, by name, with the URL's host when that is safe. A value with an @ anywhere may hold a credential,
// so it gets no host; so does a URL that doesn't parse cleanly or has no plain DNS or IPv4 host. No value, user
// information, port, path or query is ever kept. HyperShell's own variables are left out.
fn runtime_inference(
    variables: Option<&std::collections::HashMap<String, String>>,
) -> AgentInventoryRuntimeInference {
    let mut endpoints = variables
        .into_iter()
        .flatten()
        .filter(|(name, value)| !name.starts_with("HYPERSHELL_") && is_http_url(value))
        .map(|(name, value)| AgentInventoryRuntimeInferenceEndpoint {
            variable_name: name.clone(),
            host: url_host(value),
        })
        .collect::<Vec<_>>();
    endpoints.sort_by(|left, right| left.variable_name.cmp(&right.variable_name));
    AgentInventoryRuntimeInference {
        endpoints,
        route: None,
    }
}

// Hosts of the http(s) URLs in the runtime's environment, HyperShell's own variables included. A value that
// may hold a credential yields no host, as for inference endpoints.
fn runtime_url_hosts(variables: Option<&std::collections::HashMap<String, String>>) -> Vec<String> {
    variables
        .into_iter()
        .flatten()
        .filter(|(_, value)| is_http_url(value))
        .filter_map(|(_, value)| url_host(value))
        .collect()
}

// The gateways in this account that the runtime's configuration points at: those whose URL host equals one of
// the runtime's configured URL hosts. Only the gateway is named.
fn gateways_for_hosts(hosts: &[String], gateways: &[(Option<String>, String)]) -> Vec<String> {
    let mut matched = gateways
        .iter()
        .filter(|(url, _)| {
            url.as_deref()
                .and_then(url_host)
                .is_some_and(|host| hosts.contains(&host))
        })
        .map(|(_, arn)| arn.clone())
        .collect::<Vec<_>>();
    matched.sort();
    matched.dedup();
    matched
}

#[cfg(test)]
fn runtime_tool_gateway_arns(
    variables: Option<&std::collections::HashMap<String, String>>,
    gateways: &[(Option<String>, String)],
) -> Vec<String> {
    gateways_for_hosts(&runtime_url_hosts(variables), gateways)
}

fn is_http_url(value: &str) -> bool {
    let value = value.trim_start().as_bytes();
    [b"http://".as_slice(), b"https://".as_slice()]
        .iter()
        .any(|scheme| {
            value.len() >= scheme.len() && value[..scheme.len()].eq_ignore_ascii_case(scheme)
        })
}

fn url_host(value: &str) -> Option<String> {
    if value.contains('@') {
        return None;
    }
    let url = url::Url::parse(value.trim()).ok()?;
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let host = match url.host()? {
        url::Host::Domain(domain) => domain.to_ascii_lowercase(),
        url::Host::Ipv4(address) => address.to_string(),
        url::Host::Ipv6(_) => return None,
    };
    let valid = !host.is_empty()
        && host.len() <= 253
        && host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'.' || byte == b'-')
        && host.as_bytes()[0].is_ascii_alphanumeric()
        && host.as_bytes()[host.len() - 1].is_ascii_alphanumeric();
    valid.then_some(host)
}

fn harness_model(model: Option<&HarnessModelConfiguration>) -> Option<AgentInventoryHarnessModel> {
    model.map(|model| match model {
        HarnessModelConfiguration::BedrockModelConfig(config) => AgentInventoryHarnessModel {
            provider: "BEDROCK".to_owned(),
            model_id: config.model_id().to_owned(),
            endpoint_host: None,
        },
        HarnessModelConfiguration::OpenAiModelConfig(config) => AgentInventoryHarnessModel {
            provider: "OPENAI".to_owned(),
            model_id: config.model_id().to_owned(),
            endpoint_host: config.api_base().and_then(url_host),
        },
        HarnessModelConfiguration::GeminiModelConfig(config) => AgentInventoryHarnessModel {
            provider: "GEMINI".to_owned(),
            model_id: config.model_id().to_owned(),
            endpoint_host: None,
        },
        HarnessModelConfiguration::LiteLlmModelConfig(config) => AgentInventoryHarnessModel {
            provider: "LITELLM".to_owned(),
            model_id: config.model_id().to_owned(),
            endpoint_host: config.api_base().and_then(url_host),
        },
        _ => AgentInventoryHarnessModel {
            provider: "UNKNOWN".to_owned(),
            model_id: "UNKNOWN".to_owned(),
            endpoint_host: None,
        },
    })
}

fn harness_environment(
    environment: Option<&HarnessEnvironmentProvider>,
) -> Option<AgentInventoryHarnessEnvironment> {
    environment.map(|environment| match environment {
        HarnessEnvironmentProvider::AgentCoreRuntimeEnvironment(runtime) => {
            AgentInventoryHarnessEnvironment {
                type_: "AGENTCORE_RUNTIME".to_owned(),
                runtime_arn: Some(runtime.agent_runtime_arn().to_owned()),
                runtime_id: Some(runtime.agent_runtime_id().to_owned()),
                runtime_name: Some(runtime.agent_runtime_name().to_owned()),
            }
        }
        _ => AgentInventoryHarnessEnvironment {
            type_: "UNKNOWN".to_owned(),
            runtime_arn: None,
            runtime_id: None,
            runtime_name: None,
        },
    })
}

fn harness_tool(
    tool: &aws_sdk_bedrockagentcorecontrol::types::HarnessTool,
) -> AgentInventoryHarnessTool {
    let (type_, resource_arn, endpoint_host) = match tool.config() {
        Some(HarnessToolConfiguration::AgentCoreGateway(config)) => (
            "AGENTCORE_GATEWAY",
            Some(config.gateway_arn().to_owned()),
            None,
        ),
        Some(HarnessToolConfiguration::RemoteMcp(config)) => {
            ("REMOTE_MCP", None, url_host(config.url()))
        }
        Some(HarnessToolConfiguration::AgentCoreBrowser(config)) => (
            "AGENTCORE_BROWSER",
            config.browser_arn().map(str::to_owned),
            None,
        ),
        Some(HarnessToolConfiguration::AgentCoreCodeInterpreter(config)) => (
            "AGENTCORE_CODE_INTERPRETER",
            config.code_interpreter_arn().map(str::to_owned),
            None,
        ),
        Some(HarnessToolConfiguration::InlineFunction(_)) => ("INLINE_FUNCTION", None, None),
        _ => ("UNKNOWN", None, None),
    };
    AgentInventoryHarnessTool {
        type_: type_.to_owned(),
        name: tool.name().map(str::to_owned),
        resource_arn,
        endpoint_host,
    }
}

fn harness_memory(
    memory: Option<&HarnessMemoryConfiguration>,
) -> Option<AgentInventoryHarnessMemory> {
    memory.map(|memory| match memory {
        HarnessMemoryConfiguration::AgentCoreMemoryConfiguration(config) => {
            AgentInventoryHarnessMemory {
                type_: "AGENTCORE_MEMORY".to_owned(),
                memory_arn: Some(config.arn().to_owned()),
            }
        }
        HarnessMemoryConfiguration::ManagedMemoryConfiguration(config) => {
            AgentInventoryHarnessMemory {
                type_: "MANAGED".to_owned(),
                memory_arn: config.arn().map(str::to_owned),
            }
        }
        HarnessMemoryConfiguration::Disabled(_) => AgentInventoryHarnessMemory {
            type_: "DISABLED".to_owned(),
            memory_arn: None,
        },
        _ => AgentInventoryHarnessMemory {
            type_: "UNKNOWN".to_owned(),
            memory_arn: None,
        },
    })
}

fn harness_hook_target(target: Option<&HarnessHookTarget>) -> (String, Option<String>) {
    match target {
        Some(HarnessHookTarget::Lambda(target)) => {
            ("LAMBDA".to_owned(), Some(target.arn().to_owned()))
        }
        Some(HarnessHookTarget::Sns(target)) => ("SNS".to_owned(), Some(target.arn().to_owned())),
        Some(HarnessHookTarget::EventBridge(target)) => {
            ("EVENTBRIDGE".to_owned(), Some(target.arn().to_owned()))
        }
        Some(_) => ("UNKNOWN".to_owned(), None),
        None => ("NONE".to_owned(), None),
    }
}

fn harness_hook(hook: &HarnessHook) -> AgentInventoryHarnessHook {
    let (event, name, target) = match hook {
        HarnessHook::BeforeInvocation(hook) => {
            ("BEFORE_INVOCATION", Some(hook.name()), hook.target())
        }
        HarnessHook::AfterInvocation(hook) => {
            ("AFTER_INVOCATION", Some(hook.name()), hook.target())
        }
        HarnessHook::BeforeToolCall(hook) => ("BEFORE_TOOL_CALL", Some(hook.name()), hook.target()),
        HarnessHook::AfterToolCall(hook) => ("AFTER_TOOL_CALL", Some(hook.name()), hook.target()),
        _ => ("UNKNOWN", None, None),
    };
    let (target_type, target_arn) = harness_hook_target(target);
    AgentInventoryHarnessHook {
        event: event.to_owned(),
        name: name.map(str::to_owned),
        target_type,
        target_arn,
    }
}

fn network_signal(
    network: Option<&aws_sdk_bedrockagentcorecontrol::types::NetworkConfiguration>,
) -> GovernanceSignal {
    match network.map(|network| network.network_mode().as_str()) {
        Some("VPC") => {
            let subnet_count = network
                .and_then(|network| network.network_mode_config())
                .map(|config| config.subnets().len());
            let evidence = json!({ "networkMode": "VPC", "subnetCount": subnet_count });
            if subnet_count.is_some_and(|count| count > 0) {
                GovernanceSignal::new(GovernanceSignalStatus::Pass, evidence)
            } else {
                definite_failure(evidence, "The agent uses VPC network mode with no subnets.")
            }
        }
        Some("PUBLIC") => GovernanceSignal::new(
            GovernanceSignalStatus::Fail,
            json!({ "networkMode": "PUBLIC" }),
        ),
        observed => definite_failure(
            json!({ "observedNetworkMode": observed }),
            "The agent network mode is not VPC.",
        ),
    }
}

fn credential_signal(types: &[String]) -> GovernanceSignal {
    let unrecognized = types.iter().any(|kind| {
        !aws_sdk_bedrockagentcorecontrol::types::CredentialProviderType::values()
            .contains(&kind.as_str())
    });
    let evidence = json!({ "credentialProviderTypes": types });
    if unrecognized {
        // Not the gateway's own IAM role, so it can't be shown to keep credentials out of the agent's reach.
        return definite_failure(
            evidence,
            "A tool target uses a credential type the Governor doesn't recognize.",
        );
    }
    let direct = types.iter().any(|kind| kind != "GATEWAY_IAM_ROLE");
    GovernanceSignal::new(
        if direct {
            GovernanceSignalStatus::Fail
        } else {
            GovernanceSignalStatus::Pass
        },
        evidence,
    )
}

fn entry_boundary_signal(
    summary: &AgentInventoryResourcePolicySummary,
    failure_reason: Option<&str>,
) -> GovernanceSignal {
    // A policy that can't be evaluated unambiguously proves no boundary: that is a definite gap too.
    let status = if summary.caller_restricted {
        GovernanceSignalStatus::Pass
    } else {
        GovernanceSignalStatus::Fail
    };
    GovernanceSignal::new(
        status,
        json!({
            "present": summary.present,
            "callerRestricted": summary.caller_restricted,
            "reason": failure_reason,
        }),
    )
}

fn tool_gateway_signals(
    configured_url: Option<&str>,
    gateways: &[GatewayGovernanceEvidence],
) -> (GovernanceSignal, GovernanceSignal, GovernanceSignal) {
    let not_evaluated =
        || GovernanceSignal::new(GovernanceSignalStatus::Pass, json!({ "evaluated": false }));
    let Some(configured_url) = configured_url.filter(|url| !url.trim().is_empty()) else {
        return (
            GovernanceSignal::new(GovernanceSignalStatus::Fail, json!({ "configured": false })),
            not_evaluated(),
            not_evaluated(),
        );
    };
    let matches = gateways
        .iter()
        .filter(|gateway| gateway.gateway_url.as_deref() == Some(configured_url))
        .collect::<Vec<_>>();
    if matches.len() == 1 {
        let gateway = matches[0];
        return (
            gateway.tool_gateway.clone(),
            gateway.authorizer.clone(),
            gateway.credentials.clone(),
        );
    }
    let evidence = json!({
        "configured": true,
        "matchingGatewayCount": matches.len(),
        "allGatewayUrlsReadable": gateways.iter().all(|gateway| gateway.gateway_url.is_some()),
    });
    let summary = if matches.is_empty() {
        "The agent's tool gateway URL doesn't match a gateway in this account."
    } else {
        "The agent's tool gateway URL matches more than one gateway."
    };
    (
        definite_failure(evidence, summary),
        not_evaluated(),
        not_evaluated(),
    )
}

struct ResourcePolicyAssessment {
    summary: AgentInventoryResourcePolicySummary,
    failure_reason: Option<&'static str>,
}

pub trait DiscoveryScanner: Send + Sync {
    type Error: Error + Send + Sync + 'static;

    fn safe_failure_operation(_: &Self::Error) -> Option<&'static str> {
        None
    }

    fn scan(
        &self,
        expected_interceptors: &ExpectedInterceptors,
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
    bedrock_client: BedrockClient,
    client: ControlClient,
    iam_client: IamClient,
    lambda_client: LambdaClient,
    private_network: Option<PrivateNetworkDiscovery>,
    connection_provisioner_network: Option<String>,
    release: Option<String>,
}

#[derive(Clone)]
struct PrivateNetworkDiscovery {
    boundary: PrivateNetworkBoundary,
    ec2_client: Ec2Client,
}

struct GatewayTargets {
    credential_provider_refs: Vec<(String, String)>,
    inventory: Vec<AgentInventoryGatewayTarget>,
    runtime_arns: Vec<String>,
    credential_provider_types: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct InferenceResource {
    arn: String,
    id: String,
    type_: String,
}

struct InterceptorVerification {
    approved: bool,
    evidence: Value,
    run_token_issuer: Option<String>,
    run_token_audiences: Vec<String>,
    run_token_settings_error: Option<RunTokenSettingsError>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ExpectedInterceptors {
    tool: Option<String>,
    admission: Option<String>,
}

#[derive(Clone, Debug)]
pub struct PrivateNetworkBoundary {
    vpc_id: String,
    governed_runtime_arns: HashSet<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct SharedPrivateNetworkRuntime {
    arn: String,
    name: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PrivateNetworkBoundaryError {
    runtimes: Vec<SharedPrivateNetworkRuntime>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum RuntimeVpcEvidenceError {
    NetworkConfiguration,
    VpcConfiguration,
    VpcSubnetConfiguration,
    VpcSubnetEvidence,
}

impl RuntimeVpcEvidenceError {
    const fn evidence(self) -> &'static str {
        match self {
            Self::NetworkConfiguration => "network configuration",
            Self::VpcConfiguration => "VPC configuration",
            Self::VpcSubnetConfiguration => "VPC subnet configuration",
            Self::VpcSubnetEvidence => "VPC subnet evidence",
        }
    }
}

impl PrivateNetworkBoundary {
    #[must_use]
    pub fn new(
        vpc_id: impl Into<String>,
        governed_runtime_arns: impl IntoIterator<Item = String>,
    ) -> Self {
        Self {
            vpc_id: vpc_id.into(),
            governed_runtime_arns: governed_runtime_arns.into_iter().collect(),
        }
    }

    fn shared_runtime(
        &self,
        runtime_arn: &str,
        runtime_name: &str,
        vpc_id: Option<&str>,
    ) -> Option<SharedPrivateNetworkRuntime> {
        if self.governed_runtime_arns.contains(runtime_arn) {
            return None;
        }
        (vpc_id == Some(self.vpc_id.as_str())).then(|| SharedPrivateNetworkRuntime {
            arn: runtime_arn.to_owned(),
            name: runtime_name.to_owned(),
        })
    }

    fn validate(
        &self,
        runtimes: &[SharedPrivateNetworkRuntime],
    ) -> Result<(), PrivateNetworkBoundaryError> {
        if runtimes.is_empty() {
            Ok(())
        } else {
            Err(PrivateNetworkBoundaryError {
                runtimes: sorted_shared_runtimes(runtimes),
            })
        }
    }

    fn finding(&self, runtimes: &[SharedPrivateNetworkRuntime]) -> Option<AgentInventoryFinding> {
        let runtimes = sorted_shared_runtimes(runtimes);
        (!runtimes.is_empty()).then(|| {
            finding(
                "network",
                RUNTIME_NETWORK_SHARED_GOVERNED_VPC,
                self.vpc_id.clone(),
                json!({
                    "ungovernedRuntimes": runtimes
                        .iter()
                        .map(|runtime| json!({ "arn": runtime.arn, "name": runtime.name }))
                        .collect::<Vec<_>>()
                }),
            )
        })
    }
}

fn sorted_shared_runtimes(
    runtimes: &[SharedPrivateNetworkRuntime],
) -> Vec<SharedPrivateNetworkRuntime> {
    let mut runtimes = runtimes.to_vec();
    runtimes.sort_by(|left, right| {
        left.name
            .cmp(&right.name)
            .then_with(|| left.arn.cmp(&right.arn))
    });
    runtimes.dedup_by(|left, right| left.arn == right.arn);
    runtimes
}

impl fmt::Display for PrivateNetworkBoundaryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let names = self
            .runtimes
            .iter()
            .map(|runtime| runtime.name.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        write!(
            formatter,
            "The governed private network is also used by ungoverned AgentCore runtimes: {names}."
        )
    }
}

impl Error for PrivateNetworkBoundaryError {}

impl ExpectedInterceptors {
    #[must_use]
    pub fn new(tool: Option<&str>, admission: Option<&str>) -> Self {
        Self {
            tool: tool.map(str::to_owned),
            admission: admission.map(str::to_owned),
        }
    }

    fn for_entry_gateway(&self, entry_gateway: bool) -> Option<&str> {
        if entry_gateway {
            self.admission.as_deref()
        } else {
            self.tool.as_deref()
        }
    }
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
    pub fn new(
        client: ControlClient,
        lambda_client: LambdaClient,
        iam_client: IamClient,
        bedrock_client: BedrockClient,
    ) -> Self {
        Self {
            bedrock_client,
            client,
            iam_client,
            lambda_client,
            private_network: None,
            connection_provisioner_network: None,
            release: None,
        }
    }

    /// The Governor's own release, which fix playbooks use to reference the published modules.
    #[must_use]
    pub fn with_release(mut self, release: Option<&str>) -> Self {
        self.release = release
            .filter(|release| !release.trim().is_empty())
            .map(ToOwned::to_owned);
        self
    }

    #[must_use]
    pub fn with_connection_provisioner_network(mut self, network: Option<&str>) -> Self {
        self.connection_provisioner_network = network.map(ToOwned::to_owned);
        self
    }

    #[must_use]
    pub fn with_private_network(
        mut self,
        private_network: PrivateNetworkBoundary,
        ec2_client: Ec2Client,
    ) -> Self {
        self.private_network = Some(PrivateNetworkDiscovery {
            boundary: private_network,
            ec2_client,
        });
        self
    }

    #[must_use]
    pub const fn required_iam_actions() -> &'static [&'static str] {
        &[
            "bedrock-agentcore:GetAgentRuntime",
            "bedrock-agentcore:GetGateway",
            "bedrock-agentcore:GetGatewayTarget",
            "bedrock-agentcore:GetHarness",
            "bedrock-agentcore:GetResourcePolicy",
            "bedrock-agentcore:ListAgentRuntimeEndpoints",
            "bedrock-agentcore:ListAgentRuntimes",
            "bedrock-agentcore:ListApiKeyCredentialProviders",
            "bedrock-agentcore:ListBrowsers",
            "bedrock-agentcore:ListCodeInterpreters",
            "bedrock-agentcore:ListGatewayRateLimits",
            "bedrock-agentcore:ListGatewayRules",
            "bedrock-agentcore:ListGatewayTargets",
            "bedrock-agentcore:ListGateways",
            "bedrock-agentcore:ListHarnessEndpoints",
            "bedrock-agentcore:ListHarnessVersions",
            "bedrock-agentcore:ListHarnesses",
            "bedrock-agentcore:ListMemories",
            "bedrock-agentcore:ListOauth2CredentialProviders",
            "bedrock-agentcore:ListPaymentCredentialProviders",
            "bedrock-agentcore:ListPolicyEngines",
            "bedrock-agentcore:ListPolicies",
            "bedrock-agentcore:ListWorkloadIdentities",
            "bedrock:ListFoundationModels",
            "bedrock:ListInferenceProfiles",
            "ec2:DescribeSubnets",
            "iam:GetPolicy",
            "iam:GetPolicyVersion",
            "iam:GetRolePolicy",
            "iam:ListAttachedRolePolicies",
            "iam:ListRolePolicies",
            "lambda:GetAlias",
            "lambda:GetFunctionCodeSigningConfig",
            "lambda:GetFunctionConfiguration",
        ]
    }

    pub async fn scan(
        &self,
        expected_interceptors: &ExpectedInterceptors,
    ) -> Result<AgentInventory, DiscoveryScanError> {
        let mut runtimes = Vec::new();
        let mut runtime_policies = HashMap::new();
        let mut gateway_urls: Vec<(Option<String>, String)> = Vec::new();
        let mut runtime_gateway_roles: HashMap<String, Vec<(String, String)>> = HashMap::new();
        let mut runtime_governance = HashMap::new();
        let mut supplemental_findings = Vec::new();
        let mut missing_gateway_reads = std::collections::BTreeSet::new();
        if let Some(finding) =
            connection_provisioner_network_finding(self.connection_provisioner_network.as_deref())
        {
            supplemental_findings.push(finding);
        }
        let mut shared_private_network_runtimes = Vec::new();
        for runtime in scan_stage(self.list_runtimes().await, "listing AgentCore runtimes")? {
            let details = scan_stage(
                self.client
                    .get_agent_runtime()
                    .agent_runtime_id(runtime.agent_runtime_id())
                    .agent_runtime_version(runtime.agent_runtime_version())
                    .send()
                    .await,
                "reading an AgentCore runtime",
            )?;
            let endpoints = scan_stage(
                self.list_runtime_endpoints(runtime.agent_runtime_id())
                    .await,
                "listing AgentCore runtime endpoints",
            )?;
            let resource_policy = scan_stage(
                self.resource_policy_document(runtime.agent_runtime_arn())
                    .await,
                "reading an AgentCore runtime resource policy",
            )?;
            let assessment =
                assess_resource_policy(resource_policy.as_deref(), runtime.agent_runtime_arn());
            runtime_policies.insert(runtime.agent_runtime_arn().to_owned(), resource_policy);
            runtime_governance.insert(
                runtime.agent_runtime_arn().to_owned(),
                RuntimeGovernanceEvidence {
                    runtime_authorizer: details.authorizer_configuration().cloned(),
                    tool_gateway_url: details
                        .environment_variables()
                        .and_then(|variables| variables.get(TOOL_GATEWAY_URL_ENV))
                        .filter(|url| !url.trim().is_empty())
                        .cloned(),
                    network: network_signal(details.network_configuration()),
                    url_hosts: runtime_url_hosts(details.environment_variables()),
                },
            );
            supplemental_findings.extend(public_network_finding(
                runtime.agent_runtime_arn(),
                details.network_configuration(),
            ));
            if let Some(private_network) = &self.private_network {
                let vpc_id = scan_stage(
                    Self::runtime_vpc_id(
                        &private_network.ec2_client,
                        details.network_configuration(),
                    )
                    .await,
                    "building runtime network evidence",
                )?;
                if let Some(shared) = private_network.boundary.shared_runtime(
                    runtime.agent_runtime_arn(),
                    runtime.agent_runtime_name(),
                    vpc_id.as_deref(),
                ) {
                    shared_private_network_runtimes.push(shared);
                }
            }
            runtimes.push(AgentInventoryRuntime {
                agent_runtime_arn: runtime.agent_runtime_arn().to_owned(),
                agent_runtime_id: runtime.agent_runtime_id().to_owned(),
                agent_runtime_name: runtime.agent_runtime_name().to_owned(),
                agent_runtime_version: runtime.agent_runtime_version().to_owned(),
                status: runtime.status().as_str().to_owned(),
                authorizer_type: Some(runtime_authorizer_type(details.authorizer_configuration())),
                network: runtime_network(details.network_configuration()),
                execution_role_arn: Some(details.role_arn().to_owned()),
                endpoints,
                resource_policy: assessment.summary,
                governance_state: "ungoverned".to_owned(),
                governance_gaps: Vec::new(),
                workload_identity_arn: details
                    .workload_identity_details()
                    .map(|identity| identity.workload_identity_arn().to_owned()),
                inference: Some(runtime_inference(details.environment_variables())),
                callers: None,
                tool_gateway_arns: Vec::new(),
            });
        }

        let harnesses = match self.list_harnesses().await {
            Ok(harnesses) => harnesses,
            Err(_) => {
                supplemental_findings.push(inventory_evidence_missing(
                    "harnesses",
                    &[
                        "bedrock-agentcore:GetHarness",
                        "bedrock-agentcore:ListHarnessEndpoints",
                        "bedrock-agentcore:ListHarnessVersions",
                        "bedrock-agentcore:ListHarnesses",
                    ],
                    "inventory",
                ));
                Vec::new()
            }
        };

        let tool_interceptor_verification = scan_stage(
            self.verify_expected_interceptor(
                expected_interceptors.tool.as_deref(),
                RunTokenAudienceCardinality::Single,
            )
            .await,
            "checking interceptor configuration",
        )?;
        let admission_interceptor_verification = scan_stage(
            self.verify_expected_interceptor(
                expected_interceptors.admission.as_deref(),
                RunTokenAudienceCardinality::OneOrMore,
            )
            .await,
            "checking interceptor configuration",
        )?;
        let mut gateways = Vec::new();
        let mut credential_provider_targets: HashMap<String, Vec<String>> = HashMap::new();
        let mut gateway_governance = Vec::new();
        let mut runtime_entry_roles: HashMap<String, Vec<String>> = HashMap::new();
        for gateway in scan_stage(self.list_gateways().await, "listing AgentCore gateways")? {
            let details = scan_stage(
                self.client
                    .get_gateway()
                    .gateway_identifier(gateway.gateway_id())
                    .send()
                    .await,
                "reading an AgentCore gateway",
            )?;
            let targets = scan_stage(
                self.list_gateway_targets(gateway.gateway_id(), details.gateway_arn(), &runtimes)
                    .await,
                "reading AgentCore gateway targets",
            )?;
            for (provider_arn, target_ref) in &targets.credential_provider_refs {
                credential_provider_targets
                    .entry(provider_arn.clone())
                    .or_default()
                    .push(target_ref.clone());
            }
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
                .collect::<Vec<_>>();
            let entry_gateway = !targets.runtime_arns.is_empty();
            let gateway_resource_policy = if entry_gateway {
                Some(self.resource_policy_document(details.gateway_arn()).await)
            } else {
                None
            };
            gateway_urls.push((
                details.gateway_url().map(str::to_owned),
                details.gateway_arn().to_owned(),
            ));
            if let Some(role_arn) = details.role_arn() {
                for runtime_arn in &targets.runtime_arns {
                    runtime_gateway_roles
                        .entry(runtime_arn.clone())
                        .or_default()
                        .push((role_arn.to_owned(), details.gateway_arn().to_owned()));
                }
            }
            let expected_interceptor_arn = expected_interceptors.for_entry_gateway(entry_gateway);
            let expected_request_interceptor_present =
                has_expected_request_interceptor(&interceptors, expected_interceptor_arn);
            let expected_interceptor_verified = if entry_gateway {
                admission_interceptor_verification.as_ref()
            } else {
                tool_interceptor_verification.as_ref()
            }
            .is_some_and(|verification| verification.approved);
            let interceptor_slots = gateway_interceptor_slots(
                details.gateway_arn(),
                &interceptors,
                expected_interceptor_arn,
                expected_interceptor_verified,
            );
            if entry_gateway
                && expected_request_interceptor_present
                && let Some(role_arn) = details.role_arn()
            {
                for runtime_arn in &targets.runtime_arns {
                    let roles = runtime_entry_roles.entry(runtime_arn.clone()).or_default();
                    if !roles.iter().any(|role| role == role_arn) {
                        roles.push(role_arn.to_owned());
                    }
                }
            }
            gateway_governance.push(GatewayGovernanceEvidence {
                gateway_url: details.gateway_url().map(str::to_owned),
                tool_gateway: GovernanceSignal::new(
                    if !entry_gateway
                        && has_expected_request_interceptor(
                            &interceptors,
                            expected_interceptors.tool.as_deref(),
                        )
                    {
                        GovernanceSignalStatus::Pass
                    } else {
                        GovernanceSignalStatus::Fail
                    },
                    json!({
                        "targetsRuntime": entry_gateway,
                        "requestInterceptorApproved": !entry_gateway
                            && has_expected_request_interceptor(
                                &interceptors,
                                expected_interceptors.tool.as_deref(),
                            ),
                    }),
                ),
                authorizer: authorizer_signal(
                    details.authorizer_configuration(),
                    tool_interceptor_verification.as_ref(),
                ),
                credentials: credential_signal(&targets.credential_provider_types),
            });
            // Read-only facts a newer install grants; an install whose role predates them reports the gap
            // instead of failing the scan.
            let routing_rules = self
                .list_gateway_rules(gateway.gateway_id())
                .await
                .unwrap_or_else(|_| {
                    missing_gateway_reads.insert("bedrock-agentcore:ListGatewayRules");
                    Vec::new()
                });
            let rate_limits = match self.list_gateway_rate_limits(gateway.gateway_id()).await {
                Ok(limits) => {
                    if limits.is_empty() {
                        supplemental_findings.push(no_rate_limit_finding(details.gateway_arn()));
                    }
                    limits
                }
                Err(_) => {
                    missing_gateway_reads.insert("bedrock-agentcore:ListGatewayRateLimits");
                    Vec::new()
                }
            };
            gateways.push(AgentInventoryGateway {
                gateway_arn: details.gateway_arn().to_owned(),
                gateway_id: details.gateway_id().to_owned(),
                name: details.name().to_owned(),
                status: details.status().as_str().to_owned(),
                authorizer_type: details.authorizer_type().as_str().to_owned(),
                callers: gateway_resource_policy.map(|policy| match policy {
                    Ok(policy) => gateway_callers(
                        policy.as_deref(),
                        details.gateway_arn(),
                        details.authorizer_type().as_str(),
                        details.authorizer_configuration(),
                    ),
                    Err(_) => AgentInventoryGatewayCallers {
                        evaluation: CALLERS_UNKNOWN.to_owned(),
                        subjects: Vec::new(),
                    },
                }),
                targets: targets.inventory,
                interceptor_slots: Some(interceptor_slots),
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
                routing_rules,
                rate_limits,
            });
        }
        if !missing_gateway_reads.is_empty() {
            supplemental_findings.push(inventory_evidence_missing(
                "gateway routing and rate limits",
                &missing_gateway_reads.iter().copied().collect::<Vec<_>>(),
                "inventory",
            ));
        }

        let mut policy_failure_reasons = HashMap::new();
        for runtime in &mut runtimes {
            let entry_roles = runtime_entry_roles
                .get(&runtime.agent_runtime_arn)
                .map(Vec::as_slice)
                .unwrap_or_default();
            let assessment = assess_runtime_policy(
                runtime_policies
                    .get(&runtime.agent_runtime_arn)
                    .and_then(Option::as_deref),
                &runtime.agent_runtime_arn,
                entry_roles,
            );
            runtime.resource_policy = assessment.summary;
            runtime.callers = Some(runtime_callers(
                runtime_policies
                    .get(&runtime.agent_runtime_arn)
                    .and_then(Option::as_deref),
                &runtime.agent_runtime_arn,
                runtime.authorizer_type.as_deref().unwrap_or("UNKNOWN"),
                runtime_gateway_roles
                    .get(&runtime.agent_runtime_arn)
                    .map(Vec::as_slice)
                    .unwrap_or_default(),
            ));
            if let Some(reason) = assessment.failure_reason {
                policy_failure_reasons.insert(runtime.agent_runtime_arn.clone(), reason);
            }
            let evidence = runtime_governance
                .remove(&runtime.agent_runtime_arn)
                .expect("runtime governance evidence");
            runtime.tool_gateway_arns = gateways_for_hosts(&evidence.url_hosts, &gateway_urls);
            let (tool_gateway, tool_authorizer, credentials) =
                tool_gateway_signals(evidence.tool_gateway_url.as_deref(), &gateway_governance);
            let entry_boundary =
                entry_boundary_signal(&runtime.resource_policy, assessment.failure_reason);
            let runtime_authorizer = runtime_authorizer_signal(
                evidence.runtime_authorizer.as_ref(),
                admission_interceptor_verification.as_ref(),
                &entry_boundary,
                entry_roles,
            );
            let governance = assess_governance(GovernanceSignals {
                entry_boundary,
                runtime_authorizer,
                tool_gateway,
                tool_authorizer,
                network: evidence.network,
                credentials,
            });
            runtime.governance_state = governance.state;
            runtime.governance_gaps = governance.gaps;
        }

        let mut policy_engines = scan_stage(
            self.list_policy_engines().await,
            "listing AgentCore policy engines",
        )?;
        supplemental_findings.extend(scan_stage(
            self.list_policy_findings(&mut policy_engines).await,
            "listing AgentCore policies",
        )?);
        let credential_providers = match self
            .list_credential_providers(&credential_provider_targets)
            .await
        {
            Ok(providers) => providers,
            Err(_) => {
                supplemental_findings.push(inventory_evidence_missing(
                    "credentialProviders",
                    &[
                        "bedrock-agentcore:ListApiKeyCredentialProviders",
                        "bedrock-agentcore:ListOauth2CredentialProviders",
                        "bedrock-agentcore:ListPaymentCredentialProviders",
                    ],
                    "inventory",
                ));
                Vec::new()
            }
        };
        let memories = match self.list_memories().await {
            Ok(memories) => memories,
            Err(_) => {
                supplemental_findings.push(inventory_evidence_missing(
                    "memories",
                    &["bedrock-agentcore:ListMemories"],
                    "inventory",
                ));
                Vec::new()
            }
        };
        let code_interpreters = match self.list_code_interpreters().await {
            Ok(code_interpreters) => code_interpreters,
            Err(_) => {
                supplemental_findings.push(inventory_evidence_missing(
                    "codeInterpreters",
                    &["bedrock-agentcore:ListCodeInterpreters"],
                    "inventory",
                ));
                Vec::new()
            }
        };
        let browsers = match self.list_browsers().await {
            Ok(browsers) => browsers,
            Err(_) => {
                supplemental_findings.push(inventory_evidence_missing(
                    "browsers",
                    &["bedrock-agentcore:ListBrowsers"],
                    "inventory",
                ));
                Vec::new()
            }
        };
        let inference_access = match self.list_inference_access(&runtimes).await {
            Ok((access, findings)) => {
                supplemental_findings.extend(findings);
                access
            }
            Err(_) => {
                supplemental_findings.push(inventory_evidence_missing(
                    "inferenceAccess",
                    &[
                        "bedrock:ListFoundationModels",
                        "bedrock:ListInferenceProfiles",
                    ],
                    "inventory",
                ));
                Vec::new()
            }
        };
        if let Some(finding) = self.private_network.as_ref().and_then(|private_network| {
            private_network
                .boundary
                .finding(&shared_private_network_runtimes)
        }) {
            supplemental_findings.push(finding);
        }
        let mut inventory = AgentInventory {
            browsers: Some(browsers),
            code_interpreters: Some(code_interpreters),
            credential_providers: Some(credential_providers),
            driver_detail: Map::new(),
            graph: None,
            graph_status: None,
            harnesses: Some(harnesses),
            runtimes,
            gateways,
            inference_access: Some(inference_access),
            memories: Some(memories),
            policy_engines,
            workload_identities: scan_stage(
                self.list_workload_identities().await,
                "listing AgentCore workload identities",
            )?,
            findings: Vec::new(),
        };
        evaluate_findings_with_policy_reasons(
            &mut inventory,
            expected_interceptors,
            &policy_failure_reasons,
        );
        for gateway in &inventory.gateways {
            let entry_gateway = gateway_targets_runtime(gateway);
            let expected_interceptor_arn = expected_interceptors.for_entry_gateway(entry_gateway);
            let verification = if entry_gateway {
                admission_interceptor_verification.as_ref()
            } else {
                tool_interceptor_verification.as_ref()
            };
            if has_expected_request_interceptor(&gateway.interceptors, expected_interceptor_arn)
                && let Some(finding) = verification.and_then(|verification| {
                    unapproved_interceptor_finding(&gateway.gateway_arn, verification)
                })
            {
                supplemental_findings.push(finding);
            }
        }
        inventory.findings.extend(supplemental_findings);
        sort_findings(&mut inventory.findings);
        attach_governance_graph_with_release(&mut inventory, self.release.as_deref());
        Ok(inventory)
    }

    pub async fn validate_private_network(&self) -> Result<(), PrivateNetworkCheckError> {
        let Some(private_network) = &self.private_network else {
            return Ok(());
        };
        let mut shared = Vec::new();
        for runtime in self
            .list_runtimes()
            .await
            .map_err(|_| PrivateNetworkCheckError::Discovery)?
        {
            let details = self
                .client
                .get_agent_runtime()
                .agent_runtime_id(runtime.agent_runtime_id())
                .agent_runtime_version(runtime.agent_runtime_version())
                .send()
                .await
                .map_err(|_| PrivateNetworkCheckError::MissingEvidence {
                    runtime_name: runtime.agent_runtime_name().to_owned(),
                    evidence: "runtime detail",
                })?;
            let vpc_id =
                Self::runtime_vpc_id(&private_network.ec2_client, details.network_configuration())
                    .await
                    .map_err(|error| PrivateNetworkCheckError::MissingEvidence {
                        runtime_name: runtime.agent_runtime_name().to_owned(),
                        evidence: error.evidence(),
                    })?;
            if let Some(runtime) = private_network.boundary.shared_runtime(
                runtime.agent_runtime_arn(),
                runtime.agent_runtime_name(),
                vpc_id.as_deref(),
            ) {
                shared.push(runtime);
            }
        }
        private_network
            .boundary
            .validate(&shared)
            .map_err(PrivateNetworkCheckError::Shared)
    }

    async fn runtime_vpc_id(
        ec2_client: &Ec2Client,
        network: Option<&aws_sdk_bedrockagentcorecontrol::types::NetworkConfiguration>,
    ) -> Result<Option<String>, RuntimeVpcEvidenceError> {
        let network = network.ok_or(RuntimeVpcEvidenceError::NetworkConfiguration)?;
        if network.network_mode().as_str() == "PUBLIC" {
            return Ok(None);
        }
        if network.network_mode().as_str() != "VPC" {
            return Err(RuntimeVpcEvidenceError::NetworkConfiguration);
        }
        let config = network
            .network_mode_config()
            .ok_or(RuntimeVpcEvidenceError::VpcConfiguration)?;
        let expected_subnets = config
            .subnets()
            .iter()
            .map(String::as_str)
            .collect::<HashSet<_>>();
        if expected_subnets.is_empty() {
            return Err(RuntimeVpcEvidenceError::VpcSubnetConfiguration);
        }
        let output = ec2_client
            .describe_subnets()
            .set_subnet_ids(Some(config.subnets().to_vec()))
            .send()
            .await
            .map_err(|_| RuntimeVpcEvidenceError::VpcSubnetEvidence)?;
        let resolved_subnets = output
            .subnets()
            .iter()
            .filter_map(|subnet| subnet.subnet_id())
            .collect::<HashSet<_>>();
        if resolved_subnets != expected_subnets {
            return Err(RuntimeVpcEvidenceError::VpcSubnetEvidence);
        }
        let vpc_ids = output
            .subnets()
            .iter()
            .filter_map(|subnet| subnet.vpc_id())
            .collect::<HashSet<_>>();
        if vpc_ids.len() != 1 {
            return Err(RuntimeVpcEvidenceError::VpcSubnetEvidence);
        }
        Ok(vpc_ids.into_iter().next().map(str::to_owned))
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

    async fn list_harnesses(&self) -> Result<Vec<AgentInventoryHarness>, DiscoveryError> {
        let mut summaries = Vec::new();
        let mut next_token = None;
        loop {
            let output = self
                .client
                .list_harnesses()
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            summaries.extend_from_slice(output.harnesses());
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                break;
            }
        }

        let mut harnesses = Vec::with_capacity(summaries.len());
        for summary in summaries {
            let output = self
                .client
                .get_harness()
                .harness_id(summary.harness_id())
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            let harness = output.harness().ok_or(DiscoveryError)?;
            let endpoints = self.list_harness_endpoints(harness.harness_id()).await?;
            let versions = self.list_harness_versions(harness.harness_id()).await?;
            harnesses.push(AgentInventoryHarness {
                harness_id: harness.harness_id().to_owned(),
                harness_name: harness.harness_name().to_owned(),
                harness_arn: harness.arn().to_owned(),
                status: harness.status().as_str().to_owned(),
                harness_version: harness.harness_version().map(str::to_owned),
                execution_role_arn: harness.execution_role_arn().to_owned(),
                model: harness_model(harness.model()),
                environment: harness_environment(harness.environment()),
                endpoints,
                versions,
                tools: harness.tools().iter().map(harness_tool).collect(),
                memory: harness_memory(harness.memory()),
                hooks: harness.hooks().iter().map(harness_hook).collect(),
            });
        }
        Ok(harnesses)
    }

    async fn list_harness_endpoints(
        &self,
        harness_id: &str,
    ) -> Result<Vec<AgentInventoryHarnessEndpoint>, DiscoveryError> {
        let mut endpoints = Vec::new();
        let mut next_token = None;
        loop {
            let output = self
                .client
                .list_harness_endpoints()
                .harness_id(harness_id)
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            endpoints.extend(output.endpoints().iter().map(|endpoint| {
                AgentInventoryHarnessEndpoint {
                    harness_endpoint_arn: endpoint.arn().to_owned(),
                    name: endpoint.endpoint_name().to_owned(),
                    status: endpoint.status().as_str().to_owned(),
                    live_version: endpoint.live_version().map(str::to_owned),
                    target_version: endpoint.target_version().map(str::to_owned),
                }
            }));
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                return Ok(endpoints);
            }
        }
    }

    async fn list_harness_versions(
        &self,
        harness_id: &str,
    ) -> Result<Vec<AgentInventoryHarnessVersion>, DiscoveryError> {
        let mut versions = Vec::new();
        let mut next_token = None;
        loop {
            let output = self
                .client
                .list_harness_versions()
                .harness_id(harness_id)
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            versions.extend(output.harness_versions().iter().map(|version| {
                AgentInventoryHarnessVersion {
                    harness_version: version.harness_version().to_owned(),
                    status: version.status().as_str().to_owned(),
                }
            }));
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                return Ok(versions);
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

    async fn resource_policy_document(
        &self,
        runtime_arn: &str,
    ) -> Result<Option<String>, DiscoveryError> {
        match self
            .client
            .get_resource_policy()
            .resource_arn(runtime_arn)
            .send()
            .await
        {
            Ok(output) => Ok(output.policy().map(str::to_owned)),
            Err(error)
                if error
                    .as_service_error()
                    .is_some_and(|error| error.is_resource_not_found_exception()) =>
            {
                Ok(None)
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

    async fn list_gateway_rules(
        &self,
        gateway_id: &str,
    ) -> Result<Vec<AgentInventoryGatewayRoutingRule>, DiscoveryError> {
        let mut rules = Vec::new();
        let mut next_token = None;
        loop {
            let output = self
                .client
                .list_gateway_rules()
                .gateway_identifier(gateway_id)
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            rules.extend(output.gateway_rules().iter().map(routing_rule));
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                break;
            }
        }
        rules.sort_by_key(|rule| rule.priority);
        Ok(rules)
    }

    async fn list_gateway_rate_limits(
        &self,
        gateway_id: &str,
    ) -> Result<Vec<AgentInventoryGatewayRateLimit>, DiscoveryError> {
        let mut limits = Vec::new();
        let mut next_token = None;
        loop {
            let output = self
                .client
                .list_gateway_rate_limits()
                .gateway_identifier(gateway_id)
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            limits.extend(output.rate_limits().iter().map(rate_limit));
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                break;
            }
        }
        Ok(limits)
    }

    async fn list_gateway_targets(
        &self,
        gateway_id: &str,
        gateway_arn: &str,
        runtimes: &[AgentInventoryRuntime],
    ) -> Result<GatewayTargets, DiscoveryError> {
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
                    detail: None,
                    tool_count: None,
                }
            }));
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                break;
            }
        }
        let mut runtime_arns = Vec::new();
        let mut credential_provider_refs = Vec::new();
        let mut credential_provider_types = Vec::new();
        for target in &mut items {
            let details = self
                .client
                .get_gateway_target()
                .gateway_identifier(gateway_id)
                .target_id(&target.target_id)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            credential_provider_types.extend(
                details
                    .credential_provider_configurations()
                    .iter()
                    .map(|configuration| {
                        configuration.credential_provider_type().as_str().to_owned()
                    }),
            );
            let target_ref = format!("{gateway_arn}/target/{}", target.target_id);
            credential_provider_refs.extend(
                details
                    .credential_provider_configurations()
                    .iter()
                    .filter_map(|configuration| {
                        credential_provider_arn(configuration.credential_provider()?)
                            .map(|arn| (arn.to_owned(), target_ref.clone()))
                    }),
            );
            target.detail = target_detail(details.target_configuration(), runtimes);
            target.tool_count = details.target_configuration().and_then(inline_tool_count);
            if let Some(runtime_arn) = target
                .detail
                .as_ref()
                .and_then(|detail| detail.runtime_arn.as_ref())
            {
                runtime_arns.push(runtime_arn.clone());
            }
        }
        Ok(GatewayTargets {
            credential_provider_refs,
            inventory: items,
            runtime_arns,
            credential_provider_types,
        })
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
                        policies: Vec::new(),
                    }),
            );
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                return Ok(items);
            }
        }
    }

    async fn list_policy_findings(
        &self,
        policy_engines: &mut [AgentInventoryPolicyEngine],
    ) -> Result<Vec<AgentInventoryFinding>, DiscoveryError> {
        let mut findings = Vec::new();
        for policy_engine in policy_engines {
            let mut policies = Vec::new();
            let mut next_token = None;
            loop {
                let output = self
                    .client
                    .list_policies()
                    .policy_engine_id(&policy_engine.policy_engine_id)
                    .set_next_token(next_token)
                    .send()
                    .await
                    .map_err(|_| DiscoveryError)?;
                findings.extend(output.policies().iter().filter_map(|policy| {
                    policy_enforcement_finding(
                        policy.policy_arn(),
                        Some(policy.enforcement_mode().as_str()),
                    )
                }));
                // Name, status and mode only: the policy text is never read into the inventory.
                policies.extend(output.policies().iter().map(|policy| {
                    AgentInventoryPolicyEngineMember {
                        name: policy.name().to_owned(),
                        status: Some(policy.status().as_str().to_owned()),
                        enforcement_mode: policy.enforcement_mode().as_str().to_owned(),
                    }
                }));
                next_token = output.next_token().map(str::to_owned);
                if next_token.is_none() {
                    break;
                }
            }
            policy_engine.policies = policies;
        }
        Ok(findings)
    }

    async fn verify_expected_interceptor(
        &self,
        expected_interceptor_arn: Option<&str>,
        audience_cardinality: RunTokenAudienceCardinality,
    ) -> Result<Option<InterceptorVerification>, DiscoveryError> {
        let Some(expected_interceptor_arn) = expected_interceptor_arn else {
            return Ok(None);
        };
        let Some((function_name, alias_name)) = parse_lambda_alias_arn(expected_interceptor_arn)
        else {
            return Ok(None);
        };
        let alias = match self
            .lambda_client
            .get_alias()
            .function_name(function_name)
            .name(alias_name)
            .send()
            .await
        {
            Ok(alias) => alias,
            Err(_) => {
                return Ok(Some(unverified_interceptor(
                    expected_interceptor_arn,
                    "The expected alias could not be verified.",
                )));
            }
        };
        let Some(function_version) = alias.function_version() else {
            return Ok(Some(assess_interceptor_verification(
                expected_interceptor_arn,
                alias_name,
                alias.alias_arn(),
                None,
                None,
                None,
                "",
            )));
        };
        let configuration = match self
            .lambda_client
            .get_function_configuration()
            .function_name(function_name)
            .qualifier(function_version)
            .send()
            .await
        {
            Ok(configuration) => configuration,
            Err(_) => {
                return Ok(Some(unverified_interceptor(
                    expected_interceptor_arn,
                    "The alias target configuration could not be verified.",
                )));
            }
        };
        let signing = match self
            .lambda_client
            .get_function_code_signing_config()
            .function_name(function_name)
            .send()
            .await
        {
            Ok(signing) => signing,
            Err(_) => {
                return Ok(Some(unverified_interceptor(
                    expected_interceptor_arn,
                    "The code-signing configuration could not be verified.",
                )));
            }
        };
        let mut verification = assess_interceptor_verification(
            expected_interceptor_arn,
            alias_name,
            alias.alias_arn(),
            Some(function_version),
            configuration.version(),
            configuration.signing_job_arn(),
            signing.code_signing_config_arn(),
        );
        if let Some(variables) = configuration
            .environment()
            .and_then(|environment| environment.variables())
        {
            apply_run_token_environment(&mut verification, audience_cardinality, variables);
        }
        Ok(Some(verification))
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

    async fn list_credential_providers(
        &self,
        target_refs: &HashMap<String, Vec<String>>,
    ) -> Result<Vec<AgentInventoryCredentialProvider>, DiscoveryError> {
        let mut providers = Vec::new();
        let mut next_token = None;
        loop {
            let output = self
                .client
                .list_api_key_credential_providers()
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            providers.extend(output.credential_providers().iter().map(|provider| {
                AgentInventoryCredentialProvider {
                    credential_provider_arn: provider.credential_provider_arn().to_owned(),
                    name: provider.name().to_owned(),
                    target_refs: provider_target_refs(
                        target_refs,
                        provider.credential_provider_arn(),
                    ),
                    type_: "API_KEY".to_owned(),
                    vendor: None,
                }
            }));
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                break;
            }
        }
        let mut next_token = None;
        loop {
            let output = self
                .client
                .list_oauth2_credential_providers()
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            providers.extend(output.credential_providers().iter().map(|provider| {
                AgentInventoryCredentialProvider {
                    credential_provider_arn: provider.credential_provider_arn().to_owned(),
                    name: provider.name().to_owned(),
                    target_refs: provider_target_refs(
                        target_refs,
                        provider.credential_provider_arn(),
                    ),
                    type_: "OAUTH2".to_owned(),
                    vendor: Some(provider.credential_provider_vendor().as_str().to_owned()),
                }
            }));
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                break;
            }
        }
        let mut next_token = None;
        loop {
            let output = self
                .client
                .list_payment_credential_providers()
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            providers.extend(output.credential_providers().iter().map(|provider| {
                AgentInventoryCredentialProvider {
                    credential_provider_arn: provider.credential_provider_arn().to_owned(),
                    name: provider.name().to_owned(),
                    target_refs: provider_target_refs(
                        target_refs,
                        provider.credential_provider_arn(),
                    ),
                    type_: "PAYMENT".to_owned(),
                    vendor: Some(provider.credential_provider_vendor().as_str().to_owned()),
                }
            }));
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                break;
            }
        }
        providers.sort_by(|left, right| {
            left.credential_provider_arn
                .cmp(&right.credential_provider_arn)
        });
        Ok(providers)
    }

    async fn list_memories(&self) -> Result<Vec<AgentInventoryAgentCoreResource>, DiscoveryError> {
        let mut resources = Vec::new();
        let mut next_token = None;
        loop {
            let output = self
                .client
                .list_memories()
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            for resource in output.memories() {
                resources.push(AgentInventoryAgentCoreResource {
                    managed_by_resource_arn: resource.managed_by_resource_arn().map(str::to_owned),
                    name: None,
                    resource_arn: resource.arn().ok_or(DiscoveryError)?.to_owned(),
                    resource_id: resource.id().ok_or(DiscoveryError)?.to_owned(),
                    status: resource.status().ok_or(DiscoveryError)?.as_str().to_owned(),
                });
            }
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                return Ok(resources);
            }
        }
    }

    async fn list_code_interpreters(
        &self,
    ) -> Result<Vec<AgentInventoryAgentCoreResource>, DiscoveryError> {
        let mut resources = Vec::new();
        let mut next_token = None;
        loop {
            let output = self
                .client
                .list_code_interpreters()
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            resources.extend(output.code_interpreter_summaries().iter().map(|resource| {
                AgentInventoryAgentCoreResource {
                    managed_by_resource_arn: None,
                    name: resource.name().map(str::to_owned),
                    resource_arn: resource.code_interpreter_arn().to_owned(),
                    resource_id: resource.code_interpreter_id().to_owned(),
                    status: resource.status().as_str().to_owned(),
                }
            }));
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                return Ok(resources);
            }
        }
    }

    async fn list_browsers(&self) -> Result<Vec<AgentInventoryAgentCoreResource>, DiscoveryError> {
        let mut resources = Vec::new();
        let mut next_token = None;
        loop {
            let output = self
                .client
                .list_browsers()
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            resources.extend(output.browser_summaries().iter().map(|resource| {
                AgentInventoryAgentCoreResource {
                    managed_by_resource_arn: None,
                    name: resource.name().map(str::to_owned),
                    resource_arn: resource.browser_arn().to_owned(),
                    resource_id: resource.browser_id().to_owned(),
                    status: resource.status().as_str().to_owned(),
                }
            }));
            next_token = output.next_token().map(str::to_owned);
            if next_token.is_none() {
                return Ok(resources);
            }
        }
    }

    async fn list_inference_access(
        &self,
        runtimes: &[AgentInventoryRuntime],
    ) -> Result<
        (
            Vec<AgentInventoryRoleInferenceAccess>,
            Vec<AgentInventoryFinding>,
        ),
        DiscoveryError,
    > {
        let resources = self.list_inference_resources().await?;
        let mut role_arns = runtimes
            .iter()
            .filter_map(|runtime| runtime.execution_role_arn.clone())
            .collect::<Vec<_>>();
        role_arns.sort();
        role_arns.dedup();
        let mut access = Vec::new();
        let mut findings = Vec::new();
        for role_arn in role_arns {
            match self.role_policy_documents(&role_arn).await {
                Ok(documents) => {
                    match inference_access_from_policy_documents(&role_arn, &documents, &resources)
                    {
                        Ok(role_access) => access.push(role_access),
                        Err(_) => findings.push(inventory_evidence_missing(
                            "inferenceAccess",
                            &[
                                "iam:GetPolicy",
                                "iam:GetPolicyVersion",
                                "iam:GetRolePolicy",
                                "iam:ListAttachedRolePolicies",
                                "iam:ListRolePolicies",
                            ],
                            &role_arn,
                        )),
                    }
                }
                Err(_) => findings.push(inventory_evidence_missing(
                    "inferenceAccess",
                    &[
                        "iam:GetPolicy",
                        "iam:GetPolicyVersion",
                        "iam:GetRolePolicy",
                        "iam:ListAttachedRolePolicies",
                        "iam:ListRolePolicies",
                    ],
                    &role_arn,
                )),
            }
        }
        Ok((access, findings))
    }

    async fn list_inference_resources(&self) -> Result<Vec<InferenceResource>, DiscoveryError> {
        let models = self
            .bedrock_client
            .list_foundation_models()
            .send()
            .await
            .map_err(|_| DiscoveryError)?;
        let mut resources = models
            .model_summaries()
            .iter()
            .map(|model| InferenceResource {
                arn: model.model_arn().to_owned(),
                id: model.model_id().to_owned(),
                type_: "FOUNDATION_MODEL".to_owned(),
            })
            .collect::<Vec<_>>();
        let mut next_token = None;
        loop {
            let profiles = self
                .bedrock_client
                .list_inference_profiles()
                .set_next_token(next_token)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            resources.extend(
                profiles
                    .inference_profile_summaries()
                    .iter()
                    .map(|profile| InferenceResource {
                        arn: profile.inference_profile_arn().to_owned(),
                        id: profile.inference_profile_id().to_owned(),
                        type_: "INFERENCE_PROFILE".to_owned(),
                    }),
            );
            next_token = profiles.next_token().map(str::to_owned);
            if next_token.is_none() {
                break;
            }
        }
        resources.sort_by(|left, right| left.arn.cmp(&right.arn));
        resources.dedup_by(|left, right| left.arn == right.arn);
        Ok(resources)
    }

    async fn role_policy_documents(&self, role_arn: &str) -> Result<Vec<String>, DiscoveryError> {
        let role_name = role_arn
            .rsplit('/')
            .next()
            .filter(|name| !name.is_empty())
            .ok_or(DiscoveryError)?;
        let mut documents = Vec::new();
        let mut marker = None;
        loop {
            let output = self
                .iam_client
                .list_role_policies()
                .role_name(role_name)
                .set_marker(marker)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            for policy_name in output.policy_names() {
                let policy = self
                    .iam_client
                    .get_role_policy()
                    .role_name(role_name)
                    .policy_name(policy_name)
                    .send()
                    .await
                    .map_err(|_| DiscoveryError)?;
                let document = policy.policy_document();
                documents.push(
                    decode_iam_policy_document(document).unwrap_or_else(|| document.to_owned()),
                );
            }
            marker = output.marker().map(str::to_owned);
            if marker.is_none() {
                break;
            }
        }
        let mut marker = None;
        loop {
            let output = self
                .iam_client
                .list_attached_role_policies()
                .role_name(role_name)
                .set_marker(marker)
                .send()
                .await
                .map_err(|_| DiscoveryError)?;
            for attached in output.attached_policies() {
                let policy_arn = attached.policy_arn().ok_or(DiscoveryError)?;
                let policy = self
                    .iam_client
                    .get_policy()
                    .policy_arn(policy_arn)
                    .send()
                    .await
                    .map_err(|_| DiscoveryError)?;
                let version_id = policy
                    .policy()
                    .and_then(|policy| policy.default_version_id())
                    .ok_or(DiscoveryError)?;
                let version = self
                    .iam_client
                    .get_policy_version()
                    .policy_arn(policy_arn)
                    .version_id(version_id)
                    .send()
                    .await
                    .map_err(|_| DiscoveryError)?;
                let document = version
                    .policy_version()
                    .and_then(|version| version.document())
                    .ok_or(DiscoveryError)?;
                documents.push(
                    decode_iam_policy_document(document).unwrap_or_else(|| document.to_owned()),
                );
            }
            marker = output.marker().map(str::to_owned);
            if marker.is_none() {
                break;
            }
        }
        Ok(documents)
    }
}

fn provider_target_refs(
    target_refs: &HashMap<String, Vec<String>>,
    provider_arn: &str,
) -> Vec<String> {
    let mut refs = target_refs.get(provider_arn).cloned().unwrap_or_default();
    refs.sort();
    refs.dedup();
    refs
}

fn apply_run_token_environment(
    verification: &mut InterceptorVerification,
    audience_cardinality: RunTokenAudienceCardinality,
    variables: &HashMap<String, String>,
) {
    match parse_run_token_settings(audience_cardinality, |name| variables.get(name).cloned()) {
        Ok(settings) => {
            verification.run_token_issuer = Some(settings.issuer);
            verification.run_token_audiences = settings.audiences;
            verification.run_token_settings_error = None;
        }
        Err(error) => {
            verification.run_token_issuer = None;
            verification.run_token_audiences.clear();
            verification.run_token_settings_error = Some(error);
        }
    }
}

impl DiscoveryScanner for AwsDiscoveryScanner {
    type Error = DiscoveryScanError;

    fn safe_failure_operation(error: &Self::Error) -> Option<&'static str> {
        Some(error.operation)
    }

    fn scan(
        &self,
        expected_interceptors: &ExpectedInterceptors,
    ) -> impl Future<Output = Result<AgentInventory, Self::Error>> + Send {
        AwsDiscoveryScanner::scan(self, expected_interceptors)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct DiscoveryScanError {
    operation: &'static str,
}

impl DiscoveryScanError {
    const fn during(operation: &'static str) -> Self {
        Self { operation }
    }
}

impl fmt::Display for DiscoveryScanError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "Agent inventory discovery failed while {}.",
            self.operation
        )
    }
}

impl Error for DiscoveryScanError {}

fn scan_stage<T, E>(
    result: Result<T, E>,
    operation: &'static str,
) -> Result<T, DiscoveryScanError> {
    result.map_err(|_| DiscoveryScanError::during(operation))
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct DiscoveryError;

impl fmt::Display for DiscoveryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Agent inventory discovery failed.")
    }
}

impl Error for DiscoveryError {}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum PrivateNetworkCheckError {
    Discovery,
    MissingEvidence {
        runtime_name: String,
        evidence: &'static str,
    },
    Shared(PrivateNetworkBoundaryError),
}

impl fmt::Display for PrivateNetworkCheckError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Discovery => formatter.write_str(
                "The governed private network could not be checked against AgentCore runtimes.",
            ),
            Self::MissingEvidence {
                runtime_name,
                evidence,
            } => write!(
                formatter,
                "The governed private network could not be checked because AgentCore Runtime {runtime_name} has no readable {evidence}."
            ),
            Self::Shared(error) => error.fmt(formatter),
        }
    }
}

impl Error for PrivateNetworkCheckError {}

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
    expected_interceptors: &ExpectedInterceptors,
    scanner: &S,
    control: &C,
) -> Result<DiscoveryOutcome, DiscoveryRunError>
where
    S: DiscoveryScanner,
    C: DiscoveryControl,
{
    let pending = control
        .pending_requests(registration)
        .await
        .map_err(|_| DiscoveryRunError::PendingRequests)?;
    if !schedule.should_scan(now, !pending.is_empty()) {
        return Ok(DiscoveryOutcome {
            pending: pending.len(),
            scan: None,
        });
    }
    let inventory = match scanner.scan(expected_interceptors).await {
        Ok(inventory) => inventory,
        Err(error) => {
            for request in &pending {
                control
                    .fail_request(registration, request, DiscoveryFailure::Scan)
                    .await
                    .map_err(|_| DiscoveryRunError::RecordScanFailure)?;
            }
            return Err(DiscoveryRunError::Scan(S::safe_failure_operation(&error)));
        }
    };
    let mut outcome = DiscoveryOutcome {
        pending: pending.len(),
        scan: Some(ScanCounts {
            runtimes: inventory.runtimes.len(),
            gateways: inventory.gateways.len(),
            completed: 0,
        }),
    };
    if pending.is_empty() {
        control
            .report_inventory(registration, None, inventory)
            .await
            .map_err(|_| DiscoveryRunError::Report)?;
        schedule.record_success(now);
        return Ok(outcome);
    }

    let mut failure = None;
    for request in &pending {
        if control
            .report_inventory(registration, Some(&request.metadata.id), inventory.clone())
            .await
            .is_err()
        {
            control
                .fail_request(registration, request, DiscoveryFailure::Report)
                .await
                .map_err(|_| DiscoveryRunError::RecordReportFailure)?;
            failure.get_or_insert(DiscoveryRunError::Report);
            continue;
        }
        if control
            .complete_request(registration, request, reported_at)
            .await
            .is_err()
        {
            failure.get_or_insert(DiscoveryRunError::Complete);
        } else if let Some(scan) = &mut outcome.scan {
            scan.completed += 1;
        }
    }
    if let Some(error) = failure {
        Err(error)
    } else {
        schedule.record_success(now);
        Ok(outcome)
    }
}

/// What one discovery pass did, as counts only, for the renewal log line.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct DiscoveryOutcome {
    pending: usize,
    scan: Option<ScanCounts>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct ScanCounts {
    runtimes: usize,
    gateways: usize,
    completed: usize,
}

impl fmt::Display for DiscoveryOutcome {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "discovery pending={}", self.pending)?;
        match &self.scan {
            None => formatter.write_str(" scanned=no"),
            Some(scan) => write!(
                formatter,
                " scanned=yes runtimes={} gateways={} completed={}",
                scan.runtimes, scan.gateways, scan.completed
            ),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DiscoveryRunError {
    PendingRequests,
    Scan(Option<&'static str>),
    RecordScanFailure,
    Report,
    RecordReportFailure,
    Complete,
}

impl fmt::Display for DiscoveryRunError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::PendingRequests => {
                formatter.write_str("Inventory discovery could not read pending requests.")
            }
            Self::Scan(Some(operation)) => {
                write!(formatter, "Inventory discovery failed while {operation}.")
            }
            Self::Scan(None) => {
                formatter.write_str("Inventory discovery failed during the inventory scan.")
            }
            Self::RecordScanFailure => formatter
                .write_str("Inventory discovery could not record the failed inventory scan."),
            Self::Report => {
                formatter.write_str("Inventory discovery could not report the inventory.")
            }
            Self::RecordReportFailure => formatter
                .write_str("Inventory discovery could not record the failed inventory report."),
            Self::Complete => {
                formatter.write_str("Inventory discovery could not complete its request.")
            }
        }
    }
}

impl Error for DiscoveryRunError {}

pub fn evaluate_findings(
    inventory: &mut AgentInventory,
    expected_interceptors: &ExpectedInterceptors,
) {
    evaluate_findings_with_policy_reasons(inventory, expected_interceptors, &HashMap::new());
}

fn evaluate_findings_with_policy_reasons(
    inventory: &mut AgentInventory,
    expected_interceptors: &ExpectedInterceptors,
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
                "runtime",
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
        let entry_gateway = gateway_targets_runtime(gateway);
        let expected_interceptor_arn = expected_interceptors.for_entry_gateway(entry_gateway);
        let expected_request_interceptor_present =
            has_expected_request_interceptor(&gateway.interceptors, expected_interceptor_arn);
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
        if !expected_request_interceptor_present {
            let mut evidence = json!({
                "expectedInterceptorArn": expected_interceptor_arn,
                "configuredInterceptors": configured_interceptors,
            });
            if let Some(interceptor_slots) = gateway.interceptor_slots.as_ref() {
                evidence["interceptorSlots"] = json!(interceptor_slots);
            }
            findings.push(finding(
                "upgrades",
                GATEWAY_INTERCEPTOR_UNAPPROVED,
                gateway.gateway_arn.clone(),
                evidence,
            ));
        }
        if gateway.authorizer_type == "NONE"
            && !(entry_gateway && expected_request_interceptor_present)
        {
            findings.push(finding(
                "entry",
                GATEWAY_AUTHORIZER_NONE,
                gateway.gateway_arn.clone(),
                json!({ "authorizerType": gateway.authorizer_type }),
            ));
        }
        match gateway.policy_engine.as_ref() {
            Some(policy_engine) if policy_engine.mode == "LOG_ONLY" => {
                findings.push(finding(
                    "tools",
                    GATEWAY_POLICY_ENFORCEMENT_LOG_ONLY,
                    gateway.gateway_arn.clone(),
                    json!({
                        "policyEngineArn": policy_engine.arn,
                        "mode": policy_engine.mode,
                    }),
                ));
            }
            Some(policy_engine) if policy_engine.mode == "ENFORCE" => {}
            Some(policy_engine) => {
                findings.push(finding(
                    "tools",
                    GATEWAY_POLICY_ENFORCEMENT_EVIDENCE_MISSING,
                    gateway.gateway_arn.clone(),
                    json!({
                        "observedMode": policy_engine.mode,
                        "reason": "Gateway policy enforcement mode evidence is missing."
                    }),
                ));
            }
            None => {}
        }
    }
    sort_findings(&mut findings);
    inventory.findings = findings;
}

fn gateway_targets_runtime(gateway: &AgentInventoryGateway) -> bool {
    gateway.targets.iter().any(|target| {
        target
            .detail
            .as_ref()
            .and_then(|detail| detail.runtime_arn.as_ref())
            .is_some()
    })
}

fn has_expected_request_interceptor(
    interceptors: &[AgentInventoryGatewayInterceptor],
    expected_interceptor_arn: Option<&str>,
) -> bool {
    expected_interceptor_arn.is_some_and(|expected_interceptor_arn| {
        parse_lambda_alias_arn(expected_interceptor_arn).is_some()
            && interceptors.iter().any(|interceptor| {
                interceptor.lambda_arn == expected_interceptor_arn
                    && interceptor
                        .interception_points
                        .iter()
                        .any(|point| point == "REQUEST")
            })
    })
}

fn gateway_interceptor_slots(
    gateway_arn: &str,
    interceptors: &[AgentInventoryGatewayInterceptor],
    expected_interceptor_arn: Option<&str>,
    expected_interceptor_verified: bool,
) -> AgentInventoryGatewayInterceptorSlots {
    let unrecognized_point = interceptors.iter().any(|interceptor| {
        interceptor.interception_points.is_empty()
            || interceptor
                .interception_points
                .iter()
                .any(|point| point != "REQUEST" && point != "RESPONSE")
    });
    if unrecognized_point {
        let unknown = || AgentInventoryGatewayInterceptorSlot {
            classification: "unknown".to_owned(),
            function_name: None,
            lambda_arn: None,
            reason: Some(
                "The interceptor configuration uses an unrecognized interception point.".to_owned(),
            ),
        };
        return AgentInventoryGatewayInterceptorSlots {
            request: unknown(),
            response: unknown(),
        };
    }

    let gateway_account = parse_arn_account(gateway_arn, "bedrock-agentcore");
    AgentInventoryGatewayInterceptorSlots {
        request: classify_interceptor_slot(
            "REQUEST",
            gateway_account,
            interceptors,
            expected_interceptor_arn,
            expected_interceptor_verified,
        ),
        response: classify_interceptor_slot(
            "RESPONSE",
            gateway_account,
            interceptors,
            expected_interceptor_arn,
            expected_interceptor_verified,
        ),
    }
}

fn classify_interceptor_slot(
    point: &str,
    gateway_account: Option<&str>,
    interceptors: &[AgentInventoryGatewayInterceptor],
    expected_interceptor_arn: Option<&str>,
    expected_interceptor_verified: bool,
) -> AgentInventoryGatewayInterceptorSlot {
    let matching = interceptors
        .iter()
        .filter(|interceptor| {
            interceptor
                .interception_points
                .iter()
                .any(|configured| configured == point)
        })
        .collect::<Vec<_>>();
    if matching.is_empty() {
        return AgentInventoryGatewayInterceptorSlot {
            classification: "empty".to_owned(),
            function_name: None,
            lambda_arn: None,
            reason: None,
        };
    }
    if matching.len() > 1 {
        return AgentInventoryGatewayInterceptorSlot {
            classification: "unknown".to_owned(),
            function_name: None,
            lambda_arn: None,
            reason: Some("Several interceptors are configured for this slot.".to_owned()),
        };
    }

    let interceptor = matching[0];
    let Some((account, function_name)) = parse_lambda_function_arn(&interceptor.lambda_arn) else {
        return AgentInventoryGatewayInterceptorSlot {
            classification: "unknown".to_owned(),
            function_name: None,
            lambda_arn: Some(interceptor.lambda_arn.clone()),
            reason: Some("The interceptor function could not be identified.".to_owned()),
        };
    };
    let same_account = gateway_account.is_some_and(|gateway| gateway == account);
    let expected = expected_interceptor_arn.is_some_and(|expected| {
        expected == interceptor.lambda_arn && parse_lambda_alias_arn(expected).is_some()
    });
    let (classification, reason) = if !same_account {
        (
            "unknown",
            Some("The interceptor function is outside this gateway's account.".to_owned()),
        )
    } else if expected && expected_interceptor_verified {
        ("hypershell", None)
    } else if expected {
        (
            "unknown",
            Some("The configured HyperShell check could not be verified.".to_owned()),
        )
    } else {
        ("customer", None)
    };
    AgentInventoryGatewayInterceptorSlot {
        classification: classification.to_owned(),
        function_name: Some(function_name.to_owned()),
        lambda_arn: Some(interceptor.lambda_arn.clone()),
        reason,
    }
}

fn parse_arn_account<'a>(arn: &'a str, service: &str) -> Option<&'a str> {
    let parts = arn.split(':').collect::<Vec<_>>();
    (parts.len() >= 6
        && parts[0] == "arn"
        && !parts[1].is_empty()
        && parts[2] == service
        && !parts[3].is_empty()
        && !parts[4].is_empty())
    .then_some(parts[4])
}

fn parse_lambda_function_arn(arn: &str) -> Option<(&str, &str)> {
    let parts = arn.split(':').collect::<Vec<_>>();
    ((parts.len() == 7 || parts.len() == 8)
        && parts[0] == "arn"
        && !parts[1].is_empty()
        && parts[2] == "lambda"
        && !parts[3].is_empty()
        && !parts[4].is_empty()
        && parts[5] == "function"
        && !parts[6].is_empty()
        && (parts.len() == 7 || !parts[7].is_empty()))
    .then_some((parts[4], parts[6]))
}

fn assess_resource_policy(policy: Option<&str>, runtime_arn: &str) -> ResourcePolicyAssessment {
    assess_resource_policy_for_entry(policy, runtime_arn, None)
}

// Every input here was read successfully (a failed read stops the scan), so the result is always definite.
fn assess_runtime_policy(
    policy: Option<&str>,
    runtime_arn: &str,
    entry_roles: &[String],
) -> ResourcePolicyAssessment {
    let Some((first_role, other_roles)) = entry_roles.split_first() else {
        // No governed entry gateway targets this runtime, so no policy can route callers through one.
        let mut assessment = assess_resource_policy(policy, runtime_arn);
        if assessment.failure_reason != Some(POLICY_MISSING) {
            assessment.summary.caller_restricted = false;
            assessment.failure_reason = Some(POLICY_NO_ENTRY_GATEWAY);
        }
        return assessment;
    };
    // With several governed entry gateways, a policy whose only exception is one of their roles admits only
    // governed callers.
    let first = assess_resource_policy_for_entry(policy, runtime_arn, Some(first_role));
    if first.failure_reason.is_none() {
        return first;
    }
    other_roles
        .iter()
        .map(|role| assess_resource_policy_for_entry(policy, runtime_arn, Some(role)))
        .find(|assessment| assessment.failure_reason.is_none())
        .unwrap_or(first)
}

fn assess_resource_policy_for_entry(
    policy: Option<&str>,
    runtime_arn: &str,
    expected_entry_role_arn: Option<&str>,
) -> ResourcePolicyAssessment {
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
    let mut wrong_entry_role = false;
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
        if expected_entry_role_arn.is_some_and(|expected| {
            !statement.get("Condition").is_some_and(|condition| {
                condition_is_exact_entry_role_exception(condition, expected)
            })
        }) {
            wrong_entry_role = true;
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
    if wrong_entry_role {
        failed_policy_assessment(POLICY_WRONG_ENTRY_ROLE)
    } else if unbounded_exception {
        failed_policy_assessment(POLICY_UNBOUNDED_EXCEPTION)
    } else if wrong_resource {
        failed_policy_assessment(POLICY_WRONG_RESOURCE)
    } else {
        failed_policy_assessment(POLICY_NO_DENY)
    }
}

const CALLERS_LISTED: &str = "listed";
const CALLERS_OPEN: &str = "open";
const CALLERS_TOKEN_ONLY: &str = "tokenOnly";
const CALLERS_UNKNOWN: &str = "unknown";

// Who may invoke the runtime, as far as its own authorizer and resource policy state it. A denial of invocation to every principal except an exact list of
// principal ARNs is the only thing that bounds callers: the list is then everyone the policy lets through. Without
// one, no principal is named here. Anything the policy states that
// can't be read exactly (wildcards, other condition keys, NotAction) makes the answer unknown, never a guess.
fn runtime_callers(
    policy: Option<&str>,
    runtime_arn: &str,
    authorizer_type: &str,
    gateway_roles: &[(String, String)],
) -> AgentInventoryRuntimeCallers {
    let callers = |evaluation: &str, principals| AgentInventoryRuntimeCallers {
        evaluation: evaluation.to_owned(),
        principals,
    };
    // Without a bounding denial, an IAM runtime is open to the account's IAM and a token runtime to any holder
    // of a token it accepts; a token runtime refuses IAM callers outright.
    let unbounded = match authorizer_type {
        "IAM" => CALLERS_OPEN,
        "CUSTOM_JWT" => CALLERS_TOKEN_ONLY,
        _ => return callers(CALLERS_UNKNOWN, Vec::new()),
    };
    let listed = match iam_caller_boundary(policy, runtime_arn, RUNTIME_INVOCATION_ACTIONS) {
        IamCallerBoundary::Open => return callers(unbounded, Vec::new()),
        IamCallerBoundary::Unknown => return callers(CALLERS_UNKNOWN, Vec::new()),
        IamCallerBoundary::Listed(listed) => listed,
    };
    // A token runtime refuses IAM callers, and nothing shows that a denial keyed on IAM principals binds token
    // holders, so its principal list can't be stated.
    if authorizer_type != "IAM" {
        return callers(CALLERS_UNKNOWN, Vec::new());
    }
    callers(
        CALLERS_LISTED,
        listed
            .into_iter()
            .map(|principal_arn| {
                let gateway_arn = gateway_roles
                    .iter()
                    .find(|(role_arn, _)| *role_arn == principal_arn)
                    .map(|(_, gateway_arn)| gateway_arn.clone());
                AgentInventoryRuntimeCaller {
                    route: if gateway_arn.is_some() {
                        "entryGateway"
                    } else {
                        "direct"
                    }
                    .to_owned(),
                    gateway_arn,
                    principal_arn,
                }
            })
            .collect(),
    )
}

// Who may enter a gateway, using only the gateway's inbound authorizer and its own resource policy. IAM callers
// are named only when a deny of InvokeGateway closes the resource to every principal except an exact ARN list.
// JWT audiences and clients are selectors from the authorizer, not identities inferred from tokens.
fn gateway_callers(
    policy: Option<&str>,
    gateway_arn: &str,
    authorizer_type: &str,
    authorizer: Option<&AuthorizerConfiguration>,
) -> AgentInventoryGatewayCallers {
    let callers = |evaluation: &str, subjects| AgentInventoryGatewayCallers {
        evaluation: evaluation.to_owned(),
        subjects,
    };
    if authorizer_type == "NONE" {
        return callers(CALLERS_OPEN, Vec::new());
    }
    if authorizer_type == "CUSTOM_JWT" {
        let Some(jwt) =
            authorizer.and_then(|authorizer| authorizer.as_custom_jwt_authorizer().ok())
        else {
            return callers(CALLERS_UNKNOWN, Vec::new());
        };
        let mut subjects = std::collections::BTreeSet::new();
        subjects.extend(
            jwt.allowed_audience()
                .iter()
                .map(|value| value.trim())
                .filter(|value| !value.is_empty())
                .map(|value| ("jwtAudience", value.to_owned())),
        );
        subjects.extend(
            jwt.allowed_clients()
                .iter()
                .map(|value| value.trim())
                .filter(|value| !value.is_empty())
                .map(|value| ("jwtClient", value.to_owned())),
        );
        if subjects.is_empty() {
            return callers(CALLERS_UNKNOWN, Vec::new());
        }
        return callers(
            CALLERS_LISTED,
            subjects
                .into_iter()
                .map(|(kind, value)| AgentInventoryGatewayCaller {
                    kind: kind.to_owned(),
                    value,
                })
                .collect(),
        );
    }
    if authorizer_type != "AWS_IAM" {
        return callers(CALLERS_UNKNOWN, Vec::new());
    }
    let listed =
        match iam_caller_boundary(policy, gateway_arn, &["bedrock-agentcore:InvokeGateway"]) {
            IamCallerBoundary::Open => return callers(CALLERS_OPEN, Vec::new()),
            IamCallerBoundary::Unknown => return callers(CALLERS_UNKNOWN, Vec::new()),
            IamCallerBoundary::Listed(listed) => listed,
        };
    callers(
        CALLERS_LISTED,
        listed
            .into_iter()
            .map(|value| AgentInventoryGatewayCaller {
                kind: "iamPrincipal".to_owned(),
                value,
            })
            .collect(),
    )
}

enum IamCallerBoundary {
    Listed(std::collections::BTreeSet<String>),
    Open,
    Unknown,
}

fn iam_caller_boundary(
    policy: Option<&str>,
    resource_arn: &str,
    required_actions: &[&str],
) -> IamCallerBoundary {
    let Some(policy) = policy.filter(|policy| !policy.is_empty()) else {
        return IamCallerBoundary::Open;
    };
    let statements = serde_json::from_str::<Value>(policy)
        .ok()
        .and_then(|policy| policy.get("Statement").cloned())
        .map(|statements| {
            statements
                .as_array()
                .cloned()
                .unwrap_or_else(|| vec![statements])
        })
        .unwrap_or_default();
    if statements.is_empty()
        || !statements.iter().all(statement_is_unambiguous)
        || statements.iter().any(statement_is_deny_with_not_action)
        || statements.iter().any(|statement| {
            statement.get("NotPrincipal").is_some()
                && statement_is_deny(statement)
                && statement_action_allows(statement, required_actions)
                && statement_resource_covers_runtime(statement, resource_arn)
        })
        || statements.iter().any(|statement| {
            statement_is_partial_caller_deny_for(statement, required_actions)
                && statement_resource_covers_runtime(statement, resource_arn)
        })
    {
        return IamCallerBoundary::Unknown;
    }
    let mut listed: Option<std::collections::BTreeSet<String>> = None;
    for statement in statements.iter().filter(|statement| {
        statement_is_unlisted_caller_deny_for(statement, required_actions)
            && statement_resource_covers_runtime(statement, resource_arn)
    }) {
        let excepted = match statement.get("Condition") {
            None => std::collections::BTreeSet::new(),
            Some(condition) if !condition_is_bounded_principal_exception_list(condition) => {
                return IamCallerBoundary::Unknown;
            }
            Some(condition) => match excepted_principal_arns(condition) {
                Some(excepted) => excepted,
                // An exception for a whole account or organization names no principals: IAM decides there.
                None => continue,
            },
        };
        listed = Some(match listed {
            Some(listed) => listed.intersection(&excepted).cloned().collect(),
            None => excepted,
        });
    }
    listed.map_or(IamCallerBoundary::Open, IamCallerBoundary::Listed)
}

fn value_matches_action(value: &Value, required: &str) -> bool {
    match value {
        Value::String(pattern) => iam_action_matches(pattern, required),
        Value::Array(patterns) => patterns
            .iter()
            .any(|pattern| value_matches_action(pattern, required)),
        _ => false,
    }
}

fn value_covers_actions(value: &Value, required_actions: &[&str]) -> bool {
    required_actions
        .iter()
        .all(|required| value_matches_action(value, required))
}

fn value_allows_any_action(value: &Value, required_actions: &[&str]) -> bool {
    required_actions
        .iter()
        .any(|required| value_matches_action(value, required))
}

fn statement_action_allows(statement: &Value, required_actions: &[&str]) -> bool {
    if let Some(action) = statement.get("Action") {
        return value_allows_any_action(action, required_actions);
    }
    statement
        .get("NotAction")
        .is_some_and(|action| !value_allows_any_action(action, required_actions))
}

fn statement_is_unlisted_caller_deny_for(statement: &Value, required_actions: &[&str]) -> bool {
    statement_is_deny(statement)
        && statement
            .get("Action")
            .is_some_and(|action| value_covers_actions(action, required_actions))
        && statement.get("NotAction").is_none()
        && statement.get("Principal").is_some_and(principal_allows_all)
}

fn statement_is_partial_caller_deny_for(statement: &Value, required_actions: &[&str]) -> bool {
    statement_is_deny(statement)
        && statement.get("Action").is_some_and(|action| {
            value_allows_any_action(action, required_actions)
                && !value_covers_actions(action, required_actions)
        })
        && statement.get("Principal").is_some_and(principal_allows_all)
}

fn statement_is_deny(statement: &Value) -> bool {
    statement
        .get("Effect")
        .and_then(Value::as_str)
        .is_some_and(|effect| effect.eq_ignore_ascii_case("Deny"))
}

// AWS Service Authorization Reference, read 2026-12-11:
// https://docs.aws.amazon.com/service-authorization/latest/reference/list_bedrock-agentcore.html
const RUNTIME_INVOCATION_ACTIONS: &[&str] = &[
    "bedrock-agentcore:InvokeAgentRuntime",
    "bedrock-agentcore:InvokeAgentRuntimeCommand",
    "bedrock-agentcore:InvokeAgentRuntimeCommandShell",
    "bedrock-agentcore:InvokeAgentRuntimeForUser",
    "bedrock-agentcore:InvokeAgentRuntimeWithWebSocketStream",
    "bedrock-agentcore:InvokeAgentRuntimeWithWebSocketStreamForUser",
];

// The principal ARNs a bounded exception list names, or None when any of its keys excepts a whole account or
// organization instead.
fn excepted_principal_arns(condition: &Value) -> Option<std::collections::BTreeSet<String>> {
    let mut arns = std::collections::BTreeSet::new();
    for clauses in condition.as_object()?.values() {
        for (key, values) in clauses.as_object()? {
            if !key.eq_ignore_ascii_case("aws:PrincipalArn") {
                return None;
            }
            match values {
                Value::String(value) => {
                    arns.insert(value.clone());
                }
                Value::Array(values) => {
                    arns.extend(values.iter().filter_map(Value::as_str).map(str::to_owned));
                }
                _ => return None,
            }
        }
    }
    Some(arns)
}

fn condition_is_exact_entry_role_exception(condition: &Value, expected: &str) -> bool {
    let Some(operators) = condition.as_object() else {
        return false;
    };
    operators.len() == 1
        && operators.iter().all(|(operator, clauses)| {
            matches!(
                operator.to_ascii_lowercase().as_str(),
                "arnnotequals" | "stringnotequals"
            ) && clauses.as_object().is_some_and(|clauses| {
                clauses.len() == 1
                    && clauses.iter().all(|(key, values)| {
                        key.eq_ignore_ascii_case("aws:PrincipalArn")
                            && (values == expected
                                || values.as_array().is_some_and(|values| {
                                    values.len() == 1 && values[0] == expected
                                }))
                    })
            })
        })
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

// A denial that closes the runtime to unlisted callers must cover the whole invoke action family: one that
// names only the base action leaves the others (running a command in a session, for one) open.
fn statement_is_unlisted_caller_deny(statement: &Value) -> bool {
    statement_is_unlisted_caller_deny_for(statement, RUNTIME_INVOCATION_ACTIONS)
}

fn statement_is_deny_with_not_action(statement: &Value) -> bool {
    statement
        .get("Effect")
        .and_then(Value::as_str)
        .is_some_and(|effect| effect.eq_ignore_ascii_case("Deny"))
        && statement.get("NotAction").is_some()
}

fn statement_action_allows_runtime_invocation(statement: &Value) -> bool {
    statement_action_allows(statement, RUNTIME_INVOCATION_ACTIONS)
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

fn decode_iam_policy_document(document: &str) -> Option<String> {
    let url = Url::parse(&format!("https://policy.invalid/?document={document}")).ok()?;
    url.query_pairs()
        .find(|(name, _)| name == "document")
        .map(|(_, value)| value.into_owned())
}

fn inference_access_from_policy_documents(
    execution_role_arn: &str,
    documents: &[String],
    resources: &[InferenceResource],
) -> Result<AgentInventoryRoleInferenceAccess, DiscoveryError> {
    let mut access = Vec::new();
    for document in documents {
        let policy = serde_json::from_str::<Value>(document).map_err(|_| DiscoveryError)?;
        for statement in policy
            .get("Statement")
            .map(value_as_slice)
            .unwrap_or_default()
        {
            let Some(effect) = statement.get("Effect").and_then(Value::as_str) else {
                continue;
            };
            if !effect.eq_ignore_ascii_case("allow") && !effect.eq_ignore_ascii_case("deny") {
                continue;
            }
            let mut actions = statement
                .get("Action")
                .map(value_as_slice)
                .unwrap_or_default()
                .into_iter()
                .filter_map(Value::as_str)
                .filter(|action| {
                    iam_action_matches(action, "bedrock:InvokeModel")
                        || iam_action_matches(action, "bedrock:InvokeModelWithResponseStream")
                })
                .map(str::to_owned)
                .collect::<Vec<_>>();
            actions.sort();
            actions.dedup();
            if actions.is_empty() {
                continue;
            }
            for resource in resources.iter().filter(|resource| {
                if let Some(patterns) = statement.get("Resource") {
                    return value_as_slice(patterns)
                        .iter()
                        .filter_map(|value| value.as_str())
                        .any(|pattern| wildcard_matches(pattern, &resource.arn));
                }
                statement.get("NotResource").is_some_and(|patterns| {
                    !value_as_slice(patterns)
                        .iter()
                        .filter_map(|value| value.as_str())
                        .any(|pattern| wildcard_matches(pattern, &resource.arn))
                })
            }) {
                access.push(AgentInventoryInferenceResourceAccess {
                    actions: actions.clone(),
                    effect: effect.to_ascii_uppercase(),
                    resource_arn: resource.arn.clone(),
                    resource_id: resource.id.clone(),
                    resource_type: resource.type_.clone(),
                });
            }
        }
    }
    access.sort_by(|left, right| {
        left.effect
            .cmp(&right.effect)
            .then(left.resource_arn.cmp(&right.resource_arn))
            .then(left.actions.cmp(&right.actions))
    });
    access.dedup_by(|left, right| {
        left.effect == right.effect
            && left.resource_arn == right.resource_arn
            && left.actions == right.actions
    });
    Ok(AgentInventoryRoleInferenceAccess {
        execution_role_arn: execution_role_arn.to_owned(),
        resources: access,
    })
}

fn value_as_slice(value: &Value) -> Vec<&Value> {
    value
        .as_array()
        .map_or_else(|| vec![value], |values| values.iter().collect())
}

fn public_network_finding(
    runtime_arn: &str,
    network: Option<&aws_sdk_bedrockagentcorecontrol::types::NetworkConfiguration>,
) -> Option<AgentInventoryFinding> {
    match network.map(|network| network.network_mode().as_str()) {
        Some("PUBLIC") => Some(finding(
            "network",
            RUNTIME_NETWORK_PUBLIC,
            runtime_arn.to_owned(),
            json!({ "networkMode": "PUBLIC" }),
        )),
        Some("VPC") => None,
        observed_mode => Some(finding(
            "network",
            RUNTIME_NETWORK_EVIDENCE_MISSING,
            runtime_arn.to_owned(),
            json!({
                "observedNetworkMode": observed_mode,
                "reason": "Runtime network configuration evidence is missing."
            }),
        )),
    }
}

fn connection_provisioner_network_finding(network: Option<&str>) -> Option<AgentInventoryFinding> {
    (network == Some("open")).then(|| {
        finding(
            "network",
            CONNECTION_PROVISIONER_NETWORK_OPEN,
            "inventory".to_owned(),
            json!({ "network": "open" }),
        )
    })
}

fn policy_enforcement_finding(
    policy_arn: &str,
    enforcement_mode: Option<&str>,
) -> Option<AgentInventoryFinding> {
    match enforcement_mode {
        Some("LOG_ONLY") => Some(finding(
            "tools",
            POLICY_ENFORCEMENT_LOG_ONLY,
            policy_arn.to_owned(),
            json!({ "enforcementMode": "LOG_ONLY" }),
        )),
        Some("ACTIVE") => None,
        observed_mode => Some(finding(
            "tools",
            POLICY_ENFORCEMENT_EVIDENCE_MISSING,
            policy_arn.to_owned(),
            json!({
                "observedEnforcementMode": observed_mode,
                "reason": "Policy enforcement mode evidence is missing."
            }),
        )),
    }
}

fn parse_lambda_alias_arn(arn: &str) -> Option<(&str, &str)> {
    let parts = arn.split(':').collect::<Vec<_>>();
    if parts.len() != 8
        || parts[0] != "arn"
        || parts[2] != "lambda"
        || parts[5] != "function"
        || parts[6].is_empty()
        || parts[7].is_empty()
        || parts[7] == "$LATEST"
        || parts[7].bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    Some((parts[6], parts[7]))
}

fn assess_interceptor_verification(
    expected_interceptor_arn: &str,
    alias_name: &str,
    alias_arn: Option<&str>,
    function_version: Option<&str>,
    configured_version: Option<&str>,
    signing_job_arn: Option<&str>,
    code_signing_config_arn: &str,
) -> InterceptorVerification {
    let approved = alias_arn == Some(expected_interceptor_arn)
        && function_version.is_some()
        && configured_version == function_version
        && signing_job_arn.is_some()
        && !code_signing_config_arn.is_empty();
    InterceptorVerification {
        approved,
        evidence: json!({
            "expectedInterceptorArn": expected_interceptor_arn,
            "aliasArn": alias_arn,
            "alias": alias_name,
            "functionVersion": function_version,
            "configuredVersion": configured_version,
            "signingJobArn": signing_job_arn,
            "codeSigningConfigArn": code_signing_config_arn,
            "reason": (!approved).then_some(
                "The expected alias does not resolve to a signed published version with a code-signing configuration."
            )
        }),
        run_token_issuer: None,
        run_token_audiences: Vec::new(),
        run_token_settings_error: None,
    }
}

fn unverified_interceptor(
    expected_interceptor_arn: &str,
    reason: &'static str,
) -> InterceptorVerification {
    InterceptorVerification {
        approved: false,
        evidence: json!({
            "expectedInterceptorArn": expected_interceptor_arn,
            "reason": reason,
        }),
        run_token_issuer: None,
        run_token_audiences: Vec::new(),
        run_token_settings_error: None,
    }
}

fn unapproved_interceptor_finding(
    resource_ref: &str,
    verification: &InterceptorVerification,
) -> Option<AgentInventoryFinding> {
    (!verification.approved).then(|| {
        finding(
            "upgrades",
            GATEWAY_INTERCEPTOR_UNAPPROVED,
            resource_ref.to_owned(),
            verification.evidence.clone(),
        )
    })
}

fn finding_topic_rank(topic: &str) -> usize {
    match topic {
        "entry" => 0,
        "runtime" => 1,
        "network" => 2,
        "tools" => 3,
        "upgrades" => 4,
        _ => 5,
    }
}

fn sort_findings(findings: &mut [AgentInventoryFinding]) {
    findings.sort_by(|left, right| {
        finding_topic_rank(&left.topic)
            .cmp(&finding_topic_rank(&right.topic))
            .then_with(|| left.code.cmp(&right.code))
            .then_with(|| left.resource_ref.cmp(&right.resource_ref))
    });
}

// A routing rule as the map shows it: which callers, paths and models it matches and where it sends them. Bundle
// contents and traffic-split metadata are not reported.
fn routing_rule(
    rule: &aws_sdk_bedrockagentcorecontrol::types::GatewayRuleDetail,
) -> AgentInventoryGatewayRoutingRule {
    use aws_sdk_bedrockagentcorecontrol::types::{Action, Condition, RouteToTargetAction};
    let mut principals = Vec::new();
    let mut paths = Vec::new();
    let mut models = Vec::new();
    for condition in rule.conditions() {
        match condition {
            Condition::MatchPrincipals(matching) => {
                principals.extend(matching.any_of().iter().filter_map(|entry| {
                    let principal = entry.as_iam_principal().ok()?;
                    Some(AgentInventoryGatewayRoutingRulePrincipalsItem {
                        pattern: principal.arn().to_owned(),
                        operator: principal
                            .operator()
                            .map(|operator| operator.as_str().to_owned()),
                    })
                }));
            }
            Condition::MatchPaths(matching) => paths.extend(matching.any_of().iter().cloned()),
            Condition::MatchModels(matching) => {
                models.extend(
                    matching
                        .any_of()
                        .iter()
                        .map(|entry| entry.value().to_owned()),
                );
            }
            _ => {}
        }
    }
    let actions = rule
        .actions()
        .iter()
        .map(|action| match action {
            Action::RouteToTarget(RouteToTargetAction::StaticRoute(route)) => {
                AgentInventoryGatewayRoutingAction {
                    kind: "routeToTarget".to_owned(),
                    targets: vec![route.target_name().to_owned()],
                }
            }
            Action::RouteToTarget(RouteToTargetAction::WeightedRoute(route)) => {
                AgentInventoryGatewayRoutingAction {
                    kind: "routeToTarget".to_owned(),
                    targets: route
                        .traffic_split()
                        .iter()
                        .map(|split| split.target_name().to_owned())
                        .collect(),
                }
            }
            Action::ConfigurationBundle(_) => AgentInventoryGatewayRoutingAction {
                kind: "configurationOverride".to_owned(),
                targets: Vec::new(),
            },
            _ => AgentInventoryGatewayRoutingAction {
                kind: "unknown".to_owned(),
                targets: Vec::new(),
            },
        })
        .collect();
    AgentInventoryGatewayRoutingRule {
        priority: u64::try_from(rule.priority())
            .ok()
            .and_then(std::num::NonZeroU64::new)
            .unwrap_or(std::num::NonZeroU64::MIN),
        status: Some(rule.status().as_str().to_owned()),
        system: Some(rule.system().is_some()),
        principals,
        paths,
        models,
        actions,
    }
}

// Rates only: dimension values can name callers or carry request content, so they are never reported.
fn rate_limit(
    limit: &aws_sdk_bedrockagentcorecontrol::types::GatewayRateLimitDetail,
) -> AgentInventoryGatewayRateLimit {
    let mut limits = Vec::new();
    for entry in limit.entries() {
        for (metric, rates) in [
            ("requests", entry.requests()),
            ("tokens", entry.tokens()),
            ("connections", entry.connections()),
        ] {
            limits.extend(
                rates
                    .iter()
                    .map(|rate| AgentInventoryGatewayRateLimitValue {
                        metric: metric.to_owned(),
                        rate: rate.rate(),
                        period: rate.period().as_str().to_owned(),
                    }),
            );
        }
    }
    AgentInventoryGatewayRateLimit {
        status: Some(limit.status().as_str().to_owned()),
        dimension_keys: limit.dimension_keys().to_vec(),
        limits,
    }
}

fn no_rate_limit_finding(gateway_arn: &str) -> AgentInventoryFinding {
    finding(
        "tools",
        GATEWAY_RATE_LIMITS_NONE,
        gateway_arn.to_owned(),
        json!({ "rateLimits": 0 }),
    )
}

fn inventory_evidence_missing(
    read_family: &str,
    actions: &[&str],
    resource_ref: &str,
) -> AgentInventoryFinding {
    finding(
        "tools",
        INVENTORY_EVIDENCE_MISSING,
        resource_ref.to_owned(),
        json!({ "readFamily": read_family, "actions": actions }),
    )
}

fn finding(
    topic: &'static str,
    code: &'static str,
    resource_ref: String,
    evidence: Value,
) -> AgentInventoryFinding {
    AgentInventoryFinding {
        topic: topic.to_owned(),
        code: code.to_owned(),
        resource_ref,
        evidence: evidence.as_object().cloned().unwrap_or_else(Map::new),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use aws_sdk_bedrockagentcorecontrol::config::{Credentials, Region};
    use aws_sdk_bedrockagentcorecontrol::types as control_types;
    use aws_smithy_http_client::test_util::{ReplayEvent, StaticReplayClient};
    use aws_smithy_types::body::SdkBody;
    use http::{Request, Response};
    use serde::Deserialize;

    const RUNTIME_ARN: &str = "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/example";

    fn raw_interceptor(points: &[&str], lambda_arn: &str) -> AgentInventoryGatewayInterceptor {
        AgentInventoryGatewayInterceptor {
            interception_points: points.iter().map(|point| (*point).to_owned()).collect(),
            lambda_arn: lambda_arn.to_owned(),
        }
    }

    #[test]
    fn runtime_detail_normalizes_iam_and_public_network_defaults() {
        assert_eq!(runtime_authorizer_type(None), "IAM");
        let network = control_types::NetworkConfiguration::builder()
            .network_mode(control_types::NetworkMode::Public)
            .build()
            .expect("public network");

        let network = runtime_network(Some(&network)).expect("runtime network");
        assert_eq!(network.mode, "PUBLIC");
        assert_eq!(network.subnet_ids, None);
        assert_eq!(network.security_group_ids, None);
        assert_eq!(network.requires_service_s3_endpoint, None);
    }

    #[test]
    fn target_details_keep_coordinates_and_omit_endpoint_paths() {
        let runtime = TargetConfiguration::Http(HttpTargetConfiguration::AgentcoreRuntime(
            control_types::RuntimeTargetConfiguration::builder()
                .arn(RUNTIME_ARN)
                .qualifier("live")
                .build()
                .expect("runtime target"),
        ));
        let runtime = target_detail(Some(&runtime), &[]).expect("runtime detail");
        assert_eq!(runtime.kind, "AGENTCORE_RUNTIME");
        assert_eq!(runtime.runtime_arn.as_deref(), Some(RUNTIME_ARN));
        assert_eq!(runtime.qualifier.as_deref(), Some("live"));

        let lambda = TargetConfiguration::Mcp(McpTargetConfiguration::Lambda(
            control_types::McpLambdaTargetConfiguration::builder()
                .lambda_arn("arn:aws:lambda:us-west-2:123456789012:function:example")
                .build()
                .expect("Lambda target"),
        ));
        let lambda = target_detail(Some(&lambda), &[]).expect("Lambda detail");
        assert_eq!(lambda.kind, "LAMBDA");
        assert_eq!(
            lambda.lambda_arn.as_deref(),
            Some("arn:aws:lambda:us-west-2:123456789012:function:example")
        );

        let server = TargetConfiguration::Mcp(McpTargetConfiguration::McpServer(
            control_types::McpServerTargetConfiguration::builder()
                .endpoint("https://tools.example.invalid/private/path?key=hidden")
                .build()
                .expect("MCP server target"),
        ));
        let server = target_detail(Some(&server), &[]).expect("MCP server detail");
        assert_eq!(server.kind, "MCP_SERVER");
        assert_eq!(
            server.endpoint_host.as_deref(),
            Some("tools.example.invalid")
        );
    }

    #[test]
    fn target_details_cover_schema_connector_and_inference_variants() {
        let openapi = TargetConfiguration::Mcp(McpTargetConfiguration::OpenApiSchema(
            ApiSchemaConfiguration::InlinePayload("{}".to_owned()),
        ));
        let openapi = target_detail(Some(&openapi), &[]).expect("OpenAPI detail");
        assert_eq!(openapi.kind, "OPENAPI");
        assert_eq!(openapi.schema_source.as_deref(), Some("INLINE"));

        let connector = TargetConfiguration::Mcp(McpTargetConfiguration::Connector(
            control_types::ConnectorTargetConfiguration::builder()
                .source(
                    control_types::ConnectorSource::builder()
                        .connector_id("example-connector")
                        .version("1")
                        .build()
                        .expect("connector source"),
                )
                .build(),
        ));
        let connector = target_detail(Some(&connector), &[]).expect("connector detail");
        assert_eq!(connector.kind, "MCP_CONNECTOR");
        assert_eq!(connector.connector_id.as_deref(), Some("example-connector"));
        assert_eq!(connector.connector_version.as_deref(), Some("1"));

        let inference = TargetConfiguration::Inference(InferenceTargetConfiguration::Provider(
            control_types::InferenceProviderTargetConfiguration::builder()
                .endpoint("https://models.example.invalid/v1/invoke")
                .build()
                .expect("inference target"),
        ));
        let inference = target_detail(Some(&inference), &[]).expect("inference detail");
        assert_eq!(inference.kind, "INFERENCE_PROVIDER");
        assert_eq!(
            inference.endpoint_host.as_deref(),
            Some("models.example.invalid")
        );
    }

    fn lambda_target(schema: control_types::ToolSchema) -> TargetConfiguration {
        TargetConfiguration::Mcp(McpTargetConfiguration::Lambda(
            control_types::McpLambdaTargetConfiguration::builder()
                .lambda_arn("arn:aws:lambda:example-region:example-account:function:tools")
                .tool_schema(schema)
                .build()
                .expect("Lambda target"),
        ))
    }

    fn tool(name: &str) -> control_types::ToolDefinition {
        control_types::ToolDefinition::builder()
            .name(name)
            .description("Example tool.")
            .build()
            .expect("tool definition")
    }

    #[test]
    fn counts_the_tools_a_lambda_target_defines_inline() {
        let inline = lambda_target(control_types::ToolSchema::InlinePayload(vec![
            tool("search"),
            tool("create"),
        ]));
        assert_eq!(inline_tool_count(&inline), Some(2));
        let empty = lambda_target(control_types::ToolSchema::InlinePayload(Vec::new()));
        assert_eq!(inline_tool_count(&empty), Some(0));
    }

    #[test]
    fn counts_the_operations_of_an_inline_json_openapi_or_smithy_schema() {
        let openapi = TargetConfiguration::Mcp(McpTargetConfiguration::OpenApiSchema(
            ApiSchemaConfiguration::InlinePayload(
                json!({
                    "openapi": "3.0.0",
                    "paths": {
                        "/tickets": { "get": {}, "post": {}, "parameters": [], "summary": "Tickets" },
                        "/tickets/{id}": { "get": {}, "x-internal": {} }
                    }
                })
                .to_string(),
            ),
        ));
        assert_eq!(
            inline_tool_count(&openapi),
            Some(3),
            "only HTTP methods are operations"
        );

        let smithy = TargetConfiguration::Mcp(McpTargetConfiguration::SmithyModel(
            ApiSchemaConfiguration::InlinePayload(
                json!({
                    "smithy": "2.0",
                    "shapes": {
                        "example#Search": { "type": "operation" },
                        "example#Create": { "type": "operation" },
                        "example#Tickets": { "type": "service" },
                        "example#Ticket": { "type": "structure" }
                    }
                })
                .to_string(),
            ),
        ));
        assert_eq!(inline_tool_count(&smithy), Some(2));
    }

    #[test]
    fn leaves_the_tool_count_out_when_the_definitions_are_not_inline_or_not_readable() {
        let s3 = control_types::S3Configuration::builder()
            .uri("s3://example-bucket/tools.json")
            .build();
        for configuration in [
            lambda_target(control_types::ToolSchema::S3(s3.clone())),
            TargetConfiguration::Mcp(McpTargetConfiguration::OpenApiSchema(
                ApiSchemaConfiguration::S3(s3.clone()),
            )),
            // YAML and malformed documents aren't parsed; the count is unknown, not zero.
            TargetConfiguration::Mcp(McpTargetConfiguration::OpenApiSchema(
                ApiSchemaConfiguration::InlinePayload("openapi: 3.0.0\npaths: {}\n".to_owned()),
            )),
            TargetConfiguration::Mcp(McpTargetConfiguration::OpenApiSchema(
                ApiSchemaConfiguration::InlinePayload(json!({ "openapi": "3.0.0" }).to_string()),
            )),
            TargetConfiguration::Mcp(McpTargetConfiguration::SmithyModel(
                ApiSchemaConfiguration::InlinePayload("{".to_owned()),
            )),
            TargetConfiguration::Mcp(McpTargetConfiguration::McpServer(
                control_types::McpServerTargetConfiguration::builder()
                    .endpoint("https://tools.example.invalid/mcp")
                    .build()
                    .expect("MCP server target"),
            )),
        ] {
            assert_eq!(inline_tool_count(&configuration), None, "{configuration:?}");
        }
    }

    #[test]
    fn a_target_without_a_count_serializes_without_one() {
        let target = AgentInventoryGatewayTarget {
            target_id: "example-target".to_owned(),
            name: "example-target".to_owned(),
            status: "READY".to_owned(),
            target_type: "MCP".to_owned(),
            detail: None,
            tool_count: None,
        };
        assert!(
            serde_json::to_value(&target)
                .expect("serialize")
                .get("toolCount")
                .is_none()
        );
        let counted = AgentInventoryGatewayTarget {
            tool_count: Some(2),
            ..target
        };
        assert_eq!(
            serde_json::to_value(&counted).expect("serialize")["toolCount"],
            2
        );
    }

    #[test]
    fn api_gateway_target_detail_serializes_both_coordinates() {
        let configuration = TargetConfiguration::Mcp(McpTargetConfiguration::ApiGateway(
            control_types::ApiGatewayTargetConfiguration::builder()
                .rest_api_id("example-api")
                .stage("live")
                .build()
                .expect("API Gateway target"),
        ));
        let target = AgentInventoryGatewayTarget {
            target_id: "example-target".to_owned(),
            name: "example-target".to_owned(),
            status: "READY".to_owned(),
            target_type: "MCP".to_owned(),
            detail: target_detail(Some(&configuration), &[]),
            tool_count: None,
        };

        assert_eq!(
            serde_json::to_value(target).expect("serialize inventory target"),
            json!({
                "targetId": "example-target",
                "name": "example-target",
                "status": "READY",
                "targetType": "MCP",
                "detail": {
                    "kind": "API_GATEWAY",
                    "restApiId": "example-api",
                    "stage": "live"
                }
            })
        );
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct GovernanceCase {
        name: String,
        signals: [String; 6],
        state: String,
        gap_kinds: Vec<String>,
        summaries: Vec<String>,
    }

    #[test]
    fn governance_fixtures_cover_every_state_and_gap() {
        let cases: Vec<GovernanceCase> = serde_json::from_str(include_str!(
            "../tests/fixtures/discovery/governance-cases.json"
        ))
        .expect("governance cases");

        for case in cases {
            let signals = GovernanceSignals::from_fixture(&case.signals);
            let assessment = assess_governance(signals);
            assert_eq!(assessment.state, case.state, "{} state", case.name);
            assert_eq!(
                assessment
                    .gaps
                    .iter()
                    .map(|gap| gap.kind.as_str())
                    .collect::<Vec<_>>(),
                case.gap_kinds,
                "{} gap kinds",
                case.name
            );
            assert_eq!(
                assessment
                    .gaps
                    .iter()
                    .map(|gap| gap.summary.as_str())
                    .collect::<Vec<_>>(),
                case.summaries,
                "{} summaries",
                case.name
            );
            assert!(
                assessment.gaps.iter().all(|gap| !gap.evidence.is_empty()),
                "{} evidence",
                case.name
            );
        }
    }

    #[test]
    fn run_token_authorizer_requires_verified_issuer_and_audience_evidence() {
        let authorizer = AuthorizerConfiguration::CustomJwtAuthorizer(
            aws_sdk_bedrockagentcorecontrol::types::CustomJwtAuthorizerConfiguration::builder()
                .discovery_url("https://tokens.example.invalid/.well-known/openid-configuration")
                .allowed_audience("runtime-audience")
                .build()
                .expect("authorizer"),
        );
        let mut verification = assess_interceptor_verification(
            "arn:aws:lambda:us-west-2:123456789012:function:example:live",
            "live",
            Some("arn:aws:lambda:us-west-2:123456789012:function:example:live"),
            Some("1"),
            Some("1"),
            Some("arn:aws:signer:us-west-2:123456789012:signing-job/example"),
            "arn:aws:lambda:us-west-2:123456789012:code-signing-config:example",
        );
        verification.run_token_issuer = Some("https://tokens.example.invalid".to_owned());
        verification.run_token_audiences = vec!["runtime-audience".to_owned()];

        assert_eq!(
            authorizer_signal(Some(&authorizer), Some(&verification)).status,
            GovernanceSignalStatus::Pass
        );
        verification.run_token_audiences = vec!["other-audience".to_owned()];
        assert_eq!(
            authorizer_signal(Some(&authorizer), Some(&verification)).status,
            GovernanceSignalStatus::Fail
        );
        verification.approved = false;
        let unconfirmed = authorizer_signal(Some(&authorizer), Some(&verification));
        assert_eq!(unconfirmed.status, GovernanceSignalStatus::Fail);
        assert_eq!(
            unconfirmed.summary.as_deref(),
            Some(
                "The admission interceptor isn't approved, so run-token checks can't be confirmed."
            )
        );
    }

    fn assert_definite(signal: &GovernanceSignal, summary: &str) {
        assert_eq!(signal.status, GovernanceSignalStatus::Fail);
        assert_eq!(signal.summary.as_deref(), Some(summary));
        assert!(!summary.contains("could not be read"));
    }

    #[test]
    fn a_vpc_runtime_without_subnets_or_a_known_mode_is_a_definite_network_gap() {
        use aws_sdk_bedrockagentcorecontrol::types::{
            NetworkConfiguration, NetworkMode, VpcConfig,
        };
        let no_subnets = NetworkConfiguration::builder()
            .network_mode(NetworkMode::Vpc)
            .network_mode_config(
                VpcConfig::builder()
                    .security_groups("sg-example")
                    .set_subnets(Some(Vec::new()))
                    .build()
                    .expect("vpc configuration"),
            )
            .build()
            .expect("network configuration");
        let signal = network_signal(Some(&no_subnets));
        assert_definite(&signal, "The agent uses VPC network mode with no subnets.");
        assert_eq!(signal.evidence.get("subnetCount"), Some(&json!(0)));

        let no_vpc_config = NetworkConfiguration::builder()
            .network_mode(NetworkMode::Vpc)
            .build()
            .expect("network configuration");
        assert_definite(
            &network_signal(Some(&no_vpc_config)),
            "The agent uses VPC network mode with no subnets.",
        );

        let unknown_mode = NetworkConfiguration::builder()
            .network_mode(NetworkMode::from("FUTURE_MODE"))
            .build()
            .expect("network configuration");
        assert_definite(
            &network_signal(Some(&unknown_mode)),
            "The agent network mode is not VPC.",
        );
        assert_definite(&network_signal(None), "The agent network mode is not VPC.");
    }

    #[test]
    fn an_unrecognized_credential_type_is_a_definite_credential_gap() {
        let signal = credential_signal(&[
            "GATEWAY_IAM_ROLE".to_owned(),
            "FUTURE_CREDENTIAL".to_owned(),
        ]);
        assert_definite(
            &signal,
            "A tool target uses a credential type the Governor doesn't recognize.",
        );
        assert_eq!(
            credential_signal(&["GATEWAY_IAM_ROLE".to_owned()]).status,
            GovernanceSignalStatus::Pass
        );
        let direct = credential_signal(&["API_KEY".to_owned()]);
        assert_eq!(direct.status, GovernanceSignalStatus::Fail);
        assert_eq!(direct.summary, None);
    }

    #[test]
    fn an_authorizer_that_is_not_a_custom_jwt_authorizer_is_a_definite_gap() {
        // The SDK can't build its unknown authorizer variant in a test; authorizer_signal returns this for it.
        let signal = non_jwt_authorizer_signal();
        assert_definite(
            &signal,
            "The authorizer is not a custom JWT authorizer, so it doesn't accept only run tokens.",
        );
        assert_eq!(signal.evidence.get("recognized"), Some(&json!(false)));
    }

    #[test]
    fn an_ambiguous_or_unmatched_tool_gateway_url_is_a_definite_gap() {
        let gateway = |url: Option<&str>| GatewayGovernanceEvidence {
            gateway_url: url.map(str::to_owned),
            tool_gateway: GovernanceSignal::new(GovernanceSignalStatus::Pass, json!({})),
            authorizer: GovernanceSignal::new(GovernanceSignalStatus::Pass, json!({})),
            credentials: GovernanceSignal::new(GovernanceSignalStatus::Pass, json!({})),
        };
        let url = "https://gateway.example.invalid/mcp";

        let (ambiguous, _, _) =
            tool_gateway_signals(Some(url), &[gateway(Some(url)), gateway(Some(url))]);
        assert_definite(
            &ambiguous,
            "The agent's tool gateway URL matches more than one gateway.",
        );
        assert_eq!(
            ambiguous.evidence.get("matchingGatewayCount"),
            Some(&json!(2))
        );

        let unmatched = "The agent's tool gateway URL doesn't match a gateway in this account.";
        let (without_urls, _, _) = tool_gateway_signals(
            Some(url),
            &[
                gateway(None),
                gateway(Some("https://other.example.invalid/mcp")),
            ],
        );
        assert_definite(&without_urls, unmatched);
        let (all_readable, _, _) = tool_gateway_signals(
            Some(url),
            &[gateway(Some("https://other.example.invalid/mcp"))],
        );
        assert_definite(&all_readable, unmatched);

        let (single, authorizer, credentials) =
            tool_gateway_signals(Some(url), &[gateway(Some(url)), gateway(None)]);
        assert_eq!(single.status, GovernanceSignalStatus::Pass);
        assert_eq!(authorizer.status, GovernanceSignalStatus::Pass);
        assert_eq!(credentials.status, GovernanceSignalStatus::Pass);
    }

    #[test]
    fn interceptor_settings_and_discovery_share_run_token_vectors() {
        use crate::run_token_settings::{
            RUN_TOKEN_ISSUER_ENV, RunTokenSettingsError, parse_run_token_settings,
        };

        let authorizer = AuthorizerConfiguration::CustomJwtAuthorizer(
            aws_sdk_bedrockagentcorecontrol::types::CustomJwtAuthorizerConfiguration::builder()
                .discovery_url("https://tokens.example.invalid/.well-known/openid-configuration")
                .allowed_audience("runtime-audience")
                .build()
                .expect("authorizer"),
        );
        let raw_configuration: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/discovery/lambda-configuration-conflicting-audiences.json"
        ))
        .expect("raw Lambda configuration");
        let conflict_variables =
            serde_json::from_value(raw_configuration["Environment"]["Variables"].clone())
                .expect("raw Lambda environment variables");
        fn settings(values: &[(&str, &str)]) -> HashMap<String, String> {
            let mut settings = HashMap::from([(
                RUN_TOKEN_ISSUER_ENV.to_owned(),
                "https://tokens.example.invalid".to_owned(),
            )]);
            settings.extend(
                values
                    .iter()
                    .map(|(name, value)| ((*name).to_owned(), (*value).to_owned())),
            );
            settings
        }
        let cases = [
            (
                "valid single",
                RunTokenAudienceCardinality::Single,
                settings(&[(RUN_TOKEN_AUDIENCE_ENV, "runtime-audience")]),
                None,
                GovernanceSignalStatus::Pass,
            ),
            (
                "valid plural singleton in single mode",
                RunTokenAudienceCardinality::Single,
                settings(&[(RUN_TOKEN_AUDIENCES_ENV, r#"["runtime-audience"]"#)]),
                None,
                GovernanceSignalStatus::Pass,
            ),
            (
                "valid multiple",
                RunTokenAudienceCardinality::OneOrMore,
                settings(&[(
                    RUN_TOKEN_AUDIENCES_ENV,
                    r#"["runtime-audience","tool-audience"]"#,
                )]),
                None,
                GovernanceSignalStatus::Pass,
            ),
            (
                "valid singular in one-or-more mode",
                RunTokenAudienceCardinality::OneOrMore,
                settings(&[(RUN_TOKEN_AUDIENCE_ENV, "runtime-audience")]),
                None,
                GovernanceSignalStatus::Pass,
            ),
            (
                "valid identical singular and plural",
                RunTokenAudienceCardinality::OneOrMore,
                settings(&[
                    (RUN_TOKEN_AUDIENCE_ENV, "runtime-audience"),
                    (RUN_TOKEN_AUDIENCES_ENV, r#"["runtime-audience"]"#),
                ]),
                None,
                GovernanceSignalStatus::Pass,
            ),
            (
                "multiple in single mode",
                RunTokenAudienceCardinality::Single,
                settings(&[(
                    RUN_TOKEN_AUDIENCES_ENV,
                    r#"["runtime-audience","tool-audience"]"#,
                )]),
                Some(RunTokenSettingsError::Invalid),
                GovernanceSignalStatus::Fail,
            ),
            (
                "empty member",
                RunTokenAudienceCardinality::OneOrMore,
                settings(&[(RUN_TOKEN_AUDIENCES_ENV, r#"["runtime-audience",""]"#)]),
                Some(RunTokenSettingsError::Invalid),
                GovernanceSignalStatus::Fail,
            ),
            (
                "conflict",
                RunTokenAudienceCardinality::OneOrMore,
                conflict_variables,
                Some(RunTokenSettingsError::Conflict),
                GovernanceSignalStatus::Fail,
            ),
            (
                "missing",
                RunTokenAudienceCardinality::OneOrMore,
                settings(&[]),
                Some(RunTokenSettingsError::Missing),
                GovernanceSignalStatus::Fail,
            ),
            (
                "malformed",
                RunTokenAudienceCardinality::OneOrMore,
                settings(&[(RUN_TOKEN_AUDIENCES_ENV, "not-json")]),
                Some(RunTokenSettingsError::Invalid),
                GovernanceSignalStatus::Fail,
            ),
        ];

        for (name, cardinality, variables, expected_error, expected_status) in cases {
            let parsed =
                parse_run_token_settings(cardinality, |setting| variables.get(setting).cloned());
            assert_eq!(
                parsed.as_ref().err().copied(),
                expected_error,
                "{name} parser"
            );

            let mut verification = assess_interceptor_verification(
                "arn:aws:lambda:us-west-2:123456789012:function:example:live",
                "live",
                Some("arn:aws:lambda:us-west-2:123456789012:function:example:live"),
                Some("1"),
                Some("1"),
                Some("arn:aws:signer:us-west-2:123456789012:signing-job/example"),
                "arn:aws:lambda:us-west-2:123456789012:code-signing-config:example",
            );
            apply_run_token_environment(&mut verification, cardinality, &variables);
            let signal = authorizer_signal(Some(&authorizer), Some(&verification));
            assert_eq!(signal.status, expected_status, "{name} discovery");

            let passing = std::array::from_fn(|_| "pass".to_owned());
            let mut signals = GovernanceSignals::from_fixture(&passing);
            signals.runtime_authorizer = signal;
            let assessment = assess_governance(signals);
            assert_eq!(
                assessment.state,
                if expected_error.is_none() {
                    "governed"
                } else {
                    "ungoverned"
                },
                "{name} state"
            );
            // Settings that can't be confirmed are a definite gap with a plain reason, never "could not be read".
            if expected_error.is_some() && name != "conflict" {
                assert_eq!(
                    assessment.gaps[0].summary,
                    "The admission interceptor's run-token settings are missing or invalid, so run-token checks can't be confirmed.",
                    "{name} summary"
                );
            }
            if name == "conflict" {
                assert_eq!(
                    assessment.gaps[0].summary,
                    "The run-token audience configuration has conflicting singular and plural values."
                );
                assert_eq!(
                    assessment.gaps[0].evidence["conflictingVariables"],
                    json!([RUN_TOKEN_AUDIENCE_ENV, RUN_TOKEN_AUDIENCES_ENV])
                );
            }
        }
    }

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
                "Action": "bedrock-agentcore:Invoke?gentRuntime*",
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
    fn a_denial_of_less_than_the_invoke_family_does_not_prove_the_caller_boundary() {
        let entry_role = "arn:aws:iam::123456789012:role/example";
        for action in [
            serde_json::json!("bedrock-agentcore:InvokeAgentRuntime"),
            serde_json::json!("bedrock-agentcore:Invoke?gentRuntime"),
            serde_json::json!([
                "bedrock-agentcore:InvokeAgentRuntime",
                "bedrock-agentcore:InvokeAgentRuntimeCommand"
            ]),
        ] {
            let policy = serde_json::json!({
                "Version": "2012-10-17",
                "Statement": [{
                    "Effect": "Deny",
                    "Action": action,
                    "Principal": "*",
                    "Resource": RUNTIME_ARN,
                    "Condition": { "ArnNotEquals": { "aws:PrincipalArn": entry_role } }
                }]
            })
            .to_string();

            let assessment = assess_resource_policy(Some(&policy), RUNTIME_ARN);
            assert!(assessment.summary.present, "{action}");
            assert!(!assessment.summary.caller_restricted, "{action}");
            assert_eq!(assessment.failure_reason, Some(POLICY_NO_DENY), "{action}");

            // Even with a governed entry gateway whose role is the only exception, the runtime stays open.
            let for_entry =
                assess_runtime_policy(Some(&policy), RUNTIME_ARN, &[entry_role.to_owned()]);
            assert!(!for_entry.summary.caller_restricted, "{action}");
        }
        for action in [
            "bedrock-agentcore:InvokeAgentRuntime*",
            "bedrock-agentcore:*",
            "*",
        ] {
            let policy = serde_json::json!({
                "Statement": [{
                    "Effect": "Deny",
                    "Action": action,
                    "Principal": "*",
                    "Resource": RUNTIME_ARN,
                    "Condition": { "ArnNotEquals": { "aws:PrincipalArn": entry_role } }
                }]
            })
            .to_string();
            assert!(
                assess_resource_policy(Some(&policy), RUNTIME_ARN)
                    .summary
                    .caller_restricted,
                "{action}"
            );
        }
    }

    #[test]
    fn every_partial_documented_runtime_action_deny_stays_unrestricted_and_unknown() {
        let entry_role = "arn:aws:iam::123456789012:role/example";
        let mut partial_actions = RUNTIME_INVOCATION_ACTIONS
            .iter()
            .map(|action| json!(action))
            .collect::<Vec<_>>();
        partial_actions.push(json!([
            "bedrock-agentcore:InvokeAgentRuntime",
            "bedrock-agentcore:InvokeAgentRuntimeCommand"
        ]));
        partial_actions.extend((0..RUNTIME_INVOCATION_ACTIONS.len()).map(|omitted| {
            Value::Array(
                RUNTIME_INVOCATION_ACTIONS
                    .iter()
                    .enumerate()
                    .filter(|(index, _)| *index != omitted)
                    .map(|(_, action)| json!(action))
                    .collect(),
            )
        }));

        for action in partial_actions {
            let policy = json!({
                "Statement": [{
                    "Effect": "Deny",
                    "Action": action,
                    "Principal": "*",
                    "Resource": RUNTIME_ARN,
                    "Condition": { "ArnNotEquals": { "aws:PrincipalArn": entry_role } }
                }]
            })
            .to_string();

            assert!(
                !assess_resource_policy(Some(&policy), RUNTIME_ARN)
                    .summary
                    .caller_restricted,
                "{action}"
            );
            assert_eq!(
                callers(Some(&policy), "IAM").evaluation,
                "unknown",
                "{action}"
            );
        }
    }

    #[test]
    fn every_documented_runtime_action_deny_proves_the_caller_boundary() {
        let policy = json!({
            "Statement": [{
                "Effect": "Deny",
                "Action": RUNTIME_INVOCATION_ACTIONS,
                "Principal": "*",
                "Resource": RUNTIME_ARN,
                "Condition": { "ArnNotEquals": { "aws:PrincipalArn": ENTRY_ROLE } }
            }]
        })
        .to_string();

        assert!(
            assess_resource_policy(Some(&policy), RUNTIME_ARN)
                .summary
                .caller_restricted
        );
        assert_eq!(callers(Some(&policy), "IAM").evaluation, "listed");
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
                    "resourcePolicy": { "present": true, "callerRestricted": false },
                    "governanceState": "ungoverned",
                    "governanceGaps": []
                }],
                "gateways": [],
                "policyEngines": [],
                "workloadIdentities": [],
                "findings": []
            }))
            .expect("inventory");
            let reasons = HashMap::from([(RUNTIME_ARN.to_owned(), reason)]);

            evaluate_findings_with_policy_reasons(
                &mut inventory,
                &ExpectedInterceptors::default(),
                &reasons,
            );

            assert_eq!(
                inventory.findings[0]
                    .evidence
                    .get("reason")
                    .and_then(Value::as_str),
                Some(reason)
            );
        }
    }

    #[test]
    fn caller_boundary_must_name_the_entry_gateway_role_exactly() {
        let policy = serde_json::json!({
            "Version": "2012-10-17",
            "Statement": [{
                "Effect": "Deny",
                "Action": "bedrock-agentcore:InvokeAgentRuntime*",
                "Principal": "*",
                "Resource": RUNTIME_ARN,
                "Condition": {
                    "ArnNotEquals": {
                        "aws:PrincipalArn": "arn:aws:iam::123456789012:role/different"
                    }
                }
            }]
        });

        let assessment = assess_resource_policy_for_entry(
            Some(&policy.to_string()),
            RUNTIME_ARN,
            Some("arn:aws:iam::123456789012:role/entry"),
        );

        assert!(!assessment.summary.caller_restricted);
        assert_eq!(assessment.failure_reason, Some(POLICY_WRONG_ENTRY_ROLE));
    }

    #[test]
    fn iam_runtime_is_governed_only_by_the_exact_entry_role_closure() {
        let entry_role = "arn:aws:iam::123456789012:role/entry";
        let closure = serde_json::json!({
            "Version": "2012-10-17",
            "Statement": [{
                "Effect": "Deny",
                "Action": "bedrock-agentcore:InvokeAgentRuntime*",
                "Principal": "*",
                "Resource": RUNTIME_ARN,
                "Condition": { "ArnNotEquals": { "aws:PrincipalArn": entry_role } }
            }]
        });
        let assessment = assess_runtime_policy(
            Some(&closure.to_string()),
            RUNTIME_ARN,
            &[entry_role.to_owned()],
        );
        let entry_boundary = entry_boundary_signal(&assessment.summary, assessment.failure_reason);
        let admission_interceptor = InterceptorVerification {
            approved: true,
            evidence: json!({}),
            run_token_issuer: None,
            run_token_audiences: Vec::new(),
            run_token_settings_error: None,
        };

        assert_eq!(entry_boundary.status, GovernanceSignalStatus::Pass);
        assert_eq!(
            runtime_authorizer_signal(
                None,
                Some(&admission_interceptor),
                &entry_boundary,
                &[entry_role.to_owned()],
            )
            .status,
            GovernanceSignalStatus::Pass
        );
    }

    #[test]
    fn iam_runtime_refuses_a_missing_or_unapproved_admission_interceptor() {
        let entry_boundary = GovernanceSignal::new(GovernanceSignalStatus::Pass, json!({}));
        let unapproved = InterceptorVerification {
            approved: false,
            evidence: json!({}),
            run_token_issuer: None,
            run_token_audiences: Vec::new(),
            run_token_settings_error: None,
        };

        assert_eq!(
            runtime_authorizer_signal(None, None, &entry_boundary, &[]).status,
            GovernanceSignalStatus::Fail
        );
        assert_eq!(
            runtime_authorizer_signal(None, Some(&unapproved), &entry_boundary, &[]).status,
            GovernanceSignalStatus::Fail
        );
    }

    #[test]
    fn iam_runtime_without_a_resource_policy_keeps_an_entry_gap() {
        let assessment = assess_runtime_policy(
            None,
            RUNTIME_ARN,
            &["arn:aws:iam::123456789012:role/entry".to_owned()],
        );
        let entry_boundary = entry_boundary_signal(&assessment.summary, assessment.failure_reason);

        assert_eq!(entry_boundary.status, GovernanceSignalStatus::Fail);
        assert_eq!(
            runtime_authorizer_signal(None, None, &entry_boundary, &[]).status,
            GovernanceSignalStatus::Fail
        );
    }

    #[test]
    fn iam_runtime_closure_refuses_extra_or_wildcard_principal_exceptions() {
        let entry_role = "arn:aws:iam::123456789012:role/entry";
        for exception in [
            json!([entry_role, "arn:aws:iam::123456789012:role/extra"]),
            json!("*"),
        ] {
            let policy = serde_json::json!({
                "Version": "2012-10-17",
                "Statement": [{
                    "Effect": "Deny",
                    "Action": "bedrock-agentcore:InvokeAgentRuntime*",
                    "Principal": "*",
                    "Resource": RUNTIME_ARN,
                    "Condition": { "ArnNotEquals": { "aws:PrincipalArn": exception } }
                }]
            });
            let assessment = assess_runtime_policy(
                Some(&policy.to_string()),
                RUNTIME_ARN,
                &[entry_role.to_owned()],
            );
            let entry_boundary =
                entry_boundary_signal(&assessment.summary, assessment.failure_reason);

            assert_eq!(entry_boundary.status, GovernanceSignalStatus::Fail);
            assert_eq!(
                runtime_authorizer_signal(None, None, &entry_boundary, &[]).status,
                GovernanceSignalStatus::Fail
            );
        }
    }

    fn endpoints_from(variables: &[(&str, &str)]) -> Vec<(String, String)> {
        let variables = variables
            .iter()
            .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
            .collect::<std::collections::HashMap<_, _>>();
        runtime_inference(Some(&variables))
            .endpoints
            .into_iter()
            .map(|endpoint| (endpoint.variable_name, endpoint.host.unwrap_or_default()))
            .collect()
    }

    #[test]
    fn inference_endpoints_keep_only_variable_names_and_url_hosts() {
        assert_eq!(
            endpoints_from(&[
                ("OPENAI_BASE_URL", "https://llm.example.test/v1"),
                ("MODEL_GATEWAY", "http://gateway.example.test"),
                ("MODEL_NAME", "example-model"),
                ("API_KEY", "sk-secret-value"),
                ("HYPERSHELL_GATEWAY_URL", "https://tools.example.test/mcp"),
            ]),
            [
                (
                    "MODEL_GATEWAY".to_owned(),
                    "gateway.example.test".to_owned()
                ),
                ("OPENAI_BASE_URL".to_owned(), "llm.example.test".to_owned()),
            ]
        );
        assert!(endpoints_from(&[]).is_empty());
        assert!(runtime_inference(None).endpoints.is_empty());
        assert_eq!(
            runtime_inference(None).route,
            None,
            "the control plane sets the route"
        );
    }

    // A URL can carry a credential in its user information, path or query: only the bare host may leave.
    #[test]
    fn inference_endpoints_never_carry_more_than_the_host() {
        let endpoints = endpoints_from(&[
            (
                "A_URL",
                "https://user:s3cret@llm.example.test:4000/v1/key-abc?token=xyz#frag",
            ),
            ("B_URL", "HTTPS://LLM.Example.TEST?api_key=xyz"),
            ("C_URL", "https://@/path"),
            ("D_URL", "https://[::1]:8080/"),
            ("E_URL", "ftp://files.example.test/"),
            ("F_URL", "https://bad host.example.test/"),
        ]);

        // A URL with an @ anywhere is reported by name only; one that doesn't parse cleanly also has no host.
        assert_eq!(
            endpoints,
            [
                ("A_URL".to_owned(), String::new()),
                ("B_URL".to_owned(), "llm.example.test".to_owned()),
                ("C_URL".to_owned(), String::new()),
                ("D_URL".to_owned(), String::new()),
                ("F_URL".to_owned(), String::new()),
            ]
        );
        let reported = format!("{endpoints:?}");
        for secret in ["user", "s3cret", "4000", "key-abc", "token", "xyz", "frag"] {
            assert!(
                !reported.contains(secret),
                "{secret} leaked into {reported}"
            );
        }
    }

    // Characters that end the authority (/ ? #) or delimit userinfo (@ :) inside a credential must never let any
    // part of it out: either the true host comes out, or nothing does.
    #[test]
    fn inference_endpoints_fail_closed_on_credentials_with_url_delimiters() {
        let cases = [
            ("https://AKIAKEY:abc@def/ghi@host", ""),
            ("https://user:pa@ss/x@llm.example.test", ""),
            ("https://user:pa/ss@llm.example.test/v1", ""),
            ("https://user:pa?ss@llm.example.test/v1", ""),
            ("https://user:pa#ss@llm.example.test/v1", ""),
            ("https://user:pa:ss@llm.example.test/v1", ""),
            ("https://user:pw@llm.example.test/v1", ""),
            ("https://llm.example.test/x@y", ""),
            ("https://us%40er.example.test/v1", ""),
            ("https://[::1]:8080/", ""),
            ("https://[2001:db8::1]/v1", ""),
            (
                "https://llm.example.test:4000/v1/chat?stream=true",
                "llm.example.test",
            ),
            ("https://10.0.0.5:4000/v1", "10.0.0.5"),
        ];
        for (value, expected) in cases {
            let endpoints = endpoints_from(&[("MODEL_URL", value)]);
            assert_eq!(
                endpoints,
                [("MODEL_URL".to_owned(), expected.to_owned())],
                "{value}"
            );
            let reported = format!("{endpoints:?}");
            for secret in [
                "AKIAKEY", "abc", "def", "ghi", "user", "pa", "ss", "pw", "secret", "us%40er",
                "4000", "chat", "stream",
            ] {
                assert!(
                    !reported.contains(secret),
                    "{secret} leaked from {value}: {reported}"
                );
            }
        }
    }

    fn approved_admission_interceptor() -> InterceptorVerification {
        InterceptorVerification {
            approved: true,
            evidence: json!({}),
            run_token_issuer: None,
            run_token_audiences: Vec::new(),
            run_token_settings_error: None,
        }
    }

    fn entry_gaps_for(
        policy: Option<&str>,
        entry_roles: &[String],
    ) -> (ResourcePolicyAssessment, GovernanceAssessment) {
        let assessment = assess_runtime_policy(policy, RUNTIME_ARN, entry_roles);
        let entry_boundary = entry_boundary_signal(&assessment.summary, assessment.failure_reason);
        let interceptor = approved_admission_interceptor();
        let runtime_authorizer =
            runtime_authorizer_signal(None, Some(&interceptor), &entry_boundary, entry_roles);
        let pass = || GovernanceSignal::new(GovernanceSignalStatus::Pass, json!({}));
        let governance = assess_governance(GovernanceSignals {
            entry_boundary,
            runtime_authorizer,
            tool_gateway: pass(),
            tool_authorizer: pass(),
            network: pass(),
            credentials: pass(),
        });
        (assessment, governance)
    }

    fn gap_summaries(governance: &GovernanceAssessment) -> Vec<(&str, &str)> {
        governance
            .gaps
            .iter()
            .map(|gap| (gap.kind.as_str(), gap.summary.as_str()))
            .collect()
    }

    // Every read succeeded (a failed read stops the scan), so what the scan saw is a definite result.
    #[test]
    fn a_runtime_no_entry_gateway_targets_has_definite_entry_gaps() {
        let policy = json!({
            "Version": "2012-10-17",
            "Statement": [{
                "Effect": "Deny",
                "Principal": "*",
                "Action": "bedrock-agentcore:InvokeAgentRuntime",
                "Resource": RUNTIME_ARN,
                "Condition": { "ArnNotEquals": { "aws:PrincipalArn": "arn:aws:iam::123456789012:role/other" } }
            }]
        })
        .to_string();
        for policy in [None, Some(""), Some(policy.as_str())] {
            let (assessment, governance) = entry_gaps_for(policy, &[]);

            assert_eq!(
                assessment.failure_reason,
                Some(if policy.is_some_and(|policy| !policy.is_empty()) {
                    POLICY_NO_ENTRY_GATEWAY
                } else {
                    POLICY_MISSING
                })
            );
            assert_eq!(governance.state, "ungoverned");
            assert_eq!(
                gap_summaries(&governance),
                [
                    (
                        "entry-boundary",
                        "The resource policy admits callers outside the governed entry path."
                    ),
                    (
                        "runtime-authorizer",
                        "The runtime authorizer does not accept only run tokens."
                    ),
                ]
            );
        }
    }

    #[test]
    fn an_unparseable_policy_is_a_definite_entry_gap() {
        let (assessment, governance) = entry_gaps_for(
            Some("{\"Statement\": [{\"Effect\": \"Deny\", \"Principal\": \"*\"}]}"),
            &["arn:aws:iam::123456789012:role/entry".to_owned()],
        );

        assert_eq!(assessment.failure_reason, Some(POLICY_UNPARSEABLE));
        assert!(
            gap_summaries(&governance)
                .iter()
                .all(|(_, summary)| !summary.contains("could not be read")),
            "{:?}",
            gap_summaries(&governance)
        );
        assert_eq!(governance.state, "ungoverned");
    }

    #[test]
    fn a_runtime_two_entry_gateways_target_passes_when_the_policy_names_one_of_them() {
        let roles = [
            "arn:aws:iam::123456789012:role/entry-a".to_owned(),
            "arn:aws:iam::123456789012:role/entry-b".to_owned(),
        ];
        let closure = |role: &str| {
            json!({
                "Version": "2012-10-17",
                "Statement": [{
                    "Effect": "Deny",
                    "Action": "bedrock-agentcore:InvokeAgentRuntime*",
                    "Principal": "*",
                    "Resource": RUNTIME_ARN,
                    "Condition": { "ArnNotEquals": { "aws:PrincipalArn": role } }
                }]
            })
            .to_string()
        };

        let (named, governance) = entry_gaps_for(Some(&closure(&roles[1])), &roles);
        assert!(named.summary.caller_restricted);
        assert_eq!(named.failure_reason, None);
        assert!(governance.gaps.is_empty());

        let (other, governance) = entry_gaps_for(
            Some(&closure("arn:aws:iam::123456789012:role/other")),
            &roles,
        );
        assert!(!other.summary.caller_restricted);
        assert_eq!(other.failure_reason, Some(POLICY_WRONG_ENTRY_ROLE));
        assert_eq!(governance.state, "ungoverned");
    }

    #[test]
    fn the_open_policy_finding_carries_the_definite_reason() {
        let mut inventory: AgentInventory = serde_json::from_value(json!({
            "runtimes": [{
                "agentRuntimeArn": RUNTIME_ARN,
                "agentRuntimeId": "runtime",
                "agentRuntimeName": "runtime",
                "agentRuntimeVersion": "1",
                "status": "READY",
                "endpoints": [],
                "governanceState": "ungoverned",
                "governanceGaps": [],
                "resourcePolicy": { "present": true, "callerRestricted": false }
            }],
            "gateways": [],
            "policyEngines": [],
            "workloadIdentities": [],
            "findings": []
        }))
        .expect("inventory");
        let reasons = HashMap::from([(RUNTIME_ARN.to_owned(), POLICY_NO_ENTRY_GATEWAY)]);

        evaluate_findings_with_policy_reasons(
            &mut inventory,
            &ExpectedInterceptors::default(),
            &reasons,
        );

        let finding = inventory
            .findings
            .iter()
            .find(|finding| finding.code == RUNTIME_RESOURCE_POLICY_UNRESTRICTED)
            .expect("policy finding");
        assert_eq!(
            finding.evidence.get("reason"),
            Some(&json!("No governed entry gateway targets this runtime."))
        );
    }

    #[test]
    fn public_runtime_network_produces_network_topic_evidence() {
        let network = aws_sdk_bedrockagentcorecontrol::types::NetworkConfiguration::builder()
            .network_mode(aws_sdk_bedrockagentcorecontrol::types::NetworkMode::Public)
            .build()
            .expect("network configuration");

        let finding = public_network_finding(RUNTIME_ARN, Some(&network)).expect("finding");

        assert_eq!(finding.topic, "network");
        assert_eq!(finding.code, RUNTIME_NETWORK_PUBLIC);
        assert_eq!(finding.resource_ref, RUNTIME_ARN);
        assert_eq!(finding.evidence.get("networkMode"), Some(&json!("PUBLIC")));
    }

    #[test]
    fn open_connection_provisioner_network_produces_a_backend_finding() {
        let finding = connection_provisioner_network_finding(Some("open")).expect("finding");

        assert_eq!(finding.topic, "network");
        assert_eq!(finding.code, CONNECTION_PROVISIONER_NETWORK_OPEN);
        assert_eq!(finding.resource_ref, "inventory");
        assert_eq!(finding.evidence.get("network"), Some(&json!("open")));
        assert!(connection_provisioner_network_finding(Some("no-route")).is_none());
        assert!(
            connection_provisioner_network_finding(Some("no-route-with-dns-firewall")).is_none()
        );
        assert!(connection_provisioner_network_finding(Some("a-later-mode")).is_none());
        assert!(connection_provisioner_network_finding(None).is_none());
    }

    #[test]
    fn vpc_runtime_network_does_not_produce_a_public_finding() {
        let network = aws_sdk_bedrockagentcorecontrol::types::NetworkConfiguration::builder()
            .network_mode(aws_sdk_bedrockagentcorecontrol::types::NetworkMode::Vpc)
            .network_mode_config(
                aws_sdk_bedrockagentcorecontrol::types::VpcConfig::builder()
                    .security_groups("sg-example")
                    .subnets("subnet-example")
                    .build()
                    .expect("vpc configuration"),
            )
            .build()
            .expect("network configuration");

        assert!(public_network_finding(RUNTIME_ARN, Some(&network)).is_none());
    }

    #[test]
    fn private_network_boundary_names_ungoverned_runtimes_and_reports_the_shared_vpc() {
        let boundary = PrivateNetworkBoundary::new("vpc-example", [RUNTIME_ARN.to_owned()]);
        let shared = [
            boundary.shared_runtime(RUNTIME_ARN, "governed", Some("vpc-example")),
            boundary.shared_runtime(
                "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/unrelated",
                "unrelated",
                Some("vpc-other"),
            ),
            boundary.shared_runtime(
                "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/other",
                "other-runtime",
                Some("vpc-example"),
            ),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();

        let error = boundary
            .validate(&shared)
            .expect_err("the ungoverned runtime must block the association");
        assert_eq!(
            error.to_string(),
            "The governed private network is also used by ungoverned AgentCore runtimes: other-runtime."
        );
        let finding = boundary.finding(&shared).expect("shared VPC finding");
        assert_eq!(finding.topic, "network");
        assert_eq!(finding.code, RUNTIME_NETWORK_SHARED_GOVERNED_VPC);
        assert_eq!(finding.resource_ref, "vpc-example");
        assert_eq!(
            finding.evidence["ungovernedRuntimes"],
            json!([{
                "arn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/other",
                "name": "other-runtime"
            }])
        );
    }

    #[test]
    fn private_network_boundary_allows_only_governed_or_unrelated_runtimes() {
        let boundary = PrivateNetworkBoundary::new("vpc-example", [RUNTIME_ARN.to_owned()]);
        let shared = [
            boundary.shared_runtime(RUNTIME_ARN, "governed", Some("vpc-example")),
            boundary.shared_runtime(
                "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/unrelated",
                "unrelated",
                Some("vpc-other"),
            ),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();

        boundary
            .validate(&shared)
            .expect("governed-only VPC is accepted");
        assert!(boundary.finding(&shared).is_none());
    }

    #[test]
    fn missing_runtime_network_evidence_is_explicitly_not_healthy() {
        let finding = public_network_finding(RUNTIME_ARN, None).expect("finding");

        assert_eq!(finding.topic, "network");
        assert_eq!(finding.code, RUNTIME_NETWORK_EVIDENCE_MISSING);
        assert_eq!(
            finding.evidence.get("reason"),
            Some(&json!("Runtime network configuration evidence is missing."))
        );
    }

    #[test]
    fn runtime_boundary_fails_without_an_entry_gateway_role() {
        let policy = json!({
            "Version": "2012-10-17",
            "Statement": [{
                "Effect": "Deny",
                "Principal": "*",
                "Action": "bedrock-agentcore:InvokeAgentRuntime",
                "Resource": "*",
                "Condition": {
                    "ArnNotEquals": {
                        "aws:PrincipalArn": "arn:aws:iam::123456789012:role/entry"
                    }
                }
            }]
        });

        let assessment = assess_runtime_policy(Some(&policy.to_string()), RUNTIME_ARN, &[]);

        assert!(!assessment.summary.caller_restricted);
        assert_eq!(assessment.failure_reason, Some(POLICY_NO_ENTRY_GATEWAY));
    }

    #[test]
    fn log_only_policy_produces_tools_topic_evidence() {
        let finding = policy_enforcement_finding(
            "arn:aws:bedrock-agentcore:us-west-2:123456789012:policy/example",
            Some("LOG_ONLY"),
        )
        .expect("finding");

        assert_eq!(finding.topic, "tools");
        assert_eq!(finding.code, POLICY_ENFORCEMENT_LOG_ONLY);
    }

    #[test]
    fn missing_policy_mode_evidence_is_explicitly_not_healthy() {
        let finding = policy_enforcement_finding(
            "arn:aws:bedrock-agentcore:us-west-2:123456789012:policy/example",
            None,
        )
        .expect("finding");

        assert_eq!(finding.topic, "tools");
        assert_eq!(finding.code, POLICY_ENFORCEMENT_EVIDENCE_MISSING);
        assert_eq!(
            finding.evidence.get("reason"),
            Some(&json!("Policy enforcement mode evidence is missing."))
        );
    }

    #[test]
    fn interceptor_expectation_must_be_an_alias_arn() {
        assert!(
            parse_lambda_alias_arn(
                "arn:aws:lambda:us-west-2:123456789012:function:governor-interceptor"
            )
            .is_none()
        );
        assert_eq!(
            parse_lambda_alias_arn(
                "arn:aws:lambda:us-west-2:123456789012:function:governor-interceptor:live"
            ),
            Some(("governor-interceptor", "live"))
        );
    }

    #[test]
    fn interceptor_slots_classify_empty_expected_customer_and_unknown_functions() {
        const GATEWAY: &str = "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/example";
        const EXPECTED: &str =
            "arn:aws:lambda:us-west-2:123456789012:function:hypershell-admission:live";

        let empty = gateway_interceptor_slots(GATEWAY, &[], Some(EXPECTED), true);
        assert_eq!(empty.request.classification, "empty");
        assert_eq!(empty.response.classification, "empty");

        let expected = gateway_interceptor_slots(
            GATEWAY,
            &[raw_interceptor(&["REQUEST", "RESPONSE"], EXPECTED)],
            Some(EXPECTED),
            true,
        );
        assert_eq!(expected.request.classification, "hypershell");
        assert_eq!(expected.response.classification, "hypershell");
        assert_eq!(
            expected.request.function_name.as_deref(),
            Some("hypershell-admission")
        );

        let other = "arn:aws:lambda:us-west-2:123456789012:function:customer-check:other";
        let customer = gateway_interceptor_slots(
            GATEWAY,
            &[raw_interceptor(&["REQUEST"], other)],
            Some(EXPECTED),
            true,
        );
        assert_eq!(customer.request.classification, "customer");
        assert_eq!(
            customer.request.function_name.as_deref(),
            Some("customer-check")
        );
        assert_eq!(customer.request.lambda_arn.as_deref(), Some(other));

        let cross_account = "arn:aws:lambda:us-west-2:210987654321:function:outside-check:live";
        let unknown = gateway_interceptor_slots(
            GATEWAY,
            &[raw_interceptor(&["RESPONSE"], cross_account)],
            Some(EXPECTED),
            true,
        );
        assert_eq!(unknown.response.classification, "unknown");
        assert_eq!(
            unknown.response.function_name.as_deref(),
            Some("outside-check")
        );
        assert_eq!(unknown.response.lambda_arn.as_deref(), Some(cross_account));
        assert_eq!(
            unknown.response.reason.as_deref(),
            Some("The interceptor function is outside this gateway's account.")
        );
    }

    #[test]
    fn interceptor_slots_never_approve_wrong_duplicate_or_future_configurations() {
        const GATEWAY: &str = "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/example";
        const EXPECTED: &str =
            "arn:aws:lambda:us-west-2:123456789012:function:hypershell-admission:live";
        let wrong_alias =
            "arn:aws:lambda:us-west-2:123456789012:function:hypershell-admission:other";
        let customer = gateway_interceptor_slots(
            GATEWAY,
            &[raw_interceptor(&["REQUEST"], wrong_alias)],
            Some(EXPECTED),
            true,
        );
        assert_eq!(customer.request.classification, "customer");

        let duplicate = gateway_interceptor_slots(
            GATEWAY,
            &[
                raw_interceptor(&["REQUEST"], EXPECTED),
                raw_interceptor(&["REQUEST"], wrong_alias),
            ],
            Some(EXPECTED),
            true,
        );
        assert_eq!(duplicate.request.classification, "unknown");
        assert_eq!(
            duplicate.request.reason.as_deref(),
            Some("Several interceptors are configured for this slot.")
        );

        let future = gateway_interceptor_slots(
            GATEWAY,
            &[raw_interceptor(&["LATER_POINT"], EXPECTED)],
            Some(EXPECTED),
            true,
        );
        assert_eq!(future.request.classification, "unknown");
        assert_eq!(future.response.classification, "unknown");
        assert_eq!(
            future.request.reason.as_deref(),
            Some("The interceptor configuration uses an unrecognized interception point.")
        );

        let unverified = gateway_interceptor_slots(
            GATEWAY,
            &[raw_interceptor(&["REQUEST"], EXPECTED)],
            Some(EXPECTED),
            false,
        );
        assert_eq!(unverified.request.classification, "unknown");
        assert_eq!(
            unverified.request.reason.as_deref(),
            Some("The configured HyperShell check could not be verified.")
        );
    }

    #[test]
    fn unsigned_interceptor_version_is_not_approved() {
        let verification = assess_interceptor_verification(
            "arn:aws:lambda:us-west-2:123456789012:function:governor-interceptor:live",
            "live",
            Some("arn:aws:lambda:us-west-2:123456789012:function:governor-interceptor:live"),
            Some("7"),
            Some("7"),
            None,
            "arn:aws:lambda:us-west-2:123456789012:code-signing-config:csc-example",
        );

        assert!(!verification.approved);
        assert_eq!(
            verification.evidence.get("reason").and_then(Value::as_str),
            Some(
                "The expected alias does not resolve to a signed published version with a code-signing configuration."
            )
        );
    }

    #[test]
    fn missing_code_signing_configuration_is_not_approved() {
        let verification = assess_interceptor_verification(
            "arn:aws:lambda:us-west-2:123456789012:function:governor-interceptor:live",
            "live",
            Some("arn:aws:lambda:us-west-2:123456789012:function:governor-interceptor:live"),
            Some("7"),
            Some("7"),
            Some("arn:aws:signer:us-west-2:123456789012:signing-job/example"),
            "",
        );

        assert!(!verification.approved);
        assert_eq!(
            verification.evidence.get("reason").and_then(Value::as_str),
            Some(
                "The expected alias does not resolve to a signed published version with a code-signing configuration."
            )
        );
    }

    #[test]
    fn missing_alias_function_version_is_not_approved() {
        let verification = assess_interceptor_verification(
            "arn:aws:lambda:us-west-2:123456789012:function:governor-interceptor:live",
            "live",
            Some("arn:aws:lambda:us-west-2:123456789012:function:governor-interceptor:live"),
            None,
            None,
            Some("arn:aws:signer:us-west-2:123456789012:signing-job/example"),
            "arn:aws:lambda:us-west-2:123456789012:code-signing-config:csc-example",
        );

        let finding = unapproved_interceptor_finding("gateway/example", &verification)
            .expect("unapproved finding");
        assert_eq!(finding.code, GATEWAY_INTERCEPTOR_UNAPPROVED);
    }

    #[test]
    fn missing_alias_arn_is_not_approved() {
        let verification = assess_interceptor_verification(
            "arn:aws:lambda:us-west-2:123456789012:function:governor-interceptor:live",
            "live",
            None,
            Some("7"),
            Some("7"),
            Some("arn:aws:signer:us-west-2:123456789012:signing-job/example"),
            "arn:aws:lambda:us-west-2:123456789012:code-signing-config:csc-example",
        );

        let finding = unapproved_interceptor_finding("gateway/example", &verification)
            .expect("unapproved finding");
        assert_eq!(finding.code, GATEWAY_INTERCEPTOR_UNAPPROVED);
    }

    #[test]
    fn missing_configured_function_version_is_not_approved() {
        let verification = assess_interceptor_verification(
            "arn:aws:lambda:us-west-2:123456789012:function:governor-interceptor:live",
            "live",
            Some("arn:aws:lambda:us-west-2:123456789012:function:governor-interceptor:live"),
            Some("7"),
            None,
            Some("arn:aws:signer:us-west-2:123456789012:signing-job/example"),
            "arn:aws:lambda:us-west-2:123456789012:code-signing-config:csc-example",
        );

        let finding = unapproved_interceptor_finding("gateway/example", &verification)
            .expect("unapproved finding");
        assert_eq!(finding.code, GATEWAY_INTERCEPTOR_UNAPPROVED);
    }

    #[test]
    fn inference_policy_records_inline_and_managed_allow_and_explicit_deny() {
        let resources = vec![
            InferenceResource {
                arn: "arn:aws:bedrock:us-west-2::foundation-model/example-model".to_owned(),
                id: "example-model".to_owned(),
                type_: "FOUNDATION_MODEL".to_owned(),
            },
            InferenceResource {
                arn: "arn:aws:bedrock:us-west-2:123456789012:inference-profile/example-profile"
                    .to_owned(),
                id: "example-profile".to_owned(),
                type_: "INFERENCE_PROFILE".to_owned(),
            },
        ];
        let documents = vec![
            json!({
                "Statement": [{
                    "Effect": "Allow",
                    "Action": ["bedrock:InvokeModel", "logs:CreateLogStream"],
                    "Resource": "arn:aws:bedrock:us-west-2::foundation-model/*"
                }]
            })
            .to_string(),
            json!({
                "Statement": [{
                    "Effect": "Deny",
                    "Action": "bedrock:InvokeModel*",
                    "Resource": "*"
                }]
            })
            .to_string(),
        ];

        let access = inference_access_from_policy_documents(
            "arn:aws:iam::123456789012:role/example-runtime",
            &documents,
            &resources,
        )
        .expect("policy access");

        assert_eq!(access.resources.len(), 3);
        assert_eq!(access.resources[0].effect, "ALLOW");
        assert_eq!(access.resources[0].resource_id, "example-model");
        assert_eq!(
            access.resources[0].actions,
            vec!["bedrock:InvokeModel".to_owned()]
        );
        assert_eq!(access.resources[1].effect, "DENY");
        assert_eq!(access.resources[2].effect, "DENY");
    }

    #[test]
    fn inference_policy_expands_not_resource_as_the_catalog_complement() {
        let resources = vec![
            InferenceResource {
                arn: "arn:aws:bedrock:us-west-2::foundation-model/allowed-model".to_owned(),
                id: "allowed-model".to_owned(),
                type_: "FOUNDATION_MODEL".to_owned(),
            },
            InferenceResource {
                arn: "arn:aws:bedrock:us-west-2::foundation-model/denied-model".to_owned(),
                id: "denied-model".to_owned(),
                type_: "FOUNDATION_MODEL".to_owned(),
            },
        ];
        let documents = vec![
            json!({
                "Statement": [{
                    "Effect": "Deny",
                    "Action": "bedrock:InvokeModel*",
                    "NotResource": "arn:aws:bedrock:us-west-2::foundation-model/allowed-*"
                }]
            })
            .to_string(),
        ];

        let access = inference_access_from_policy_documents("role/example", &documents, &resources)
            .expect("policy access");

        assert_eq!(access.resources.len(), 1);
        assert_eq!(access.resources[0].effect, "DENY");
        assert_eq!(access.resources[0].resource_id, "denied-model");
    }

    #[test]
    fn inference_policy_expands_allow_not_resource_as_the_catalog_complement() {
        let resources = vec![
            InferenceResource {
                arn: "arn:aws:bedrock:us-west-2::foundation-model/excluded-model".to_owned(),
                id: "excluded-model".to_owned(),
                type_: "FOUNDATION_MODEL".to_owned(),
            },
            InferenceResource {
                arn: "arn:aws:bedrock:us-west-2::foundation-model/included-model".to_owned(),
                id: "included-model".to_owned(),
                type_: "FOUNDATION_MODEL".to_owned(),
            },
        ];
        let documents = vec![
            json!({
                "Statement": [{
                    "Effect": "Allow",
                    "Action": "bedrock:InvokeModel",
                    "NotResource": "arn:aws:bedrock:us-west-2::foundation-model/excluded-*"
                }]
            })
            .to_string(),
        ];

        let access = inference_access_from_policy_documents("role/example", &documents, &resources)
            .expect("policy access");

        assert_eq!(access.resources.len(), 1);
        assert_eq!(access.resources[0].effect, "ALLOW");
        assert_eq!(access.resources[0].resource_id, "included-model");
    }

    #[test]
    fn inference_policy_ignores_unrelated_actions_and_resources() {
        let resources = vec![InferenceResource {
            arn: "arn:aws:bedrock:us-west-2::foundation-model/example-model".to_owned(),
            id: "example-model".to_owned(),
            type_: "FOUNDATION_MODEL".to_owned(),
        }];
        let documents = vec![
            json!({
                "Statement": [
                    { "Effect": "Allow", "Action": "bedrock:ListFoundationModels", "Resource": "*" },
                    { "Effect": "Allow", "Action": "bedrock:InvokeModel", "Resource": "arn:aws:bedrock:us-east-1::foundation-model/*" }
                ]
            })
            .to_string(),
        ];

        let access = inference_access_from_policy_documents("role/example", &documents, &resources)
            .expect("policy access");

        assert!(access.resources.is_empty());
    }

    #[test]
    fn malformed_inference_policy_is_unreadable_evidence() {
        assert!(
            inference_access_from_policy_documents("role/example", &["not-json".to_owned()], &[])
                .is_err()
        );
    }

    #[test]
    fn iam_policy_documents_are_url_decoded_before_evaluation() {
        let encoded = "%7B%22Statement%22%3A%5B%7B%22Effect%22%3A%22Allow%22%7D%5D%7D";

        assert_eq!(
            decode_iam_policy_document(encoded),
            Some(r#"{"Statement":[{"Effect":"Allow"}]}"#.to_owned())
        );
    }

    #[tokio::test]
    async fn role_policy_reads_include_inline_and_attached_managed_documents() {
        fn iam_event(response: &'static str) -> ReplayEvent {
            ReplayEvent::new(
                Request::builder()
                    .method("POST")
                    .uri("https://iam.invalid/")
                    .body(SdkBody::empty())
                    .expect("request"),
                Response::builder()
                    .status(200)
                    .header("content-type", "text/xml")
                    .body(SdkBody::from(response))
                    .expect("response"),
            )
        }
        let iam_http = StaticReplayClient::new(vec![
            iam_event(
                r#"<ListRolePoliciesResponse><ListRolePoliciesResult><PolicyNames><member>inline-access</member></PolicyNames><IsTruncated>false</IsTruncated></ListRolePoliciesResult></ListRolePoliciesResponse>"#,
            ),
            iam_event(
                r#"<GetRolePolicyResponse><GetRolePolicyResult><RoleName>example-runtime</RoleName><PolicyName>inline-access</PolicyName><PolicyDocument>%7B%22Statement%22%3A%5B%7B%22Effect%22%3A%22Allow%22%2C%22Action%22%3A%22bedrock%3AInvokeModel%22%2C%22Resource%22%3A%22%2A%22%7D%5D%7D</PolicyDocument></GetRolePolicyResult></GetRolePolicyResponse>"#,
            ),
            iam_event(
                r#"<ListAttachedRolePoliciesResponse><ListAttachedRolePoliciesResult><AttachedPolicies><member><PolicyName>managed-access</PolicyName><PolicyArn>arn:aws:iam::123456789012:policy/managed-access</PolicyArn></member></AttachedPolicies><IsTruncated>false</IsTruncated></ListAttachedRolePoliciesResult></ListAttachedRolePoliciesResponse>"#,
            ),
            iam_event(
                r#"<GetPolicyResponse><GetPolicyResult><Policy><PolicyName>managed-access</PolicyName><Arn>arn:aws:iam::123456789012:policy/managed-access</Arn><DefaultVersionId>v1</DefaultVersionId></Policy></GetPolicyResult></GetPolicyResponse>"#,
            ),
            iam_event(
                r#"<GetPolicyVersionResponse><GetPolicyVersionResult><PolicyVersion><Document>%7B%22Statement%22%3A%5B%7B%22Effect%22%3A%22Deny%22%2C%22Action%22%3A%22bedrock%3AInvokeModel%2A%22%2C%22Resource%22%3A%22%2A%22%7D%5D%7D</Document><VersionId>v1</VersionId><IsDefaultVersion>true</IsDefaultVersion></PolicyVersion></GetPolicyVersionResult></GetPolicyVersionResponse>"#,
            ),
        ]);
        let credentials = Credentials::new("test", "test", None, None, "test");
        let scanner = AwsDiscoveryScanner::new(
            ControlClient::from_conf(
                aws_sdk_bedrockagentcorecontrol::Config::builder()
                    .region(Region::new("us-west-2"))
                    .credentials_provider(credentials.clone())
                    .endpoint_url("https://control.invalid")
                    .http_client(StaticReplayClient::new(Vec::new()))
                    .build(),
            ),
            LambdaClient::from_conf(
                aws_sdk_lambda::Config::builder()
                    .region(Region::new("us-west-2"))
                    .credentials_provider(credentials.clone())
                    .endpoint_url("https://lambda.invalid")
                    .http_client(StaticReplayClient::new(Vec::new()))
                    .build(),
            ),
            IamClient::from_conf(
                aws_sdk_iam::Config::builder()
                    .region(Region::new("us-west-2"))
                    .credentials_provider(credentials.clone())
                    .endpoint_url("https://iam.invalid")
                    .http_client(iam_http.clone())
                    .build(),
            ),
            BedrockClient::from_conf(
                aws_sdk_bedrock::Config::builder()
                    .region(Region::new("us-west-2"))
                    .credentials_provider(credentials)
                    .endpoint_url("https://bedrock.invalid")
                    .http_client(StaticReplayClient::new(Vec::new()))
                    .build(),
            ),
        );

        let documents = scanner
            .role_policy_documents("arn:aws:iam::123456789012:role/example-runtime")
            .await
            .expect("role policies");

        assert_eq!(documents.len(), 2);
        assert!(documents[0].contains(r#""Effect":"Allow""#));
        assert!(documents[1].contains(r#""Effect":"Deny""#));
        let request_bodies = iam_http
            .actual_requests()
            .map(|request| {
                String::from_utf8_lossy(request.body().bytes().unwrap_or_default()).into_owned()
            })
            .collect::<Vec<_>>();
        for action in [
            "Action=ListRolePolicies",
            "Action=GetRolePolicy",
            "Action=ListAttachedRolePolicies",
            "Action=GetPolicy",
            "Action=GetPolicyVersion",
        ] {
            assert!(
                request_bodies.iter().any(|body| body.contains(action)),
                "{action}"
            );
        }
    }

    const ENTRY_ROLE: &str = "arn:aws:iam::123456789012:role/entry-gateway";
    const ENTRY_GATEWAY: &str = "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/entry";
    const OTHER_ROLE: &str = "arn:aws:iam::123456789012:role/operator";

    fn deny_except(condition: Value) -> String {
        serde_json::json!({
            "Version": "2012-10-17",
            "Statement": [{
                "Effect": "Deny",
                "Action": "bedrock-agentcore:InvokeAgentRuntime*",
                "Principal": "*",
                "Resource": RUNTIME_ARN,
                "Condition": condition,
            }]
        })
        .to_string()
    }

    fn callers(policy: Option<&str>, authorizer: &str) -> AgentInventoryRuntimeCallers {
        runtime_callers(
            policy,
            RUNTIME_ARN,
            authorizer,
            &[(ENTRY_ROLE.to_owned(), ENTRY_GATEWAY.to_owned())],
        )
    }

    fn caller_routes(callers: &AgentInventoryRuntimeCallers) -> Vec<(&str, &str, Option<&str>)> {
        callers
            .principals
            .iter()
            .map(|caller| {
                (
                    caller.principal_arn.as_str(),
                    caller.route.as_str(),
                    caller.gateway_arn.as_deref(),
                )
            })
            .collect()
    }

    #[test]
    fn callers_list_only_the_entry_gateway_role_when_it_is_the_only_exception() {
        let policy = deny_except(json!({ "ArnNotEquals": { "aws:PrincipalArn": ENTRY_ROLE } }));

        let callers = callers(Some(&policy), "IAM");

        assert_eq!(callers.evaluation, "listed");
        assert_eq!(
            caller_routes(&callers),
            [(ENTRY_ROLE, "entryGateway", Some(ENTRY_GATEWAY))]
        );
    }

    #[test]
    fn callers_mark_any_other_excepted_principal_as_direct() {
        let policy = deny_except(json!({
            "ArnNotEquals": { "aws:PrincipalArn": [OTHER_ROLE, ENTRY_ROLE] }
        }));

        let callers = callers(Some(&policy), "IAM");

        assert_eq!(callers.evaluation, "listed");
        assert_eq!(
            caller_routes(&callers),
            [
                (ENTRY_ROLE, "entryGateway", Some(ENTRY_GATEWAY)),
                (OTHER_ROLE, "direct", None),
            ]
        );
    }

    #[test]
    fn callers_keep_only_principals_every_denial_excepts() {
        let policy = serde_json::json!({
            "Statement": [
                {
                    "Effect": "Deny",
                    "Action": "bedrock-agentcore:InvokeAgentRuntime*",
                    "Principal": "*",
                    "Resource": RUNTIME_ARN,
                    "Condition": { "ArnNotEquals": { "aws:PrincipalArn": [ENTRY_ROLE, OTHER_ROLE] } }
                },
                {
                    "Effect": "Deny",
                    "Action": ["bedrock-agentcore:GetAgentRuntime", "bedrock-agentcore:Invoke*"],
                    "Principal": "*",
                    "Resource": "*",
                    "Condition": { "StringNotEquals": { "aws:PrincipalArn": ENTRY_ROLE } }
                }
            ]
        })
        .to_string();

        let callers = callers(Some(&policy), "IAM");

        assert_eq!(callers.evaluation, "listed");
        assert_eq!(
            caller_routes(&callers),
            [(ENTRY_ROLE, "entryGateway", Some(ENTRY_GATEWAY))]
        );
    }

    fn deny_action_except(action: Value, principals: Value) -> Value {
        json!({
            "Effect": "Deny",
            "Action": action,
            "Principal": "*",
            "Resource": RUNTIME_ARN,
            "Condition": { "ArnNotEquals": { "aws:PrincipalArn": principals } }
        })
    }

    #[test]
    fn a_denial_of_less_than_the_invoke_family_never_bounds_or_removes_callers() {
        let family = "bedrock-agentcore:InvokeAgentRuntime*";
        for narrow in [
            json!("bedrock-agentcore:InvokeAgentRuntime"),
            json!([
                "bedrock-agentcore:InvokeAgentRuntime",
                "bedrock-agentcore:InvokeAgentRuntimeCommand"
            ]),
            json!("bedrock-agentcore:InvokeAgentRuntim?"),
        ] {
            // Alone: other invoke actions stay open to everyone, so no list of callers can be stated.
            let alone =
                json!({ "Statement": [deny_action_except(narrow.clone(), json!(ENTRY_ROLE))] });
            let callers_alone = callers(Some(&alone.to_string()), "IAM");
            assert_eq!(callers_alone.evaluation, "unknown", "{narrow}");
            assert!(callers_alone.principals.is_empty(), "{narrow}");

            // With a family denial that also excepts another role: that role keeps the other invoke actions,
            // so it must not silently drop out of a list.
            let combined = json!({ "Statement": [
                deny_action_except(json!(family), json!([ENTRY_ROLE, OTHER_ROLE])),
                deny_action_except(narrow.clone(), json!(ENTRY_ROLE)),
            ] });
            let callers_combined = callers(Some(&combined.to_string()), "IAM");
            assert_eq!(callers_combined.evaluation, "unknown", "{narrow}");
            assert!(callers_combined.principals.is_empty(), "{narrow}");
        }
        for covering in [
            family,
            "bedrock-agentcore:Invoke*",
            "bedrock-agentcore:*",
            "*",
        ] {
            let policy =
                json!({ "Statement": [deny_action_except(json!(covering), json!(ENTRY_ROLE))] });
            assert_eq!(
                callers(Some(&policy.to_string()), "IAM").evaluation,
                "listed",
                "{covering}"
            );
        }
    }

    #[test]
    fn a_denial_that_names_principals_with_not_principal_is_unknown() {
        let policy = json!({ "Statement": [{
            "Effect": "Deny",
            "Action": "bedrock-agentcore:InvokeAgentRuntime*",
            "NotPrincipal": { "AWS": ENTRY_ROLE },
            "Resource": RUNTIME_ARN,
        }] });

        let callers = callers(Some(&policy.to_string()), "IAM");

        assert_eq!(callers.evaluation, "unknown");
        assert!(callers.principals.is_empty());
    }

    #[test]
    fn callers_are_listed_and_empty_when_the_policy_denies_everyone() {
        let policy = serde_json::json!({
            "Statement": [{
                "Effect": "Deny",
                "Action": "bedrock-agentcore:InvokeAgentRuntime*",
                "Principal": "*",
                "Resource": RUNTIME_ARN,
            }]
        })
        .to_string();

        let callers = callers(Some(&policy), "IAM");

        assert_eq!(callers.evaluation, "listed");
        assert!(callers.principals.is_empty());
    }

    #[test]
    fn callers_are_open_and_never_listed_without_a_denial_that_names_principals() {
        let open_allow = serde_json::json!({
            "Statement": [{
                "Effect": "Allow",
                "Action": "bedrock-agentcore:InvokeAgentRuntime",
                "Principal": "*",
                "Resource": RUNTIME_ARN,
            }]
        })
        .to_string();
        let named_allow = serde_json::json!({
            "Statement": [{
                "Effect": "Allow",
                "Action": "bedrock-agentcore:InvokeAgentRuntime",
                "Principal": { "AWS": OTHER_ROLE },
                "Resource": RUNTIME_ARN,
            }]
        })
        .to_string();
        let other_runtime =
            deny_except(json!({ "ArnNotEquals": { "aws:PrincipalArn": ENTRY_ROLE } })).replace(
                RUNTIME_ARN,
                "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/other",
            );
        let account_exception =
            deny_except(json!({ "StringNotEquals": { "aws:PrincipalAccount": "123456789012" } }));
        let mixed_exception = deny_except(json!({
            "ArnNotEquals": { "aws:PrincipalArn": ENTRY_ROLE },
            "StringNotEquals": { "aws:PrincipalAccount": "123456789012" }
        }));

        for policy in [
            None,
            Some(""),
            Some(open_allow.as_str()),
            Some(named_allow.as_str()),
            Some(other_runtime.as_str()),
            Some(account_exception.as_str()),
            Some(mixed_exception.as_str()),
        ] {
            let callers = callers(policy, "IAM");
            assert_eq!(callers.evaluation, "open", "{policy:?}");
            assert!(callers.principals.is_empty(), "{policy:?}");
        }
    }

    #[test]
    fn callers_are_unknown_when_the_policy_cannot_be_read_exactly() {
        let wildcard_exception = deny_except(json!({
            "ArnNotLike": { "aws:PrincipalArn": "arn:aws:iam::123456789012:role/*" }
        }));
        let other_condition = deny_except(json!({
            "ArnNotEquals": { "aws:PrincipalArn": ENTRY_ROLE },
            "StringNotEquals": { "aws:SourceVpce": "vpce-0123456789abcdef0" }
        }));
        let not_action = serde_json::json!({
            "Statement": [{
                "Effect": "Deny",
                "NotAction": "bedrock-agentcore:GetAgentRuntime",
                "Principal": "*",
                "Resource": RUNTIME_ARN,
                "Condition": { "ArnNotEquals": { "aws:PrincipalArn": ENTRY_ROLE } }
            }]
        })
        .to_string();

        for policy in [
            "not json",
            "{}",
            r#"{"Statement":[]}"#,
            r#"{"Statement":[{"Effect":"Deny"}]}"#,
            wildcard_exception.as_str(),
            other_condition.as_str(),
            not_action.as_str(),
        ] {
            let callers = callers(Some(policy), "IAM");
            assert_eq!(callers.evaluation, "unknown", "{policy}");
            assert!(callers.principals.is_empty(), "{policy}");
        }
    }

    #[test]
    fn callers_of_a_token_runtime_are_token_only_or_unknown_and_never_listed() {
        let policy = deny_except(json!({ "ArnNotEquals": { "aws:PrincipalArn": ENTRY_ROLE } }));

        // A token runtime refuses IAM callers; whether a denial keyed on IAM principals binds token holders
        // is not established, so no principal is listed.
        let denied = callers(Some(&policy), "CUSTOM_JWT");
        assert_eq!(denied.evaluation, "unknown");
        assert!(denied.principals.is_empty());

        let allow_only = serde_json::json!({ "Statement": [{
            "Effect": "Allow",
            "Action": "bedrock-agentcore:InvokeAgentRuntime",
            "Principal": { "AWS": OTHER_ROLE },
            "Resource": RUNTIME_ARN,
        }] })
        .to_string();
        for policy in [None, Some(""), Some(allow_only.as_str())] {
            let jwt = callers(policy, "CUSTOM_JWT");
            assert_eq!(jwt.evaluation, "tokenOnly", "{policy:?}");
            assert!(jwt.principals.is_empty());
        }

        let unreadable = callers(Some("not json"), "CUSTOM_JWT");
        assert_eq!(unreadable.evaluation, "unknown");

        let other = callers(Some(&policy), "UNKNOWN");
        assert_eq!(other.evaluation, "unknown");
        assert!(other.principals.is_empty());
    }

    fn gateway_subjects(callers: &AgentInventoryGatewayCallers) -> Vec<(&str, &str)> {
        callers
            .subjects
            .iter()
            .map(|subject| (subject.kind.as_str(), subject.value.as_str()))
            .collect()
    }

    #[test]
    fn gateway_callers_list_the_exact_iam_principals_excepted_from_the_boundary() {
        let policy = json!({ "Statement": [{
            "Effect": "Deny",
            "Action": "bedrock-agentcore:InvokeGateway",
            "Principal": "*",
            "Resource": ENTRY_GATEWAY,
            "Condition": { "ArnNotEquals": { "aws:PrincipalArn": [OTHER_ROLE, ENTRY_ROLE] } }
        }] });

        let callers = gateway_callers(Some(&policy.to_string()), ENTRY_GATEWAY, "AWS_IAM", None);

        assert_eq!(callers.evaluation, "listed");
        assert_eq!(
            gateway_subjects(&callers),
            [("iamPrincipal", ENTRY_ROLE), ("iamPrincipal", OTHER_ROLE)]
        );
    }

    #[test]
    fn gateway_callers_list_jwt_audiences_and_clients_from_the_inbound_authorizer() {
        let jwt = control_types::CustomJwtAuthorizerConfiguration::builder()
            .discovery_url("https://issuer.example.invalid/.well-known/openid-configuration")
            .allowed_audience("example-audience")
            .allowed_audience("example-audience")
            .allowed_clients("example-client")
            .build()
            .expect("JWT authorizer");
        let authorizer = AuthorizerConfiguration::CustomJwtAuthorizer(jwt);

        let callers = gateway_callers(None, ENTRY_GATEWAY, "CUSTOM_JWT", Some(&authorizer));

        assert_eq!(callers.evaluation, "listed");
        assert_eq!(
            gateway_subjects(&callers),
            [
                ("jwtAudience", "example-audience"),
                ("jwtClient", "example-client"),
            ]
        );
    }

    #[test]
    fn gateway_callers_never_guess_when_the_policy_or_authorizer_is_not_exact() {
        let open_iam = gateway_callers(None, ENTRY_GATEWAY, "AWS_IAM", None);
        assert_eq!(open_iam.evaluation, "open");
        assert!(open_iam.subjects.is_empty());

        let open_none = gateway_callers(None, ENTRY_GATEWAY, "NONE", None);
        assert_eq!(open_none.evaluation, "open");
        assert!(open_none.subjects.is_empty());

        for callers in [
            gateway_callers(Some("not json"), ENTRY_GATEWAY, "AWS_IAM", None),
            gateway_callers(None, ENTRY_GATEWAY, "CUSTOM_JWT", None),
            gateway_callers(None, ENTRY_GATEWAY, "AUTHENTICATE_ONLY", None),
        ] {
            assert_eq!(callers.evaluation, "unknown");
            assert!(callers.subjects.is_empty());
        }
    }

    #[test]
    fn gateway_callers_refuse_to_infer_principals_from_non_bounding_iam_policies() {
        let policy = |statement| json!({ "Statement": [statement] }).to_string();
        let allow = policy(json!({
            "Effect": "Allow",
            "Action": "bedrock-agentcore:InvokeGateway",
            "Principal": { "AWS": ENTRY_ROLE },
            "Resource": ENTRY_GATEWAY
        }));
        let other_resource = policy(json!({
            "Effect": "Deny",
            "Action": "bedrock-agentcore:InvokeGateway",
            "Principal": "*",
            "Resource": "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/other",
            "Condition": { "ArnNotEquals": { "aws:PrincipalArn": ENTRY_ROLE } }
        }));
        for policy in [&allow, &other_resource] {
            let callers = gateway_callers(Some(policy), ENTRY_GATEWAY, "AWS_IAM", None);
            assert_eq!(callers.evaluation, "open");
            assert!(callers.subjects.is_empty());
        }

        let not_action = policy(json!({
            "Effect": "Deny",
            "NotAction": "bedrock-agentcore:ListGateways",
            "Principal": "*",
            "Resource": ENTRY_GATEWAY
        }));
        let not_principal = policy(json!({
            "Effect": "Deny",
            "Action": "bedrock-agentcore:InvokeGateway",
            "NotPrincipal": { "AWS": ENTRY_ROLE },
            "Resource": ENTRY_GATEWAY
        }));
        let unrelated_condition = policy(json!({
            "Effect": "Deny",
            "Action": "bedrock-agentcore:InvokeGateway",
            "Principal": "*",
            "Resource": ENTRY_GATEWAY,
            "Condition": { "StringEquals": { "aws:PrincipalOrgID": "o-example" } }
        }));
        for policy in [&not_action, &not_principal, &unrelated_condition] {
            let callers = gateway_callers(Some(policy), ENTRY_GATEWAY, "AWS_IAM", None);
            assert_eq!(callers.evaluation, "unknown");
            assert!(callers.subjects.is_empty());
        }
    }

    #[test]
    fn tool_gateways_are_matched_by_host_and_report_only_the_gateway() {
        let first = "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/first";
        let second = "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/second";
        let gateways = [
            (
                Some(
                    "https://first.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp"
                        .to_owned(),
                ),
                first.to_owned(),
            ),
            (
                Some(
                    "https://second.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp"
                        .to_owned(),
                ),
                second.to_owned(),
            ),
            (
                None,
                "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/unreadable".to_owned(),
            ),
        ];
        let variables = std::collections::HashMap::from([
            (
                "TOOLS_URL".to_owned(),
                " https://SECOND.gateway.bedrock-agentcore.us-west-2.amazonaws.com ".to_owned(),
            ),
            (
                "HYPERSHELL_GATEWAY_URL".to_owned(),
                "https://first.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp".to_owned(),
            ),
            (
                "SAME_AGAIN".to_owned(),
                "https://first.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp?x=1".to_owned(),
            ),
            (
                "WITH_CREDENTIAL".to_owned(),
                "https://user:secret-value@second.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp"
                    .to_owned(),
            ),
            ("ELSEWHERE".to_owned(), "https://tools.example.test/mcp".to_owned()),
            ("NOT_A_URL".to_owned(), "first.gateway.bedrock-agentcore.us-west-2.amazonaws.com".to_owned()),
        ]);

        let matched = runtime_tool_gateway_arns(Some(&variables), &gateways);

        assert_eq!(matched, [first, second]);
        assert!(runtime_tool_gateway_arns(None, &gateways).is_empty());
        let only_credential = std::collections::HashMap::from([(
            "WITH_CREDENTIAL".to_owned(),
            "https://user:secret-value@second.gateway.bedrock-agentcore.us-west-2.amazonaws.com/mcp"
                .to_owned(),
        )]);
        assert!(runtime_tool_gateway_arns(Some(&only_credential), &gateways).is_empty());
    }
}
