use aws_sdk_bedrock::Client as BedrockClient;
use aws_sdk_bedrockagentcorecontrol::{
    Client as ControlClient,
    config::{Credentials, Region},
};
use aws_sdk_ec2::Client as Ec2Client;
use aws_sdk_iam::Client as IamClient;
use aws_sdk_lambda::Client as LambdaClient;
use aws_smithy_http_client::test_util::{ReplayEvent, StaticReplayClient};
use aws_smithy_types::body::SdkBody;
use http::{Request, Response};
use hypershell_agentcore::discovery::{
    AwsDiscoveryScanner, DiscoveryScanError, DiscoverySchedule, ExpectedInterceptors,
    PrivateNetworkBoundary, evaluate_findings,
};
use hypershell_agentcore::{
    discovery::{
        DiscoveryControl, DiscoveryFailure, DiscoveryScanner, HttpDiscoveryControl, run_discovery,
    },
    governance_graph::{attach_governance_graph, attach_governance_graph_with_release},
    startup::RegistrationSecret,
};
use hypershell_governor_core::generated::{
    AgentInventory, AgentInventoryGateway, AgentInventoryGatewayInterceptor,
    AgentInventoryGatewayInterceptorSlot, AgentInventoryGatewayInterceptorSlots,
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
    let runtime_arn = inventory.runtimes[0].agent_runtime_arn.clone();
    let mut entry = inventory.gateways[0].clone();
    entry.gateway_arn = "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/entry".to_owned();
    entry.gateway_id = "entry".to_owned();
    entry.name = "entry-gateway".to_owned();
    link_entry_target(&mut entry.targets[0], &runtime_arn);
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
fn unapproved_interceptor_finding_includes_the_reported_slot_projection() {
    let mut inventory = inventory(true);
    let lambda_arn = "arn:aws:lambda:us-west-2:123456789012:function:customer-check:live";
    inventory.gateways[0].interceptors[0].lambda_arn = lambda_arn.to_owned();
    inventory.gateways[0].interceptor_slots = Some(AgentInventoryGatewayInterceptorSlots {
        request: AgentInventoryGatewayInterceptorSlot {
            classification: "customer".to_owned(),
            function_name: Some("customer-check".to_owned()),
            lambda_arn: Some(lambda_arn.to_owned()),
            reason: None,
        },
        response: AgentInventoryGatewayInterceptorSlot {
            classification: "empty".to_owned(),
            function_name: None,
            lambda_arn: None,
            reason: None,
        },
    });

    evaluate_findings(&mut inventory, &expected_interceptors());

    assert_eq!(
        inventory.findings[0].evidence.get("interceptorSlots"),
        Some(&serde_json::json!({
            "request": {
                "classification": "customer",
                "functionName": "customer-check",
                "lambdaArn": lambda_arn,
            },
            "response": { "classification": "empty" },
        }))
    );
}

#[test]
fn healthy_tool_and_entry_gateways_do_not_produce_interceptor_findings() {
    let mut inventory = inventory(true);
    let runtime_arn = inventory.runtimes[0].agent_runtime_arn.clone();
    let mut entry = inventory.gateways[0].clone();
    entry.gateway_arn = "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/entry".to_owned();
    entry.gateway_id = "entry".to_owned();
    entry.name = "entry-gateway".to_owned();
    link_entry_target(&mut entry.targets[0], &runtime_arn);
    entry.interceptors[0].lambda_arn = EXPECTED_ADMISSION_INTERCEPTOR.to_owned();
    inventory.gateways.push(entry);

    evaluate_findings(&mut inventory, &expected_interceptors());

    assert!(inventory.findings.is_empty());
}

#[test]
fn approved_admission_interceptor_handles_an_entry_gateway_without_an_authorizer() {
    let mut inventory = inventory(true);
    let runtime_arn = inventory.runtimes[0].agent_runtime_arn.clone();
    let mut entry = inventory.gateways[0].clone();
    entry.gateway_arn = "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/entry".to_owned();
    entry.gateway_id = "entry".to_owned();
    entry.name = "entry-gateway".to_owned();
    entry.authorizer_type = "NONE".to_owned();
    link_entry_target(&mut entry.targets[0], &runtime_arn);
    entry.interceptors[0].lambda_arn = EXPECTED_ADMISSION_INTERCEPTOR.to_owned();
    inventory.gateways.push(entry);

    evaluate_findings(&mut inventory, &expected_interceptors());

    assert!(inventory.findings.is_empty());
}

#[test]
fn entry_gateway_with_a_foreign_interceptor_and_no_authorizer_still_produces_both_findings() {
    let mut inventory = inventory(true);
    let runtime_arn = inventory.runtimes[0].agent_runtime_arn.clone();
    link_entry_target(&mut inventory.gateways[0].targets[0], &runtime_arn);
    inventory.gateways[0].authorizer_type = "NONE".to_owned();
    inventory.gateways[0].interceptors[0].lambda_arn =
        "arn:aws:lambda:us-west-2:123456789012:function:foreign:live".to_owned();

    evaluate_findings(&mut inventory, &expected_interceptors());

    assert_eq!(
        inventory
            .findings
            .iter()
            .map(|finding| finding.code.as_str())
            .collect::<std::collections::HashSet<_>>(),
        std::collections::HashSet::from([
            "gateway.authorizer.none",
            "gateway.interceptor.unapproved",
        ])
    );
}

fn link_entry_target(target: &mut AgentInventoryGatewayTarget, runtime_arn: &str) {
    target.target_type = "AGENTCORE_RUNTIME".to_owned();
    target.detail = Some(
        serde_json::from_value(serde_json::json!({
            "kind": "AGENTCORE_RUNTIME",
            "runtimeArn": runtime_arn,
        }))
        .expect("entry target detail"),
    );
}

#[test]
fn governance_graph_deduplicates_a_gateway_starting_one_runtime_through_two_targets() {
    let mut report = inventory(true);
    let runtime_arn = report.runtimes[0].agent_runtime_arn.clone();
    link_entry_target(&mut report.gateways[0].targets[0], &runtime_arn);
    let mut second_target = report.gateways[0].targets[0].clone();
    second_target.target_id = "second-target".to_owned();
    second_target.name = "second-target".to_owned();
    report.gateways[0].targets.push(second_target);

    attach_governance_graph(&mut report);

    assert_eq!(
        serde_json::to_value(&report.graph_status).expect("serialize graph status"),
        serde_json::json!({ "status": "reported" })
    );
    let graph = report.graph.expect("valid neutral governance graph");
    assert_eq!(
        graph
            .edges
            .iter()
            .filter(|edge| {
                edge.relation == "starts"
                    && edge.source_node_id == "gateway:example"
                    && edge.target_node_id == "agent:runtime:example"
            })
            .count(),
        1
    );
}

#[test]
fn governance_graph_projects_both_gateway_slots_as_neutral_controls() {
    let mut report = inventory(true);
    let function_arn =
        "arn:aws:lambda:us-west-2:123456789012:function:customer-response-check:live";
    report.gateways[0].interceptor_slots = Some(AgentInventoryGatewayInterceptorSlots {
        request: AgentInventoryGatewayInterceptorSlot {
            classification: "empty".to_owned(),
            function_name: None,
            lambda_arn: None,
            reason: None,
        },
        response: AgentInventoryGatewayInterceptorSlot {
            classification: "customer".to_owned(),
            function_name: Some("customer-response-check".to_owned()),
            lambda_arn: Some(function_arn.to_owned()),
            reason: None,
        },
    });

    attach_governance_graph(&mut report);

    let graph = report.graph.expect("valid neutral governance graph");
    let request = graph
        .nodes
        .iter()
        .find(|node| node.id == "control:gateway:example:request")
        .expect("request slot control");
    assert_eq!(request.display_name, "Request check");
    assert_eq!(
        request.control.as_ref().expect("request state").state.0,
        "notApplicable"
    );
    let response = graph
        .nodes
        .iter()
        .find(|node| node.id == "control:gateway:example:response")
        .expect("response slot control");
    assert_eq!(response.display_name, "Response check");
    assert_eq!(
        response.control.as_ref().expect("response state").state.0,
        "bypass"
    );
    assert_eq!(response.native_ref.as_deref(), Some(function_arn));
    assert_eq!(
        response.native_detail["functionName"],
        "customer-response-check"
    );

    let slots = graph
        .edges
        .iter()
        .filter(|edge| edge.target_node_id == "gateway:example" && edge.relation == "controls")
        .filter_map(|edge| edge.detail.get("slot"))
        .collect::<std::collections::HashSet<_>>();
    assert_eq!(
        slots,
        std::collections::HashSet::from([
            &serde_json::Value::String("request".to_owned()),
            &serde_json::Value::String("response".to_owned()),
        ])
    );
}

#[test]
fn governance_graph_shows_gateway_rules_rate_limits_and_policies_as_facts() {
    let mut report = inventory(true);
    let gateway_arn = report.gateways[0].gateway_arn.clone();
    let policy_engine_arn = report.gateways[0]
        .policy_engine
        .as_ref()
        .expect("policy engine")
        .arn
        .clone();
    report.gateways[0].routing_rules = serde_json::from_value(serde_json::json!([
        {
            "priority": 10,
            "status": "ACTIVE",
            "system": false,
            "principals": [{ "pattern": "arn:aws:iam::123456789012:role/support-*", "operator": "StringLike" }],
            "paths": [],
            "actions": [{ "kind": "routeToTarget", "targets": ["example-target", "example-target-next"] }]
        },
        {
            "priority": 20,
            "status": "CREATING",
            "system": true,
            "principals": [],
            "paths": ["/tickets/*"],
            "models": ["example-model"],
            "actions": [{ "kind": "configurationOverride" }]
        },
        {
            "priority": 30,
            "principals": [],
            "paths": [],
            "actions": [{ "kind": "routeToTarget", "targets": ["example-target"] }]
        }
    ]))
    .expect("routing rules");
    report.gateways[0].rate_limits = serde_json::from_value(serde_json::json!([{
        "status": "ACTIVE",
        "dimensionKeys": ["toolName"],
        "limits": [
            { "metric": "requests", "rate": 100.0, "period": "minute" },
            { "metric": "tokens", "rate": 0.5, "period": "second" }
        ]
    }]))
    .expect("rate limits");
    report.policy_engines = serde_json::from_value(serde_json::json!([{
        "policyEngineArn": policy_engine_arn,
        "policyEngineId": "example",
        "name": "example-engine",
        "status": "ACTIVE",
        "policies": [
            { "name": "example-policy", "status": "ACTIVE", "enforcementMode": "ACTIVE" },
            { "name": "draft-policy", "enforcementMode": "LOG_ONLY" }
        ]
    }]))
    .expect("policy engines");
    report.findings = serde_json::from_value(serde_json::json!([{
        "topic": "tools",
        "code": "gateway.rate-limits.none",
        "resourceRef": gateway_arn,
        "evidence": { "rateLimits": 0 }
    }]))
    .expect("findings");

    attach_governance_graph(&mut report);

    let graph = report.graph.expect("valid neutral governance graph");
    let gateway = graph
        .nodes
        .iter()
        .find(|node| node.native_ref.as_deref() == Some(gateway_arn.as_str()))
        .expect("gateway node");
    assert_eq!(
        gateway.native_detail["routingRules"],
        serde_json::json!([
            "Priority 10: callers arn:aws:iam::123456789012:role/support-* (StringLike) go to example-target or example-target-next",
            "Priority 20 (CREATING, built in): paths /tickets/* and models example-model get a configuration override",
            "Priority 30: all requests go to example-target"
        ])
    );
    assert_eq!(
        gateway.native_detail["rateLimits"],
        serde_json::json!(["100 requests per minute and 0.5 tokens per second for each toolName"])
    );
    let policy = graph
        .nodes
        .iter()
        .find(|node| node.id == "control:gateway:example:policy")
        .expect("policy control");
    assert_eq!(
        policy.native_detail["policies"],
        serde_json::json!(["example-policy (ACTIVE)", "draft-policy (LOG_ONLY)"])
    );
    let finding = graph
        .findings
        .iter()
        .find(|finding| finding.code == "rate_limit_missing")
        .expect("rate limit gap");
    assert_eq!(finding.severity, "info");
    assert_eq!(finding.capability, "toolRequests");
    assert_eq!(finding.node_ids, ["gateway:example"]);
}

#[test]
fn governance_graph_omits_gateway_rule_and_rate_limit_facts_when_none_are_reported() {
    let mut report = inventory(true);
    attach_governance_graph(&mut report);

    let graph = report.graph.expect("valid neutral governance graph");
    let gateway = graph
        .nodes
        .iter()
        .find(|node| node.id == "gateway:example")
        .expect("gateway node");
    assert!(!gateway.native_detail.contains_key("routingRules"));
    assert!(!gateway.native_detail.contains_key("rateLimits"));
    assert!(
        graph
            .findings
            .iter()
            .all(|finding| finding.code != "rate_limit_missing")
    );
}

#[test]
fn governance_graph_projects_a_managed_harness_runtime_as_its_environment() {
    let mut report = inventory(true);
    let runtime_arn = report.runtimes[0].agent_runtime_arn.clone();
    report.harnesses = Some(vec![
        serde_json::from_value(serde_json::json!({
            "harnessArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:harness/example",
            "harnessId": "example",
            "harnessName": "Example harness",
            "harnessVersion": "1",
            "status": "READY",
            "executionRoleArn": "arn:aws:iam::123456789012:role/example-harness",
            "environment": {
                "type": "AGENTCORE_RUNTIME",
                "runtimeArn": runtime_arn,
                "runtimeId": "example",
                "runtimeName": "example-runtime"
            },
            "endpoints": [],
            "hooks": [],
            "tools": [],
            "versions": []
        }))
        .expect("managed harness"),
    ]);

    attach_governance_graph(&mut report);

    let graph = report.graph.expect("valid neutral governance graph");
    assert!(
        graph
            .nodes
            .iter()
            .all(|node| node.id != "agent:runtime:example")
    );
    assert!(
        graph
            .nodes
            .iter()
            .all(|node| node.id != "caller:runtime:example")
    );
    let environment = graph
        .nodes
        .iter()
        .find(|node| node.id == "dependency:harness:example:environment")
        .expect("harness environment dependency");
    assert_eq!(environment.role, "dependency");
    assert_eq!(environment.display_name, "example-runtime");
    assert_eq!(environment.native_kind, "Managed runtime environment");
    assert!(graph.edges.iter().any(|edge| {
        edge.source_node_id == "agent:harness:example"
            && edge.target_node_id == environment.id
            && edge.relation == "dependsOn"
    }));
}

#[test]
fn governance_graph_findings_carry_a_fix_playbook_with_the_resources_real_ids() {
    let mut report = inventory(false);
    evaluate_findings(&mut report, &expected_interceptors());

    attach_governance_graph_with_release(&mut report, Some("v9.8.7"));

    let graph = report.graph.expect("valid neutral governance graph");
    let runtime_arn = "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/example";
    let start = graph
        .findings
        .iter()
        .find(|finding| finding.code == "start_not_governed")
        .expect("runtime start finding");
    assert_eq!(
        start.fix, "Restrict direct runtime starts to the governed entry identity.",
        "the one-line fix stays for older readers"
    );
    let detail = start.fix_detail.as_ref().expect("runtime start playbook");
    assert_eq!(detail.actor.kind, "customer");
    assert!(detail.actor.text.contains("AWS account 123456789012"));
    let texts = detail
        .playbook
        .iter()
        .map(|step| step.text.as_str())
        .collect::<Vec<_>>();
    assert!(texts.iter().any(|text| text.contains(runtime_arn)));
    assert!(texts.iter().any(|text| text.contains("?ref=v9.8.7")));
    assert!(
        detail
            .verify
            .as_ref()
            .expect("check")
            .text
            .contains(runtime_arn)
    );

    let entry = graph
        .findings
        .iter()
        .find(|finding| finding.code == "entry_unauthenticated")
        .and_then(|finding| finding.fix_detail.as_ref())
        .expect("gateway sign-in playbook");
    assert!(
        entry
            .verify
            .as_ref()
            .expect("check")
            .text
            .contains("--gateway-identifier example")
    );
    let check = graph
        .findings
        .iter()
        .find(|finding| finding.code == "admission_not_verified")
        .and_then(|finding| finding.fix_detail.as_ref())
        .expect("request check playbook");
    assert!(
        check
            .playbook
            .iter()
            .any(|step| step.text.contains(EXPECTED_TOOL_INTERCEPTOR))
    );
}

#[test]
fn governance_graph_gives_a_managed_harness_its_start_playbook() {
    let mut report = inventory(true);
    report.harnesses = Some(vec![
        serde_json::from_value(serde_json::json!({
            "harnessArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:harness/example",
            "harnessId": "example",
            "harnessName": "Example harness",
            "status": "READY",
            "executionRoleArn": "arn:aws:iam::123456789012:role/example-harness",
            "endpoints": [],
            "hooks": [],
            "tools": [],
            "versions": []
        }))
        .expect("managed harness"),
    ]);

    attach_governance_graph(&mut report);

    let graph = report.graph.expect("valid neutral governance graph");
    let detail = graph
        .findings
        .iter()
        .find(|finding| finding.node_ids == ["agent:harness:example"])
        .and_then(|finding| finding.fix_detail.as_ref())
        .expect("harness start playbook");
    assert!(detail.actor.text.contains("AWS account 123456789012"));
    assert!(detail.playbook.iter().any(|step| {
        step.kind.0 == "policy"
            && step
                .text
                .contains("arn:aws:bedrock-agentcore:us-west-2:123456789012:harness/example")
    }));
    assert!(
        detail
            .playbook
            .iter()
            .any(|step| step.text.contains("?ref=<HyperShell release tag>")),
        "without a known release the module reference is a marked fill-in"
    );
}

#[test]
fn evidence_gaps_keep_only_the_one_line_fix() {
    let mut report = inventory(true);
    report.findings.push(
        serde_json::from_value(serde_json::json!({
            "topic": "inventory",
            "code": "inventory.evidence-missing",
            "resourceRef": "inventory",
            "evidence": {}
        }))
        .expect("finding"),
    );

    attach_governance_graph(&mut report);

    let graph = report.graph.expect("valid neutral governance graph");
    let finding = graph
        .findings
        .iter()
        .find(|finding| finding.code == "evidence_loss_risk")
        .expect("evidence finding");
    assert!(finding.fix_detail.is_none());
    assert!(!finding.fix.is_empty());
}

#[test]
fn governance_graph_shows_referenced_memory_built_in_tools_and_credential_providers_only() {
    let mut report = inventory(true);
    let resource = |kind: &str, id: &str, name: &str| -> serde_json::Value {
        serde_json::json!({
            "resourceArn": format!("arn:aws:bedrock-agentcore:us-west-2:123456789012:{kind}/{id}"),
            "resourceId": id,
            "name": name,
            "status": "READY"
        })
    };
    report.memories = Some(
        serde_json::from_value(serde_json::json!([
            resource("memory", "notes-m1", "Triage notes"),
            resource("memory", "unused-m2", "Unused memory"),
        ]))
        .expect("memories"),
    );
    report.browsers = Some(
        serde_json::from_value(serde_json::json!([resource(
            "browser",
            "web-b1",
            "Research browser"
        ),]))
        .expect("browsers"),
    );
    report.code_interpreters = Some(
        serde_json::from_value(serde_json::json!([resource(
            "code-interpreter",
            "unused-c1",
            "Unused interpreter"
        ),]))
        .expect("code interpreters"),
    );
    let target_ref = format!("{}/target/example-target", report.gateways[0].gateway_arn);
    report.credential_providers = Some(serde_json::from_value(serde_json::json!([
        {
            "credentialProviderArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:token-vault/default/oauth2credentialprovider/tickets",
            "name": "tickets-oauth",
            "type": "OAUTH2",
            "vendor": "CustomOauth2",
            "targetRefs": [target_ref]
        },
        {
            "credentialProviderArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:token-vault/default/apikeycredentialprovider/unused",
            "name": "unused-key",
            "type": "API_KEY",
            "targetRefs": []
        }
    ])).expect("credential providers"));
    report.runtimes[0].endpoints = serde_json::from_value(serde_json::json!([
        {
            "agentRuntimeEndpointArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/example/runtime-endpoint/DEFAULT",
            "id": "DEFAULT", "name": "DEFAULT", "status": "READY", "liveVersion": "3"
        }
    ])).expect("endpoints");
    report.harnesses = Some(vec![
        serde_json::from_value(serde_json::json!({
            "harnessArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:harness/example",
            "harnessId": "example",
            "harnessName": "Example harness",
            "status": "READY",
            "executionRoleArn": "arn:aws:iam::123456789012:role/example-harness",
            "memory": {
                "type": "AGENTCORE_MEMORY",
                "memoryArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:memory/notes-m1"
            },
            "endpoints": [],
            "hooks": [],
            "tools": [{
                "type": "AGENTCORE_BROWSER",
                "resourceArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:browser/web-b1"
            }],
            "versions": []
        }))
        .expect("managed harness"),
    ]);

    attach_governance_graph(&mut report);

    let graph = report.graph.expect("valid neutral governance graph");
    let named = |name: &str| graph.nodes.iter().find(|node| node.display_name == name);
    let memory = named("Triage notes").expect("referenced memory node");
    assert_eq!(
        (memory.role.as_str(), memory.native_kind.as_str()),
        ("dependency", "Memory")
    );
    assert_eq!(memory.status.as_deref(), Some("READY"));
    let browser = named("Research browser").expect("referenced browser node");
    assert_eq!(browser.native_kind, "Browser");
    let provider = named("tickets-oauth").expect("referenced credential provider node");
    assert_eq!(provider.native_kind, "OAuth credential provider");
    for (source, target) in [
        ("agent:harness:example", memory.id.as_str()),
        ("agent:harness:example", browser.id.as_str()),
    ] {
        assert!(
            graph.edges.iter().any(|edge| edge.source_node_id == source
                && edge.target_node_id == target
                && edge.relation == "dependsOn"),
            "{source} -> {target}"
        );
    }
    let target_node = graph
        .nodes
        .iter()
        .find(|node| node.role == "toolTarget")
        .expect("tool target");
    assert!(
        graph
            .edges
            .iter()
            .any(|edge| edge.source_node_id == target_node.id
                && edge.target_node_id == provider.id
                && edge.relation == "dependsOn")
    );
    // Nothing references these, so they stay off the map.
    for unused in ["Unused memory", "Unused interpreter", "unused-key"] {
        assert!(named(unused).is_none(), "{unused} is not drawn");
    }
    // No credential or content values: a provider node carries only its type and vendor.
    assert_eq!(
        serde_json::to_value(&provider.native_detail).expect("detail"),
        serde_json::json!({ "vendor": "CustomOauth2" })
    );
    let runtime = graph
        .nodes
        .iter()
        .find(|node| node.id == "agent:runtime:example")
        .expect("runtime node");
    assert_eq!(
        runtime.native_detail["endpoints"],
        serde_json::json!(["DEFAULT (version 3)"])
    );
}

// The map shows a dependency that belongs to one node as a row on that node, and places each by what it is for, so
// the graph links each workload identity to its owner by exact ARN and marks every dependsOn edge with its use. Both
// are data: every such edge stays notApplicable, so paths and findings don't change.
#[test]
fn governance_graph_links_identities_to_their_owner_and_marks_each_dependency_by_use() {
    let mut report = inventory(true);
    let identity_arn = |name: &str| {
        format!("arn:aws:bedrock-agentcore:us-west-2:123456789012:workload-identity/{name}")
    };
    report.workload_identities = serde_json::from_value(serde_json::json!([
        { "name": "example-runtime-identity", "workloadIdentityArn": identity_arn("runtime") },
        { "name": "example-gateway-identity", "workloadIdentityArn": identity_arn("gateway") },
        // Named like the gateway but not its ARN: never matched by name.
        { "name": "example", "workloadIdentityArn": identity_arn("orphan") },
    ]))
    .expect("workload identities");
    report.runtimes[0].workload_identity_arn = Some(identity_arn("runtime"));
    report.gateways[0].workload_identity_arn = Some(identity_arn("gateway"));
    let runtime_arn = report.runtimes[0].agent_runtime_arn.clone();
    report.memories = Some(
        serde_json::from_value(serde_json::json!([{
            "resourceArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:memory/notes-m1",
            "resourceId": "notes-m1", "name": "Triage notes", "status": "READY"
        }]))
        .expect("memories"),
    );
    report.browsers = Some(
        serde_json::from_value(serde_json::json!([{
            "resourceArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:browser/web-b1",
            "resourceId": "web-b1", "name": "Research browser", "status": "READY"
        }]))
        .expect("browsers"),
    );
    let target_ref = format!("{}/target/example-target", report.gateways[0].gateway_arn);
    report.credential_providers = Some(
        serde_json::from_value(serde_json::json!([{
            "credentialProviderArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:token-vault/default/apikeycredentialprovider/tickets",
            "name": "tickets-key", "type": "API_KEY", "targetRefs": [target_ref]
        }]))
        .expect("credential providers"),
    );
    report.harnesses = Some(vec![
        serde_json::from_value(serde_json::json!({
            "harnessArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:harness/example",
            "harnessId": "example",
            "harnessName": "Example harness",
            "status": "READY",
            "executionRoleArn": "arn:aws:iam::123456789012:role/example-harness",
            "environment": {
                "type": "AGENTCORE_RUNTIME", "runtimeArn": runtime_arn, "runtimeId": "example",
                "runtimeName": "example-runtime"
            },
            "model": { "provider": "Bedrock", "modelId": "example-model" },
            "memory": {
                "type": "AGENTCORE_MEMORY",
                "memoryArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:memory/notes-m1"
            },
            "endpoints": [],
            "hooks": [],
            "tools": [
                { "type": "AGENTCORE_BROWSER", "resourceArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:browser/web-b1" },
                { "type": "REMOTE_MCP", "name": "ticket-search", "endpointHost": "tickets.example.test" }
            ],
            "versions": []
        }))
        .expect("managed harness"),
    ]);

    attach_governance_graph(&mut report);

    let graph = report.graph.expect("valid neutral governance graph");
    let node_id = |name: &str| {
        graph
            .nodes
            .iter()
            .find(|node| node.display_name == name)
            .unwrap_or_else(|| panic!("{name} node"))
            .id
            .clone()
    };
    let owners = |target: &str| {
        let mut sources = graph
            .edges
            .iter()
            .filter(|edge| edge.target_node_id == target && edge.relation == "runsAsIdentity")
            .map(|edge| edge.source_node_id.clone())
            .collect::<Vec<_>>();
        sources.sort();
        sources
    };
    // The harness runs in the hidden runtime, so it owns that runtime's workload identity; the gateway owns its own.
    assert_eq!(
        owners(&node_id("example-runtime-identity")),
        vec!["agent:harness:example"]
    );
    assert_eq!(
        owners(&node_id("example-gateway-identity")),
        vec!["gateway:example"]
    );
    assert!(
        graph
            .edges
            .iter()
            .all(|edge| edge.target_node_id != node_id("example")
                && edge.source_node_id != node_id("example")),
        "an identity is matched only by its ARN"
    );

    let used_as = |target: &str| {
        graph
            .edges
            .iter()
            .filter(|edge| edge.target_node_id == target && edge.relation == "dependsOn")
            .map(|edge| {
                edge.detail
                    .get("dependency")
                    .and_then(|value| value.as_str())
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(
        used_as("dependency:harness:example:environment"),
        vec![Some("environment")]
    );
    assert_eq!(
        used_as("dependency:harness:example:model"),
        vec![Some("model")]
    );
    assert_eq!(used_as(&node_id("Triage notes")), vec![Some("memory")]);
    assert_eq!(used_as(&node_id("Research browser")), vec![Some("tool")]);
    assert_eq!(used_as(&node_id("ticket-search")), vec![Some("tool")]);
    assert_eq!(used_as(&node_id("tickets-key")), vec![Some("credential")]);
    // Every dependency is marked, and none of these links is a governance boundary.
    for edge in &graph.edges {
        if edge.relation == "dependsOn" {
            assert!(
                edge.detail.contains_key("dependency"),
                "{} is marked",
                edge.id
            );
        }
        if edge.relation == "dependsOn" || edge.relation == "runsAsIdentity" {
            assert_eq!(
                edge.governance.state.to_string(),
                "notApplicable",
                "{}",
                edge.id
            );
        }
    }
}

#[test]
fn governance_graph_marks_a_runtime_model_endpoint_by_use() {
    let mut report = inventory(true);
    report.runtimes[0].inference = Some(
        serde_json::from_value(serde_json::json!({
            "endpoints": [{ "variableName": "MODEL_URL", "host": "models.example.test" }]
        }))
        .expect("inference"),
    );

    attach_governance_graph(&mut report);

    let graph = report.graph.expect("valid neutral governance graph");
    let model = graph
        .edges
        .iter()
        .find(|edge| edge.source_node_id == "agent:runtime:example" && edge.relation == "dependsOn")
        .expect("model edge");
    assert_eq!(
        model
            .detail
            .get("dependency")
            .and_then(|value| value.as_str()),
        Some("model")
    );
}

#[test]
fn governance_graph_names_caller_sets_for_the_resource_they_start() {
    let mut report = inventory(true);
    let runtime_arn = report.runtimes[0].agent_runtime_arn.clone();
    link_entry_target(&mut report.gateways[0].targets[0], &runtime_arn);

    attach_governance_graph(&mut report);

    let graph = report.graph.expect("valid neutral governance graph");
    assert_eq!(
        graph
            .nodes
            .iter()
            .find(|node| node.id == "caller:runtime:example")
            .expect("runtime caller")
            .display_name,
        "Starts example-runtime"
    );
    assert_eq!(
        graph
            .nodes
            .iter()
            .find(|node| node.id == "caller:gateway:example")
            .expect("gateway caller")
            .display_name,
        "Starts example-gateway"
    );
}

#[test]
fn an_invalid_governance_graph_is_withheld_without_changing_the_inventory() {
    let mut report = inventory(true);
    report.gateways.push(report.gateways[0].clone());
    let runtimes = serde_json::to_value(&report.runtimes).expect("serialize runtimes");
    let gateways = serde_json::to_value(&report.gateways).expect("serialize gateways");
    let findings = serde_json::to_value(&report.findings).expect("serialize findings");

    attach_governance_graph(&mut report);

    assert!(report.graph.is_none());
    assert_eq!(
        serde_json::to_value(&report.graph_status).expect("serialize graph status"),
        serde_json::json!({
            "status": "withheld",
            "reason": "The governance graph was withheld after validation found duplicate node ID: gateway:example.",
            "validationError": {
                "kind": "duplicate node ID",
                "referenceId": "gateway:example"
            }
        })
    );
    assert_eq!(
        serde_json::to_value(&report.runtimes).expect("serialize runtimes"),
        runtimes
    );
    assert_eq!(
        serde_json::to_value(&report.gateways).expect("serialize gateways"),
        gateways
    );
    assert_eq!(
        serde_json::to_value(&report.findings).expect("serialize findings"),
        findings
    );
    assert_eq!(
        report.driver_detail["agentcore"]["governanceGraph"],
        serde_json::json!({
            "status": "withheld",
            "reason": "The governance graph was withheld after validation found duplicate node ID: gateway:example."
        })
    );
}

fn inventory(healthy: bool) -> AgentInventory {
    AgentInventory {
        browsers: Some(vec![]),
        code_interpreters: Some(vec![]),
        credential_providers: Some(vec![]),
        driver_detail: serde_json::Map::new(),
        graph: None,
        graph_status: None,
        harnesses: None,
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
            inference: None,
            callers: None,
            tool_gateway_arns: vec![],
        }],
        gateways: vec![AgentInventoryGateway {
            gateway_arn: "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/example"
                .to_owned(),
            gateway_id: "example".to_owned(),
            name: "example-gateway".to_owned(),
            status: "READY".to_owned(),
            authorizer_type: if healthy { "CUSTOM_JWT" } else { "NONE" }.to_owned(),
            callers: None,
            targets: vec![AgentInventoryGatewayTarget {
                target_id: "example-target".to_owned(),
                name: "example-target".to_owned(),
                status: "READY".to_owned(),
                target_type: "LAMBDA".to_owned(),
                detail: None,
                tool_count: None,
            }],
            interceptors: if healthy {
                vec![AgentInventoryGatewayInterceptor {
                    interception_points: vec!["REQUEST".to_owned()],
                    lambda_arn: EXPECTED_TOOL_INTERCEPTOR.to_owned(),
                }]
            } else {
                vec![]
            },
            interceptor_slots: None,
            policy_engine: healthy.then(|| AgentInventoryGatewayPolicyEngine {
                arn: "arn:aws:bedrock-agentcore:us-west-2:123456789012:policy-engine/example"
                    .to_owned(),
                mode: "ENFORCE".to_owned(),
            }),
            workload_identity_arn: None,
            routing_rules: Vec::new(),
            rate_limits: Vec::new(),
        }],
        inference_access: Some(vec![]),
        memories: Some(vec![]),
        policy_engines: vec![],
        workload_identities: vec![],
        findings: vec![],
    }
}

#[derive(Clone, Copy)]
enum GatewayPolicyReplay {
    None,
    Found,
    Refused,
}

fn base_scan_events(
    targets_response: &str,
    target_response: &str,
    harness_events: Vec<ReplayEvent>,
    gateway_policy: GatewayPolicyReplay,
) -> Vec<ReplayEvent> {
    let mut events = vec![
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
    ];
    events.extend(harness_events);
    events.extend([
        event("GET", "/gateways", "", fixture("gateways-1.json")),
        event(
            "GET",
            "/gateways?nextToken=gateways-2",
            "",
            fixture("gateways-2.json"),
        ),
        event("GET", "/gateways/example", "", fixture("gateway.json")),
        event("GET", "/gateways/example/targets", "", targets_response),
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
            target_response,
        ),
    ]);
    let gateway_reads = |gateway: &str, rules: &str, limits: &str| {
        [
            event("GET", &format!("/gateways/{gateway}/rules"), "", rules),
            event(
                "GET",
                &format!("/gateways/{gateway}/rate-limits"),
                "",
                limits,
            ),
        ]
    };
    match gateway_policy {
        GatewayPolicyReplay::None => {}
        GatewayPolicyReplay::Found => events.push(event(
            "GET",
            "/resourcepolicy/arn%3Aaws%3Abedrock-agentcore%3Aus-west-2%3A123456789012%3Agateway%2Fexample",
            "",
            fixture("gateway-resource-policy.json"),
        )),
        GatewayPolicyReplay::Refused => events.push(service_error_event(
            "GET",
            "https://control.invalid/resourcepolicy/arn%3Aaws%3Abedrock-agentcore%3Aus-west-2%3A123456789012%3Agateway%2Fexample",
        )),
    }
    events.extend(gateway_reads(
        "example",
        fixture("gateway-rules.json"),
        fixture("gateway-rate-limits.json"),
    ));
    events.extend([
        event("GET", "/gateways/tools", "", fixture("gateway-tools.json")),
        event(
            "GET",
            "/gateways/tools/targets",
            "",
            fixture("targets-empty.json"),
        ),
    ]);
    events.extend(gateway_reads(
        "tools",
        fixture("gateway-rules-empty.json"),
        fixture("gateway-rate-limits-empty.json"),
    ));
    events.extend([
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
    ]);
    events
}

fn empty_harness_events() -> Vec<ReplayEvent> {
    vec![event(
        "GET",
        "/harnesses",
        "",
        fixture("harnesses-empty.json"),
    )]
}

fn interceptor_events() -> Vec<ReplayEvent> {
    vec![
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
    ]
}

#[tokio::test]
async fn sdk_scan_paginates_wire_shapes_and_records_optional_read_refusals() {
    let mut events = base_scan_events(
        fixture("targets-1.json"),
        fixture("target.json"),
        empty_harness_events(),
        GatewayPolicyReplay::Found,
    );
    events.extend([
        service_error_event_with_body(
            "POST",
            "https://control.invalid/identities/ListApiKeyCredentialProviders",
            "{}",
        ),
        service_error_event_with_body("POST", "https://control.invalid/memories", "{}"),
        service_error_event("POST", "https://control.invalid/code-interpreters"),
        service_error_event("POST", "https://control.invalid/browsers"),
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
    ]);
    let http = StaticReplayClient::new(events);
    let client = ControlClient::from_conf(
        aws_sdk_bedrockagentcorecontrol::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://control.invalid")
            .http_client(http.clone())
            .build(),
    );
    let lambda_http = StaticReplayClient::new(interceptor_events());
    let lambda_client = LambdaClient::from_conf(
        aws_sdk_lambda::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://lambda.invalid")
            .http_client(lambda_http.clone())
            .build(),
    );

    let iam_http = StaticReplayClient::new(vec![service_error_event_with_body(
        "POST",
        "https://iam.invalid/",
        "Action=ListRolePolicies&Version=2010-05-08&RoleName=example-runtime",
    )]);
    let iam_client = IamClient::from_conf(
        aws_sdk_iam::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://iam.invalid")
            .http_client(iam_http.clone())
            .build(),
    );
    let bedrock_http = StaticReplayClient::new(vec![
        bedrock_event("/foundation-models", fixture("foundation-models.json")),
        bedrock_event("/inference-profiles", fixture("inference-profiles-1.json")),
        bedrock_event(
            "/inference-profiles?nextToken=inference-profiles-2",
            fixture("inference-profiles-2.json"),
        ),
    ]);
    let bedrock_client = BedrockClient::from_conf(
        aws_sdk_bedrock::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://bedrock.invalid")
            .http_client(bedrock_http.clone())
            .build(),
    );
    let inventory = AwsDiscoveryScanner::new(client, lambda_client, iam_client, bedrock_client)
        .scan(&expected_interceptors())
        .await
        .expect("scan succeeds");

    assert_eq!(
        inventory
            .findings
            .iter()
            .filter(|finding| finding.code == "inventory.evidence-missing")
            .count(),
        5
    );
    assert_eq!(inventory.runtimes.len(), 1);
    assert_eq!(inventory.runtimes[0].endpoints.len(), 1);
    assert!(inventory.runtimes[0].resource_policy.present);
    assert!(inventory.runtimes[0].resource_policy.caller_restricted);
    assert!(!inventory.findings.iter().any(|finding| {
        finding.code == "runtime.resource-policy.unrestricted"
            && finding.resource_ref == inventory.runtimes[0].agent_runtime_arn
    }));
    assert_eq!(inventory.gateways.len(), 2);
    assert_eq!(inventory.gateways[0].targets.len(), 1);
    assert_eq!(inventory.gateways[0].interceptors.len(), 1);
    assert_eq!(
        inventory.gateways[0]
            .interceptor_slots
            .as_ref()
            .expect("entry interceptor slots")
            .request
            .classification,
        "hypershell"
    );
    assert_eq!(inventory.policy_engines.len(), 1);
    assert_eq!(inventory.workload_identities.len(), 1);
    let serialized = serde_json::to_string(&inventory).expect("serialize inventory");
    for secret in [
        "example-user",
        "example-secret",
        "4000",
        "example-key",
        "example-api-key",
    ] {
        assert!(
            !serialized.contains(secret),
            "{secret} must not reach the inventory"
        );
    }
    let graph = inventory.graph.as_ref().expect("neutral governance graph");
    assert_eq!(graph.backend.type_, "agentcore");
    assert_eq!(graph.backend.name, "AgentCore");
    assert!(graph.capabilities.iter().any(|capability| {
        capability.name == "instanceInventory" && capability.status == "notReported"
    }));
    assert!(
        graph
            .nodes
            .iter()
            .any(|node| { node.role == "agent" && node.display_name == "example-runtime" })
    );
    assert!(
        graph
            .nodes
            .iter()
            .any(|node| { node.role == "entry" && node.display_name == "example-gateway" })
    );
    assert!(
        graph
            .nodes
            .iter()
            .any(|node| { node.role == "toolGateway" && node.display_name == "tools-gateway" })
    );
    assert!(graph.edges.iter().all(|edge| {
        !matches!(
            edge.governance.state.as_str(),
            "enforced" | "auditOnly" | "failsOpen"
        ) || edge.governance.check_node_id.is_some()
    }));
    assert!(graph.edges.iter().any(|edge| {
        edge.source_node_id == "caller:runtime:example"
            && edge.target_node_id == "agent:runtime:example"
            && edge.relation == "starts"
            && edge.governance.state.as_str() == "enforced"
            && edge.governance.check_node_id.as_deref() == Some("control:runtime:example:start")
    }));
    assert!(!graph.findings.iter().any(|finding| {
        finding.code == "start_not_governed"
            && finding
                .node_ids
                .iter()
                .any(|node_id| node_id == "agent:runtime:example")
    }));
    assert_eq!(
        graph
            .findings
            .iter()
            .filter(|finding| {
                finding.code == "evidence_loss_risk" && finding.capability == "evidenceCollection"
            })
            .count(),
        5
    );
    assert!(
        graph
            .findings
            .iter()
            .filter(|finding| { finding.code == "evidence_loss_risk" })
            .all(|finding| {
                finding.evidence["nativeCode"]
                    .as_str()
                    .is_some_and(|code| code.ends_with("evidence-missing"))
            })
    );
    assert_eq!(
        inventory.driver_detail["agentcore"]["runtimes"],
        serde_json::to_value(&inventory.runtimes).expect("serialize runtimes")
    );
    let mut compatibility = serde_json::to_value(&inventory).expect("serialize inventory");
    compatibility
        .as_object_mut()
        .expect("inventory object")
        .remove("graph");
    compatibility
        .as_object_mut()
        .expect("inventory object")
        .remove("graphStatus");
    compatibility
        .as_object_mut()
        .expect("inventory object")
        .remove("driverDetail");
    assert_eq!(
        compatibility,
        serde_json::json!({
            "browsers": [],
            "codeInterpreters": [],
            "credentialProviders": [],
            "harnesses": [],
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
                "workloadIdentityArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:workload-identity/runtime",
                "inference": {
                    "endpoints": [
                        { "variableName": "MODEL_BASE_URL" },
                        { "variableName": "MODEL_GATEWAY_URL", "host": "gateway.example.invalid" }
                    ]
                },
                "callers": { "evaluation": "unknown", "principals": [] },
                "toolGatewayArns": ["arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/tools"]
            }],
            "gateways": [{
                "gatewayArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/example",
                "gatewayId": "example",
                "name": "example-gateway",
                "status": "READY",
                "authorizerType": "CUSTOM_JWT",
                "callers": {
                    "evaluation": "listed",
                    "subjects": [
                        { "kind": "jwtAudience", "value": "runtime-audience" },
                        { "kind": "jwtClient", "value": "entry-client" }
                    ]
                },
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
                "interceptorSlots": {
                    "request": {
                        "classification": "hypershell",
                        "functionName": "governor-admission",
                        "lambdaArn": EXPECTED_ADMISSION_INTERCEPTOR
                    },
                    "response": { "classification": "empty" }
                },
                "policyEngine": {
                    "arn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:policy-engine/example",
                    "mode": "ENFORCE"
                },
                "workloadIdentityArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:workload-identity/gateway",
                // Priority order; no descriptions, bundle references, split metadata or weights.
                "routingRules": [{
                    "priority": 10,
                    "status": "ACTIVE",
                    "system": true,
                    "principals": [{
                        "pattern": "arn:aws:iam::123456789012:role/support-*",
                        "operator": "StringLike"
                    }],
                    "paths": [],
                    "actions": [{
                        "kind": "routeToTarget",
                        "targets": ["example-target", "example-target-next"]
                    }]
                }, {
                    "priority": 20,
                    "status": "ACTIVE",
                    "system": false,
                    "principals": [],
                    "paths": ["/tickets/*"],
                    "actions": [{ "kind": "configurationOverride" }]
                }],
                // Rates only: the dimension values (a tool name, a caller) are not reported.
                "rateLimits": [{
                    "status": "ACTIVE",
                    "dimensionKeys": ["toolName", "$.context.iam.principal"],
                    "limits": [
                        { "metric": "requests", "rate": 100.0, "period": "minute" },
                        { "metric": "tokens", "rate": 50000.0, "period": "minute" }
                    ]
                }]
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
                "interceptorSlots": {
                    "request": {
                        "classification": "hypershell",
                        "functionName": "governor-interceptor",
                        "lambdaArn": EXPECTED_TOOL_INTERCEPTOR
                    },
                    "response": { "classification": "empty" }
                },
                "policyEngine": {
                    "arn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:policy-engine/example",
                    "mode": "ENFORCE"
                }
            }],
            "policyEngines": [{
                "policyEngineArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:policy-engine/example",
                "policyEngineId": "example",
                "name": "example-policy-engine",
                "status": "ACTIVE",
                "policies": [{ "name": "example-policy", "status": "ACTIVE", "enforcementMode": "ACTIVE" }]
            }],
            "workloadIdentities": [{
                "workloadIdentityArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:workload-identity/example",
                "name": "example-identity"
            }],
            "inferenceAccess": [],
            "memories": [],
            "findings": [{
                // The tools gateway was read and has no rate limit: an informational gap.
                "topic": "tools",
                "code": "gateway.rate-limits.none",
                "resourceRef": "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/tools",
                "evidence": { "rateLimits": 0 }
            }, {
                "topic": "tools",
                "code": "inventory.evidence-missing",
                "resourceRef": "arn:aws:iam::123456789012:role/example-runtime",
                "evidence": {
                    "readFamily": "inferenceAccess",
                    "actions": [
                        "iam:GetPolicy",
                        "iam:GetPolicyVersion",
                        "iam:GetRolePolicy",
                        "iam:ListAttachedRolePolicies",
                        "iam:ListRolePolicies"
                    ]
                }
            }, {
                "topic": "tools",
                "code": "inventory.evidence-missing",
                "resourceRef": "inventory",
                "evidence": {
                    "readFamily": "credentialProviders",
                    "actions": [
                        "bedrock-agentcore:ListApiKeyCredentialProviders",
                        "bedrock-agentcore:ListOauth2CredentialProviders",
                        "bedrock-agentcore:ListPaymentCredentialProviders"
                    ]
                }
            }, {
                "topic": "tools",
                "code": "inventory.evidence-missing",
                "resourceRef": "inventory",
                "evidence": {
                    "readFamily": "memories",
                    "actions": ["bedrock-agentcore:ListMemories"]
                }
            }, {
                "topic": "tools",
                "code": "inventory.evidence-missing",
                "resourceRef": "inventory",
                "evidence": {
                    "readFamily": "codeInterpreters",
                    "actions": ["bedrock-agentcore:ListCodeInterpreters"]
                }
            }, {
                "topic": "tools",
                "code": "inventory.evidence-missing",
                "resourceRef": "inventory",
                "evidence": {
                    "readFamily": "browsers",
                    "actions": ["bedrock-agentcore:ListBrowsers"]
                }
            }]
        })
    );
    let control_request_uris = http
        .actual_requests()
        .map(|request| request.uri().to_string())
        .collect::<Vec<_>>();
    assert!(
        control_request_uris.contains(
            &"https://control.invalid/identities/ListApiKeyCredentialProviders".to_owned()
        )
    );
    assert!(control_request_uris.contains(&"https://control.invalid/memories".to_owned()));
    assert!(control_request_uris.contains(&"https://control.invalid/code-interpreters".to_owned()));
    assert!(control_request_uris.contains(&"https://control.invalid/browsers".to_owned()));
    lambda_http.relaxed_requests_match();
    iam_http.relaxed_requests_match();
    bedrock_http.relaxed_requests_match();
}

#[tokio::test]
async fn sdk_scan_names_the_failed_read_without_exposing_provider_detail() {
    let http = StaticReplayClient::new(vec![service_error_event(
        "POST",
        "https://control.invalid/runtimes",
    )]);
    let client = ControlClient::from_conf(
        aws_sdk_bedrockagentcorecontrol::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://control.invalid")
            .http_client(http.clone())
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
    let iam_client = IamClient::from_conf(
        aws_sdk_iam::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://iam.invalid")
            .http_client(StaticReplayClient::new(Vec::new()))
            .build(),
    );
    let bedrock_client = BedrockClient::from_conf(
        aws_sdk_bedrock::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://bedrock.invalid")
            .http_client(StaticReplayClient::new(Vec::new()))
            .build(),
    );

    let error = AwsDiscoveryScanner::new(client, lambda_client, iam_client, bedrock_client)
        .scan(&expected_interceptors())
        .await
        .expect_err("runtime listing is refused");

    assert_eq!(
        error.to_string(),
        "Agent inventory discovery failed while listing AgentCore runtimes."
    );
    assert!(!error.to_string().contains("denied"));
    http.assert_requests_match(&[]);
}

#[tokio::test]
async fn sdk_scan_normalizes_and_paginates_additional_resource_evidence() {
    let mut events = base_scan_events(
        fixture("targets-1.json"),
        fixture("target-credential.json"),
        empty_harness_events(),
        GatewayPolicyReplay::Found,
    );
    events.extend([
        event(
            "POST",
            "/identities/ListApiKeyCredentialProviders",
            "{}",
            fixture("api-key-providers-1.json"),
        ),
        event(
            "POST",
            "/identities/ListApiKeyCredentialProviders",
            r#"{"nextToken":"api-providers-2"}"#,
            fixture("api-key-providers-2.json"),
        ),
        event(
            "POST",
            "/identities/ListOauth2CredentialProviders",
            "{}",
            fixture("oauth-providers-1.json"),
        ),
        event(
            "POST",
            "/identities/ListOauth2CredentialProviders",
            r#"{"nextToken":"oauth-providers-2"}"#,
            fixture("oauth-providers-2.json"),
        ),
        event(
            "POST",
            "/identities/ListPaymentCredentialProviders",
            "{}",
            fixture("payment-providers-1.json"),
        ),
        event(
            "POST",
            "/identities/ListPaymentCredentialProviders",
            r#"{"nextToken":"payment-providers-2"}"#,
            fixture("payment-providers-2.json"),
        ),
        event("POST", "/memories", "{}", fixture("memories-1.json")),
        event(
            "POST",
            "/memories",
            r#"{"nextToken":"memories-2"}"#,
            fixture("memories-2.json"),
        ),
        event(
            "POST",
            "/code-interpreters",
            "",
            fixture("code-interpreters-1.json"),
        ),
        event(
            "POST",
            "/code-interpreters?nextToken=code-interpreters-2",
            "",
            fixture("code-interpreters-2.json"),
        ),
        event("POST", "/browsers", "", fixture("browsers-1.json")),
        event(
            "POST",
            "/browsers?nextToken=browsers-2",
            "",
            fixture("browsers-2.json"),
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
    ]);
    let control_http = StaticReplayClient::new(events);
    let control_client = ControlClient::from_conf(
        aws_sdk_bedrockagentcorecontrol::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://control.invalid")
            .http_client(control_http.clone())
            .build(),
    );
    let lambda_http = StaticReplayClient::new(interceptor_events());
    let lambda_client = LambdaClient::from_conf(
        aws_sdk_lambda::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://lambda.invalid")
            .http_client(lambda_http.clone())
            .build(),
    );
    let iam_http = StaticReplayClient::new(vec![
        iam_event(
            "Action=ListRolePolicies&Version=2010-05-08&RoleName=example-runtime",
            r#"<ListRolePoliciesResponse><ListRolePoliciesResult><PolicyNames><member>inline-model</member></PolicyNames><IsTruncated>true</IsTruncated><Marker>inline-2</Marker></ListRolePoliciesResult></ListRolePoliciesResponse>"#,
        ),
        iam_event(
            "Action=GetRolePolicy&Version=2010-05-08&RoleName=example-runtime&PolicyName=inline-model",
            r#"<GetRolePolicyResponse><GetRolePolicyResult><RoleName>example-runtime</RoleName><PolicyName>inline-model</PolicyName><PolicyDocument>%7B%22Statement%22%3A%5B%7B%22Effect%22%3A%22Allow%22%2C%22Action%22%3A%22bedrock%3AInvokeModel%22%2C%22Resource%22%3A%22arn%3Aaws%3Abedrock%3Aus-west-2%3A%3Afoundation-model%2F%2A%22%7D%5D%7D</PolicyDocument></GetRolePolicyResult></GetRolePolicyResponse>"#,
        ),
        iam_event(
            "Action=ListRolePolicies&Version=2010-05-08&RoleName=example-runtime&Marker=inline-2",
            r#"<ListRolePoliciesResponse><ListRolePoliciesResult><PolicyNames><member>inline-deny</member></PolicyNames><IsTruncated>false</IsTruncated></ListRolePoliciesResult></ListRolePoliciesResponse>"#,
        ),
        iam_event(
            "Action=GetRolePolicy&Version=2010-05-08&RoleName=example-runtime&PolicyName=inline-deny",
            r#"<GetRolePolicyResponse><GetRolePolicyResult><RoleName>example-runtime</RoleName><PolicyName>inline-deny</PolicyName><PolicyDocument>%7B%22Statement%22%3A%5B%7B%22Effect%22%3A%22Deny%22%2C%22Action%22%3A%22bedrock%3AInvokeModel%2A%22%2C%22NotResource%22%3A%22arn%3Aaws%3Abedrock%3Aus-west-2%3A123456789012%3Ainference-profile%2Fprofile-one%22%7D%5D%7D</PolicyDocument></GetRolePolicyResult></GetRolePolicyResponse>"#,
        ),
        iam_event(
            "Action=ListAttachedRolePolicies&Version=2010-05-08&RoleName=example-runtime",
            r#"<ListAttachedRolePoliciesResponse><ListAttachedRolePoliciesResult><AttachedPolicies><member><PolicyName>managed-profile-one</PolicyName><PolicyArn>arn:aws:iam::123456789012:policy/managed-profile-one</PolicyArn></member></AttachedPolicies><IsTruncated>true</IsTruncated><Marker>attached-2</Marker></ListAttachedRolePoliciesResult></ListAttachedRolePoliciesResponse>"#,
        ),
        iam_event(
            "Action=GetPolicy&Version=2010-05-08&PolicyArn=arn%3Aaws%3Aiam%3A%3A123456789012%3Apolicy%2Fmanaged-profile-one",
            r#"<GetPolicyResponse><GetPolicyResult><Policy><PolicyName>managed-profile-one</PolicyName><Arn>arn:aws:iam::123456789012:policy/managed-profile-one</Arn><DefaultVersionId>v1</DefaultVersionId></Policy></GetPolicyResult></GetPolicyResponse>"#,
        ),
        iam_event(
            "Action=GetPolicyVersion&Version=2010-05-08&PolicyArn=arn%3Aaws%3Aiam%3A%3A123456789012%3Apolicy%2Fmanaged-profile-one&VersionId=v1",
            r#"<GetPolicyVersionResponse><GetPolicyVersionResult><PolicyVersion><Document>%7B%22Statement%22%3A%5B%7B%22Effect%22%3A%22Allow%22%2C%22Action%22%3A%22bedrock%3AInvokeModel%22%2C%22Resource%22%3A%22arn%3Aaws%3Abedrock%3Aus-west-2%3A123456789012%3Ainference-profile%2Fprofile-one%22%7D%5D%7D</Document><VersionId>v1</VersionId><IsDefaultVersion>true</IsDefaultVersion></PolicyVersion></GetPolicyVersionResult></GetPolicyVersionResponse>"#,
        ),
        iam_event(
            "Action=ListAttachedRolePolicies&Version=2010-05-08&RoleName=example-runtime&Marker=attached-2",
            r#"<ListAttachedRolePoliciesResponse><ListAttachedRolePoliciesResult><AttachedPolicies><member><PolicyName>managed-profile-two</PolicyName><PolicyArn>arn:aws:iam::123456789012:policy/managed-profile-two</PolicyArn></member></AttachedPolicies><IsTruncated>false</IsTruncated></ListAttachedRolePoliciesResult></ListAttachedRolePoliciesResponse>"#,
        ),
        iam_event(
            "Action=GetPolicy&Version=2010-05-08&PolicyArn=arn%3Aaws%3Aiam%3A%3A123456789012%3Apolicy%2Fmanaged-profile-two",
            r#"<GetPolicyResponse><GetPolicyResult><Policy><PolicyName>managed-profile-two</PolicyName><Arn>arn:aws:iam::123456789012:policy/managed-profile-two</Arn><DefaultVersionId>v1</DefaultVersionId></Policy></GetPolicyResult></GetPolicyResponse>"#,
        ),
        iam_event(
            "Action=GetPolicyVersion&Version=2010-05-08&PolicyArn=arn%3Aaws%3Aiam%3A%3A123456789012%3Apolicy%2Fmanaged-profile-two&VersionId=v1",
            r#"<GetPolicyVersionResponse><GetPolicyVersionResult><PolicyVersion><Document>%7B%22Statement%22%3A%5B%7B%22Effect%22%3A%22Allow%22%2C%22Action%22%3A%22bedrock%3AInvokeModelWithResponseStream%22%2C%22Resource%22%3A%22arn%3Aaws%3Abedrock%3Aus-west-2%3A123456789012%3Ainference-profile%2Fprofile-two%22%7D%5D%7D</Document><VersionId>v1</VersionId><IsDefaultVersion>true</IsDefaultVersion></PolicyVersion></GetPolicyVersionResult></GetPolicyVersionResponse>"#,
        ),
    ]);
    let iam_client = IamClient::from_conf(
        aws_sdk_iam::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://iam.invalid")
            .http_client(iam_http.clone())
            .build(),
    );
    let bedrock_http = StaticReplayClient::new(vec![
        bedrock_event("/foundation-models", fixture("foundation-models.json")),
        bedrock_event("/inference-profiles", fixture("inference-profiles-1.json")),
        bedrock_event(
            "/inference-profiles?nextToken=inference-profiles-2",
            fixture("inference-profiles-2.json"),
        ),
    ]);
    let bedrock_client = BedrockClient::from_conf(
        aws_sdk_bedrock::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://bedrock.invalid")
            .http_client(bedrock_http.clone())
            .build(),
    );

    let inventory =
        AwsDiscoveryScanner::new(control_client, lambda_client, iam_client, bedrock_client)
            .scan(&expected_interceptors())
            .await
            .expect("scan succeeds");

    assert!(
        inventory
            .findings
            .iter()
            .all(|finding| finding.code != "inventory.evidence-missing"),
        "{:?}",
        inventory.findings
    );
    let providers = inventory.credential_providers.as_ref().expect("providers");
    assert_eq!(providers.len(), 6);
    assert_eq!(providers[0].type_, "API_KEY");
    assert_eq!(
        providers[0].target_refs,
        vec![
            "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/example/target/example-target"
        ]
    );
    assert_eq!(providers[2].type_, "OAUTH2");
    assert_eq!(providers[2].vendor.as_deref(), Some("GoogleOauth2"));
    assert_eq!(providers[4].type_, "PAYMENT");
    assert_eq!(providers[4].vendor.as_deref(), Some("Stripe"));
    let memories = inventory.memories.as_ref().expect("memories");
    assert_eq!(memories.len(), 2);
    assert_eq!(memories[0].resource_id, "memory-one");
    assert_eq!(
        memories[0].managed_by_resource_arn.as_deref(),
        Some("arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/example")
    );
    assert_eq!(
        inventory.code_interpreters.as_ref().expect("interpreters")[1]
            .name
            .as_deref(),
        Some("code-two")
    );
    assert_eq!(
        inventory.browsers.as_ref().expect("browsers")[1].resource_id,
        "browser-two"
    );
    let inference = inventory
        .inference_access
        .as_ref()
        .expect("inference access");
    assert_eq!(inference.len(), 1);
    assert_eq!(inference[0].resources.len(), 5);
    assert!(inference[0].resources.iter().any(|resource| {
        resource.effect == "ALLOW"
            && resource.resource_type == "FOUNDATION_MODEL"
            && resource.resource_id == "example-model"
    }));
    assert!(inference[0].resources.iter().any(|resource| {
        resource.effect == "ALLOW"
            && resource.resource_type == "INFERENCE_PROFILE"
            && resource.resource_id == "profile-two"
    }));
    assert!(
        inference[0]
            .resources
            .iter()
            .any(|resource| { resource.effect == "DENY" && resource.resource_id == "profile-two" })
    );
    assert!(
        !inference[0]
            .resources
            .iter()
            .any(|resource| { resource.effect == "DENY" && resource.resource_id == "profile-one" })
    );
    control_http.relaxed_requests_match();
    lambda_http.relaxed_requests_match();
    iam_http.relaxed_requests_match();
    bedrock_http.relaxed_requests_match();
}

async fn scan_with_target_and_bedrock_catalog_events(
    targets_response: &str,
    target_response: &str,
    harness_events: Vec<ReplayEvent>,
    gateway_policy: GatewayPolicyReplay,
    bedrock_events: Vec<ReplayEvent>,
) -> AgentInventory {
    scan_with_control_events(
        control_scan_events(
            targets_response,
            target_response,
            harness_events,
            gateway_policy,
        ),
        bedrock_events,
    )
    .await
}

fn control_scan_events(
    targets_response: &str,
    target_response: &str,
    harness_events: Vec<ReplayEvent>,
    gateway_policy: GatewayPolicyReplay,
) -> Vec<ReplayEvent> {
    let mut events = base_scan_events(
        targets_response,
        target_response,
        harness_events,
        gateway_policy,
    );
    events.extend([
        service_error_event_with_body(
            "POST",
            "https://control.invalid/identities/ListApiKeyCredentialProviders",
            "{}",
        ),
        service_error_event_with_body("POST", "https://control.invalid/memories", "{}"),
        service_error_event("POST", "https://control.invalid/code-interpreters"),
        service_error_event("POST", "https://control.invalid/browsers"),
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
    ]);
    events
}

async fn scan_with_control_events(
    events: Vec<ReplayEvent>,
    bedrock_events: Vec<ReplayEvent>,
) -> AgentInventory {
    let control_http = StaticReplayClient::new(events);
    let control_client = ControlClient::from_conf(
        aws_sdk_bedrockagentcorecontrol::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://control.invalid")
            .http_client(control_http.clone())
            .build(),
    );
    let lambda_http = StaticReplayClient::new(interceptor_events());
    let lambda_client = LambdaClient::from_conf(
        aws_sdk_lambda::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://lambda.invalid")
            .http_client(lambda_http.clone())
            .build(),
    );
    let iam_client = IamClient::from_conf(
        aws_sdk_iam::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://iam.invalid")
            .http_client(StaticReplayClient::new(Vec::new()))
            .build(),
    );
    let bedrock_http = StaticReplayClient::new(bedrock_events);
    let bedrock_client = BedrockClient::from_conf(
        aws_sdk_bedrock::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(Credentials::new("test", "test", None, None, "test"))
            .endpoint_url("https://bedrock.invalid")
            .http_client(bedrock_http.clone())
            .build(),
    );

    let inventory =
        AwsDiscoveryScanner::new(control_client, lambda_client, iam_client, bedrock_client)
            .scan(&expected_interceptors())
            .await
            .expect("catalog refusal does not abort the scan");

    control_http.relaxed_requests_match();
    lambda_http.relaxed_requests_match();
    bedrock_http.relaxed_requests_match();
    inventory
}

async fn scan_with_bedrock_catalog_events(bedrock_events: Vec<ReplayEvent>) -> AgentInventory {
    scan_with_target_and_bedrock_catalog_events(
        fixture("targets-1.json"),
        fixture("target.json"),
        empty_harness_events(),
        GatewayPolicyReplay::Found,
        bedrock_events,
    )
    .await
}

#[tokio::test]
async fn denied_gateway_rule_and_rate_limit_reads_report_missing_evidence_and_scan_survives() {
    let events = control_scan_events(
        fixture("targets-1.json"),
        fixture("target.json"),
        empty_harness_events(),
        GatewayPolicyReplay::Found,
    )
    .into_iter()
    .map(|event| {
        let uri = event.request().uri().to_string();
        if uri.ends_with("/rules") || uri.ends_with("/rate-limits") {
            service_error_event("GET", &uri)
        } else {
            event
        }
    })
    .collect();
    let inventory = scan_with_control_events(
        events,
        vec![service_error_event(
            "GET",
            "https://bedrock.invalid/foundation-models",
        )],
    )
    .await;

    for gateway in &inventory.gateways {
        assert!(gateway.routing_rules.is_empty());
        assert!(gateway.rate_limits.is_empty());
    }
    // A denied read is not evidence that a gateway has no rate limit.
    assert!(
        !inventory
            .findings
            .iter()
            .any(|finding| finding.code == "gateway.rate-limits.none")
    );
    let missing = inventory
        .findings
        .iter()
        .find(|finding| {
            finding.code == "inventory.evidence-missing"
                && finding.evidence["readFamily"] == "gateway routing and rate limits"
        })
        .expect("missing gateway rule evidence");
    assert_eq!(
        missing.evidence["actions"],
        serde_json::json!([
            "bedrock-agentcore:ListGatewayRateLimits",
            "bedrock-agentcore:ListGatewayRules"
        ])
    );
}

#[tokio::test]
async fn gateway_rules_and_rate_limits_never_report_dimension_values_or_descriptions() {
    let inventory = scan_with_bedrock_catalog_events(vec![service_error_event(
        "GET",
        "https://bedrock.invalid/foundation-models",
    )])
    .await;
    let serialized = serde_json::to_string(&inventory).expect("inventory json");

    assert!(!inventory.gateways[0].rate_limits.is_empty());
    assert!(!inventory.gateways[0].routing_rules.is_empty());
    for private in [
        "Private rule description",
        "Private limit description",
        "issues.read",
        "private-caller",
        "private-value",
    ] {
        assert!(!serialized.contains(private), "{private} leaked");
    }
}

#[tokio::test]
async fn unreadable_entry_gateway_policy_reports_unknown_and_scan_survives() {
    let inventory = scan_with_target_and_bedrock_catalog_events(
        fixture("targets-1.json"),
        fixture("target.json"),
        empty_harness_events(),
        GatewayPolicyReplay::Refused,
        vec![service_error_event(
            "GET",
            "https://bedrock.invalid/foundation-models",
        )],
    )
    .await;

    let callers = inventory.gateways[0]
        .callers
        .as_ref()
        .expect("entry gateway caller evidence");
    assert_eq!(callers.evaluation, "unknown");
    assert!(callers.subjects.is_empty());
}

#[tokio::test]
async fn harness_inventory_paginates_and_reports_only_safe_references() {
    let harness_events = vec![
        event("GET", "/harnesses", "", fixture("harnesses-1.json")),
        event(
            "GET",
            "/harnesses?nextToken=harnesses-2",
            "",
            fixture("harnesses-2.json"),
        ),
        event("GET", "/harnesses/known", "", fixture("harness-known.json")),
        event(
            "GET",
            "/harnesses/known/endpoints",
            "",
            fixture("harness-endpoints-1.json"),
        ),
        event(
            "GET",
            "/harnesses/known/endpoints?nextToken=endpoints-2",
            "",
            fixture("harness-endpoints-2.json"),
        ),
        event(
            "GET",
            "/harnesses/known/versions",
            "",
            fixture("harness-versions-1.json"),
        ),
        event(
            "GET",
            "/harnesses/known/versions?nextToken=versions-2",
            "",
            fixture("harness-versions-2.json"),
        ),
        event(
            "GET",
            "/harnesses/future",
            "",
            fixture("harness-future.json"),
        ),
        event(
            "GET",
            "/harnesses/future/endpoints",
            "",
            fixture("harness-endpoints-empty.json"),
        ),
        event(
            "GET",
            "/harnesses/future/versions",
            "",
            fixture("harness-versions-empty.json"),
        ),
    ];
    let inventory = scan_with_target_and_bedrock_catalog_events(
        fixture("targets-1.json"),
        fixture("target.json"),
        harness_events,
        GatewayPolicyReplay::Found,
        vec![service_error_event(
            "GET",
            "https://bedrock.invalid/foundation-models",
        )],
    )
    .await;

    let harnesses = inventory.harnesses.as_ref().expect("harness inventory");
    assert_eq!(harnesses.len(), 2);
    let known = &harnesses[0];
    assert_eq!(known.harness_id, "known");
    assert_eq!(known.model.as_ref().expect("model").provider, "OPENAI");
    assert_eq!(
        known
            .model
            .as_ref()
            .expect("model")
            .endpoint_host
            .as_deref(),
        Some("models.example.invalid")
    );
    assert_eq!(known.endpoints.len(), 2);
    assert_eq!(known.versions.len(), 2);
    assert_eq!(
        known
            .tools
            .iter()
            .map(|tool| tool.type_.as_str())
            .collect::<Vec<_>>(),
        vec![
            "AGENTCORE_GATEWAY",
            "REMOTE_MCP",
            "AGENTCORE_BROWSER",
            "AGENTCORE_CODE_INTERPRETER",
            "INLINE_FUNCTION",
        ]
    );
    assert_eq!(
        known.tools[1].endpoint_host.as_deref(),
        Some("mcp.example.invalid")
    );
    assert_eq!(
        known.memory.as_ref().expect("memory").type_,
        "AGENTCORE_MEMORY"
    );
    assert_eq!(known.hooks[0].event, "BEFORE_INVOCATION");
    assert_eq!(known.hooks[0].target_type, "EVENTBRIDGE");

    let future = &harnesses[1];
    assert_eq!(
        future.model.as_ref().expect("unknown model").provider,
        "UNKNOWN"
    );
    assert_eq!(
        future
            .environment
            .as_ref()
            .expect("unknown environment")
            .type_,
        "UNKNOWN"
    );
    assert_eq!(future.tools[0].type_, "UNKNOWN");
    assert_eq!(
        future.memory.as_ref().expect("unknown memory").type_,
        "UNKNOWN"
    );
    assert_eq!(future.hooks[0].event, "UNKNOWN");

    let graph = inventory.graph.as_ref().expect("neutral governance graph");
    let known_node = graph
        .nodes
        .iter()
        .find(|node| node.id == "agent:harness:known")
        .expect("known harness agent node");
    assert_eq!(known_node.role, "agent");
    assert_eq!(known_node.native_kind, "AgentCore harness");
    assert_eq!(
        known_node.identity.as_ref().expect("harness identity").mode,
        "attested"
    );
    assert!(graph.findings.iter().any(|finding| {
        finding.code == "start_not_governed"
            && finding.capability == "admission"
            && finding.state == "open"
            && finding.node_ids == ["agent:harness:known"]
    }));
    assert_eq!(
        inventory.driver_detail["agentcore"]["harnesses"],
        serde_json::to_value(harnesses).expect("serialize harness detail")
    );

    let serialized = serde_json::to_string(&harnesses).expect("serialize harnesses");
    for forbidden in [
        "never publish this prompt",
        "never-publish-this-value",
        "never-publish-this-header",
        "never publish this description",
        "never-publish-this-schema",
        "never-publish-actor",
        "secret=hidden",
        "never-publish-future-model",
    ] {
        assert!(
            !serialized.contains(forbidden),
            "{forbidden} must not be reported"
        );
    }
}

#[tokio::test]
async fn unreadable_harness_surface_is_empty_with_exact_evidence_and_scan_survives() {
    let list_denied = scan_with_target_and_bedrock_catalog_events(
        fixture("targets-1.json"),
        fixture("target.json"),
        vec![service_error_event(
            "GET",
            "https://control.invalid/harnesses",
        )],
        GatewayPolicyReplay::Found,
        vec![service_error_event(
            "GET",
            "https://bedrock.invalid/foundation-models",
        )],
    )
    .await;

    let endpoint_denied = scan_with_target_and_bedrock_catalog_events(
        fixture("targets-1.json"),
        fixture("target.json"),
        vec![
            event("GET", "/harnesses", "", fixture("harnesses-1.json")),
            event(
                "GET",
                "/harnesses?nextToken=harnesses-2",
                "",
                fixture("harnesses-2.json"),
            ),
            event("GET", "/harnesses/known", "", fixture("harness-known.json")),
            service_error_event("GET", "https://control.invalid/harnesses/known/endpoints"),
        ],
        GatewayPolicyReplay::Found,
        vec![service_error_event(
            "GET",
            "https://bedrock.invalid/foundation-models",
        )],
    )
    .await;

    for inventory in [list_denied, endpoint_denied] {
        assert!(inventory.harnesses.as_ref().is_some_and(Vec::is_empty));
        assert_eq!(inventory.runtimes.len(), 1);
        let finding = inventory
            .findings
            .iter()
            .find(|finding| {
                finding.evidence.get("readFamily") == Some(&serde_json::json!("harnesses"))
            })
            .expect("harness evidence finding");
        assert_eq!(finding.code, "inventory.evidence-missing");
        assert_eq!(
            finding.evidence.get("actions"),
            Some(&serde_json::json!([
                "bedrock-agentcore:GetHarness",
                "bedrock-agentcore:ListHarnessEndpoints",
                "bedrock-agentcore:ListHarnessVersions",
                "bedrock-agentcore:ListHarnesses",
            ]))
        );
    }
}

#[tokio::test]
async fn passthrough_target_links_the_exact_runtime_from_the_same_scan() {
    let inventory = scan_with_target_and_bedrock_catalog_events(
        fixture("targets-passthrough.json"),
        fixture("target-passthrough.json"),
        empty_harness_events(),
        GatewayPolicyReplay::Found,
        vec![service_error_event(
            "GET",
            "https://bedrock.invalid/foundation-models",
        )],
    )
    .await;

    let runtime = &inventory.runtimes[0];
    assert!(runtime.resource_policy.caller_restricted);
    assert_eq!(runtime.governance_state, "governed");
    // The fixture runtime accepts tokens and has a denial keyed on an IAM principal: no caller list is stated.
    let callers = runtime.callers.as_ref().expect("callers");
    assert_eq!(callers.evaluation, "unknown");
    assert!(callers.principals.is_empty());
    assert_eq!(
        runtime.tool_gateway_arns,
        ["arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/tools"]
    );
    let report = serde_json::to_string(&inventory).expect("inventory JSON");
    assert!(!report.contains("example-secret") && !report.contains("example-api-key"));

    let target = &inventory.gateways[0].targets[0];
    assert_eq!(target.target_type, "PASSTHROUGH");
    let detail = target.detail.as_ref().expect("passthrough detail");
    assert_eq!(detail.kind, "HTTP_ENDPOINT");
    assert_eq!(detail.qualifier.as_deref(), Some("DEFAULT"));
    assert_eq!(
        detail.runtime_arn.as_deref(),
        Some(runtime.agent_runtime_arn.as_str())
    );
    assert!(
        !inventory
            .findings
            .iter()
            .any(|finding| finding.code == "gateway.interceptor.unapproved")
    );
}

#[tokio::test]
async fn passthrough_target_must_match_runtime_identity_exactly() {
    let base: serde_json::Value =
        serde_json::from_str(fixture("target-passthrough.json")).expect("passthrough fixture");
    let mut other_account = base.clone();
    other_account["targetConfiguration"]["http"]["passthrough"]["staticQueryParameters"]["accountId"] =
        serde_json::json!("210987654321");
    let mut other_region = base.clone();
    other_region["targetConfiguration"]["http"]["passthrough"]["endpoint"] =
        serde_json::json!("https://bedrock-agentcore.us-east-1.amazonaws.com/runtimes/example");
    let mut other_runtime = base.clone();
    other_runtime["targetConfiguration"]["http"]["passthrough"]["endpoint"] =
        serde_json::json!("https://bedrock-agentcore.us-west-2.amazonaws.com/runtimes/other");
    let mut other_qualifier = base.clone();
    other_qualifier["targetConfiguration"]["http"]["passthrough"]["staticQueryParameters"]["qualifier"] =
        serde_json::json!("OTHER");
    let mut foreign_host = base.clone();
    foreign_host["targetConfiguration"]["http"]["passthrough"]["endpoint"] =
        serde_json::json!("https://bedrock-agentcore.us-west-2.attacker.example/runtimes/example");
    let mut suffixed_host = base;
    suffixed_host["targetConfiguration"]["http"]["passthrough"]["endpoint"] = serde_json::json!(
        "https://bedrock-agentcore.us-west-2.amazonaws.com.attacker.example/runtimes/example"
    );

    for (case, target_response) in [
        ("account", other_account),
        ("region", other_region),
        ("runtime identifier", other_runtime),
        ("qualifier", other_qualifier),
        ("foreign host", foreign_host),
        ("suffixed host", suffixed_host),
    ] {
        let target_response = serde_json::to_string(&target_response).expect("target response");
        let inventory = scan_with_target_and_bedrock_catalog_events(
            fixture("targets-passthrough.json"),
            &target_response,
            empty_harness_events(),
            GatewayPolicyReplay::None,
            vec![service_error_event(
                "GET",
                "https://bedrock.invalid/foundation-models",
            )],
        )
        .await;

        let runtime = &inventory.runtimes[0];
        assert!(
            !runtime.resource_policy.caller_restricted,
            "{case} mismatch must not satisfy the entry boundary"
        );
        assert_eq!(runtime.governance_state, "ungoverned", "{case} mismatch");
        assert_eq!(
            inventory.gateways[0].targets[0]
                .detail
                .as_ref()
                .and_then(|detail| detail.runtime_arn.as_deref()),
            None,
            "{case} mismatch must stay unlinked"
        );
    }
}

fn assert_catalog_refusal_finding(inventory: &AgentInventory) {
    let findings = inventory
        .findings
        .iter()
        .filter(|finding| {
            finding.code == "inventory.evidence-missing"
                && finding.evidence.get("readFamily") == Some(&serde_json::json!("inferenceAccess"))
        })
        .collect::<Vec<_>>();

    assert_eq!(findings.len(), 1);
    assert_eq!(findings[0].resource_ref, "inventory");
    assert_eq!(
        findings[0].evidence.get("actions"),
        Some(&serde_json::json!([
            "bedrock:ListFoundationModels",
            "bedrock:ListInferenceProfiles"
        ]))
    );
    assert_eq!(inventory.runtimes.len(), 1);
    assert_eq!(inventory.workload_identities.len(), 1);
}

#[tokio::test]
async fn foundation_model_catalog_refusal_records_missing_evidence_and_continues() {
    let inventory = scan_with_bedrock_catalog_events(vec![service_error_event(
        "GET",
        "https://bedrock.invalid/foundation-models",
    )])
    .await;

    assert_catalog_refusal_finding(&inventory);
}

#[tokio::test]
async fn inference_profile_catalog_refusal_records_missing_evidence_and_continues() {
    let inventory = scan_with_bedrock_catalog_events(vec![
        bedrock_event("/foundation-models", fixture("foundation-models.json")),
        service_error_event("GET", "https://bedrock.invalid/inference-profiles"),
    ])
    .await;

    assert_catalog_refusal_finding(&inventory);
}

const SUBNET_IN_GOVERNED_VPC: &str = r#"<DescribeSubnetsResponse xmlns="http://ec2.amazonaws.com/doc/2016-11-15/">
<requestId>request-example</requestId>
<subnetSet><item><subnetId>subnet-example</subnetId><vpcId>vpc-example</vpcId></item></subnetSet>
</DescribeSubnetsResponse>"#;
const EXAMPLE_SUBNET_REQUEST: &str =
    "Action=DescribeSubnets&Version=2016-11-15&SubnetId.1=subnet-example";
const TWO_SUBNET_REQUEST: &str =
    "Action=DescribeSubnets&Version=2016-11-15&SubnetId.1=subnet-example&SubnetId.2=subnet-other";

// An ungoverned runtime in the governed VPC is reported, never refused: the scan completes and carries the finding.
#[tokio::test]
async fn an_ungoverned_runtime_in_the_governed_vpc_is_a_finding_and_the_scan_completes() {
    let inventory = scan_with_private_network(
        fixture("runtime.json"),
        Vec::new(),
        vec![ec2_event(EXAMPLE_SUBNET_REQUEST, SUBNET_IN_GOVERNED_VPC)],
    )
    .await
    .expect("a shared governed VPC never stops the scan");

    let finding = inventory
        .findings
        .iter()
        .find(|finding| finding.code == "runtime.network.shared-governed-vpc")
        .expect("shared governed VPC finding");
    assert_eq!(finding.topic, "network");
    assert_eq!(finding.resource_ref, "vpc-example");
    assert_eq!(
        finding.evidence["ungovernedRuntimes"],
        serde_json::json!([{
            "arn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/example",
            "name": "example-runtime"
        }])
    );
    assert_eq!(inventory.runtimes.len(), 1);
}

#[tokio::test]
async fn a_governed_runtime_or_a_public_runtime_is_not_a_shared_vpc_finding() {
    let governed = scan_with_private_network(
        fixture("runtime.json"),
        vec!["arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/example".to_owned()],
        vec![ec2_event(EXAMPLE_SUBNET_REQUEST, SUBNET_IN_GOVERNED_VPC)],
    )
    .await
    .expect("scan");
    let public = scan_with_private_network(
        &runtime_with_network(Some(serde_json::json!({ "networkMode": "PUBLIC" }))),
        Vec::new(),
        Vec::new(),
    )
    .await
    .expect("scan");

    for inventory in [governed, public] {
        assert!(
            !inventory
                .findings
                .iter()
                .any(|finding| finding.code == "runtime.network.shared-governed-vpc")
        );
    }
}

// Runtime network evidence the scan cannot read is never taken as "outside the governed VPC".
#[tokio::test]
async fn unreadable_runtime_vpc_evidence_is_never_treated_as_outside_the_governed_vpc() {
    let two_subnets = runtime_with_network(Some(serde_json::json!({
        "networkMode": "VPC",
        "networkModeConfig": { "securityGroups": ["sg-example"], "subnets": ["subnet-example", "subnet-other"] }
    })));
    let cases: Vec<(&str, String, Vec<ReplayEvent>)> = vec![
        (
            "missing network configuration",
            runtime_with_network(None),
            Vec::new(),
        ),
        (
            "unrecognized network mode",
            runtime_with_network(Some(serde_json::json!({ "networkMode": "FUTURE" }))),
            Vec::new(),
        ),
        (
            "VPC mode without VPC configuration",
            runtime_with_network(Some(serde_json::json!({ "networkMode": "VPC" }))),
            Vec::new(),
        ),
        (
            "VPC mode without subnets",
            runtime_with_network(Some(serde_json::json!({
                "networkMode": "VPC",
                "networkModeConfig": { "securityGroups": ["sg-example"], "subnets": [] }
            }))),
            Vec::new(),
        ),
        (
            "an unresolved subnet",
            fixture("runtime.json").to_owned(),
            vec![ec2_event(
                EXAMPLE_SUBNET_REQUEST,
                r#"<DescribeSubnetsResponse xmlns="http://ec2.amazonaws.com/doc/2016-11-15/">
<requestId>request-example</requestId>
<subnetSet />
</DescribeSubnetsResponse>"#,
            )],
        ),
        (
            "a subnet read failure",
            fixture("runtime.json").to_owned(),
            vec![ec2_event_status(
                EXAMPLE_SUBNET_REQUEST,
                "<Response><Errors><Error><Code>Unavailable</Code></Error></Errors></Response>",
                500,
            )],
        ),
        (
            "partial subnet results",
            two_subnets.clone(),
            vec![ec2_event(TWO_SUBNET_REQUEST, SUBNET_IN_GOVERNED_VPC)],
        ),
        (
            "a subnet without a VPC id",
            fixture("runtime.json").to_owned(),
            vec![ec2_event(
                EXAMPLE_SUBNET_REQUEST,
                r#"<DescribeSubnetsResponse xmlns="http://ec2.amazonaws.com/doc/2016-11-15/">
<requestId>request-example</requestId>
<subnetSet><item><subnetId>subnet-example</subnetId></item></subnetSet>
</DescribeSubnetsResponse>"#,
            )],
        ),
        (
            "subnets from several VPCs",
            two_subnets,
            vec![ec2_event(
                TWO_SUBNET_REQUEST,
                r#"<DescribeSubnetsResponse xmlns="http://ec2.amazonaws.com/doc/2016-11-15/">
<requestId>request-example</requestId>
<subnetSet>
  <item><subnetId>subnet-example</subnetId><vpcId>vpc-example</vpcId></item>
  <item><subnetId>subnet-other</subnetId><vpcId>vpc-other</vpcId></item>
</subnetSet>
</DescribeSubnetsResponse>"#,
            )],
        ),
    ];

    for (case, runtime, ec2_events) in cases {
        let error = scan_with_private_network(&runtime, Vec::new(), ec2_events)
            .await
            .expect_err(case);
        assert_eq!(
            error.to_string(),
            "Agent inventory discovery failed while building runtime network evidence.",
            "{case}"
        );
    }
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
        "gateway-rules.json" => include_str!("fixtures/discovery/gateway-rules.json"),
        "gateway-rules-empty.json" => include_str!("fixtures/discovery/gateway-rules-empty.json"),
        "gateway-rate-limits.json" => include_str!("fixtures/discovery/gateway-rate-limits.json"),
        "gateway-rate-limits-empty.json" => {
            include_str!("fixtures/discovery/gateway-rate-limits-empty.json")
        }
        "runtimes-2.json" => include_str!("fixtures/discovery/runtimes-2.json"),
        "runtime.json" => include_str!("fixtures/discovery/runtime.json"),
        "endpoints-1.json" => include_str!("fixtures/discovery/endpoints-1.json"),
        "endpoints-2.json" => include_str!("fixtures/discovery/endpoints-2.json"),
        "resource-policy.json" => include_str!("fixtures/discovery/resource-policy.json"),
        "gateway-resource-policy.json" => {
            include_str!("fixtures/discovery/gateway-resource-policy.json")
        }
        "harnesses-empty.json" => include_str!("fixtures/discovery/harnesses-empty.json"),
        "harnesses-1.json" => include_str!("fixtures/discovery/harnesses-1.json"),
        "harnesses-2.json" => include_str!("fixtures/discovery/harnesses-2.json"),
        "harness-known.json" => include_str!("fixtures/discovery/harness-known.json"),
        "harness-future.json" => include_str!("fixtures/discovery/harness-future.json"),
        "harness-endpoints-1.json" => {
            include_str!("fixtures/discovery/harness-endpoints-1.json")
        }
        "harness-endpoints-2.json" => {
            include_str!("fixtures/discovery/harness-endpoints-2.json")
        }
        "harness-endpoints-empty.json" => {
            include_str!("fixtures/discovery/harness-endpoints-empty.json")
        }
        "harness-versions-1.json" => {
            include_str!("fixtures/discovery/harness-versions-1.json")
        }
        "harness-versions-2.json" => {
            include_str!("fixtures/discovery/harness-versions-2.json")
        }
        "harness-versions-empty.json" => {
            include_str!("fixtures/discovery/harness-versions-empty.json")
        }
        "gateways-1.json" => include_str!("fixtures/discovery/gateways-1.json"),
        "gateways-2.json" => include_str!("fixtures/discovery/gateways-2.json"),
        "gateway.json" => include_str!("fixtures/discovery/gateway.json"),
        "gateway-tools.json" => include_str!("fixtures/discovery/gateway-tools.json"),
        "targets-1.json" => include_str!("fixtures/discovery/targets-1.json"),
        "targets-passthrough.json" => {
            include_str!("fixtures/discovery/targets-passthrough.json")
        }
        "targets-2.json" => include_str!("fixtures/discovery/targets-2.json"),
        "target.json" => include_str!("fixtures/discovery/target.json"),
        "target-passthrough.json" => {
            include_str!("fixtures/discovery/target-passthrough.json")
        }
        "target-credential.json" => include_str!("fixtures/discovery/target-credential.json"),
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
        "api-key-providers-1.json" => {
            include_str!("fixtures/discovery/api-key-providers-1.json")
        }
        "api-key-providers-2.json" => {
            include_str!("fixtures/discovery/api-key-providers-2.json")
        }
        "oauth-providers-1.json" => include_str!("fixtures/discovery/oauth-providers-1.json"),
        "oauth-providers-2.json" => include_str!("fixtures/discovery/oauth-providers-2.json"),
        "payment-providers-1.json" => {
            include_str!("fixtures/discovery/payment-providers-1.json")
        }
        "payment-providers-2.json" => {
            include_str!("fixtures/discovery/payment-providers-2.json")
        }
        "memories-1.json" => include_str!("fixtures/discovery/memories-1.json"),
        "memories-2.json" => include_str!("fixtures/discovery/memories-2.json"),
        "code-interpreters-1.json" => {
            include_str!("fixtures/discovery/code-interpreters-1.json")
        }
        "code-interpreters-2.json" => {
            include_str!("fixtures/discovery/code-interpreters-2.json")
        }
        "browsers-1.json" => include_str!("fixtures/discovery/browsers-1.json"),
        "browsers-2.json" => include_str!("fixtures/discovery/browsers-2.json"),
        "foundation-models.json" => include_str!("fixtures/discovery/foundation-models.json"),
        "inference-profiles-1.json" => {
            include_str!("fixtures/discovery/inference-profiles-1.json")
        }
        "inference-profiles-2.json" => {
            include_str!("fixtures/discovery/inference-profiles-2.json")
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

fn bedrock_event(path: &str, response: &str) -> ReplayEvent {
    ReplayEvent::new(
        Request::builder()
            .method("GET")
            .uri(format!("https://bedrock.invalid{path}"))
            .body(SdkBody::empty())
            .expect("request"),
        Response::builder()
            .status(200)
            .header("content-type", "application/json")
            .body(SdkBody::from(response.as_bytes().to_vec()))
            .expect("response"),
    )
}

fn iam_event(body: &str, response: &str) -> ReplayEvent {
    ReplayEvent::new(
        Request::builder()
            .method("POST")
            .uri("https://iam.invalid/")
            .body(SdkBody::from(body.as_bytes().to_vec()))
            .expect("request"),
        Response::builder()
            .status(200)
            .header("content-type", "text/xml")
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

fn service_error_event(method: &str, uri: &str) -> ReplayEvent {
    service_error_event_with_body(method, uri, "")
}

fn service_error_event_with_body(method: &str, uri: &str, body: &str) -> ReplayEvent {
    ReplayEvent::new(
        Request::builder()
            .method(method)
            .uri(uri)
            .body(SdkBody::from(body.as_bytes().to_vec()))
            .expect("request"),
        Response::builder()
            .status(403)
            .header("content-type", "application/json")
            .header("x-amzn-errortype", "AccessDeniedException")
            .body(SdkBody::from(r#"{"message":"denied"}"#))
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

// A full scan with the governed private network configured, the runtime detail replaced by `runtime_response`.
async fn scan_with_private_network(
    runtime_response: &str,
    governed_runtime_arns: Vec<String>,
    ec2_events: Vec<ReplayEvent>,
) -> Result<AgentInventory, DiscoveryScanError> {
    let events = control_scan_events(
        fixture("targets-1.json"),
        fixture("target.json"),
        empty_harness_events(),
        GatewayPolicyReplay::Found,
    )
    .into_iter()
    .map(|replay| {
        if replay
            .request()
            .uri()
            .to_string()
            .ends_with("/runtimes/example?version=1")
        {
            event("GET", "/runtimes/example?version=1", "", runtime_response)
        } else {
            replay
        }
    })
    .collect::<Vec<_>>();
    let credentials = Credentials::new("test", "test", None, None, "test");
    let control_client = ControlClient::from_conf(
        aws_sdk_bedrockagentcorecontrol::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(credentials.clone())
            .endpoint_url("https://control.invalid")
            .http_client(StaticReplayClient::new(events))
            .build(),
    );
    let lambda_client = LambdaClient::from_conf(
        aws_sdk_lambda::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(credentials.clone())
            .endpoint_url("https://lambda.invalid")
            .http_client(StaticReplayClient::new(interceptor_events()))
            .build(),
    );
    let ec2_client = Ec2Client::from_conf(
        aws_sdk_ec2::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(credentials.clone())
            .endpoint_url("https://ec2.invalid")
            .http_client(StaticReplayClient::new(ec2_events))
            .build(),
    );
    let iam_client = IamClient::from_conf(
        aws_sdk_iam::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(credentials.clone())
            .endpoint_url("https://iam.invalid")
            .http_client(StaticReplayClient::new(Vec::new()))
            .build(),
    );
    let bedrock_client = BedrockClient::from_conf(
        aws_sdk_bedrock::Config::builder()
            .region(Region::new("us-west-2"))
            .credentials_provider(credentials)
            .endpoint_url("https://bedrock.invalid")
            .http_client(StaticReplayClient::new(Vec::new()))
            .build(),
    );

    AwsDiscoveryScanner::new(control_client, lambda_client, iam_client, bedrock_client)
        .with_private_network(
            PrivateNetworkBoundary::new("vpc-example", governed_runtime_arns),
            ec2_client,
        )
        .scan(&expected_interceptors())
        .await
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
struct SafeStageFailureScanner;

#[derive(Debug)]
struct SafeStageFailure;

impl std::fmt::Display for SafeStageFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("provider detail")
    }
}

impl std::error::Error for SafeStageFailure {}

impl DiscoveryScanner for SafeStageFailureScanner {
    type Error = SafeStageFailure;

    fn safe_failure_operation(_: &Self::Error) -> Option<&'static str> {
        Some("listing AgentCore runtimes")
    }

    async fn scan(&self, _: &ExpectedInterceptors) -> Result<AgentInventory, Self::Error> {
        Err(SafeStageFailure)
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

    let outcome = run_discovery(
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

    assert_eq!(
        outcome.to_string(),
        "discovery pending=1 scanned=yes runtimes=1 gateways=1 completed=1"
    );

    assert_eq!(*scanner.calls.lock().expect("scan calls"), 1);
    assert_eq!(
        *control.reports.lock().expect("reports"),
        [Some("request-1".to_owned())]
    );
    assert_eq!(*control.completed.lock().expect("completed"), 1);
    assert!(!schedule.should_scan(Duration::from_secs(102), false));
}

#[tokio::test]
async fn scheduled_scan_reports_counts_without_a_request() {
    let scanner = FakeScanner {
        calls: Arc::new(Mutex::new(0)),
        fails: false,
    };
    let control = FakeControl {
        pending: Vec::new(),
        reports: Arc::new(Mutex::new(Vec::new())),
        report_fails: false,
        completed: Arc::new(Mutex::new(0)),
        failed: Arc::new(Mutex::new(Vec::new())),
    };
    let mut schedule = DiscoverySchedule::new(60);

    let outcome = run_discovery(
        &mut schedule,
        Duration::from_secs(10),
        "2026-11-30T12:00:00Z",
        &registration(),
        &expected_interceptors(),
        &scanner,
        &control,
    )
    .await
    .expect("scheduled scan");

    assert_eq!(
        outcome.to_string(),
        "discovery pending=0 scanned=yes runtimes=1 gateways=1 completed=0"
    );
    assert_eq!(*control.reports.lock().expect("reports"), [None]);
}

#[tokio::test]
async fn idle_run_reports_that_nothing_was_scanned() {
    let scanner = FakeScanner {
        calls: Arc::new(Mutex::new(0)),
        fails: false,
    };
    let control = FakeControl {
        pending: Vec::new(),
        reports: Arc::new(Mutex::new(Vec::new())),
        report_fails: false,
        completed: Arc::new(Mutex::new(0)),
        failed: Arc::new(Mutex::new(Vec::new())),
    };
    let mut schedule = DiscoverySchedule::new(60);
    schedule.record_success(Duration::from_secs(100));

    let outcome = run_discovery(
        &mut schedule,
        Duration::from_secs(101),
        "2026-11-30T12:00:00Z",
        &registration(),
        &expected_interceptors(),
        &scanner,
        &control,
    )
    .await
    .expect("idle run");

    assert_eq!(outcome.to_string(), "discovery pending=0 scanned=no");
    assert_eq!(*scanner.calls.lock().expect("scan calls"), 0);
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

    let error = run_discovery(
        &mut schedule,
        Duration::from_secs(10),
        "2026-11-30T12:00:00Z",
        &registration(),
        &expected_interceptors(),
        &scanner,
        &control,
    )
    .await
    .expect_err("scan fails");
    assert_eq!(
        error.to_string(),
        "Inventory discovery failed during the inventory scan."
    );
    assert!(!error.to_string().contains("provider detail"));
    assert!(schedule.should_scan(Duration::from_secs(11), false));
}

#[tokio::test]
async fn failed_scan_preserves_the_safe_scanner_stage() {
    let control = FakeControl {
        pending: Vec::new(),
        reports: Arc::new(Mutex::new(Vec::new())),
        report_fails: false,
        completed: Arc::new(Mutex::new(0)),
        failed: Arc::new(Mutex::new(Vec::new())),
    };
    let mut schedule = DiscoverySchedule::new(60);

    let error = run_discovery(
        &mut schedule,
        Duration::from_secs(10),
        "2026-11-30T12:00:00Z",
        &registration(),
        &expected_interceptors(),
        &SafeStageFailureScanner,
        &control,
    )
    .await
    .expect_err("scan fails");

    assert_eq!(
        error.to_string(),
        "Inventory discovery failed while listing AgentCore runtimes."
    );
    assert!(!error.to_string().contains("provider detail"));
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

    let error = run_discovery(
        &mut schedule,
        Duration::from_secs(10),
        "2026-11-30T12:00:00Z",
        &registration(),
        &expected_interceptors(),
        &scanner,
        &control,
    )
    .await
    .expect_err("report fails");
    assert_eq!(
        error.to_string(),
        "Inventory discovery could not report the inventory."
    );
    assert!(!error.to_string().contains("control detail"));

    assert_eq!(
        *control.failed.lock().expect("failed"),
        [DiscoveryFailure::Report]
    );
    assert_eq!(*control.completed.lock().expect("completed"), 0);
    assert!(schedule.should_scan(Duration::from_secs(11), false));
}

#[tokio::test]
async fn a_lambda_target_with_inline_tools_reports_its_tool_count() {
    let mut target: serde_json::Value =
        serde_json::from_str(fixture("target.json")).expect("target fixture");
    target["targetConfiguration"] = serde_json::json!({
        "mcp": {
            "lambda": {
                "lambdaArn": "arn:aws:lambda:us-west-2:123456789012:function:tools",
                "toolSchema": {
                    "inlinePayload": [
                        { "name": "search", "description": "Search tickets.", "inputSchema": { "type": "object" } },
                        { "name": "create", "description": "Create a ticket.", "inputSchema": { "type": "object" } }
                    ]
                }
            }
        }
    });
    let target = serde_json::to_string(&target).expect("target response");
    let inventory = scan_with_target_and_bedrock_catalog_events(
        fixture("targets-1.json"),
        &target,
        empty_harness_events(),
        GatewayPolicyReplay::None,
        vec![service_error_event(
            "GET",
            "https://bedrock.invalid/foundation-models",
        )],
    )
    .await;

    let reported = &inventory.gateways[0].targets[0];
    assert_eq!(reported.tool_count, Some(2));
    let text = serde_json::to_string(&inventory).expect("inventory");
    assert!(
        !text.contains("Search tickets."),
        "tool definitions are counted, never copied"
    );
}
