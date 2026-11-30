use aws_sdk_bedrockagentcorecontrol::{
    Client as ControlClient,
    config::{Credentials, Region},
};
use aws_smithy_http_client::test_util::{ReplayEvent, StaticReplayClient};
use aws_smithy_types::body::SdkBody;
use http::{Request, Response};
use hypershell_agentcore::discovery::{AwsDiscoveryScanner, DiscoverySchedule, evaluate_findings};
use hypershell_governor_core::generated::{
    AgentInventory, AgentInventoryGateway, AgentInventoryGatewayInterceptor,
    AgentInventoryGatewayPolicyEngine, AgentInventoryResourcePolicySummary, AgentInventoryRuntime,
};
use std::time::Duration;

const EXPECTED_INTERCEPTOR: &str =
    "arn:aws:lambda:us-west-2:123456789012:function:governor-interceptor";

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

    evaluate_findings(&mut inventory, EXPECTED_INTERCEPTOR);

    let findings = serde_json::to_value(&inventory.findings).expect("serialize findings");
    assert_eq!(
        findings,
        serde_json::json!([
            {
                "code": "runtime.resource-policy.unrestricted",
                "resourceRef": "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/example",
                "evidence": { "present": false, "callerRestricted": false }
            },
            {
                "code": "gateway.interceptor.missing",
                "resourceRef": "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/example",
                "evidence": { "expectedInterceptorArn": EXPECTED_INTERCEPTOR, "configuredInterceptorArns": [] }
            },
            {
                "code": "gateway.authorizer.none",
                "resourceRef": "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/example",
                "evidence": { "authorizerType": "NONE" }
            },
            {
                "code": "gateway.policy-engine.missing",
                "resourceRef": "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/example",
                "evidence": { "policyEnginePresent": false }
            }
        ])
    );
}

#[test]
fn healthy_resources_do_not_produce_findings() {
    let mut inventory = inventory(true);

    evaluate_findings(&mut inventory, EXPECTED_INTERCEPTOR);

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
            endpoints: vec![],
            resource_policy: AgentInventoryResourcePolicySummary {
                present: healthy,
                caller_restricted: healthy,
            },
            workload_identity_arn: None,
        }],
        gateways: vec![AgentInventoryGateway {
            gateway_arn: "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/example"
                .to_owned(),
            gateway_id: "example".to_owned(),
            name: "example-gateway".to_owned(),
            status: "READY".to_owned(),
            authorizer_type: if healthy { "CUSTOM_JWT" } else { "NONE" }.to_owned(),
            targets: vec![],
            interceptors: if healthy {
                vec![AgentInventoryGatewayInterceptor {
                    interception_points: vec!["REQUEST".to_owned()],
                    lambda_arn: EXPECTED_INTERCEPTOR.to_owned(),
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

    let inventory = AwsDiscoveryScanner::new(client)
        .scan(EXPECTED_INTERCEPTOR)
        .await
        .expect("scan succeeds");

    assert!(inventory.findings.is_empty());
    assert_eq!(inventory.runtimes.len(), 1);
    assert_eq!(inventory.runtimes[0].endpoints.len(), 1);
    assert!(inventory.runtimes[0].resource_policy.present);
    assert!(inventory.runtimes[0].resource_policy.caller_restricted);
    assert_eq!(inventory.gateways.len(), 1);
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
                "endpoints": [{
                    "agentRuntimeEndpointArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/example/runtime-endpoint/DEFAULT",
                    "id": "example-endpoint",
                    "name": "DEFAULT",
                    "status": "READY",
                    "liveVersion": "1",
                    "targetVersion": "1"
                }],
                "resourcePolicy": { "present": true, "callerRestricted": true },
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
                    "targetType": "LAMBDA"
                }],
                "interceptors": [{
                    "interceptionPoints": ["REQUEST"],
                    "lambdaArn": EXPECTED_INTERCEPTOR
                }],
                "policyEngine": {
                    "arn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:policy-engine/example",
                    "mode": "ENFORCE"
                },
                "workloadIdentityArn": "arn:aws:bedrock-agentcore:us-west-2:123456789012:workload-identity/gateway"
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
        "targets-1.json" => include_str!("fixtures/discovery/targets-1.json"),
        "targets-2.json" => include_str!("fixtures/discovery/targets-2.json"),
        "policy-engines-1.json" => include_str!("fixtures/discovery/policy-engines-1.json"),
        "policy-engines-2.json" => include_str!("fixtures/discovery/policy-engines-2.json"),
        "workload-identities-1.json" => {
            include_str!("fixtures/discovery/workload-identities-1.json")
        }
        "workload-identities-2.json" => {
            include_str!("fixtures/discovery/workload-identities-2.json")
        }
        _ => panic!("unknown fixture"),
    }
}

fn event(method: &str, path: &str, body: &str, response: &str) -> ReplayEvent {
    ReplayEvent::new(
        Request::builder()
            .method(method)
            .uri(format!("https://control.invalid{path}"))
            .body(SdkBody::from(body.as_bytes().to_vec()))
            .expect("request"),
        Response::builder()
            .status(200)
            .header("content-type", "application/json")
            .body(SdkBody::from(response.as_bytes().to_vec()))
            .expect("response"),
    )
}
