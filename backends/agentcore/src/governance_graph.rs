use crate::fix_playbook::{PlaybookContext, harness_start_fix, native_fix};
use aws_lc_rs::digest::{SHA256, digest};
use hypershell_governor_core::{
    generated::{
        AgentInventory, AgentInventoryAgentCoreResource, AgentInventoryEdgeGovernance,
        AgentInventoryGateway, AgentInventoryGatewayInterceptorSlot,
        AgentInventoryGovernanceBackend, AgentInventoryGovernanceCapability,
        AgentInventoryGovernanceControl, AgentInventoryGovernanceEdge,
        AgentInventoryGovernanceGraph, AgentInventoryGovernanceGraphStatus,
        AgentInventoryGovernanceGraphValidationError, AgentInventoryGovernanceIdentity,
        AgentInventoryGovernanceNode, AgentInventoryNeutralFinding, AgentInventoryRuntime,
    },
    governance_graph::{GovernanceGraphError, validate_governance_graph},
};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};

const ADMISSION: &str = "admission";
const EVIDENCE_COLLECTION: &str = "evidenceCollection";
const IDENTITY_ATTRIBUTION: &str = "identityAttribution";
const INSTANCE_INVENTORY: &str = "instanceInventory";
const NETWORK_EGRESS: &str = "networkEgress";
const TOOL_REQUESTS: &str = "toolRequests";

pub fn attach_governance_graph(inventory: &mut AgentInventory) {
    attach_governance_graph_with_release(inventory, None);
}

/// Attaches the graph, with fix playbooks that reference the published modules of `release` (the Governor's
/// own release) or a marked fill-in when it is not known.
pub fn attach_governance_graph_with_release(inventory: &mut AgentInventory, release: Option<&str>) {
    let graph = build_governance_graph(inventory, PlaybookContext { release });
    let validation = validate_governance_graph(&graph);
    let mut driver_detail = object(json!({
        "agentcore": {
            "browsers": &inventory.browsers,
            "codeInterpreters": &inventory.code_interpreters,
            "credentialProviders": &inventory.credential_providers,
            "findings": &inventory.findings,
            "gateways": &inventory.gateways,
            "harnesses": &inventory.harnesses,
            "inferenceAccess": &inventory.inference_access,
            "memories": &inventory.memories,
            "policyEngines": &inventory.policy_engines,
            "runtimes": &inventory.runtimes,
            "workloadIdentities": &inventory.workload_identities
        }
    }));
    if let Err(error) = validation {
        let (kind, reference_id) = validation_error_detail(&error);
        let reason = format!(
            "The governance graph was withheld after validation found {kind}: {reference_id}."
        );
        inventory.graph = None;
        inventory.graph_status = Some(AgentInventoryGovernanceGraphStatus {
            status: "withheld".to_owned(),
            reason: Some(reason.clone()),
            validation_error: Some(AgentInventoryGovernanceGraphValidationError {
                kind: kind.to_owned(),
                reference_id: reference_id.to_owned(),
            }),
        });
        driver_detail
            .get_mut("agentcore")
            .and_then(Value::as_object_mut)
            .expect("AgentCore driver detail is an object")
            .insert(
                "governanceGraph".to_owned(),
                json!({ "status": "withheld", "reason": reason }),
            );
    } else {
        inventory.graph = Some(graph);
        inventory.graph_status = Some(AgentInventoryGovernanceGraphStatus {
            status: "reported".to_owned(),
            reason: None,
            validation_error: None,
        });
    }
    inventory.driver_detail = driver_detail;
}

fn validation_error_detail(error: &GovernanceGraphError) -> (&'static str, &str) {
    match error {
        GovernanceGraphError::DuplicateCapability(id) => ("duplicate capability", id),
        GovernanceGraphError::DuplicateEdgeId(id) => ("duplicate edge ID", id),
        GovernanceGraphError::DuplicateNodeId(id) => ("duplicate node ID", id),
        GovernanceGraphError::MissingCheckNode(id) => ("missing check-node reference", id),
        GovernanceGraphError::MissingNode(id) => ("missing node", id),
        GovernanceGraphError::CheckNodeIsNotControl(id) => {
            ("check-node reference that does not name a control", id)
        }
        GovernanceGraphError::CheckStateMismatch(id) => ("edge and control state mismatch", id),
        GovernanceGraphError::UnexpectedCheckNode(id) => ("unexpected check-node reference", id),
        GovernanceGraphError::ControlNodeHasNoState(id) => ("control node without a state", id),
        GovernanceGraphError::InstanceHasNoAgent(id) => ("instance without exactly one agent", id),
        GovernanceGraphError::FindingCapabilityMissing(id) => {
            ("finding with a missing capability", id)
        }
        GovernanceGraphError::FindingForNotApplicableCapability(id) => {
            ("finding for a not-applicable capability", id)
        }
    }
}

fn build_governance_graph(
    inventory: &AgentInventory,
    context: PlaybookContext<'_>,
) -> AgentInventoryGovernanceGraph {
    let evidence_missing = inventory
        .findings
        .iter()
        .any(|finding| finding.code.ends_with("evidence-missing"));
    let mut graph = AgentInventoryGovernanceGraph {
        backend: AgentInventoryGovernanceBackend {
            type_: "agentcore".to_owned(),
            name: "AgentCore".to_owned(),
        },
        capabilities: vec![
            capability(
                INSTANCE_INVENTORY,
                "notReported",
                "The backend does not list runtime or harness sessions.",
            ),
            capability(
                ADMISSION,
                "supported",
                "Start paths and their checks are reported.",
            ),
            capability(
                TOOL_REQUESTS,
                "supported",
                "Tool gateways and request controls are reported.",
            ),
            capability(
                NETWORK_EGRESS,
                "notReported",
                "Runtime network placement is reported, but general egress enforcement is not.",
            ),
            capability(
                IDENTITY_ATTRIBUTION,
                "supported",
                "Execution and workload identities are reported when available.",
            ),
            capability(
                EVIDENCE_COLLECTION,
                if evidence_missing {
                    "notReported"
                } else {
                    "supported"
                },
                if evidence_missing {
                    "At least one discovery read could not be completed."
                } else {
                    "All configured discovery reads completed."
                },
            ),
        ],
        nodes: Vec::new(),
        edges: Vec::new(),
        findings: Vec::new(),
    };
    let mut native_to_node = HashMap::new();
    let mut gateway_request_controls = HashMap::new();
    let governed_entry_runtime_arns = inventory
        .gateways
        .iter()
        .filter(|gateway| request_control_state(gateway).0 == "enforced")
        .flat_map(|gateway| &gateway.targets)
        .filter_map(|target| {
            target
                .detail
                .as_ref()
                .and_then(|detail| detail.runtime_arn.as_deref())
        })
        .collect::<HashSet<_>>();

    graph.nodes.push(control_node(
        "control:inventory",
        "Inventory evidence",
        "Discovery coverage",
        if evidence_missing {
            "notChecked"
        } else {
            "enforced"
        },
        "Reports whether the driver completed its configured discovery reads.",
        None,
    ));
    native_to_node.insert("inventory".to_owned(), "control:inventory".to_owned());

    let harness_environment_runtime_arns = inventory
        .harnesses
        .iter()
        .flatten()
        .filter_map(|harness| harness.environment.as_ref()?.runtime_arn.as_deref())
        .collect::<HashSet<_>>();
    let harness_environment_runtime_ids = inventory
        .harnesses
        .iter()
        .flatten()
        .filter_map(|harness| harness.environment.as_ref()?.runtime_id.as_deref())
        .collect::<HashSet<_>>();

    for harness in inventory.harnesses.iter().flatten() {
        let Some(environment) = harness.environment.as_ref() else {
            continue;
        };
        let dependency_id = format!("dependency:harness:{}:environment", harness.harness_id);
        let runtime = inventory.runtimes.iter().find(|runtime| {
            environment.runtime_arn.as_deref() == Some(runtime.agent_runtime_arn.as_str())
                || environment.runtime_id.as_deref() == Some(runtime.agent_runtime_id.as_str())
        });
        graph.nodes.push(AgentInventoryGovernanceNode {
            id: dependency_id.clone(),
            role: "dependency".to_owned(),
            display_name: environment
                .runtime_name
                .clone()
                .or_else(|| environment.runtime_id.clone())
                .unwrap_or_else(|| "Managed runtime".to_owned()),
            native_kind: "Managed runtime environment".to_owned(),
            status: runtime.map(|runtime| runtime.status.clone()),
            identity: None,
            control: None,
            native_ref: environment.runtime_arn.clone(),
            native_detail: object(json!({
                "type": environment.type_,
                "runtimeId": environment.runtime_id
            })),
        });
        if let Some(runtime_arn) = environment.runtime_arn.as_ref() {
            native_to_node.insert(runtime_arn.clone(), dependency_id);
        }
    }

    for workload_identity in &inventory.workload_identities {
        ensure_attested_identity(
            &mut graph,
            &mut native_to_node,
            &workload_identity.workload_identity_arn,
            &workload_identity.name,
            "Workload identity",
            "The backend reports this workload identity.",
        );
    }

    for runtime in &inventory.runtimes {
        if harness_environment_runtime_arns.contains(runtime.agent_runtime_arn.as_str())
            || harness_environment_runtime_ids.contains(runtime.agent_runtime_id.as_str())
        {
            continue;
        }
        let agent_id = format!("agent:runtime:{}", runtime.agent_runtime_id);
        let caller_id = format!("caller:runtime:{}", runtime.agent_runtime_id);
        let boundary_id = format!("control:runtime:{}:start", runtime.agent_runtime_id);
        graph.nodes.push(AgentInventoryGovernanceNode {
            id: agent_id.clone(),
            role: "agent".to_owned(),
            display_name: runtime.agent_runtime_name.clone(),
            native_kind: "AgentCore runtime".to_owned(),
            status: Some(runtime.status.clone()),
            identity: (runtime.execution_role_arn.is_some()
                || runtime.workload_identity_arn.is_some())
            .then(|| {
                identity(
                    "attested",
                    "The runtime executes with a backend-reported identity.",
                )
            }),
            control: None,
            native_ref: Some(runtime.agent_runtime_arn.clone()),
            native_detail: object(json!({
                "version": runtime.agent_runtime_version,
                "authorizerType": runtime.authorizer_type,
                "networkMode": runtime.network.as_ref().map(|network| &network.mode),
                "endpoints": runtime_endpoint_facts(runtime)
            })),
        });
        native_to_node.insert(runtime.agent_runtime_arn.clone(), agent_id.clone());
        graph.nodes.push(node(
            &caller_id,
            "caller",
            &format!("Starts {}", runtime.agent_runtime_name),
            "Caller set",
            None,
            None,
        ));
        let boundary_state = resource_policy_state(runtime.resource_policy.caller_restricted);
        let start_state = direct_start_state(
            runtime.resource_policy.caller_restricted,
            governed_entry_runtime_arns.contains(runtime.agent_runtime_arn.as_str()),
        );
        graph.nodes.push(control_node(
            &boundary_id,
            "Runtime start boundary",
            "Resource policy",
            boundary_state,
            if runtime.resource_policy.caller_restricted {
                "The runtime resource policy restricts direct starts."
            } else {
                "The runtime resource policy does not restrict direct starts."
            },
            None,
        ));

        graph.edges.push(edge(
            format!("edge:{caller_id}:{agent_id}:starts"),
            &caller_id,
            &agent_id,
            "starts",
            start_state,
            (start_state == "enforced").then_some(boundary_id.as_str()),
            "The direct runtime start path.",
        ));

        if let Some(execution_role_arn) = runtime.execution_role_arn.as_ref() {
            let execution_identity_id = ensure_attested_identity(
                &mut graph,
                &mut native_to_node,
                execution_role_arn,
                "Runtime execution identity",
                "Execution role",
                "The runtime configuration names this execution identity.",
            );
            graph.edges.push(edge(
                format!("edge:{agent_id}:{execution_identity_id}:identity"),
                &agent_id,
                &execution_identity_id,
                "runsAsIdentity",
                "notApplicable",
                None,
                "Identity attribution is data, not a governance boundary.",
            ));
        }

        if let Some(workload_identity_arn) = runtime.workload_identity_arn.as_ref()
            && let Some(identity_id) = native_to_node.get(workload_identity_arn)
        {
            graph.edges.push(edge(
                format!("edge:{agent_id}:{identity_id}:workload-identity"),
                &agent_id,
                identity_id,
                "runsAsIdentity",
                "notApplicable",
                None,
                "The backend reports this workload identity relationship.",
            ));
        }

        if let Some(inference) = runtime.inference.as_ref() {
            for endpoint in &inference.endpoints {
                let endpoint_key = stable_id_component(&[Some(endpoint.variable_name.as_str())]);
                let dependency_id = format!(
                    "dependency:runtime:{}:model:{endpoint_key}",
                    runtime.agent_runtime_id
                );
                graph.nodes.push(AgentInventoryGovernanceNode {
                    id: dependency_id.clone(),
                    role: "dependency".to_owned(),
                    display_name: endpoint
                        .host
                        .clone()
                        .unwrap_or_else(|| endpoint.variable_name.clone()),
                    native_kind: "Model endpoint".to_owned(),
                    status: None,
                    identity: None,
                    control: None,
                    native_ref: None,
                    native_detail: object(json!({
                        "variableName": endpoint.variable_name,
                        "host": endpoint.host
                    })),
                });
                graph.edges.push(dependency_edge(
                    format!("edge:{agent_id}:{dependency_id}:depends"),
                    &agent_id,
                    &dependency_id,
                    "model",
                    "Dependency linkage is data, not a governance boundary.",
                ));
            }
        }
    }

    for gateway in &inventory.gateways {
        let is_entry = gateway.targets.iter().any(|target| {
            target
                .detail
                .as_ref()
                .and_then(|detail| detail.runtime_arn.as_ref())
                .is_some()
        });
        let gateway_id = format!("gateway:{}", gateway.gateway_id);
        graph.nodes.push(AgentInventoryGovernanceNode {
            id: gateway_id.clone(),
            role: if is_entry { "entry" } else { "toolGateway" }.to_owned(),
            display_name: gateway.name.clone(),
            native_kind: if is_entry {
                "AgentCore entry gateway"
            } else {
                "AgentCore tool gateway"
            }
            .to_owned(),
            status: Some(gateway.status.clone()),
            identity: None,
            control: None,
            native_ref: Some(gateway.gateway_arn.clone()),
            native_detail: gateway_detail(gateway),
        });
        native_to_node.insert(gateway.gateway_arn.clone(), gateway_id.clone());
        if let Some(identity_id) = gateway
            .workload_identity_arn
            .as_ref()
            .and_then(|arn| native_to_node.get(arn))
        {
            graph.edges.push(edge(
                format!("edge:{gateway_id}:{identity_id}:workload-identity"),
                &gateway_id,
                identity_id,
                "runsAsIdentity",
                "notApplicable",
                None,
                "The backend reports this workload identity relationship.",
            ));
        }

        let (request_state, request_note) = request_control_state(gateway);
        let request_control_id = format!("control:gateway:{}:request", gateway.gateway_id);
        let request_slot = gateway
            .interceptor_slots
            .as_ref()
            .map(|slots| &slots.request);
        let (request_slot_state, request_slot_note) = slot_control_state(request_slot);
        let request_node = slot_control_node(
            &request_control_id,
            "Request check",
            request_slot,
            request_slot_state,
            request_slot_note,
        );
        let request_native_ref = request_node.native_ref.clone();
        graph.nodes.push(request_node);
        if let Some(native_ref) = request_native_ref {
            native_to_node.insert(native_ref, request_control_id.clone());
        }
        gateway_request_controls.insert(gateway.gateway_arn.as_str(), request_control_id.clone());
        let mut request_slot_edge = edge(
            format!("edge:{request_control_id}:{gateway_id}:control"),
            &request_control_id,
            &gateway_id,
            "controls",
            request_slot_state,
            check_for_state(request_slot_state, &request_control_id),
            request_slot_note,
        );
        request_slot_edge
            .detail
            .insert("slot".to_owned(), Value::String("request".to_owned()));
        graph.edges.push(request_slot_edge);

        let response_control_id = format!("control:gateway:{}:response", gateway.gateway_id);
        let response_slot = gateway
            .interceptor_slots
            .as_ref()
            .map(|slots| &slots.response);
        let (response_state, response_note) = slot_control_state(response_slot);
        graph.nodes.push(slot_control_node(
            &response_control_id,
            "Response check",
            response_slot,
            response_state,
            response_note,
        ));
        let mut response_slot_edge = edge(
            format!("edge:{response_control_id}:{gateway_id}:control"),
            &response_control_id,
            &gateway_id,
            "controls",
            response_state,
            check_for_state(response_state, &response_control_id),
            response_note,
        );
        response_slot_edge
            .detail
            .insert("slot".to_owned(), Value::String("response".to_owned()));
        graph.edges.push(response_slot_edge);

        let (policy_state, policy_note) = policy_control_state(gateway);
        let policy_control_id = format!("control:gateway:{}:policy", gateway.gateway_id);
        let policy_native_ref = gateway
            .policy_engine
            .as_ref()
            .map(|policy| policy.arn.clone());
        let mut policy_control = control_node(
            &policy_control_id,
            "Gateway policy",
            "Policy engine",
            policy_state,
            policy_note,
            policy_native_ref.clone(),
        );
        if let Some(engine) = inventory
            .policy_engines
            .iter()
            .find(|engine| policy_native_ref.as_deref() == Some(engine.policy_engine_arn.as_str()))
            && !engine.policies.is_empty()
        {
            let policies = engine
                .policies
                .iter()
                .map(|policy| format!("{} ({})", policy.name, policy.enforcement_mode))
                .collect::<Vec<_>>();
            policy_control
                .native_detail
                .insert("policies".to_owned(), json!(policies));
        }
        graph.nodes.push(policy_control);
        if let Some(native_ref) = policy_native_ref {
            native_to_node.insert(native_ref, policy_control_id.clone());
        }
        graph.edges.push(edge(
            format!("edge:{policy_control_id}:{gateway_id}:control"),
            &policy_control_id,
            &gateway_id,
            "controls",
            policy_state,
            check_for_state(policy_state, &policy_control_id),
            policy_note,
        ));

        if is_entry {
            let caller_id = format!("caller:gateway:{}", gateway.gateway_id);
            graph.nodes.push(node(
                &caller_id,
                "caller",
                &format!("Starts {}", gateway.name),
                "Caller set",
                None,
                None,
            ));
            graph.edges.push(edge(
                format!("edge:{caller_id}:{gateway_id}:starts"),
                &caller_id,
                &gateway_id,
                "starts",
                request_state,
                check_for_state(request_state, &request_control_id),
                request_note,
            ));
        }

        let mut started_runtime_ids = HashSet::new();
        for target in &gateway.targets {
            let target_id = format!("target:{}:{}", gateway.gateway_id, target.target_id);
            let native_ref = format!("{}/target/{}", gateway.gateway_arn, target.target_id);
            graph.nodes.push(AgentInventoryGovernanceNode {
                id: target_id.clone(),
                role: "toolTarget".to_owned(),
                display_name: target.name.clone(),
                native_kind: target.target_type.clone(),
                status: Some(target.status.clone()),
                identity: None,
                control: None,
                native_ref: Some(native_ref.clone()),
                native_detail: object(json!({
                    "kind": target.detail.as_ref().map(|detail| &detail.kind),
                    "toolCount": target.tool_count
                })),
            });
            native_to_node.insert(native_ref, target_id.clone());
            graph.edges.push(edge(
                format!("edge:{gateway_id}:{target_id}:targets"),
                &gateway_id,
                &target_id,
                "targets",
                request_state,
                check_for_state(request_state, &request_control_id),
                request_note,
            ));
            if let Some(runtime_arn) = target
                .detail
                .as_ref()
                .and_then(|detail| detail.runtime_arn.as_ref())
                && let Some(runtime_id) = native_to_node.get(runtime_arn)
                && started_runtime_ids.insert(runtime_id.clone())
            {
                let boundary_id = runtime_arn
                    .rsplit('/')
                    .next()
                    .map(|id| format!("control:runtime:{id}:start"));
                let boundary_state = inventory
                    .runtimes
                    .iter()
                    .find(|runtime| runtime.agent_runtime_arn == *runtime_arn)
                    .map_or("notChecked", |runtime| {
                        resource_policy_state(runtime.resource_policy.caller_restricted)
                    });
                graph.edges.push(edge(
                    format!("edge:{gateway_id}:{runtime_id}:starts"),
                    &gateway_id,
                    runtime_id,
                    "starts",
                    boundary_state,
                    boundary_id
                        .as_deref()
                        .and_then(|id| check_for_state(boundary_state, id)),
                    "The entry gateway starts this runtime.",
                ));
            }
        }
    }

    for runtime in &inventory.runtimes {
        let runtime_id = format!("agent:runtime:{}", runtime.agent_runtime_id);
        for gateway_arn in &runtime.tool_gateway_arns {
            if let Some(gateway_id) = native_to_node.get(gateway_arn)
                && let Some(control_id) = gateway_request_controls.get(gateway_arn.as_str())
            {
                let gateway = inventory
                    .gateways
                    .iter()
                    .find(|gateway| gateway.gateway_arn == *gateway_arn);
                let (state, note) = gateway.map_or(
                    ("notChecked", "No request check evidence was reported."),
                    request_control_state,
                );
                graph.edges.push(edge(
                    format!("edge:{runtime_id}:{gateway_id}:tools"),
                    &runtime_id,
                    gateway_id,
                    "reachesToolsVia",
                    state,
                    check_for_state(state, control_id),
                    note,
                ));
            }
        }
    }

    if let Some(harnesses) = inventory.harnesses.as_ref() {
        for harness in harnesses {
            let agent_id = format!("agent:harness:{}", harness.harness_id);
            let caller_id = format!("caller:harness:{}", harness.harness_id);
            graph.nodes.push(AgentInventoryGovernanceNode {
                id: agent_id.clone(),
                role: "agent".to_owned(),
                display_name: harness.harness_name.clone(),
                native_kind: "AgentCore harness".to_owned(),
                status: Some(harness.status.clone()),
                identity: Some(identity(
                    "attested",
                    "The harness configuration names its execution identity.",
                )),
                control: None,
                native_ref: Some(harness.harness_arn.clone()),
                native_detail: object(json!({ "version": harness.harness_version })),
            });
            native_to_node.insert(harness.harness_arn.clone(), agent_id.clone());
            graph.nodes.push(node(
                &caller_id,
                "caller",
                &format!("Starts {}", harness.harness_name),
                "Caller set",
                None,
                None,
            ));
            graph.edges.push(edge(
                format!("edge:{caller_id}:{agent_id}:starts"),
                &caller_id,
                &agent_id,
                "starts",
                "bypass",
                None,
                "The backend reports no harness start boundary.",
            ));

            let identity_id = ensure_attested_identity(
                &mut graph,
                &mut native_to_node,
                &harness.execution_role_arn,
                "Harness execution identity",
                "Execution role",
                "The harness configuration names this execution identity.",
            );
            graph.edges.push(edge(
                format!("edge:{agent_id}:{identity_id}:identity"),
                &agent_id,
                &identity_id,
                "runsAsIdentity",
                "notApplicable",
                None,
                "Identity attribution is data, not a governance boundary.",
            ));

            // The harness runs in its environment's runtime, which isn't drawn, so it owns that runtime's workload
            // identity (matched by exact ARN).
            if let Some(identity_id) = harness
                .environment
                .as_ref()
                .and_then(|environment| {
                    inventory.runtimes.iter().find(|runtime| {
                        environment.runtime_arn.as_deref()
                            == Some(runtime.agent_runtime_arn.as_str())
                            || environment.runtime_id.as_deref()
                                == Some(runtime.agent_runtime_id.as_str())
                    })
                })
                .and_then(|runtime| runtime.workload_identity_arn.as_ref())
                .and_then(|arn| native_to_node.get(arn))
            {
                graph.edges.push(edge(
                    format!("edge:{agent_id}:{identity_id}:workload-identity"),
                    &agent_id,
                    identity_id,
                    "runsAsIdentity",
                    "notApplicable",
                    None,
                    "The backend reports this workload identity relationship.",
                ));
            }

            if harness.environment.is_some() {
                let dependency_id =
                    format!("dependency:harness:{}:environment", harness.harness_id);
                graph.edges.push(dependency_edge(
                    format!("edge:{agent_id}:{dependency_id}:environment"),
                    &agent_id,
                    &dependency_id,
                    "environment",
                    "The harness runs in this managed environment.",
                ));
            }

            if let Some(model) = harness.model.as_ref() {
                let dependency_id = format!("dependency:harness:{}:model", harness.harness_id);
                graph.nodes.push(AgentInventoryGovernanceNode {
                    id: dependency_id.clone(),
                    role: "dependency".to_owned(),
                    display_name: model.model_id.clone(),
                    native_kind: format!("{} model", model.provider),
                    status: None,
                    identity: None,
                    control: None,
                    native_ref: None,
                    native_detail: object(json!({ "endpointHost": model.endpoint_host })),
                });
                graph.edges.push(dependency_edge(
                    format!("edge:{agent_id}:{dependency_id}:depends"),
                    &agent_id,
                    &dependency_id,
                    "model",
                    "Dependency linkage is data, not a governance boundary.",
                ));
            }

            if let Some(memory_arn) = harness
                .memory
                .as_ref()
                .and_then(|memory| memory.memory_arn.as_deref())
            {
                let memory_id = referenced_resource_node(
                    &mut graph,
                    &mut native_to_node,
                    memory_arn,
                    "Memory",
                    inventory.memories.as_deref(),
                );
                depend_once(&mut graph, &agent_id, &memory_id, "memory");
            }

            let mut tool_key_occurrences = HashMap::new();
            for tool in &harness.tools {
                let tool_key_base = stable_tool_id_component(
                    tool.type_.as_str(),
                    tool.resource_arn.as_deref(),
                    tool.name.as_deref(),
                    tool.endpoint_host.as_deref(),
                );
                let occurrence = tool_key_occurrences
                    .entry(tool_key_base.clone())
                    .and_modify(|count| *count += 1)
                    .or_insert(0);
                let tool_key = if *occurrence == 0 {
                    tool_key_base
                } else {
                    format!("{tool_key_base}:{occurrence}")
                };
                if let Some(resource_arn) = tool.resource_arn.as_ref()
                    && let Some(gateway_id) = native_to_node.get(resource_arn)
                    && let Some(control_id) = gateway_request_controls.get(resource_arn.as_str())
                {
                    let gateway = inventory
                        .gateways
                        .iter()
                        .find(|gateway| gateway.gateway_arn == *resource_arn);
                    let (state, note) = gateway.map_or(
                        ("notChecked", "No request check evidence was reported."),
                        request_control_state,
                    );
                    graph.edges.push(edge(
                        format!("edge:{agent_id}:{gateway_id}:tool:{tool_key}"),
                        &agent_id,
                        gateway_id,
                        "reachesToolsVia",
                        state,
                        check_for_state(state, control_id),
                        note,
                    ));
                    continue;
                }
                if let Some((resource_arn, kind, resources)) =
                    tool.resource_arn.as_deref().and_then(|arn| {
                        built_in_tool(inventory, arn)
                            .map(|(kind, resources)| (arn, kind, resources))
                    })
                {
                    let tool_node = referenced_resource_node(
                        &mut graph,
                        &mut native_to_node,
                        resource_arn,
                        kind,
                        Some(resources),
                    );
                    depend_once(&mut graph, &agent_id, &tool_node, "tool");
                    continue;
                }
                let dependency_id =
                    format!("dependency:harness:{}:tool:{tool_key}", harness.harness_id);
                graph.nodes.push(AgentInventoryGovernanceNode {
                    id: dependency_id.clone(),
                    role: "dependency".to_owned(),
                    display_name: tool.name.clone().unwrap_or_else(|| tool.type_.clone()),
                    native_kind: tool.type_.clone(),
                    status: None,
                    identity: None,
                    control: None,
                    native_ref: tool.resource_arn.clone(),
                    native_detail: object(json!({ "endpointHost": tool.endpoint_host })),
                });
                graph.edges.push(dependency_edge(
                    format!("edge:{agent_id}:{dependency_id}:depends"),
                    &agent_id,
                    &dependency_id,
                    "tool",
                    "Dependency linkage is data, not a governance boundary.",
                ));
            }

            graph.findings.push(AgentInventoryNeutralFinding {
                code: "start_not_governed".to_owned(),
                capability: ADMISSION.to_owned(),
                severity: "medium".to_owned(),
                state: "open".to_owned(),
                summary: "Harness starts are not governed.".to_owned(),
                node_ids: vec![agent_id],
                fix: "Keep tool access behind governed gateways and restrict starts when the backend supports it."
                    .to_owned(),
                fix_detail: Some(harness_start_fix(harness, context)),
                evidence: object(json!({ "nativeKind": "AgentCore harness" })),
            });
        }
    }

    // A credential provider is drawn only when a tool target on the map uses it; its secret material is never read.
    for provider in inventory.credential_providers.iter().flatten() {
        let targets = provider
            .target_refs
            .iter()
            .filter_map(|target_ref| native_to_node.get(target_ref).cloned())
            .collect::<Vec<_>>();
        if targets.is_empty() {
            continue;
        }
        let provider_id = format!(
            "dependency:credential:{}",
            stable_id_component(&[Some(provider.credential_provider_arn.as_str())])
        );
        if !native_to_node.contains_key(&provider.credential_provider_arn) {
            graph.nodes.push(AgentInventoryGovernanceNode {
                id: provider_id.clone(),
                role: "dependency".to_owned(),
                display_name: provider.name.clone(),
                native_kind: credential_provider_kind(&provider.type_).to_owned(),
                status: None,
                identity: None,
                control: None,
                native_ref: Some(provider.credential_provider_arn.clone()),
                native_detail: object(json!({ "vendor": provider.vendor })),
            });
            native_to_node.insert(
                provider.credential_provider_arn.clone(),
                provider_id.clone(),
            );
        }
        for target in targets {
            depend_once(&mut graph, &target, &provider_id, "credential");
        }
    }

    for finding in &inventory.findings {
        let (code, capability, severity, summary, fix) = neutral_finding(finding.code.as_str());
        let node_id = native_to_node
            .get(&finding.resource_ref)
            .cloned()
            .unwrap_or_else(|| "control:inventory".to_owned());
        let mut evidence = finding.evidence.clone();
        evidence.insert("nativeCode".to_owned(), Value::String(finding.code.clone()));
        graph.findings.push(AgentInventoryNeutralFinding {
            code: code.to_owned(),
            capability: capability.to_owned(),
            severity: severity.to_owned(),
            state: "open".to_owned(),
            summary: summary.to_owned(),
            node_ids: vec![node_id],
            fix: fix.to_owned(),
            fix_detail: native_fix(finding, inventory, context),
            evidence,
        });
    }

    graph
}

// The gateway's routing rules and rate limits, as short facts on the gateway node. A gateway with
// none of either shows neither; an unread one has its own evidence finding.
fn gateway_detail(gateway: &AgentInventoryGateway) -> Map<String, Value> {
    let mut detail = object(json!({ "authorizerType": gateway.authorizer_type }));
    let rules = gateway
        .routing_rules
        .iter()
        .map(|rule| {
            let mut notes = Vec::new();
            if let Some(status) = rule.status.as_deref().filter(|status| *status != "ACTIVE") {
                notes.push(status.to_owned());
            }
            if rule.system == Some(true) {
                notes.push("built in".to_owned());
            }
            let mut matches = Vec::new();
            if !rule.principals.is_empty() {
                let principals = rule
                    .principals
                    .iter()
                    .map(|principal| match principal.operator.as_deref() {
                        Some(operator) => format!("{} ({operator})", principal.pattern),
                        None => principal.pattern.clone(),
                    })
                    .collect::<Vec<_>>();
                matches.push(format!("callers {}", principals.join(" or ")));
            }
            if !rule.paths.is_empty() {
                matches.push(format!("paths {}", rule.paths.join(" or ")));
            }
            if !rule.models.is_empty() {
                matches.push(format!("models {}", rule.models.join(" or ")));
            }
            let actions = rule
                .actions
                .iter()
                .map(|action| match action.kind.as_str() {
                    "routeToTarget" => format!("go to {}", action.targets.join(" or ")),
                    "configurationOverride" => "get a configuration override".to_owned(),
                    _ => "get an unrecognized action".to_owned(),
                })
                .collect::<Vec<_>>();
            format!(
                "Priority {}{}: {} {}",
                rule.priority,
                if notes.is_empty() {
                    String::new()
                } else {
                    format!(" ({})", notes.join(", "))
                },
                if matches.is_empty() {
                    "all requests".to_owned()
                } else {
                    matches.join(" and ")
                },
                actions.join(" and ")
            )
        })
        .collect::<Vec<_>>();
    if !rules.is_empty() {
        detail.insert("routingRules".to_owned(), json!(rules));
    }
    let limits = gateway
        .rate_limits
        .iter()
        .map(|limit| {
            let rates = limit
                .limits
                .iter()
                .map(|value| format!("{} {} per {}", value.rate, value.metric, value.period))
                .collect::<Vec<_>>()
                .join(" and ");
            let mut fact = if limit.dimension_keys.is_empty() {
                rates
            } else {
                format!("{rates} for each {}", limit.dimension_keys.join(" and "))
            };
            if let Some(status) = limit.status.as_deref().filter(|status| *status != "ACTIVE") {
                fact.push_str(&format!(" ({status})"));
            }
            fact
        })
        .collect::<Vec<_>>();
    if !limits.is_empty() {
        detail.insert("rateLimits".to_owned(), json!(limits));
    }
    detail
}

// The runtime's endpoints and the version each serves, as short facts on the runtime node.
fn runtime_endpoint_facts(runtime: &AgentInventoryRuntime) -> Vec<String> {
    runtime
        .endpoints
        .iter()
        .map(|endpoint| match endpoint.live_version.as_deref() {
            Some(version) => format!("{} (version {version})", endpoint.name),
            None => endpoint.name.clone(),
        })
        .collect()
}

fn built_in_tool<'a>(
    inventory: &'a AgentInventory,
    resource_arn: &str,
) -> Option<(&'static str, &'a [AgentInventoryAgentCoreResource])> {
    [
        ("Browser", inventory.browsers.as_deref()),
        ("Code interpreter", inventory.code_interpreters.as_deref()),
    ]
    .into_iter()
    .find_map(|(kind, resources)| {
        let resources = resources?;
        resources
            .iter()
            .any(|resource| resource.resource_arn == resource_arn)
            .then_some((kind, resources))
    })
}

// One dependency node per referenced resource, shared by everything that references it, named and given a status
// from the discovered resource when the backend listed it.
fn referenced_resource_node(
    graph: &mut AgentInventoryGovernanceGraph,
    native_to_node: &mut HashMap<String, String>,
    resource_arn: &str,
    kind: &str,
    resources: Option<&[AgentInventoryAgentCoreResource]>,
) -> String {
    if let Some(id) = native_to_node.get(resource_arn) {
        return id.clone();
    }
    let id = format!(
        "dependency:resource:{}",
        stable_id_component(&[Some(resource_arn)])
    );
    let resource = resources
        .into_iter()
        .flatten()
        .find(|resource| resource.resource_arn == resource_arn);
    let display_name = resource
        .and_then(|resource| resource.name.clone())
        .or_else(|| resource.map(|resource| resource.resource_id.clone()))
        .or_else(|| resource_arn.rsplit('/').next().map(ToOwned::to_owned))
        .unwrap_or_else(|| resource_arn.to_owned());
    graph.nodes.push(AgentInventoryGovernanceNode {
        id: id.clone(),
        role: "dependency".to_owned(),
        display_name,
        native_kind: kind.to_owned(),
        status: resource.map(|resource| resource.status.clone()),
        identity: None,
        control: None,
        native_ref: Some(resource_arn.to_owned()),
        native_detail: Map::new(),
    });
    native_to_node.insert(resource_arn.to_owned(), id.clone());
    id
}

fn depend_once(
    graph: &mut AgentInventoryGovernanceGraph,
    source_id: &str,
    target_id: &str,
    used_as: &str,
) {
    let edge_id = format!("edge:{source_id}:{target_id}:depends");
    if graph.edges.iter().any(|edge| edge.id == edge_id) {
        return;
    }
    graph.edges.push(dependency_edge(
        edge_id,
        source_id,
        target_id,
        used_as,
        "Dependency linkage is data, not a governance boundary.",
    ));
}

/// A dependsOn edge, marked with what the dependency is for (detail.dependency: model, tool, memory, credential or
/// environment) so a view can place it without reading its display kind. It is data, never a governance boundary.
fn dependency_edge(
    id: String,
    source: &str,
    target: &str,
    used_as: &str,
    note: &str,
) -> AgentInventoryGovernanceEdge {
    let mut dependency = edge(id, source, target, "dependsOn", "notApplicable", None, note);
    dependency
        .detail
        .insert("dependency".to_owned(), Value::String(used_as.to_owned()));
    dependency
}

const fn credential_provider_kind(type_: &str) -> &'static str {
    match type_.as_bytes() {
        b"OAUTH2" => "OAuth credential provider",
        b"API_KEY" => "API key credential provider",
        b"PAYMENT" => "Payment credential provider",
        _ => "Credential provider",
    }
}

fn capability(name: &str, status: &str, note: &str) -> AgentInventoryGovernanceCapability {
    AgentInventoryGovernanceCapability {
        name: name.to_owned(),
        status: status.to_owned(),
        note: Some(note.to_owned()),
    }
}

fn identity(mode: &str, note: &str) -> AgentInventoryGovernanceIdentity {
    AgentInventoryGovernanceIdentity {
        mode: mode.to_owned(),
        note: note.to_owned(),
    }
}

fn node(
    id: &str,
    role: &str,
    display_name: &str,
    native_kind: &str,
    status: Option<String>,
    native_ref: Option<String>,
) -> AgentInventoryGovernanceNode {
    AgentInventoryGovernanceNode {
        id: id.to_owned(),
        role: role.to_owned(),
        display_name: display_name.to_owned(),
        native_kind: native_kind.to_owned(),
        status,
        identity: None,
        control: None,
        native_ref,
        native_detail: Map::new(),
    }
}

fn control_node(
    id: &str,
    display_name: &str,
    native_kind: &str,
    state: &str,
    note: &str,
    native_ref: Option<String>,
) -> AgentInventoryGovernanceNode {
    AgentInventoryGovernanceNode {
        control: Some(AgentInventoryGovernanceControl {
            state: state.to_owned().into(),
            note: Some(note.to_owned()),
        }),
        ..node(id, "control", display_name, native_kind, None, native_ref)
    }
}

fn slot_control_node(
    id: &str,
    display_name: &str,
    slot: Option<&AgentInventoryGatewayInterceptorSlot>,
    state: &str,
    note: &str,
) -> AgentInventoryGovernanceNode {
    let mut node = control_node(
        id,
        display_name,
        "Gateway interceptor slot",
        state,
        note,
        slot.and_then(|slot| slot.lambda_arn.clone()),
    );
    node.native_detail = object(json!({
        "functionName": slot.and_then(|slot| slot.function_name.as_ref()),
        "reason": slot.and_then(|slot| slot.reason.as_ref()),
    }));
    node
}

fn edge(
    id: String,
    source: &str,
    target: &str,
    relation: &str,
    state: &str,
    check_node_id: Option<&str>,
    note: &str,
) -> AgentInventoryGovernanceEdge {
    AgentInventoryGovernanceEdge {
        id,
        source_node_id: source.to_owned(),
        target_node_id: target.to_owned(),
        relation: relation.to_owned(),
        governance: AgentInventoryEdgeGovernance {
            state: state.to_owned().into(),
            check_node_id: check_node_id.map(str::to_owned),
            note: Some(note.to_owned()),
        },
        detail: Map::new(),
    }
}

fn check_for_state<'a>(state: &str, control_id: &'a str) -> Option<&'a str> {
    matches!(state, "enforced" | "auditOnly" | "failsOpen").then_some(control_id)
}

fn resource_policy_state(caller_restricted: bool) -> &'static str {
    if caller_restricted {
        "enforced"
    } else {
        "notChecked"
    }
}

fn direct_start_state(caller_restricted: bool, has_governed_entry: bool) -> &'static str {
    if caller_restricted {
        "enforced"
    } else if has_governed_entry {
        "bypass"
    } else {
        "notChecked"
    }
}

fn request_control_state(
    gateway: &hypershell_governor_core::generated::AgentInventoryGateway,
) -> (&'static str, &'static str) {
    match gateway
        .interceptor_slots
        .as_ref()
        .map(|slots| slots.request.classification.as_str())
    {
        Some("hypershell") => ("enforced", "The verified request check enforces this path."),
        Some("customer") => (
            "notChecked",
            "A customer request check is present, but its behavior is not reported.",
        ),
        Some("unknown") => ("notChecked", "The request check could not be verified."),
        _ => ("notChecked", "No request check is configured."),
    }
}

fn slot_control_state(
    slot: Option<&AgentInventoryGatewayInterceptorSlot>,
) -> (&'static str, &'static str) {
    match slot.map(|slot| slot.classification.as_str()) {
        Some("empty") => ("notApplicable", "This interceptor slot is free."),
        Some("hypershell") => (
            "enforced",
            "The verified HyperShell check occupies this slot.",
        ),
        Some("customer") => ("bypass", "Another function occupies this slot."),
        Some("unknown") => (
            "notChecked",
            "The function in this slot could not be verified.",
        ),
        Some(_) => ("notChecked", "The reported slot state is not recognized."),
        None => ("notChecked", "This interceptor slot was not reported."),
    }
}

fn policy_control_state(
    gateway: &hypershell_governor_core::generated::AgentInventoryGateway,
) -> (&'static str, &'static str) {
    match gateway
        .policy_engine
        .as_ref()
        .map(|policy| policy.mode.as_str())
    {
        Some("ENFORCE") => ("enforced", "The gateway policy engine enforces its policy."),
        Some("LOG_ONLY") => (
            "auditOnly",
            "The gateway policy engine records but does not block.",
        ),
        Some(_) => ("notChecked", "The gateway policy state is not recognized."),
        None => ("notChecked", "No gateway policy engine is reported."),
    }
}

fn neutral_finding(
    code: &str,
) -> (
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    &'static str,
) {
    match code {
        "agent.shared-runtime.high-privilege" => (
            "high_privilege_on_shared_identity",
            IDENTITY_ATTRIBUTION,
            "high",
            "High privilege is attached to a shared identity.",
            "Give the agent a distinct execution identity or reduce the shared permissions.",
        ),
        "gateway.interceptor.unapproved" => (
            "admission_not_verified",
            ADMISSION,
            "high",
            "The expected request check could not be verified.",
            "Attach the verified request check and confirm it fails closed.",
        ),
        "gateway.authorizer.none" => (
            "entry_unauthenticated",
            ADMISSION,
            "high",
            "The entry path does not authenticate callers.",
            "Configure caller authentication or place the path behind a governed entry check.",
        ),
        "runtime.resource-policy.unrestricted" => (
            "start_not_governed",
            ADMISSION,
            "high",
            "The runtime accepts a start path outside the governed entry.",
            "Restrict direct runtime starts to the governed entry identity.",
        ),
        "gateway.policy-enforcement.log-only" | "policy.enforcement.log-only" => (
            "tool_policy_audit_only",
            TOOL_REQUESTS,
            "medium",
            "A tool policy records decisions without enforcing them.",
            "Set the policy engine to enforce after confirming the intended rules.",
        ),
        "runtime.network.public" => (
            "network_not_restricted",
            NETWORK_EGRESS,
            "medium",
            "The runtime uses public network mode.",
            "Move the runtime to a private network and report its controls.",
        ),
        "runtime.network.shared-governed-vpc" => (
            "network_not_restricted",
            NETWORK_EGRESS,
            "medium",
            "Another runtime shares the governed private network.",
            "Move the other runtime or govern it too.",
        ),
        "connection.provisioner.network.open" => (
            "network_not_restricted",
            NETWORK_EGRESS,
            "medium",
            "Connection setup uses an open network path.",
            "Put connection setup on a restricted network path.",
        ),
        "gateway.rate-limits.none" => (
            "rate_limit_missing",
            TOOL_REQUESTS,
            "info",
            "The gateway sets no rate limit.",
            "Set request or token rate limits on the gateway if its callers should be throttled.",
        ),
        "inventory.evidence-missing"
        | "runtime.network.evidence-missing"
        | "gateway.policy-enforcement.evidence-missing"
        | "policy.enforcement.evidence-missing" => (
            "evidence_loss_risk",
            EVIDENCE_COLLECTION,
            "medium",
            "The driver could not collect evidence for a governance decision.",
            "Restore the documented discovery read and run inventory again.",
        ),
        _ => (
            "governance_gap",
            EVIDENCE_COLLECTION,
            "medium",
            "The driver reported a governance gap.",
            "Follow the backend detail and driver guidance for this finding.",
        ),
    }
}

fn object(value: Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}

fn ensure_attested_identity(
    graph: &mut AgentInventoryGovernanceGraph,
    native_to_node: &mut HashMap<String, String>,
    native_ref: &str,
    display_name: &str,
    native_kind: &str,
    note: &str,
) -> String {
    if let Some(id) = native_to_node.get(native_ref) {
        return id.clone();
    }
    let id = native_identity_id(native_ref);
    graph.nodes.push(AgentInventoryGovernanceNode {
        id: id.clone(),
        role: "identity".to_owned(),
        display_name: display_name.to_owned(),
        native_kind: native_kind.to_owned(),
        status: None,
        identity: Some(identity("attested", note)),
        control: None,
        native_ref: Some(native_ref.to_owned()),
        native_detail: Map::new(),
    });
    native_to_node.insert(native_ref.to_owned(), id.clone());
    id
}

fn native_identity_id(native_ref: &str) -> String {
    format!(
        "identity:native:{}",
        stable_id_component(&[Some(native_ref)])
    )
}

fn stable_id_component(parts: &[Option<&str>]) -> String {
    let mut material = Vec::new();
    for part in parts {
        let bytes = part.unwrap_or_default().as_bytes();
        material.extend_from_slice(&(bytes.len() as u64).to_be_bytes());
        material.extend_from_slice(bytes);
    }
    digest(&SHA256, &material)
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn stable_tool_id_component(
    tool_type: &str,
    resource_ref: Option<&str>,
    name: Option<&str>,
    endpoint_host: Option<&str>,
) -> String {
    if let Some(resource_ref) = resource_ref {
        stable_id_component(&[Some(tool_type), Some(resource_ref)])
    } else if let Some(endpoint_host) = endpoint_host {
        stable_id_component(&[Some(tool_type), Some(endpoint_host)])
    } else {
        stable_id_component(&[Some(tool_type), name])
    }
}

#[cfg(test)]
mod tests {
    use super::{
        ADMISSION, EVIDENCE_COLLECTION, IDENTITY_ATTRIBUTION, NETWORK_EGRESS, TOOL_REQUESTS,
        direct_start_state, native_identity_id, neutral_finding, resource_policy_state,
        stable_id_component, stable_tool_id_component,
    };

    #[test]
    fn native_findings_have_pinned_neutral_meanings() {
        let cases = [
            (
                "agent.shared-runtime.high-privilege",
                (
                    "high_privilege_on_shared_identity",
                    IDENTITY_ATTRIBUTION,
                    "high",
                    "High privilege is attached to a shared identity.",
                    "Give the agent a distinct execution identity or reduce the shared permissions.",
                ),
            ),
            (
                "gateway.interceptor.unapproved",
                (
                    "admission_not_verified",
                    ADMISSION,
                    "high",
                    "The expected request check could not be verified.",
                    "Attach the verified request check and confirm it fails closed.",
                ),
            ),
            (
                "gateway.authorizer.none",
                (
                    "entry_unauthenticated",
                    ADMISSION,
                    "high",
                    "The entry path does not authenticate callers.",
                    "Configure caller authentication or place the path behind a governed entry check.",
                ),
            ),
            (
                "runtime.resource-policy.unrestricted",
                (
                    "start_not_governed",
                    ADMISSION,
                    "high",
                    "The runtime accepts a start path outside the governed entry.",
                    "Restrict direct runtime starts to the governed entry identity.",
                ),
            ),
            (
                "gateway.policy-enforcement.log-only",
                (
                    "tool_policy_audit_only",
                    TOOL_REQUESTS,
                    "medium",
                    "A tool policy records decisions without enforcing them.",
                    "Set the policy engine to enforce after confirming the intended rules.",
                ),
            ),
            (
                "policy.enforcement.log-only",
                (
                    "tool_policy_audit_only",
                    TOOL_REQUESTS,
                    "medium",
                    "A tool policy records decisions without enforcing them.",
                    "Set the policy engine to enforce after confirming the intended rules.",
                ),
            ),
            (
                "runtime.network.public",
                (
                    "network_not_restricted",
                    NETWORK_EGRESS,
                    "medium",
                    "The runtime uses public network mode.",
                    "Move the runtime to a private network and report its controls.",
                ),
            ),
            (
                "runtime.network.shared-governed-vpc",
                (
                    "network_not_restricted",
                    NETWORK_EGRESS,
                    "medium",
                    "Another runtime shares the governed private network.",
                    "Move the other runtime or govern it too.",
                ),
            ),
            (
                "connection.provisioner.network.open",
                (
                    "network_not_restricted",
                    NETWORK_EGRESS,
                    "medium",
                    "Connection setup uses an open network path.",
                    "Put connection setup on a restricted network path.",
                ),
            ),
            (
                "inventory.evidence-missing",
                (
                    "evidence_loss_risk",
                    EVIDENCE_COLLECTION,
                    "medium",
                    "The driver could not collect evidence for a governance decision.",
                    "Restore the documented discovery read and run inventory again.",
                ),
            ),
            (
                "runtime.network.evidence-missing",
                (
                    "evidence_loss_risk",
                    EVIDENCE_COLLECTION,
                    "medium",
                    "The driver could not collect evidence for a governance decision.",
                    "Restore the documented discovery read and run inventory again.",
                ),
            ),
            (
                "gateway.policy-enforcement.evidence-missing",
                (
                    "evidence_loss_risk",
                    EVIDENCE_COLLECTION,
                    "medium",
                    "The driver could not collect evidence for a governance decision.",
                    "Restore the documented discovery read and run inventory again.",
                ),
            ),
            (
                "policy.enforcement.evidence-missing",
                (
                    "evidence_loss_risk",
                    EVIDENCE_COLLECTION,
                    "medium",
                    "The driver could not collect evidence for a governance decision.",
                    "Restore the documented discovery read and run inventory again.",
                ),
            ),
            (
                "gateway.rate-limits.none",
                (
                    "rate_limit_missing",
                    TOOL_REQUESTS,
                    "info",
                    "The gateway sets no rate limit.",
                    "Set request or token rate limits on the gateway if its callers should be throttled.",
                ),
            ),
            (
                "future.native-code",
                (
                    "governance_gap",
                    EVIDENCE_COLLECTION,
                    "medium",
                    "The driver reported a governance gap.",
                    "Follow the backend detail and driver guidance for this finding.",
                ),
            ),
        ];

        for (native, expected) in cases {
            assert_eq!(neutral_finding(native), expected, "{native}");
        }
    }

    #[test]
    fn identity_id_comes_from_the_native_reference() {
        assert_eq!(
            native_identity_id("arn:example:role/shared"),
            native_identity_id("arn:example:role/shared")
        );
        assert_ne!(
            native_identity_id("arn:example:role/shared"),
            native_identity_id("arn:example:role/other")
        );
    }

    #[test]
    fn direct_start_is_bypass_only_around_a_governed_entry() {
        assert_eq!(resource_policy_state(true), "enforced");
        assert_eq!(resource_policy_state(false), "notChecked");
        assert_eq!(direct_start_state(true, false), "enforced");
        assert_eq!(direct_start_state(false, true), "bypass");
        assert_eq!(direct_start_state(false, false), "notChecked");
    }

    #[test]
    fn stable_id_component_uses_native_content_not_list_position() {
        let first = stable_id_component(&[
            Some("REMOTE_MCP"),
            None,
            Some("tool-name"),
            Some("tools.example.invalid"),
        ]);
        let rescanned = stable_id_component(&[
            Some("REMOTE_MCP"),
            None,
            Some("tool-name"),
            Some("tools.example.invalid"),
        ]);
        let renamed = stable_id_component(&[
            Some("REMOTE_MCP"),
            None,
            Some("other-tool"),
            Some("tools.example.invalid"),
        ]);

        assert_eq!(first, rescanned);
        assert_ne!(first, renamed);
    }

    #[test]
    fn tool_id_ignores_display_name_when_a_native_reference_exists() {
        let first = stable_tool_id_component(
            "AGENTCORE_GATEWAY",
            Some("arn:example:gateway/native"),
            Some("old display name"),
            None,
        );
        let renamed = stable_tool_id_component(
            "AGENTCORE_GATEWAY",
            Some("arn:example:gateway/native"),
            Some("new display name"),
            None,
        );

        assert_eq!(first, renamed);
    }
}
