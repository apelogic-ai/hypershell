//! Fix playbooks for AgentCore findings: who makes the change, the steps with real ARNs and IDs from
//! discovery, a check and an undo. They use only what discovery already read; the Governor gets no new
//! permission and changes nothing. A value the customer must choose or look up is a marked fill-in in
//! angle brackets, with the command that finds it where one exists.

use hypershell_governor_core::generated::{
    AgentInventory, AgentInventoryFinding, AgentInventoryFixActor, AgentInventoryFixDetail,
    AgentInventoryFixEntry, AgentInventoryFixEntryKind, AgentInventoryFixStep,
    AgentInventoryGateway, AgentInventoryHarness, AgentInventoryRuntime,
};
use serde_json::{Value, json};

/// The published Terraform modules a playbook points at, pinned to the Governor's own release.
const MODULE_SOURCE: &str = "github.com/apelogic-ai/hypershell//deploy";
const RELEASE_FILL_IN: &str = "<HyperShell release tag>";
const ENTRY_ROLE_FILL_IN: &str =
    "<entry_gateway_role_arn from: terraform output -json runtime_closure_configuration>";

/// What the driver knows beyond the inventory: the Governor's release, for module references.
#[derive(Clone, Copy, Debug, Default)]
pub struct PlaybookContext<'a> {
    pub release: Option<&'a str>,
}

/// The playbook for a native finding, when the driver has one for its code.
#[must_use]
pub fn native_fix(
    finding: &AgentInventoryFinding,
    inventory: &AgentInventory,
    context: PlaybookContext<'_>,
) -> Option<AgentInventoryFixDetail> {
    match finding.code.as_str() {
        crate::discovery::RUNTIME_RESOURCE_POLICY_UNRESTRICTED => inventory
            .runtimes
            .iter()
            .find(|runtime| runtime.agent_runtime_arn == finding.resource_ref)
            .map(|runtime| runtime_closure_fix(runtime, context)),
        crate::discovery::RUNTIME_NETWORK_PUBLIC => inventory
            .runtimes
            .iter()
            .find(|runtime| runtime.agent_runtime_arn == finding.resource_ref)
            .map(public_network_fix),
        crate::discovery::RUNTIME_NETWORK_SHARED_GOVERNED_VPC => {
            shared_network_fix(finding, context)
        }
        crate::discovery::GATEWAY_AUTHORIZER_NONE => {
            gateway(inventory, &finding.resource_ref).map(gateway_authorizer_fix)
        }
        crate::discovery::GATEWAY_INTERCEPTOR_UNAPPROVED => {
            let expected = finding.evidence.get("expectedInterceptorArn")?.as_str()?;
            gateway(inventory, &finding.resource_ref)
                .map(|gateway| gateway_interceptor_fix(gateway, expected))
        }
        crate::discovery::GATEWAY_POLICY_ENFORCEMENT_LOG_ONLY => {
            let engine = finding.evidence.get("policyEngineArn")?.as_str()?;
            gateway(inventory, &finding.resource_ref)
                .map(|gateway| gateway_enforcement_fix(gateway, engine))
        }
        crate::discovery::POLICY_ENFORCEMENT_LOG_ONLY => {
            policy_enforcement_fix(&finding.resource_ref)
        }
        crate::discovery::CONNECTION_PROVISIONER_NETWORK_OPEN => {
            Some(provisioner_network_fix(inventory))
        }
        _ => None,
    }
}

/// The playbook for a managed harness whose starts no check governs.
#[must_use]
pub fn harness_start_fix(
    harness: &AgentInventoryHarness,
    context: PlaybookContext<'_>,
) -> AgentInventoryFixDetail {
    let arn = harness.harness_arn.as_str();
    let account = account_phrase(arn);
    let name = harness.harness_name.as_str();
    let mut resources = vec![arn.to_owned()];
    resources.extend(
        harness
            .endpoints
            .iter()
            .map(|endpoint| endpoint.harness_endpoint_arn.clone()),
    );
    let resource_list = resources.join(" ");
    let prefix = name_prefix(name);
    let module = prefix.to_lowercase();
    let release = release(context);
    let policy = serde_json::to_string_pretty(&json!({
        "Version": "2012-10-17",
        "Statement": [{
            "Sid": "OnlyApprovedHarnessStarters",
            "Effect": "Deny",
            "Action": ["bedrock-agentcore:InvokeHarness", "bedrock-agentcore:InvokeAgentRuntime"],
            "Resource": [arn, format!("{arn}/harness-endpoint/*")],
            "Condition": {
                "ArnNotEquals": { "aws:PrincipalArn": ["<approved role or user ARN>"] }
            }
        }]
    }))
    .expect("a JSON value serializes");
    let model_note = harness.model.as_ref().map_or_else(String::new, |model| {
        format!("\n  # The harness uses the model {}.", model.model_id)
    });
    let see = "See who can start it today";
    let deny = "Deny starts except for the principals you choose";
    let governed = "Recommended: run it as a governed runtime behind HyperShell admission";
    let remove = "When the governed runtime works, delete the harness";
    AgentInventoryFixDetail {
        actor: customer(&format!(
            "Needs an IAM change in {account}. HyperShell can't make it: its Governor has no IAM permissions."
        )),
        before: Some(format!(
            "AWS gives a managed harness no start check of its own, so IAM in {account} decides who can start \
             {name}. A Deny that leaves out a principal your callers use stops their runs, so list them first. \
             A service control policy is attached from the organization's management account and doesn't apply \
             to that account's own principals. Recommended instead: run {name} as a governed runtime (step 3)."
        )),
        playbook: vec![
            step(
                "cli",
                see,
                &fill(
                    "for principal in $(aws iam list-roles --query 'Roles[].Arn' --output text) \\\n\
                     \x20                $(aws iam list-users --query 'Users[].Arn' --output text); do\n\
                     \x20 allowed=$(aws iam simulate-principal-policy --policy-source-arn \"$principal\" \\\n\
                     \x20   --action-names bedrock-agentcore:InvokeHarness bedrock-agentcore:InvokeAgentRuntime \\\n\
                     \x20   --resource-arns @RESOURCES@ \\\n\
                     \x20   --query \"EvaluationResults[].ResourceSpecificResults[?EvalResourceDecision=='allowed'][].EvalResourceName\" \\\n\
                     \x20   --output text)\n\
                     \x20 [ -n \"$allowed\" ] && echo \"$principal\"\n\
                     done",
                    &[("@RESOURCES@", &resource_list)],
                ),
            ),
            step(
                "console",
                see,
                &format!(
                    "IAM policy simulator (policysim.aws.amazon.com) → choose each role or user → Amazon Bedrock \
                     AgentCore → InvokeHarness and InvokeAgentRuntime → resource {arn} → Run simulation"
                ),
            ),
            step("policy", deny, &policy),
            step(
                "cli",
                deny,
                &fill(
                    "# In the organization's management account, with the policy saved as deny-harness-starts.json:\n\
                     aws organizations create-policy --type SERVICE_CONTROL_POLICY \\\n\
                     \x20 --name @PREFIX@-approved-starters \\\n\
                     \x20 --description \"Only approved principals can start @NAME@\" \\\n\
                     \x20 --content file://deny-harness-starts.json \\\n\
                     \x20 --query 'Policy.PolicySummary.Id' --output text\n\
                     aws organizations attach-policy --policy-id <policy ID from the previous command> \\\n\
                     \x20 --target-id @ACCOUNT@",
                    &[
                        ("@PREFIX@", &prefix),
                        ("@NAME@", name),
                        ("@ACCOUNT@", &account_id(arn)),
                    ],
                ),
            ),
            step(
                "terraform",
                deny,
                &fill(
                    "# In the organization's management account, with the policy saved as deny-harness-starts.json:\n\
                     resource \"aws_organizations_policy\" \"@MODULE@_approved_starters\" {\n\
                     \x20 name    = \"@PREFIX@-approved-starters\"\n\
                     \x20 type    = \"SERVICE_CONTROL_POLICY\"\n\
                     \x20 content = file(\"${path.module}/deny-harness-starts.json\")\n\
                     }\n\n\
                     resource \"aws_organizations_policy_attachment\" \"@MODULE@_approved_starters\" {\n\
                     \x20 policy_id = aws_organizations_policy.@MODULE@_approved_starters.id\n\
                     \x20 target_id = \"@ACCOUNT@\"\n\
                     }",
                    &[
                        ("@MODULE@", &module),
                        ("@PREFIX@", &prefix),
                        ("@ACCOUNT@", &account_id(arn)),
                    ],
                ),
            ),
            step(
                "terraform",
                governed,
                &fill(
                    "module \"@MODULE@_runtime\" {\n\
                     \x20 source = \"@SOURCE@/kits/agentcore-agent?ref=@RELEASE@\"\n\n\
                     \x20 name_prefix                      = \"@PREFIX@\"\n\
                     \x20 container_image_uri              = \"<agent image URI in Amazon ECR>\"@MODEL_NOTE@\n\
                     \x20 inference_resource_arn           = \"<model or inference profile ARN>\"\n\
                     \x20 runtime_request_header_allowlist = module.@MODULE@_closure.request_header_allowlist\n\
                     \x20 gateway                          = null\n\
                     }\n\n\
                     module \"@MODULE@_closure\" {\n\
                     \x20 source = \"@SOURCE@/agentcore-runtime-closure?ref=@RELEASE@\"\n\n\
                     \x20 runtime_arn            = module.@MODULE@_runtime.runtime_arn\n\
                     \x20 entry_gateway_role_arn = \"@ENTRY_ROLE@\"\n\
                     }\n\n\
                     # Then add the new runtime to the HyperShell install configuration and apply it:\n\
                     # governed_runtimes = [{ arn = \"<runtime_arn output of the module above>\" }]",
                    &[
                        ("@MODULE@", &module),
                        ("@SOURCE@", MODULE_SOURCE),
                        ("@RELEASE@", release),
                        ("@PREFIX@", &prefix),
                        ("@MODEL_NOTE@", &model_note),
                        ("@ENTRY_ROLE@", ENTRY_ROLE_FILL_IN),
                    ],
                ),
            ),
            step(
                "cli",
                remove,
                &format!(
                    "aws bedrock-agentcore-control delete-harness --region {} \\\n  --harness-id {}",
                    region(arn),
                    harness.harness_id
                ),
            ),
        ],
        verify: Some(entry(
            "note",
            &format!(
                "Ask a principal you didn't approve to start {name}: AWS refuses it with AccessDeniedException. \
                 HyperShell can't read organization policies, so this finding stays open until {name} is replaced \
                 by the governed runtime and deleted."
            ),
        )),
        undo: Some(entry(
            "cli",
            &format!(
                "aws organizations detach-policy --policy-id <policy ID> --target-id {}",
                account_id(arn)
            ),
        )),
    }
}

fn runtime_closure_fix(
    runtime: &AgentInventoryRuntime,
    context: PlaybookContext<'_>,
) -> AgentInventoryFixDetail {
    let arn = runtime.agent_runtime_arn.as_str();
    let name = runtime.agent_runtime_name.as_str();
    let account = account_phrase(arn);
    let region = region(arn);
    let module = name_prefix(name).to_lowercase();
    let add = "Add the runtime to the HyperShell entry gateway";
    let close = "Allow only the entry gateway to start it";
    AgentInventoryFixDetail {
        actor: customer(&format!(
            "Needs a change in {account} and in the HyperShell install's Terraform. HyperShell can't make it: its \
             Governor can't change runtime policies or the install."
        )),
        before: Some(format!(
            "Lets only HyperShell's entry gateway start {name}. Anything that starts it directly today (scripts, \
             schedulers, other services) is refused afterwards and must start it through HyperShell. Save the \
             current policy first: aws bedrock-agentcore-control get-resource-policy --region {region} \
             --resource-arn {arn} > {name}-policy-before.json (it fails with ResourceNotFoundException when there \
             is none)."
        )),
        playbook: vec![
            step(
                "terraform",
                add,
                &format!(
                    "# In the HyperShell install configuration; keep the runtimes already listed, then apply.\n\
                     governed_runtimes = [\n  {{ arn = \"{arn}\" }},\n]"
                ),
            ),
            step(
                "terraform",
                close,
                &fill(
                    "module \"@MODULE@_closure\" {\n\
                     \x20 source = \"@SOURCE@/agentcore-runtime-closure?ref=@RELEASE@\"\n\n\
                     \x20 runtime_arn            = \"@ARN@\"\n\
                     \x20 entry_gateway_role_arn = \"@ENTRY_ROLE@\"\n\
                     }\n\n\
                     # In the resource that owns @NAME@, let the run token through:\n\
                     # request_header_configuration {\n\
                     #   request_header_allowlist = module.@MODULE@_closure.request_header_allowlist\n\
                     # }",
                    &[
                        ("@MODULE@", &module),
                        ("@SOURCE@", MODULE_SOURCE),
                        ("@RELEASE@", release(context)),
                        ("@ARN@", arn),
                        ("@ENTRY_ROLE@", ENTRY_ROLE_FILL_IN),
                        ("@NAME@", name),
                    ],
                ),
            ),
            step("policy", close, &runtime_closure_policy(arn)),
            step(
                "cli",
                close,
                &format!(
                    "# With the policy saved as {name}-policy.json:\n\
                     aws bedrock-agentcore-control put-resource-policy --region {region} \\\n\
                     \x20 --resource-arn {arn} \\\n\
                     \x20 --policy file://{name}-policy.json\n\
                     # Also allow the request header {RUN_TOKEN_HEADER} on the runtime."
                ),
            ),
        ],
        verify: Some(entry(
            "cli",
            &format!(
                "aws bedrock-agentcore-control get-resource-policy --region {region} \\\n  --resource-arn {arn}"
            ),
        )),
        undo: Some(entry(
            "cli",
            &format!(
                "aws bedrock-agentcore-control put-resource-policy --region {region} \\\n\
                 \x20 --resource-arn {arn} \\\n\
                 \x20 --policy file://{name}-policy-before.json\n\
                 # If there was no policy before:\n\
                 aws bedrock-agentcore-control delete-resource-policy --region {region} \\\n\
                 \x20 --resource-arn {arn}"
            ),
        )),
    }
}

/// The run-token header the closure module tells the runtime owner to allow.
const RUN_TOKEN_HEADER: &str = "X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token";

fn runtime_closure_policy(arn: &str) -> String {
    serde_json::to_string_pretty(&json!({
        "Version": "2012-10-17",
        "Statement": [{
            "Effect": "Deny",
            "Action": "bedrock-agentcore:InvokeAgentRuntime*",
            "Principal": "*",
            "Resource": arn,
            "Condition": {
                "ArnNotEquals": { "aws:PrincipalArn": "<entry gateway role ARN>" }
            }
        }]
    }))
    .expect("a JSON value serializes")
}

fn public_network_fix(runtime: &AgentInventoryRuntime) -> AgentInventoryFixDetail {
    let arn = runtime.agent_runtime_arn.as_str();
    let name = runtime.agent_runtime_name.as_str();
    let account = account_phrase(arn);
    let region = region(arn);
    let prefix = name_prefix(name);
    let module = prefix.to_lowercase();
    let find = "Find the VPC endpoints and their security group";
    let group = "Create a security group with HTTPS out to the endpoints only";
    let mv = "Move the runtime into the private subnets";
    AgentInventoryFixDetail {
        actor: customer(&format!(
            "Needs a change in {account}. HyperShell can't make it: its Governor can't change runtimes or security \
             groups."
        )),
        before: Some(format!(
            "Moves {name} off public networking into private subnets whose only way out is HTTPS to the VPC \
             endpoints. Calls to any other internet host stop working, so check the hosts it calls first. Interface \
             endpoints have no prefix list, so the rule points at the endpoints' security group. Needs EC2 security \
             group permissions and bedrock-agentcore:UpdateAgentRuntime with iam:PassRole on its execution role."
        )),
        playbook: vec![
            step(
                "cli",
                find,
                &format!(
                    "aws ec2 describe-vpc-endpoints --region {region} \\\n\
                     \x20 --filters Name=vpc-id,Values=<private VPC ID> \\\n\
                     \x20 --query 'VpcEndpoints[].{{Service:ServiceName,SecurityGroups:Groups[].GroupId}}'"
                ),
            ),
            step(
                "console",
                find,
                "VPC → Endpoints → filter by <private VPC ID> → each endpoint → Security groups",
            ),
            step(
                "cli",
                group,
                &format!(
                    "aws ec2 create-security-group --region {region} --vpc-id <private VPC ID> \\\n\
                     \x20 --group-name {prefix}-private --description \"HTTPS to VPC endpoints only\" \\\n\
                     \x20 --query GroupId --output text\n\
                     aws ec2 revoke-security-group-egress --region {region} --group-id <new group ID> \\\n\
                     \x20 --ip-permissions 'IpProtocol=-1,IpRanges=[{{CidrIp=0.0.0.0/0}}]'\n\
                     aws ec2 authorize-security-group-egress --region {region} --group-id <new group ID> \\\n\
                     \x20 --ip-permissions 'IpProtocol=tcp,FromPort=443,ToPort=443,UserIdGroupPairs=[{{GroupId=<endpoint security group ID>}}]'\n\
                     aws ec2 authorize-security-group-ingress --region {region} --group-id <endpoint security group ID> \\\n\
                     \x20 --ip-permissions 'IpProtocol=tcp,FromPort=443,ToPort=443,UserIdGroupPairs=[{{GroupId=<new group ID>}}]'"
                ),
            ),
            step(
                "terraform",
                group,
                &fill(
                    "resource \"aws_security_group\" \"@MODULE@_private\" {\n\
                     \x20 name        = \"@PREFIX@-private\"\n\
                     \x20 description = \"HTTPS to VPC endpoints only\"\n\
                     \x20 vpc_id      = \"<private VPC ID>\"\n\
                     }\n\n\
                     resource \"aws_vpc_security_group_egress_rule\" \"@MODULE@_to_endpoints\" {\n\
                     \x20 security_group_id            = aws_security_group.@MODULE@_private.id\n\
                     \x20 referenced_security_group_id = \"<endpoint security group ID>\"\n\
                     \x20 ip_protocol                  = \"tcp\"\n\
                     \x20 from_port                    = 443\n\
                     \x20 to_port                      = 443\n\
                     }\n\n\
                     resource \"aws_vpc_security_group_ingress_rule\" \"endpoints_from_@MODULE@\" {\n\
                     \x20 security_group_id            = \"<endpoint security group ID>\"\n\
                     \x20 referenced_security_group_id = aws_security_group.@MODULE@_private.id\n\
                     \x20 ip_protocol                  = \"tcp\"\n\
                     \x20 from_port                    = 443\n\
                     \x20 to_port                      = 443\n\
                     }",
                    &[("@MODULE@", &module), ("@PREFIX@", &prefix)],
                ),
            ),
            step(
                "terraform",
                mv,
                &fill(
                    "# In the aws_bedrockagentcore_agent_runtime resource that owns @NAME@:\n\
                     network_configuration {\n\
                     \x20 network_mode = \"VPC\"\n\
                     \x20 network_mode_config {\n\
                     \x20   subnets         = [\"<private subnet ID>\"]\n\
                     \x20   security_groups = [aws_security_group.@MODULE@_private.id]\n\
                     \x20 }\n\
                     }",
                    &[("@NAME@", name), ("@MODULE@", &module)],
                ),
            ),
            step(
                "console",
                mv,
                &format!(
                    "Amazon Bedrock AgentCore → Runtimes → {name} → edit its network settings → VPC, the private \
                     subnets, and the security group {prefix}-private"
                ),
            ),
        ],
        verify: Some(entry(
            "cli",
            &format!(
                "aws bedrock-agentcore-control get-agent-runtime --region {region} \\\n\
                 \x20 --agent-runtime-id {} --query networkConfiguration",
                runtime.agent_runtime_id
            ),
        )),
        undo: Some(entry(
            "terraform",
            &format!(
                "# In the aws_bedrockagentcore_agent_runtime resource that owns {name}:\n\
                 network_configuration {{\n  network_mode = \"PUBLIC\"\n}}"
            ),
        )),
    }
}

fn shared_network_fix(
    finding: &AgentInventoryFinding,
    context: PlaybookContext<'_>,
) -> Option<AgentInventoryFixDetail> {
    let runtimes = finding
        .evidence
        .get("ungovernedRuntimes")?
        .as_array()?
        .iter()
        .filter_map(|runtime| {
            Some((
                runtime.get("arn").and_then(Value::as_str)?,
                runtime.get("name").and_then(Value::as_str)?,
            ))
        })
        .collect::<Vec<_>>();
    let (first_arn, _) = runtimes.first()?;
    let account = account_phrase(first_arn);
    let vpc = finding.resource_ref.as_str();
    let names = runtimes
        .iter()
        .map(|(_, name)| *name)
        .collect::<Vec<_>>()
        .join(", ");
    let list = runtimes
        .iter()
        .map(|(arn, _)| format!("  {{ arn = \"{arn}\" }},"))
        .collect::<Vec<_>>()
        .join("\n");
    let closures = runtimes
        .iter()
        .map(|(arn, name)| {
            fill(
                "module \"@MODULE@_closure\" {\n\
                 \x20 source = \"@SOURCE@/agentcore-runtime-closure?ref=@RELEASE@\"\n\n\
                 \x20 runtime_arn            = \"@ARN@\"\n\
                 \x20 entry_gateway_role_arn = \"@ENTRY_ROLE@\"\n\
                 }",
                &[
                    ("@MODULE@", &name_prefix(name).to_lowercase()),
                    ("@SOURCE@", MODULE_SOURCE),
                    ("@RELEASE@", release(context)),
                    ("@ARN@", arn),
                    ("@ENTRY_ROLE@", ENTRY_ROLE_FILL_IN),
                ],
            )
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    Some(AgentInventoryFixDetail {
        actor: customer(&format!(
            "Needs a change in {account} and in the HyperShell install's Terraform. HyperShell can't make it: its \
             Governor can't change runtimes or the install."
        )),
        before: Some(format!(
            "The governed private network {vpc} also carries runtimes HyperShell doesn't govern: {names}. Govern \
             them as below, or move them to another network. Once governed, anything that starts them directly is \
             refused and must start them through HyperShell."
        )),
        playbook: vec![
            step(
                "terraform",
                "Add the runtimes to the HyperShell entry gateway",
                &format!(
                    "# In the HyperShell install configuration; keep the runtimes already listed, then apply.\n\
                     governed_runtimes = [\n{list}\n]"
                ),
            ),
            step(
                "terraform",
                "Allow only the entry gateway to start them",
                &format!(
                    "{closures}\n\n# In each resource that owns one of them, let the run token through:\n\
                     # request_header_allowlist = [\"{RUN_TOKEN_HEADER}\"]"
                ),
            ),
        ],
        verify: Some(entry(
            "note",
            "Scan now. The finding closes once every runtime in the network is governed.",
        )),
        undo: Some(entry(
            "note",
            "Remove the runtimes from governed_runtimes, remove the closure modules, and apply.",
        )),
    })
}

fn gateway_authorizer_fix(gateway: &AgentInventoryGateway) -> AgentInventoryFixDetail {
    let arn = gateway.gateway_arn.as_str();
    let name = gateway.name.as_str();
    let region = region(arn);
    let require = "Require IAM sign-in on the gateway";
    AgentInventoryFixDetail {
        actor: customer(&format!(
            "Needs a change in {}. HyperShell can't make it: its Governor can't change this gateway's sign-in.",
            account_phrase(arn)
        )),
        before: Some(format!(
            "After this, callers of {name} must sign their requests with IAM and need \
             bedrock-agentcore:InvokeGateway on it; unsigned calls are refused. Give your callers that permission \
             first (step 2)."
        )),
        playbook: vec![
            step(
                "terraform",
                require,
                &format!(
                    "# In the aws_bedrockagentcore_gateway resource that owns {name}:\n\
                     authorizer_type = \"AWS_IAM\""
                ),
            ),
            step(
                "console",
                require,
                &format!(
                    "Amazon Bedrock AgentCore → Gateways → {name} → Edit → Inbound auth → IAM"
                ),
            ),
            step(
                "policy",
                "Let your callers call it",
                &serde_json::to_string_pretty(&json!({
                    "Version": "2012-10-17",
                    "Statement": [{
                        "Effect": "Allow",
                        "Action": "bedrock-agentcore:InvokeGateway",
                        "Resource": arn
                    }]
                }))
                .expect("a JSON value serializes"),
            ),
        ],
        verify: Some(entry(
            "cli",
            &format!(
                "aws bedrock-agentcore-control get-gateway --region {region} \\\n\
                 \x20 --gateway-identifier {} --query authorizerType",
                gateway.gateway_id
            ),
        )),
        undo: Some(entry(
            "terraform",
            &format!(
                "# In the aws_bedrockagentcore_gateway resource that owns {name}:\n\
                 authorizer_type = \"NONE\""
            ),
        )),
    }
}

fn gateway_interceptor_fix(
    gateway: &AgentInventoryGateway,
    expected_interceptor: &str,
) -> AgentInventoryFixDetail {
    let arn = gateway.gateway_arn.as_str();
    let name = gateway.name.as_str();
    let region = region(arn);
    let attach = "Attach HyperShell's request check";
    AgentInventoryFixDetail {
        actor: customer(&format!(
            "Needs a change in {}. HyperShell can't make it: its Governor can't change this gateway.",
            account_phrase(arn)
        )),
        before: Some(format!(
            "Puts HyperShell's request check in front of {name}, so calls HyperShell doesn't allow are refused. If \
             {name} belongs to the HyperShell install, apply the install again instead; that restores the check. \
             The gateway's role needs lambda:InvokeFunction on the check (step 2)."
        )),
        playbook: vec![
            step(
                "terraform",
                attach,
                &format!(
                    "# In the aws_bedrockagentcore_gateway resource that owns {name}:\n\
                     interceptor_configuration {{\n\
                     \x20 interception_points = [\"REQUEST\"]\n\n\
                     \x20 interceptor {{\n\
                     \x20   lambda {{\n\
                     \x20     arn = \"{expected_interceptor}\"\n\
                     \x20   }}\n\
                     \x20 }}\n\n\
                     \x20 input_configuration {{\n\
                     \x20   pass_request_headers = true\n\
                     \x20 }}\n\
                     }}"
                ),
            ),
            step(
                "policy",
                "Let the gateway's role call the check",
                &serde_json::to_string_pretty(&json!({
                    "Version": "2012-10-17",
                    "Statement": [{
                        "Effect": "Allow",
                        "Action": "lambda:InvokeFunction",
                        "Resource": expected_interceptor
                    }]
                }))
                .expect("a JSON value serializes"),
            ),
        ],
        verify: Some(entry(
            "cli",
            &format!(
                "aws bedrock-agentcore-control get-gateway --region {region} \\\n\
                 \x20 --gateway-identifier {} --query interceptorConfigurations",
                gateway.gateway_id
            ),
        )),
        undo: Some(entry(
            "note",
            "Remove the interceptor_configuration block and apply.",
        )),
    }
}

fn gateway_enforcement_fix(
    gateway: &AgentInventoryGateway,
    engine: &str,
) -> AgentInventoryFixDetail {
    let arn = gateway.gateway_arn.as_str();
    let name = gateway.name.as_str();
    let region = region(arn);
    let enforce = "Enforce the gateway's tool policy";
    AgentInventoryFixDetail {
        actor: customer(&format!(
            "Needs a change in {}. HyperShell can't make it: its Governor can't change this gateway.",
            account_phrase(arn)
        )),
        before: Some(format!(
            "Tool calls through {name} that the policy denies start failing instead of only being logged. Review \
             the logged decisions first so no call your agents need is denied."
        )),
        playbook: vec![
            step(
                "terraform",
                enforce,
                &format!(
                    "# In the aws_bedrockagentcore_gateway resource that owns {name}:\n\
                     policy_engine_configuration {{\n\
                     \x20 arn  = \"{engine}\"\n\
                     \x20 mode = \"ENFORCE\"\n\
                     }}"
                ),
            ),
            step(
                "console",
                enforce,
                &format!("Amazon Bedrock AgentCore → Gateways → {name} → Edit → Policy → Enforce"),
            ),
        ],
        verify: Some(entry(
            "cli",
            &format!(
                "aws bedrock-agentcore-control get-gateway --region {region} \\\n\
                 \x20 --gateway-identifier {} --query policyEngineConfiguration",
                gateway.gateway_id
            ),
        )),
        undo: Some(entry(
            "terraform",
            &format!(
                "# In the aws_bedrockagentcore_gateway resource that owns {name}:\n\
                 policy_engine_configuration {{\n\
                 \x20 arn  = \"{engine}\"\n\
                 \x20 mode = \"LOG_ONLY\"\n\
                 }}"
            ),
        )),
    }
}

fn policy_enforcement_fix(policy_arn: &str) -> Option<AgentInventoryFixDetail> {
    // arn:<partition>:bedrock-agentcore:<region>:<account>:policy-engine/<engine>/policy/<policy>
    let resource = policy_arn.splitn(6, ':').nth(5)?;
    let mut parts = resource.split('/');
    let (Some("policy-engine"), Some(engine), Some("policy"), Some(policy), None) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) else {
        return None;
    };
    let region = region(policy_arn);
    let command = |mode: &str| {
        format!(
            "aws bedrock-agentcore-control update-policy --region {region} \\\n\
             \x20 --policy-engine-id {engine} --policy-id {policy} \\\n\
             \x20 --enforcement-mode {mode}"
        )
    };
    Some(AgentInventoryFixDetail {
        actor: customer(&format!(
            "Needs a change in {}. HyperShell can't make it: its Governor can't change policies.",
            account_phrase(policy_arn)
        )),
        before: Some(
            "Calls this policy denies start failing instead of only being logged. Review the logged decisions \
             first so no call your agents need is denied."
                .to_owned(),
        ),
        playbook: vec![step("cli", "Enforce the policy", &command("ACTIVE"))],
        verify: Some(entry(
            "cli",
            &format!(
                "aws bedrock-agentcore-control get-policy --region {region} \\\n\
                 \x20 --policy-engine-id {engine} --policy-id {policy} --query enforcementMode"
            ),
        )),
        undo: Some(entry("cli", &command("LOG_ONLY"))),
    })
}

fn provisioner_network_fix(inventory: &AgentInventory) -> AgentInventoryFixDetail {
    let account = inventory
        .runtimes
        .first()
        .map(|runtime| runtime.agent_runtime_arn.as_str())
        .or_else(|| {
            inventory
                .gateways
                .first()
                .map(|gateway| gateway.gateway_arn.as_str())
        })
        .map_or_else(
            || "the AWS account where HyperShell is installed".to_owned(),
            account_phrase,
        );
    AgentInventoryFixDetail {
        actor: customer(&format!(
            "Needs a change in the HyperShell install's Terraform, in {account}. HyperShell can't make it: its \
             Governor can't change its own network."
        )),
        before: Some(
            "Puts connection setup in private subnets with no internet route, so it reaches only its AWS endpoints \
             (KMS, AgentCore, Secrets Manager and Logs). The install creates those endpoints, unless you list ones \
             the network already has under existing_endpoints."
                .to_owned(),
        ),
        playbook: vec![step(
            "terraform",
            "Put connection setup in private subnets",
            "# In the HyperShell install configuration, then apply:\n\
             connection_provisioner_network = {\n\
             \x20 subnet_ids = [\"<private subnet ID with no internet route>\"]\n\
             }\n\
             require_restricted_provisioner_network = true",
        )],
        verify: Some(entry(
            "note",
            "Scan now. The finding closes once the install reports a restricted network.",
        )),
        undo: Some(entry(
            "terraform",
            "# In the HyperShell install configuration, then apply:\n\
             connection_provisioner_network         = null\n\
             require_restricted_provisioner_network = false",
        )),
    }
}

fn gateway<'a>(inventory: &'a AgentInventory, arn: &str) -> Option<&'a AgentInventoryGateway> {
    inventory
        .gateways
        .iter()
        .find(|gateway| gateway.gateway_arn == arn)
}

fn customer(text: &str) -> AgentInventoryFixActor {
    AgentInventoryFixActor {
        kind: "customer".to_owned(),
        text: text.to_owned(),
    }
}

fn step(kind: &str, title: &str, text: &str) -> AgentInventoryFixStep {
    AgentInventoryFixStep {
        kind: AgentInventoryFixEntryKind(kind.to_owned()),
        title: title.to_owned(),
        text: text.to_owned(),
    }
}

fn entry(kind: &str, text: &str) -> AgentInventoryFixEntry {
    AgentInventoryFixEntry {
        kind: AgentInventoryFixEntryKind(kind.to_owned()),
        text: text.to_owned(),
    }
}

fn fill(template: &str, values: &[(&str, &str)]) -> String {
    values
        .iter()
        .fold(template.to_owned(), |text, (token, value)| {
            text.replace(token, value)
        })
}

fn release(context: PlaybookContext<'_>) -> &str {
    context
        .release
        .filter(|release| !release.trim().is_empty())
        .unwrap_or(RELEASE_FILL_IN)
}

fn arn_field(arn: &str, index: usize) -> Option<&str> {
    arn.split(':').nth(index).filter(|field| !field.is_empty())
}

fn region(arn: &str) -> String {
    arn_field(arn, 3).map_or_else(|| "<region>".to_owned(), ToOwned::to_owned)
}

fn account_id(arn: &str) -> String {
    arn_field(arn, 4).map_or_else(|| "<account ID>".to_owned(), ToOwned::to_owned)
}

fn account_phrase(arn: &str) -> String {
    arn_field(arn, 4).map_or_else(
        || "the AWS account that owns it".to_owned(),
        |account| format!("AWS account {account}"),
    )
}

/// A name the agent kit accepts as a prefix and Terraform accepts as an identifier: letters, digits and
/// single interior underscores, starting with a letter, at most 39 characters.
fn name_prefix(name: &str) -> String {
    let mut prefix = String::new();
    for character in name.chars() {
        if character.is_ascii_alphanumeric() {
            if prefix.is_empty() && !character.is_ascii_alphabetic() {
                prefix.push_str("agent_");
            }
            prefix.push(character);
        } else if !prefix.is_empty() && !prefix.ends_with('_') {
            prefix.push('_');
        }
    }
    let mut prefix = prefix.trim_end_matches('_').to_owned();
    if prefix.is_empty() {
        prefix.push_str("agent");
    }
    prefix.truncate(39);
    prefix.trim_end_matches('_').to_owned()
}

#[cfg(test)]
mod tests;
