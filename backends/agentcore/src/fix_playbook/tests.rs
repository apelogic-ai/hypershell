use super::{PlaybookContext, harness_start_fix, name_prefix, native_fix, policy_enforcement_fix};
use hypershell_governor_core::generated::{
    AgentInventory, AgentInventoryFinding, AgentInventoryFixDetail, AgentInventoryHarness,
};
use serde_json::{Value, json};

const RUNTIME_ARN: &str =
    "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/triage_runtime-a1b2c3";
const GATEWAY_ARN: &str =
    "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/tools-gw-d4e5f6";
const HARNESS_ARN: &str =
    "arn:aws:bedrock-agentcore:us-west-2:123456789012:harness/triageHarness-g7h8";
const ENGINE_ARN: &str = "arn:aws:bedrock-agentcore:us-west-2:123456789012:policy-engine/engine-1";
const POLICY_ARN: &str =
    "arn:aws:bedrock-agentcore:us-west-2:123456789012:policy-engine/engine-1/policy/policy-9";
const INTERCEPTOR_ARN: &str = "arn:aws:lambda:us-west-2:123456789012:function:request-check:live";
const SECRET_HOST: &str = "model-secret-host.invalid";

/// The only fill-ins a playbook may contain: values the customer chooses or looks up.
const FILL_INS: &[&str] = &[
    "<HyperShell release tag>",
    "<entry_gateway_role_arn from: terraform output -json runtime_closure_configuration>",
    "<entry gateway role ARN>",
    "<approved role or user ARN>",
    "<policy ID from the previous command>",
    "<policy ID>",
    "<agent image URI in Amazon ECR>",
    "<model or inference profile ARN>",
    "<runtime_arn output of the module above>",
    "<private VPC ID>",
    "<new group ID>",
    "<endpoint security group ID>",
    "<private subnet ID>",
    "<private subnet ID with no internet route>",
];

fn inventory() -> AgentInventory {
    serde_json::from_value(json!({
        "runtimes": [{
            "agentRuntimeArn": RUNTIME_ARN,
            "agentRuntimeId": "triage_runtime-a1b2c3",
            "agentRuntimeName": "triage_runtime",
            "agentRuntimeVersion": "3",
            "status": "READY",
            "endpoints": [],
            "resourcePolicy": { "present": false, "callerRestricted": false },
            "governanceState": "ungoverned",
            "governanceGaps": [],
            "toolGatewayArns": []
        }],
        "gateways": [{
            "gatewayArn": GATEWAY_ARN,
            "gatewayId": "tools-gw-d4e5f6",
            "name": "tools-gw",
            "status": "READY",
            "authorizerType": "NONE",
            "targets": [],
            "interceptors": []
        }],
        "policyEngines": [],
        "workloadIdentities": [],
        "findings": [],
        "driverDetail": {}
    }))
    .expect("inventory")
}

fn harness() -> AgentInventoryHarness {
    serde_json::from_value(json!({
        "harnessArn": HARNESS_ARN,
        "harnessId": "triageHarness-g7h8",
        "harnessName": "triage harness",
        "status": "READY",
        "executionRoleArn": "arn:aws:iam::123456789012:role/triage-harness",
        "model": { "provider": "LITELLM", "modelId": "triage-model", "endpointHost": SECRET_HOST },
        "endpoints": [{
            "harnessEndpointArn": format!("{HARNESS_ARN}/harness-endpoint/DEFAULT"),
            "name": "DEFAULT",
            "status": "READY"
        }],
        "hooks": [],
        "tools": [],
        "versions": []
    }))
    .expect("harness")
}

fn finding(code: &str, resource_ref: &str, evidence: Value) -> AgentInventoryFinding {
    serde_json::from_value(json!({
        "topic": "test",
        "code": code,
        "resourceRef": resource_ref,
        "evidence": evidence
    }))
    .expect("finding")
}

fn every_playbook(context: PlaybookContext<'_>) -> Vec<(String, AgentInventoryFixDetail)> {
    let inventory = inventory();
    let findings = [
        finding(
            "runtime.resource-policy.unrestricted",
            RUNTIME_ARN,
            json!({}),
        ),
        finding(
            "runtime.network.public",
            RUNTIME_ARN,
            json!({ "networkMode": "PUBLIC" }),
        ),
        finding(
            "runtime.network.shared-governed-vpc",
            "vpc-0a1b2c3d",
            json!({ "ungovernedRuntimes": [{ "arn": RUNTIME_ARN, "name": "triage_runtime" }] }),
        ),
        finding(
            "gateway.authorizer.none",
            GATEWAY_ARN,
            json!({ "authorizerType": "NONE" }),
        ),
        finding(
            "gateway.interceptor.unapproved",
            GATEWAY_ARN,
            json!({ "expectedInterceptorArn": INTERCEPTOR_ARN, "configuredInterceptors": [] }),
        ),
        finding(
            "gateway.policy-enforcement.log-only",
            GATEWAY_ARN,
            json!({ "policyEngineArn": ENGINE_ARN, "mode": "LOG_ONLY" }),
        ),
        finding(
            "policy.enforcement.log-only",
            POLICY_ARN,
            json!({ "enforcementMode": "LOG_ONLY" }),
        ),
        finding(
            "connection.provisioner.network.open",
            "inventory",
            json!({ "network": "open" }),
        ),
    ];
    let mut playbooks = findings
        .iter()
        .map(|finding| {
            (
                finding.code.clone(),
                native_fix(finding, &inventory, context)
                    .unwrap_or_else(|| panic!("{} has a playbook", finding.code)),
            )
        })
        .collect::<Vec<_>>();
    playbooks.push(("harness".to_owned(), harness_start_fix(&harness(), context)));
    playbooks
}

fn texts(detail: &AgentInventoryFixDetail) -> Vec<&str> {
    let mut texts = vec![detail.actor.text.as_str()];
    texts.extend(detail.before.as_deref());
    texts.extend(
        detail
            .playbook
            .iter()
            .flat_map(|step| [step.title.as_str(), step.text.as_str()]),
    );
    texts.extend(detail.verify.iter().map(|entry| entry.text.as_str()));
    texts.extend(detail.undo.iter().map(|entry| entry.text.as_str()));
    texts
}

#[test]
fn playbooks_contain_only_marked_fill_ins_and_no_invented_values() {
    for context in [
        PlaybookContext::default(),
        PlaybookContext {
            release: Some("v9.8.7"),
        },
    ] {
        for (code, detail) in every_playbook(context) {
            for text in texts(&detail) {
                let mut rest = text;
                while let Some(start) = rest.find('<') {
                    let end = rest[start..]
                        .find('>')
                        .unwrap_or_else(|| panic!("{code}: unclosed fill-in in {text}"));
                    let fill_in = &rest[start..=start + end];
                    assert!(
                        FILL_INS.contains(&fill_in),
                        "{code}: unknown fill-in {fill_in}"
                    );
                    rest = &rest[start + end + 1..];
                }
                // Leftover template tokens, sample values and elided text are never shipped.
                for invented in ["@", "example", "pl-", "…", "TODO", "0123"] {
                    assert!(
                        !text.contains(invented),
                        "{code}: invented or leftover value {invented:?} in {text}"
                    );
                }
            }
        }
    }
}

#[test]
fn playbooks_name_the_account_and_never_carry_endpoint_values() {
    for (code, detail) in every_playbook(PlaybookContext::default()) {
        assert_eq!(detail.actor.kind, "customer", "{code}");
        assert!(
            detail.actor.text.contains("AWS account 123456789012"),
            "{code}: the account is named"
        );
        assert!(!detail.playbook.is_empty(), "{code}");
        for text in texts(&detail) {
            assert!(
                !text.contains(SECRET_HOST),
                "{code}: no endpoint value in {text}"
            );
        }
    }
}

#[test]
fn policy_drafts_are_complete_json_with_real_arns() {
    for (code, detail) in every_playbook(PlaybookContext::default()) {
        for step in detail
            .playbook
            .iter()
            .filter(|step| step.kind.0 == "policy")
        {
            let policy: Value = serde_json::from_str(&step.text)
                .unwrap_or_else(|error| panic!("{code}: policy is JSON: {error}"));
            assert_eq!(policy["Version"], "2012-10-17", "{code}");
        }
    }
    let harness = harness_start_fix(&harness(), PlaybookContext::default());
    let policy: Value = serde_json::from_str(
        &harness
            .playbook
            .iter()
            .find(|step| step.kind.0 == "policy")
            .expect("deny draft")
            .text,
    )
    .expect("JSON");
    assert_eq!(
        policy["Statement"][0]["Action"],
        json!([
            "bedrock-agentcore:InvokeHarness",
            "bedrock-agentcore:InvokeAgentRuntime"
        ])
    );
    assert_eq!(
        policy["Statement"][0]["Resource"],
        json!([HARNESS_ARN, format!("{HARNESS_ARN}/harness-endpoint/*")])
    );
}

#[test]
fn the_runtime_policy_draft_matches_the_closure_module() {
    let detail = native_fix(
        &finding(
            "runtime.resource-policy.unrestricted",
            RUNTIME_ARN,
            json!({}),
        ),
        &inventory(),
        PlaybookContext::default(),
    )
    .expect("playbook");
    let policy: Value = serde_json::from_str(
        &detail
            .playbook
            .iter()
            .find(|step| step.kind.0 == "policy")
            .expect("policy")
            .text,
    )
    .expect("JSON");
    assert_eq!(
        policy["Statement"][0],
        json!({
            "Effect": "Deny",
            "Action": "bedrock-agentcore:InvokeAgentRuntime*",
            "Principal": "*",
            "Resource": RUNTIME_ARN,
            "Condition": { "ArnNotEquals": { "aws:PrincipalArn": "<entry gateway role ARN>" } }
        })
    );
}

#[test]
fn network_egress_points_at_the_endpoint_security_group_not_a_prefix_list() {
    let detail = native_fix(
        &finding("runtime.network.public", RUNTIME_ARN, json!({})),
        &inventory(),
        PlaybookContext::default(),
    )
    .expect("playbook");
    let all = texts(&detail).join("\n");
    assert!(all.contains("UserIdGroupPairs=[{GroupId=<endpoint security group ID>}]"));
    assert!(all.contains("referenced_security_group_id = \"<endpoint security group ID>\""));
    assert!(!all.contains("PrefixListId"));
    assert!(!all.contains("prefix_list_id"));
    assert!(
        detail
            .verify
            .as_ref()
            .expect("check")
            .text
            .contains("--agent-runtime-id triage_runtime-a1b2c3")
    );
}

#[test]
fn findings_without_a_known_resource_have_no_playbook() {
    let inventory = inventory();
    for finding in [
        finding(
            "runtime.resource-policy.unrestricted",
            "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/other",
            json!({}),
        ),
        finding(
            "gateway.interceptor.unapproved",
            GATEWAY_ARN,
            json!({ "configuredInterceptors": [] }),
        ),
        finding("runtime.network.evidence-missing", RUNTIME_ARN, json!({})),
        finding("future.code", RUNTIME_ARN, json!({})),
    ] {
        assert!(
            native_fix(&finding, &inventory, PlaybookContext::default()).is_none(),
            "{}",
            finding.code
        );
    }
    assert!(policy_enforcement_fix(ENGINE_ARN).is_none());
    assert!(
        policy_enforcement_fix("arn:aws:bedrock-agentcore:us-west-2:123456789012:policy/x")
            .is_none()
    );
}

#[test]
fn log_only_policies_name_their_engine_and_policy() {
    let detail = policy_enforcement_fix(POLICY_ARN).expect("playbook");
    assert!(
        detail.playbook[0]
            .text
            .contains("--policy-engine-id engine-1 --policy-id policy-9")
    );
    assert!(
        detail.playbook[0]
            .text
            .contains("--enforcement-mode ACTIVE")
    );
    assert!(
        detail
            .undo
            .expect("undo")
            .text
            .contains("--enforcement-mode LOG_ONLY")
    );
}

#[test]
fn name_prefixes_are_valid_kit_prefixes_and_terraform_names() {
    let long = "a".repeat(50);
    let truncated = "a".repeat(39);
    for (name, prefix) in [
        ("triage harness", "triage_harness"),
        ("hs2HarnessDemo-KafEQOuEOh", "hs2HarnessDemo_KafEQOuEOh"),
        ("9lives", "agent_9lives"),
        ("--", "agent"),
        (long.as_str(), truncated.as_str()),
    ] {
        assert_eq!(name_prefix(name), prefix, "{name}");
    }
}

#[test]
fn the_saved_runtime_policy_is_the_raw_document_the_undo_restores() {
    let detail = native_fix(
        &finding(
            "runtime.resource-policy.unrestricted",
            RUNTIME_ARN,
            json!({}),
        ),
        &inventory(),
        PlaybookContext::default(),
    )
    .expect("playbook");
    let before = detail.before.expect("before you start");
    let save = format!(
        "aws bedrock-agentcore-control get-resource-policy --region us-west-2 --resource-arn {RUNTIME_ARN} \
         --query policy --output text > triage_runtime-policy-before.json"
    );
    // get-resource-policy answers {"policy": "<document>"}; only the document can be put back.
    assert!(before.contains(&save), "{before}");
    let undo = detail.undo.expect("undo").text;
    assert!(
        undo.contains("--policy file://triage_runtime-policy-before.json"),
        "{undo}"
    );
}
