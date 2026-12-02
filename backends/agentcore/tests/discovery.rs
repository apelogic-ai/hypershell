use aws_sdk_bedrockagentcorecontrol::{
    Client as ControlClient,
    config::{Credentials, Region},
};
use aws_sdk_ec2::Client as Ec2Client;
use aws_sdk_lambda::Client as LambdaClient;
use aws_smithy_http_client::test_util::{ReplayEvent, StaticReplayClient};
use aws_smithy_types::body::SdkBody;
use http::{Request, Response};
use hypershell_agentcore::discovery::{
    AwsDiscoveryScanner, DiscoverySchedule, ExpectedInterceptors, PrivateNetworkBoundary,
    evaluate_findings,
};
use hypershell_agentcore::{
    discovery::{
        DiscoveryControl, DiscoveryFailure, DiscoveryScanner, HttpDiscoveryControl, run_discovery,
    },
    startup::RegistrationSecret,
};
use hypershell_governor_core::generated::{
    AgentInventory, AgentInventoryGateway, AgentInventoryGatewayInterceptor,
    AgentInventoryGatewayPolicyEngine, AgentInventoryGatewayTarget,
    AgentInventoryResourcePolicySummary, AgentInventoryRuntime,
};
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};

const EXPECTED_TOOL_INTERCEPTOR: &str =
    "arn:aws:lambda:us-west-2:123456789012:function:governor-interceptor:live";
const EXPECTED_ADMISSION_INTERCEPTOR: &str =
    "arn:aws:lambda:us-west-2:123456789012:function:governor-admission:live";

fn expected_interceptors() -> ExpectedInterceptors {
    ExpectedInterceptors::new(
        Some(EXPECTED_TOOL_INTERCEPTOR),
        Some(EXPECTED_ADMISSION_INTERCEPTOR),
    )
}

#[test]
fn interval_is_due_only_after_the_configured_time() {
    let mut schedule = DiscoverySchedule::new(60);

    assert!(schedule.should_scan(Duration::from_secs(0), false));
    schedule.record_success(Duration::from_secs(10));
    assert!(!schedule.should_scan(Duration::from_secs(3_609), false));
    assert!(schedule.should_scan(Duration::from_secs(3_610), false));
}

#[test]
fn zero_interval_disables_recurring_but_not_pending_discovery() {
    let schedule = DiscoverySchedule::new(0);

    assert!(!schedule.should_scan(Duration::from_secs(0), false));
    assert!(schedule.should_scan(Duration::from_secs(0), true));
}

#[test]
fn pending_discovery_overrides_a_not_due_interval() {
    let mut schedule = DiscoverySchedule::new(60);
    schedule.record_success(Duration::from_secs(100));

    assert!(schedule.should_scan(Duration::from_secs(101), true));
}

#[test]
fn a_failed_scan_does_not_advance_the_interval_clock() {
    let schedule = DiscoverySchedule::new(60);

    assert!(schedule.should_scan(Duration::from_secs(0), false));
    assert!(schedule.should_scan(Duration::from_secs(1), false));
}

#[test]
fn findings_include_each_first_discovery_control_with_direct_evidence() {
    let mut inventory = inventory(false);

    evaluate_findings(&mut inventory, &expected_interceptors());

    let findings = serde_json::to_value(&inventory.findings).expect("serialize findings");
    assert_eq!(
        findings,
        serde_json::json!([
            {
                "topic": "entry",
                "code": "gateway.authorizer.none",
                "resourceRef": "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/example",
                "evidence": { "authorizerType": "NONE" }
            },
            {
                "topic": "runtime",
                "code": "runtime.resource-policy.unrestricted",
                "resourceRef": "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/example",
                "evidence": {
                    "present": false,
                    "callerRestricted": false,
                    "reason": "The resource policy is missing."
                }
            },
            {
                "topic": "upgrades",
                "code": "gateway.interceptor.unapproved",
                "resourceRef": "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/example",
                "evidence": { "expectedInterceptorArn": EXPECTED_TOOL_INTERCEPTOR, "configuredInterceptors": [] }
            }
        ])
    );
}

#[test]
fn response_only_interceptor_does_not_satisfy_request_enforcement() {
    let mut inventory = inventory(true);
    inventory.gateways[0].interceptors[0].interception_points = vec!["RESPONSE".to_owned()];

    evaluate_findings(&mut inventory, &expected_interceptors());

    assert_eq!(
        serde_json::to_value(&inventory.findings).expect("serialize findings"),
        serde_json::json!([{
            "topic": "upgrades",
            "code": "gateway.interceptor.unapproved",
            "resourceRef": "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/example",
            "evidence": {
                "expectedInterceptorArn": EXPECTED_TOOL_INTERCEPTOR,
                "configuredInterceptors": [{
                    "lambdaArn": EXPECTED_TOOL_INTERCEPTOR,
                    "interceptionPoints": ["RESPONSE"]
                }]
            }
        }])
    );
}

#[test]
fn absent_expected_interceptor_does_not_accept_an_unrelated_request_interceptor() {
    let mut inventory = inventory(true);
    inventory.gateways[0].interceptors[0].lambda_arn =
        "arn:aws:lambda:us-west-2:aws:function:unrelated-interceptor".to_owned();
    let gateway_arn = inventory.gateways[0].gateway_arn.clone();

    evaluate_findings(&mut inventory, &ExpectedInterceptors::default());

    assert_eq!(
        serde_json::to_value(&inventory.findings).expect("serialize findings"),
        serde_json::json!([{
            "topic": "upgrades",
            "code": "gateway.interceptor.unapproved",
            "resourceRef": gateway_arn,
            "evidence": {
                "expectedInterceptorArn": null,
                "configuredInterceptors": [{
                    "lambdaArn": "arn:aws:lambda:us-west-2:aws:function:unrelated-interceptor",
                    "interceptionPoints": ["REQUEST"]
                }]
            }
        }])
    );
}

#[test]
fn unqualified_function_arn_is_not_an_approved_interceptor_alias() {
    let mut inventory = inventory(true);
    let unqualified = "arn:aws:lambda:us-west-2:123456789012:function:governor-interceptor";
    inventory.gateways[0].interceptors[0].lambda_arn = unqualified.to_owned();

    evaluate_findings(
        &mut inventory,
        &ExpectedInterceptors::new(Some(unqualified), Some(EXPECTED_ADMISSION_INTERCEPTOR)),
    );

    assert_eq!(inventory.findings.len(), 1);
    assert_eq!(inventory.findings[0].topic, "upgrades");
    assert_eq!(inventory.findings[0].code, "gateway.interceptor.unapproved");
}

#[test]
fn healthy_resources_do_not_produce_findings() {
    let mut inventory = inventory(true);

    evaluate_findings(&mut inventory, &expected_interceptors());

    assert!(inventory.findings.is_empty());
}

#[test]
fn unrestricted_policy_finding_explains_the_missing_deny_boundary() {
    let mut inventory = inventory(true);
    inventory.runtimes[0].resource_policy.caller_restricted = false;

    evaluate_findings(&mut inventory, &expected_interceptors());

    assert_eq!(
        serde_json::to_value(&inventory.findings).expect("serialize findings"),
        serde_json::json!([{
            "topic": "runtime",
            "code": "runtime.resource-policy.unrestricted",
            "resourceRef": "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/example",
            "evidence": {
                "present": true,
                "callerRestricted": false,
                "reason": "The resource policy does not establish an explicit deny for every unlisted caller."
            }
        }])
    );
}

#[test]
fn log_only_gateway_is_grouped_under_tools() {
    let mut inventory = inventory(true);
    inventory.gateways[0]
        .policy_engine
        .as_mut()
        .expect("policy engine")
        .mode = "LOG_ONLY".to_owned();

    evaluate_findings(&mut inventory, &expected_interceptors());

    assert_eq!(
        serde_json::to_value(&inventory.findings).expect("serialize findings"),
        serde_json::json!([{
            "topic": "tools",
            "code": "gateway.policy-enforcement.log-only",
            "resourceRef": "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/example",
            "evidence": {
                "policyEngineArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:policy-engine/example",
                "mode": "LOG_ONLY"
            }
        }])
    );
}

#[test]
fn no_gateway_policy_engine_with_approved_interceptor_is_healthy() {
    let mut inventory = inventory(true);
    inventory.gateways[0].policy_engine = None;

    evaluate_findings(&mut inventory, &expected_interceptors());

    assert!(inventory.findings.is_empty());
}

#[test]
fn attached_gateway_policy_engine_with_unknown_mode_is_not_healthy() {
    let mut inventory = inventory(true);
    inventory.gateways[0]
        .policy_engine
        .as_mut()
        .expect("policy engine")
        .mode = "FUTURE_MODE".to_owned();

    evaluate_findings(&mut inventory, &expected_interceptors());

    assert_eq!(inventory.findings.len(), 1);
    assert_eq!(inventory.findings[0].topic, "tools");
    assert_eq!(
        inventory.findings[0].code,
        "gateway.policy-enforcement.evidence-missing"
    );
    assert_eq!(
        inventory.findings[0].evidence.get("observedMode"),
        Some(&serde_json::json!("FUTURE_MODE"))
    );
}

#[test]
fn swapped_gateway_interceptor_roles_are_unapproved() {
    let mut inventory = inventory(true);
    let mut entry = inventory.gateways[0].clone();
    entry.gateway_arn = "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/entry".to_owned();
    entry.gateway_id = "entry".to_owned();
    entry.name = "entry-gateway".to_owned();
    entry.targets[0].target_type = "AGENTCORE_RUNTIME".to_owned();
    entry.interceptors[0].lambda_arn = EXPECTED_TOOL_INTERCEPTOR.to_owned();
    inventory.gateways[0].interceptors[0].lambda_arn = EXPECTED_ADMISSION_INTERCEPTOR.to_owned();
    inventory.gateways.push(entry);

    evaluate_findings(&mut inventory, &expected_interceptors());

    let unapproved = inventory
        .findings
        .iter()
        .filter(|finding| finding.code == "gateway.interceptor.unapproved")
        .collect::<Vec<_>>();
    assert_eq!(unapproved.len(), 2);
    let expected = unapproved
        .iter()
        .map(|finding| {
            finding.evidence["expectedInterceptorArn"]
                .as_str()
                .expect("expected interceptor ARN")
        })
        .collect::<std::collections::HashSet<_>>();
    assert_eq!(
        expected,
        std::collections::HashSet::from([
            EXPECTED_TOOL_INTERCEPTOR,
            EXPECTED_ADMISSION_INTERCEPTOR,
        ])
    );
}

#[test]
fn unknown_gateway_interceptor_alias_is_unapproved() {
    let mut inventory = inventory(true);
    inventory.gateways[0].interceptors[0].lambda_arn =
        "arn:aws:lambda:us-west-2:123456789012:function:unknown:live".to_owned();

    evaluate_findings(&mut inventory, &expected_interceptors());

    assert_eq!(inventory.findings.len(), 1);
    assert_eq!(inventory.findings[0].code, "gateway.interceptor.unapproved");
    assert_eq!(
        inventory.findings[0].evidence["expectedInterceptorArn"],
        EXPECTED_TOOL_INTERCEPTOR
    );
}

#[test]
fn healthy_tool_and_entry_gateways_do_not_produce_interceptor_findings() {
    let mut inventory = inventory(true);
    let mut entry = inventory.gateways[0].clone();
    entry.gateway_arn = "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/entry".to_owned();
    entry.gateway_id = "entry".to_owned();
    entry.name = "entry-gateway".to_owned();
    entry.targets[0].target_type = "AGENTCORE_RUNTIME".to_owned();
    entry.interceptors[0].lambda_arn = EXPECTED_ADMISSION_INTERCEPTOR.to_owned();
    inventory.gateways.push(entry);

    evaluate_findings(&mut inventory, &expected_interceptors());

    assert!(inventory.findings.is_empty());
}

fn inventory(healthy: bool) -> AgentInventory {
    AgentInventory {
        runtimes: vec![AgentInventoryRuntime {
            agent_runtime_arn: "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/example"
                .to_owned(),
            agent_runtime_id: "example".to_owned(),
            agent_runtime_name: "example-runtime".to_owned(),
            agent_runtime_version: "1".to_owned(),
            status: "READY".to_owned(),
            authorizer_type: None,
            network: None,
            execution_role_arn: None,
            endpoints: vec![],
            resource_policy: AgentInventoryResourcePolicySummary {
                present: healthy,
                caller_restricted: healthy,
            },
            governance_state: "ungoverned".to_owned(),
            governance_gaps: vec![],
            workload_identity_arn: None,
        }],
        gateways: vec![AgentInventoryGateway {
            gateway_arn: "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/example"
                .to_owned(),
            gateway_id: "example".to_owned(),
            name: "example-gateway".to_owned(),
            status: "READY".to_owned(),
            authorizer_type: if healthy { "CUSTOM_JWT" } else { "NONE" }.to_owned(),
            targets: vec![AgentInventoryGatewayTarget {
                target_id: "example-target".to_owned(),
                name: "example-target".to_owned(),
                status: "READY".to_owned(),
                target_type: "LAMBDA".to_owned(),
                detail: None,
            }],
            interceptors: if healthy {
                vec![AgentInventoryGatewayInterceptor {
                    interception_points: vec!["REQUEST".to_owned()],
                    lambda_arn: EXPECTED_TOOL_INTERCEPTOR.to_owned(),
                }]
            } else {
                vec![]
            },
            policy_engine: healthy.then(|| AgentInventoryGatewayPolicyEngine {
                arn: "arn:aws:bedrock-agentcore:us-west-2:123456789012:policy-engine/example"
                    .to_owned(),
                mode: "ENFORCE".to_owned(),
            }),
            workload_identity_arn: None,
        }],
        policy_engines: vec![],
        workload_identities: vec![],
        findings: vec![],
    }
}

#[tokio::test]
async fn sdk_scan_paginates_real_wire_shapes_and_normalizes_the_contract() {
    let events = vec![
        event("POST", "/runtimes", "", fixture("runtimes-1.json")),
        event(
            "POST",
            "/runtimes?nextToken=runtimes-2",
            "",
            fixture("runtimes-2.json"),
        ),
        event(
            "GET",
            "/runtimes/example?version=1",
            "",
            fixture("runtime.json"),
        ),
        event(
            "POST",
            "/runtimes/example/runtime-endpoints",
            "",
            fixture("endpoints-1.json"),
        ),
        event(
            "POST",
            "/runtimes/example/runtime-endpoints?nextToken=endpoints-2",
            "",
            fixture("endpoints-2.json"),
        ),
        event(
            "GET",
            "/resourcepolicy/arn%3Aaws%3Abedrock-agentcore%3Aus-west-2%3A123456789012%3Aruntime%2Fexample",
            "",
            fixture("resource-policy.json"),
        ),
        event("GET", "/gateways", "", fixture("gateways-1.json")),
        event(
            "GET",
            "/gateways?nextToken=gateways-2",
            "",
            fixture("gateways-2.json"),
        ),
        event("GET", "/gateways/example", "", fixture("gateway.json")),
        event(
            "GET",
            "/gateways/example/targets",
            "",
            fixture("targets-1.json"),
        ),
        event(
            "GET",
            "/gateways/example/targets?nextToken=targets-2",
            "",
            fixture("targets-2.json"),
        ),
        event(
            "GET",
            "/gateways/example/targets/example-target",
            "",
            fixture("target.json"),
        ),
        event("GET", "/gateways/tools", "", fixture("gateway-tools.json")),
        event(
            "GET",
            "/gateways/tools/targets",
            "",
            fixture("targets-empty.json"),
        ),
        event(
            "GET",
            "/policy-engines",
            "",
            fixture("policy-engines-1.json"),
        ),
        event(
            "GET",
            "/policy-engines?nextToken=policies-2",
            "",
            fixture("policy-engines-2.json"),
        ),
        event(
            "GET",
            "/policy-engines/example/policies",
            "",
            fixture("policies-1.json"),
        ),
        event(
            "GET",
            "/policy-engines/example/policies?nextToken=policy-page-2",
            "",
            fixture("policies-2.json"),
        ),
        event(
            "POST",
            "/identities/ListWorkloadIdentities",
            "{}",
            fixture("workload-identities-1.json"),
        ),
        event(
            "POST",
            "/identities/ListWorkloadIdentities",
            r#"{"nextToken":"workloads-2"}"#,
            fixture("workload-identities-2.json"),
        ),
    ];
    let http = StaticReplayClient::new(events);
    let client = ControlClient::from_conf(
        aws_sdk_bedrockagentcorecontrol::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://control.invalid")
            .http_client(http.clone())
            .build(),
    );
    let lambda_events = vec![
        lambda_event(
            "GET",
            "/2015-03-31/functions/governor-interceptor/aliases/live",
            fixture("lambda-alias.json"),
        ),
        lambda_event(
            "GET",
            "/2015-03-31/functions/governor-interceptor/configuration?Qualifier=7",
            fixture("lambda-configuration.json"),
        ),
        lambda_event(
            "GET",
            "/2020-06-30/functions/governor-interceptor/code-signing-config",
            fixture("lambda-code-signing.json"),
        ),
        lambda_event(
            "GET",
            "/2015-03-31/functions/governor-admission/aliases/live",
            fixture("lambda-admission-alias.json"),
        ),
        lambda_event(
            "GET",
            "/2015-03-31/functions/governor-admission/configuration?Qualifier=8",
            fixture("lambda-admission-configuration.json"),
        ),
        lambda_event(
            "GET",
            "/2020-06-30/functions/governor-admission/code-signing-config",
            fixture("lambda-code-signing.json"),
        ),
    ];
    let lambda_http = StaticReplayClient::new(lambda_events);
    let lambda_client = LambdaClient::from_conf(
        aws_sdk_lambda::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://lambda.invalid")
            .http_client(lambda_http.clone())
            .build(),
    );

    let inventory = AwsDiscoveryScanner::new(client, lambda_client)
        .scan(&expected_interceptors())
        .await
        .expect("scan succeeds");

    assert!(inventory.findings.is_empty());
    assert_eq!(inventory.runtimes.len(), 1);
    assert_eq!(inventory.runtimes[0].endpoints.len(), 1);
    assert!(inventory.runtimes[0].resource_policy.present);
    assert!(inventory.runtimes[0].resource_policy.caller_restricted);
    assert_eq!(inventory.gateways.len(), 2);
    assert_eq!(inventory.gateways[0].targets.len(), 1);
    assert_eq!(inventory.gateways[0].interceptors.len(), 1);
    assert_eq!(inventory.policy_engines.len(), 1);
    assert_eq!(inventory.workload_identities.len(), 1);
    assert_eq!(
        serde_json::to_value(&inventory).expect("serialize inventory"),
        serde_json::json!({
            "runtimes": [{
                "agentRuntimeArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/example",
                "agentRuntimeId": "example",
                "agentRuntimeName": "example-runtime",
                "agentRuntimeVersion": "1",
                "status": "READY",
                "authorizerType": "CUSTOM_JWT",
                "network": {
                    "mode": "VPC",
                    "subnetIds": ["subnet-example"],
                    "securityGroupIds": ["sg-example"],
                    "requiresServiceS3Endpoint": true
                },
                "executionRoleArn": "arn:aws:iam::123456789012:role/example-runtime",
                "endpoints": [{
                    "agentRuntimeEndpointArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/example/runtime-endpoint/DEFAULT",
                    "id": "example-endpoint",
                    "name": "DEFAULT",
                    "status": "READY",
                    "liveVersion": "1",
                    "targetVersion": "1"
                }],
                "resourcePolicy": { "present": true, "callerRestricted": true },
                "governanceState": "governed",
                "governanceGaps": [],
                "workloadIdentityArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:workload-identity/runtime"
            }],
            "gateways": [{
                "gatewayArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/example",
                "gatewayId": "example",
                "name": "example-gateway",
                "status": "READY",
                "authorizerType": "CUSTOM_JWT",
                "targets": [{
                    "targetId": "example-target",
                    "name": "example-target",
                    "status": "READY",
                    "targetType": "AGENTCORE_RUNTIME",
                    "detail": {
                        "kind": "AGENTCORE_RUNTIME",
                        "runtimeArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/example"
                    }
                }],
                "interceptors": [{
                    "interceptionPoints": ["REQUEST"],
                    "lambdaArn": EXPECTED_ADMISSION_INTERCEPTOR
                }],
                "policyEngine": {
                    "arn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:policy-engine/example",
                    "mode": "ENFORCE"
                },
                "workloadIdentityArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:workload-identity/gateway"
            }, {
                "gatewayArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/tools",
                "gatewayId": "tools",
                "name": "tools-gateway",
                "status": "READY",
                "authorizerType": "CUSTOM_JWT",
                "targets": [],
                "interceptors": [{
                    "interceptionPoints": ["REQUEST"],
                    "lambdaArn": EXPECTED_TOOL_INTERCEPTOR
                }],
                "policyEngine": {
                    "arn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:policy-engine/example",
                    "mode": "ENFORCE"
                }
            }],
            "policyEngines": [{
                "policyEngineArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:policy-engine/example",
                "policyEngineId": "example",
                "name": "example-policy-engine",
                "status": "ACTIVE"
            }],
            "workloadIdentities": [{
                "workloadIdentityArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:workload-identity/example",
                "name": "example-identity"
            }],
            "findings": []
        })
    );
    http.relaxed_requests_match();
    lambda_http.relaxed_requests_match();
}

#[tokio::test]
async fn private_network_check_resolves_runtime_subnets_to_their_vpc() {
    let scanner = private_network_scanner(
        fixture("runtime.json"),
        vec![ec2_event(
            "Action=DescribeSubnets&Version=2016-11-15&SubnetId.1=subnet-example",
            r#"<DescribeSubnetsResponse xmlns="http://ec2.amazonaws.com/doc/2016-11-15/">
<requestId>request-example</requestId>
<subnetSet><item><subnetId>subnet-example</subnetId><vpcId>vpc-example</vpcId></item></subnetSet>
</DescribeSubnetsResponse>"#,
        )],
    );

    let error = scanner
        .validate_private_network()
        .await
        .expect_err("an ungoverned runtime in the governed VPC must be refused");

    assert_eq!(
        error.to_string(),
        "The governed private network is also used by ungoverned AgentCore runtimes: example-runtime."
    );
}

#[tokio::test]
async fn private_network_check_refuses_missing_runtime_network_configuration() {
    let runtime = runtime_with_network(None);

    let error = private_network_scanner(&runtime, Vec::new())
        .validate_private_network()
        .await
        .expect_err("missing runtime network evidence must be refused");

    assert_eq!(
        error.to_string(),
        "The governed private network could not be checked because AgentCore Runtime example-runtime has no readable network configuration."
    );
}

#[tokio::test]
async fn private_network_check_refuses_an_unreadable_runtime_detail() {
    let error = private_network_scanner_with_runtime_status("{}", 500, Vec::new())
        .validate_private_network()
        .await
        .expect_err("unreadable runtime detail must be refused");

    assert_eq!(
        error.to_string(),
        "The governed private network could not be checked because AgentCore Runtime example-runtime has no readable runtime detail."
    );
}

#[tokio::test]
async fn private_network_check_allows_an_explicit_public_runtime_outside_the_vpc() {
    let runtime = runtime_with_network(Some(serde_json::json!({ "networkMode": "PUBLIC" })));

    private_network_scanner(&runtime, Vec::new())
        .validate_private_network()
        .await
        .expect("an explicitly public runtime is outside the governed VPC");
}

#[tokio::test]
async fn private_network_check_refuses_an_unrecognized_runtime_network_mode() {
    let runtime = runtime_with_network(Some(serde_json::json!({ "networkMode": "FUTURE" })));

    let error = private_network_scanner(&runtime, Vec::new())
        .validate_private_network()
        .await
        .expect_err("an unrecognized runtime network mode must be refused");

    assert_eq!(
        error.to_string(),
        "The governed private network could not be checked because AgentCore Runtime example-runtime has no readable network configuration."
    );
}

#[tokio::test]
async fn private_network_check_refuses_vpc_mode_without_vpc_configuration() {
    let runtime = runtime_with_network(Some(serde_json::json!({ "networkMode": "VPC" })));

    let error = private_network_scanner(&runtime, Vec::new())
        .validate_private_network()
        .await
        .expect_err("missing VPC configuration must be refused");

    assert_eq!(
        error.to_string(),
        "The governed private network could not be checked because AgentCore Runtime example-runtime has no readable VPC configuration."
    );
}

#[tokio::test]
async fn private_network_check_refuses_vpc_mode_without_subnets() {
    let runtime = runtime_with_network(Some(serde_json::json!({
        "networkMode": "VPC",
        "networkModeConfig": {
            "securityGroups": ["sg-example"],
            "subnets": []
        }
    })));

    let error = private_network_scanner(&runtime, Vec::new())
        .validate_private_network()
        .await
        .expect_err("missing VPC subnets must be refused");

    assert_eq!(
        error.to_string(),
        "The governed private network could not be checked because AgentCore Runtime example-runtime has no readable VPC subnet configuration."
    );
}

#[tokio::test]
async fn private_network_check_refuses_an_unresolved_runtime_subnet() {
    let scanner = private_network_scanner(
        fixture("runtime.json"),
        vec![ec2_event(
            "Action=DescribeSubnets&Version=2016-11-15&SubnetId.1=subnet-example",
            r#"<DescribeSubnetsResponse xmlns="http://ec2.amazonaws.com/doc/2016-11-15/">
<requestId>request-example</requestId>
<subnetSet />
</DescribeSubnetsResponse>"#,
        )],
    );

    let error = scanner
        .validate_private_network()
        .await
        .expect_err("unresolved VPC subnets must be refused");

    assert_eq!(
        error.to_string(),
        "The governed private network could not be checked because AgentCore Runtime example-runtime has no readable VPC subnet evidence."
    );
}

#[tokio::test]
async fn private_network_check_refuses_a_subnet_read_failure() {
    let scanner = private_network_scanner(
        fixture("runtime.json"),
        vec![ec2_event_status(
            "Action=DescribeSubnets&Version=2016-11-15&SubnetId.1=subnet-example",
            "<Response><Errors><Error><Code>Unavailable</Code></Error></Errors></Response>",
            500,
        )],
    );

    let error = scanner
        .validate_private_network()
        .await
        .expect_err("a subnet read failure must be refused");

    assert_eq!(
        error.to_string(),
        "The governed private network could not be checked because AgentCore Runtime example-runtime has no readable VPC subnet evidence."
    );
}

#[tokio::test]
async fn private_network_check_refuses_partial_subnet_results() {
    let runtime = runtime_with_network(Some(serde_json::json!({
        "networkMode": "VPC",
        "networkModeConfig": {
            "securityGroups": ["sg-example"],
            "subnets": ["subnet-example", "subnet-other"]
        }
    })));
    let scanner = private_network_scanner(
        &runtime,
        vec![ec2_event(
            "Action=DescribeSubnets&Version=2016-11-15&SubnetId.1=subnet-example&SubnetId.2=subnet-other",
            r#"<DescribeSubnetsResponse xmlns="http://ec2.amazonaws.com/doc/2016-11-15/">
<requestId>request-example</requestId>
<subnetSet><item><subnetId>subnet-example</subnetId><vpcId>vpc-example</vpcId></item></subnetSet>
</DescribeSubnetsResponse>"#,
        )],
    );

    let error = scanner
        .validate_private_network()
        .await
        .expect_err("partial subnet results must be refused");

    assert_eq!(
        error.to_string(),
        "The governed private network could not be checked because AgentCore Runtime example-runtime has no readable VPC subnet evidence."
    );
}

#[tokio::test]
async fn private_network_check_refuses_a_subnet_without_a_vpc_id() {
    let scanner = private_network_scanner(
        fixture("runtime.json"),
        vec![ec2_event(
            "Action=DescribeSubnets&Version=2016-11-15&SubnetId.1=subnet-example",
            r#"<DescribeSubnetsResponse xmlns="http://ec2.amazonaws.com/doc/2016-11-15/">
<requestId>request-example</requestId>
<subnetSet><item><subnetId>subnet-example</subnetId></item></subnetSet>
</DescribeSubnetsResponse>"#,
        )],
    );

    let error = scanner
        .validate_private_network()
        .await
        .expect_err("a missing subnet VPC id must be refused");

    assert_eq!(
        error.to_string(),
        "The governed private network could not be checked because AgentCore Runtime example-runtime has no readable VPC subnet evidence."
    );
}

#[tokio::test]
async fn private_network_check_refuses_subnets_from_multiple_vpcs() {
    let runtime = runtime_with_network(Some(serde_json::json!({
        "networkMode": "VPC",
        "networkModeConfig": {
            "securityGroups": ["sg-example"],
            "subnets": ["subnet-example", "subnet-other"]
        }
    })));
    let scanner = private_network_scanner(
        &runtime,
        vec![ec2_event(
            "Action=DescribeSubnets&Version=2016-11-15&SubnetId.1=subnet-example&SubnetId.2=subnet-other",
            r#"<DescribeSubnetsResponse xmlns="http://ec2.amazonaws.com/doc/2016-11-15/">
<requestId>request-example</requestId>
<subnetSet>
  <item><subnetId>subnet-example</subnetId><vpcId>vpc-example</vpcId></item>
  <item><subnetId>subnet-other</subnetId><vpcId>vpc-other</vpcId></item>
</subnetSet>
</DescribeSubnetsResponse>"#,
        )],
    );

    let error = scanner
        .validate_private_network()
        .await
        .expect_err("subnets from multiple VPCs must be refused");

    assert_eq!(
        error.to_string(),
        "The governed private network could not be checked because AgentCore Runtime example-runtime has no readable VPC subnet evidence."
    );
}

#[test]
fn scanner_and_deployment_policy_share_the_exact_read_action_set() {
    let manifest: Vec<String> = serde_json::from_str(include_str!(
        "../../../deploy/agentcore/discovery-read-actions.json"
    ))
    .expect("discovery action manifest");

    assert_eq!(manifest, AwsDiscoveryScanner::required_iam_actions());
}

fn fixture(name: &str) -> &'static str {
    match name {
        "runtimes-1.json" => include_str!("fixtures/discovery/runtimes-1.json"),
        "runtimes-2.json" => include_str!("fixtures/discovery/runtimes-2.json"),
        "runtime.json" => include_str!("fixtures/discovery/runtime.json"),
        "endpoints-1.json" => include_str!("fixtures/discovery/endpoints-1.json"),
        "endpoints-2.json" => include_str!("fixtures/discovery/endpoints-2.json"),
        "resource-policy.json" => include_str!("fixtures/discovery/resource-policy.json"),
        "gateways-1.json" => include_str!("fixtures/discovery/gateways-1.json"),
        "gateways-2.json" => include_str!("fixtures/discovery/gateways-2.json"),
        "gateway.json" => include_str!("fixtures/discovery/gateway.json"),
        "gateway-tools.json" => include_str!("fixtures/discovery/gateway-tools.json"),
        "targets-1.json" => include_str!("fixtures/discovery/targets-1.json"),
        "targets-2.json" => include_str!("fixtures/discovery/targets-2.json"),
        "target.json" => include_str!("fixtures/discovery/target.json"),
        "targets-empty.json" => include_str!("fixtures/discovery/targets-empty.json"),
        "policy-engines-1.json" => include_str!("fixtures/discovery/policy-engines-1.json"),
        "policy-engines-2.json" => include_str!("fixtures/discovery/policy-engines-2.json"),
        "policies-1.json" => include_str!("fixtures/discovery/policies-1.json"),
        "policies-2.json" => include_str!("fixtures/discovery/policies-2.json"),
        "lambda-alias.json" => include_str!("fixtures/discovery/lambda-alias.json"),
        "lambda-admission-alias.json" => {
            include_str!("fixtures/discovery/lambda-admission-alias.json")
        }
        "lambda-configuration.json" => {
            include_str!("fixtures/discovery/lambda-configuration.json")
        }
        "lambda-admission-configuration.json" => {
            include_str!("fixtures/discovery/lambda-admission-configuration.json")
        }
        "lambda-code-signing.json" => {
            include_str!("fixtures/discovery/lambda-code-signing.json")
        }
        "workload-identities-1.json" => {
            include_str!("fixtures/discovery/workload-identities-1.json")
        }
        "workload-identities-2.json" => {
            include_str!("fixtures/discovery/workload-identities-2.json")
        }
        _ => panic!("unknown fixture"),
    }
}

fn lambda_event(method: &str, path: &str, response: &str) -> ReplayEvent {
    ReplayEvent::new(
        Request::builder()
            .method(method)
            .uri(format!("https://lambda.invalid{path}"))
            .body(SdkBody::empty())
            .expect("request"),
        Response::builder()
            .status(200)
            .header("content-type", "application/json")
            .body(SdkBody::from(response.as_bytes().to_vec()))
            .expect("response"),
    )
}

fn event(method: &str, path: &str, body: &str, response: &str) -> ReplayEvent {
    event_status(method, path, body, response, 200)
}

fn event_status(method: &str, path: &str, body: &str, response: &str, status: u16) -> ReplayEvent {
    ReplayEvent::new(
        Request::builder()
            .method(method)
            .uri(format!("https://control.invalid{path}"))
            .body(SdkBody::from(body.as_bytes().to_vec()))
            .expect("request"),
        Response::builder()
            .status(status)
            .header("content-type", "application/json")
            .body(SdkBody::from(response.as_bytes().to_vec()))
            .expect("response"),
    )
}

fn ec2_event(body: &str, response: &str) -> ReplayEvent {
    ec2_event_status(body, response, 200)
}

fn ec2_event_status(body: &str, response: &str, status: u16) -> ReplayEvent {
    ReplayEvent::new(
        Request::builder()
            .method("POST")
            .uri("https://ec2.invalid/")
            .body(SdkBody::from(body))
            .expect("request"),
        Response::builder()
            .status(status)
            .header("content-type", "text/xml")
            .body(SdkBody::from(response))
            .expect("response"),
    )
}

fn private_network_scanner(
    runtime_response: &str,
    ec2_events: Vec<ReplayEvent>,
) -> AwsDiscoveryScanner {
    private_network_scanner_with_runtime_status(runtime_response, 200, ec2_events)
}

fn private_network_scanner_with_runtime_status(
    runtime_response: &str,
    runtime_status: u16,
    ec2_events: Vec<ReplayEvent>,
) -> AwsDiscoveryScanner {
    let control_http = StaticReplayClient::new(vec![
        event("POST", "/runtimes", "", fixture("runtimes-1.json")),
        event(
            "POST",
            "/runtimes?nextToken=runtimes-2",
            "",
            fixture("runtimes-2.json"),
        ),
        event_status(
            "GET",
            "/runtimes/example?version=1",
            "",
            runtime_response,
            runtime_status,
        ),
    ]);
    let control_client = ControlClient::from_conf(
        aws_sdk_bedrockagentcorecontrol::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://control.invalid")
            .http_client(control_http)
            .build(),
    );
    let lambda_client = LambdaClient::from_conf(
        aws_sdk_lambda::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://lambda.invalid")
            .http_client(StaticReplayClient::new(Vec::new()))
            .build(),
    );
    let ec2_client = Ec2Client::from_conf(
        aws_sdk_ec2::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://ec2.invalid")
            .http_client(StaticReplayClient::new(ec2_events))
            .build(),
    );

    AwsDiscoveryScanner::new(control_client, lambda_client).with_private_network(
        PrivateNetworkBoundary::new("vpc-example", Vec::new()),
        ec2_client,
    )
}

fn runtime_with_network(network: Option<serde_json::Value>) -> String {
    let mut runtime: serde_json::Value =
        serde_json::from_str(fixture("runtime.json")).expect("runtime fixture");
    let runtime = runtime.as_object_mut().expect("runtime object");
    if let Some(network) = network {
        runtime.insert("networkConfiguration".to_owned(), network);
    } else {
        runtime.remove("networkConfiguration");
    }
    serde_json::to_string(runtime).expect("runtime JSON")
}

#[tokio::test]
async fn discovery_control_paginates_pending_requests_and_uses_wrapped_reports() {
    let pending = serde_json::json!({
        "apiVersion": "v0",
        "kind": "DiscoveryRequest",
        "metadata": {
            "id": "request-1",
            "generation": 1,
            "resourceVersion": "request-version-1"
        },
        "spec": { "backendRef": { "id": "backend-1" } },
        "status": {
            "observedGeneration": 0,
            "conditions": [],
            "phase": "pending"
        }
    });
    let responses = vec![
        response(
            200,
            &serde_json::json!({
                "apiVersion": "v0",
                "resourceVersion": "snapshot-1",
                "continue": "page-2",
                "items": [{ "apiVersion": "v0", "kind": "Backend" }]
            })
            .to_string(),
        ),
        response(
            200,
            &serde_json::json!({
                "apiVersion": "v0",
                "resourceVersion": "snapshot-1",
                "items": [pending]
            })
            .to_string(),
        ),
        response(204, ""),
        response(200, "{}"),
        response(200, "{}"),
    ];
    let (base_url, requests, server) = serve(responses);
    let control = HttpDiscoveryControl::new(base_url);
    let registration = registration();

    let pending = control
        .pending_requests(&registration)
        .await
        .expect("pending requests");
    assert_eq!(pending.len(), 1);
    control
        .report_inventory(&registration, Some("request-1"), inventory(true))
        .await
        .expect("report inventory");
    control
        .complete_request(&registration, &pending[0], "2026-11-30T12:00:00Z")
        .await
        .expect("complete request");
    control
        .fail_request(&registration, &pending[0], DiscoveryFailure::Scan)
        .await
        .expect("fail request safely");
    server.join().expect("server exits");

    let requests = requests.lock().expect("requests");
    assert!(requests[0].starts_with("GET /api/v1/governor/resources?limit=100 HTTP/1.1"));
    assert!(
        requests[1]
            .starts_with("GET /api/v1/governor/resources?limit=100&continue=page-2 HTTP/1.1")
    );
    for request in requests.iter() {
        assert!(
            request
                .to_ascii_lowercase()
                .contains("authorization: bearer credential")
        );
        assert!(
            request
                .to_ascii_lowercase()
                .contains("x-governor-session: session-1")
        );
        assert!(
            request
                .to_ascii_lowercase()
                .contains("x-governor-lease-generation: 1")
        );
    }
    let report_body = request_body(&requests[2]);
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(report_body).expect("report body"),
        serde_json::json!({
            "requestId": "request-1",
            "inventory": serde_json::to_value(inventory(true)).expect("inventory")
        })
    );
    assert!(requests[2].starts_with("PUT /api/v1/governor/inventory HTTP/1.1"));
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(request_body(&requests[3])).expect("done status"),
        serde_json::json!({
            "updateId": "request-1-done",
            "resourceVersion": "request-version-1",
            "status": {
                "observedGeneration": 1,
                "phase": "done",
                "inventoryReportedAt": "2026-11-30T12:00:00Z"
            }
        })
    );
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(request_body(&requests[4]))
            .expect("failed status"),
        serde_json::json!({
            "updateId": "request-1-failed",
            "resourceVersion": "request-version-1",
            "status": {
                "observedGeneration": 1,
                "phase": "failed",
                "failureReason": "The inventory scan could not be completed."
            }
        })
    );
    assert!(
        requests[3].starts_with(
            "PUT /api/v1/governor/resources/DiscoveryRequest/request-1/status HTTP/1.1"
        )
    );
}

fn registration() -> RegistrationSecret {
    RegistrationSecret {
        backend_credential: "credential".to_owned(),
        session_id: "session-1".to_owned(),
        lease_generation: "1".to_owned(),
        backend_id: "backend-1".to_owned(),
    }
}

fn serve(responses: Vec<String>) -> (String, Arc<Mutex<Vec<String>>>, thread::JoinHandle<()>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("listener");
    let address = listener.local_addr().expect("address");
    let requests = Arc::new(Mutex::new(Vec::new()));
    let captured = requests.clone();
    let server = thread::spawn(move || {
        for response in responses {
            let (mut stream, _) = listener.accept().expect("request");
            let request = read_request(&mut stream);
            captured.lock().expect("requests").push(request);
            stream.write_all(response.as_bytes()).expect("response");
        }
    });
    (format!("http://{address}"), requests, server)
}

fn read_request(stream: &mut impl Read) -> String {
    let mut bytes = Vec::new();
    let mut buffer = [0_u8; 4096];
    loop {
        let count = stream.read(&mut buffer).expect("read request");
        bytes.extend_from_slice(&buffer[..count]);
        let Some(headers_end) = bytes.windows(4).position(|part| part == b"\r\n\r\n") else {
            continue;
        };
        let headers = String::from_utf8_lossy(&bytes[..headers_end]);
        let content_length = headers
            .lines()
            .find_map(|line| {
                line.to_ascii_lowercase()
                    .strip_prefix("content-length: ")
                    .and_then(|value| value.parse::<usize>().ok())
            })
            .unwrap_or(0);
        if bytes.len() >= headers_end + 4 + content_length {
            return String::from_utf8(bytes).expect("utf-8 request");
        }
    }
}

fn response(status: u16, body: &str) -> String {
    format!(
        "HTTP/1.1 {status} Test\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    )
}

fn request_body(request: &str) -> &str {
    request.split_once("\r\n\r\n").expect("request body").1
}

#[derive(Clone)]
struct FakeScanner {
    calls: Arc<Mutex<usize>>,
    fails: bool,
}

impl DiscoveryScanner for FakeScanner {
    type Error = std::io::Error;

    async fn scan(&self, _: &ExpectedInterceptors) -> Result<AgentInventory, Self::Error> {
        *self.calls.lock().expect("scan calls") += 1;
        if self.fails {
            Err(std::io::Error::other("provider detail"))
        } else {
            Ok(inventory(true))
        }
    }
}

#[derive(Clone)]
struct FakeControl {
    pending: Vec<hypershell_governor_core::generated::DiscoveryRequest>,
    reports: Arc<Mutex<Vec<Option<String>>>>,
    report_fails: bool,
    completed: Arc<Mutex<usize>>,
    failed: Arc<Mutex<Vec<DiscoveryFailure>>>,
}

impl DiscoveryControl for FakeControl {
    type Error = std::io::Error;

    async fn pending_requests(
        &self,
        _: &RegistrationSecret,
    ) -> Result<Vec<hypershell_governor_core::generated::DiscoveryRequest>, Self::Error> {
        Ok(self.pending.clone())
    }

    async fn report_inventory(
        &self,
        _: &RegistrationSecret,
        request_id: Option<&str>,
        _: AgentInventory,
    ) -> Result<(), Self::Error> {
        self.reports
            .lock()
            .expect("reports")
            .push(request_id.map(str::to_owned));
        if self.report_fails {
            Err(std::io::Error::other("control detail"))
        } else {
            Ok(())
        }
    }

    async fn complete_request(
        &self,
        _: &RegistrationSecret,
        _: &hypershell_governor_core::generated::DiscoveryRequest,
        _: &str,
    ) -> Result<(), Self::Error> {
        *self.completed.lock().expect("completed") += 1;
        Ok(())
    }

    async fn fail_request(
        &self,
        _: &RegistrationSecret,
        _: &hypershell_governor_core::generated::DiscoveryRequest,
        failure: DiscoveryFailure,
    ) -> Result<(), Self::Error> {
        self.failed.lock().expect("failed").push(failure);
        Ok(())
    }
}

#[tokio::test]
async fn pending_request_runs_when_not_due_and_resets_the_interval() {
    let request = serde_json::from_value(serde_json::json!({
        "apiVersion": "v0",
        "kind": "DiscoveryRequest",
        "metadata": {
            "id": "request-1",
            "generation": 1,
            "resourceVersion": "request-version-1"
        },
        "spec": { "backendRef": { "id": "backend-1" } },
        "status": { "observedGeneration": 0, "conditions": [], "phase": "pending" }
    }))
    .expect("request");
    let scanner = FakeScanner {
        calls: Arc::new(Mutex::new(0)),
        fails: false,
    };
    let control = FakeControl {
        pending: vec![request],
        reports: Arc::new(Mutex::new(Vec::new())),
        report_fails: false,
        completed: Arc::new(Mutex::new(0)),
        failed: Arc::new(Mutex::new(Vec::new())),
    };
    let mut schedule = DiscoverySchedule::new(60);
    schedule.record_success(Duration::from_secs(100));

    run_discovery(
        &mut schedule,
        Duration::from_secs(101),
        "2026-11-30T12:00:00Z",
        &registration(),
        &expected_interceptors(),
        &scanner,
        &control,
    )
    .await
    .expect("on-demand scan");

    assert_eq!(*scanner.calls.lock().expect("scan calls"), 1);
    assert_eq!(
        *control.reports.lock().expect("reports"),
        [Some("request-1".to_owned())]
    );
    assert_eq!(*control.completed.lock().expect("completed"), 1);
    assert!(!schedule.should_scan(Duration::from_secs(102), false));
}

#[tokio::test]
async fn failed_scan_does_not_advance_the_interval_clock() {
    let scanner = FakeScanner {
        calls: Arc::new(Mutex::new(0)),
        fails: true,
    };
    let control = FakeControl {
        pending: Vec::new(),
        reports: Arc::new(Mutex::new(Vec::new())),
        report_fails: false,
        completed: Arc::new(Mutex::new(0)),
        failed: Arc::new(Mutex::new(Vec::new())),
    };
    let mut schedule = DiscoverySchedule::new(60);

    assert!(
        run_discovery(
            &mut schedule,
            Duration::from_secs(10),
            "2026-11-30T12:00:00Z",
            &registration(),
            &expected_interceptors(),
            &scanner,
            &control,
        )
        .await
        .is_err()
    );
    assert!(schedule.should_scan(Duration::from_secs(11), false));
}

#[tokio::test]
async fn failed_report_marks_the_request_failed_without_advancing_the_interval_clock() {
    let request = serde_json::from_value(serde_json::json!({
        "apiVersion": "v0",
        "kind": "DiscoveryRequest",
        "metadata": {
            "id": "request-1",
            "generation": 1,
            "resourceVersion": "request-version-1"
        },
        "spec": { "backendRef": { "id": "backend-1" } },
        "status": { "observedGeneration": 0, "conditions": [], "phase": "pending" }
    }))
    .expect("request");
    let scanner = FakeScanner {
        calls: Arc::new(Mutex::new(0)),
        fails: false,
    };
    let control = FakeControl {
        pending: vec![request],
        reports: Arc::new(Mutex::new(Vec::new())),
        report_fails: true,
        completed: Arc::new(Mutex::new(0)),
        failed: Arc::new(Mutex::new(Vec::new())),
    };
    let mut schedule = DiscoverySchedule::new(60);

    assert!(
        run_discovery(
            &mut schedule,
            Duration::from_secs(10),
            "2026-11-30T12:00:00Z",
            &registration(),
            &expected_interceptors(),
            &scanner,
            &control,
        )
        .await
        .is_err()
    );

    assert_eq!(
        *control.failed.lock().expect("failed"),
        [DiscoveryFailure::Report]
    );
    assert_eq!(*control.completed.lock().expect("completed"), 0);
    assert!(schedule.should_scan(Duration::from_secs(11), false));
}
