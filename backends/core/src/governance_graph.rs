//! Semantic validation for the references JSON Schema cannot compare across graph arrays.

use crate::generated::AgentInventoryGovernanceGraph;
use std::{
    collections::{HashMap, HashSet},
    fmt,
};

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GovernanceGraphError {
    DuplicateCapability(String),
    DuplicateEdgeId(String),
    DuplicateNodeId(String),
    MissingCheckNode(String),
    MissingNode(String),
    CheckNodeIsNotControl(String),
    CheckStateMismatch(String),
    UnexpectedCheckNode(String),
    ControlNodeHasNoState(String),
    InstanceHasNoAgent(String),
    FindingCapabilityMissing(String),
    FindingForNotApplicableCapability(String),
}

impl fmt::Display for GovernanceGraphError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "The governance graph is invalid: {self:?}.")
    }
}

impl std::error::Error for GovernanceGraphError {}

pub fn validate_governance_graph(
    graph: &AgentInventoryGovernanceGraph,
) -> Result<(), GovernanceGraphError> {
    let mut capabilities = HashMap::new();
    for capability in &graph.capabilities {
        if capabilities
            .insert(capability.name.as_str(), capability.status.as_str())
            .is_some()
        {
            return Err(GovernanceGraphError::DuplicateCapability(
                capability.name.clone(),
            ));
        }
    }

    let mut nodes = HashMap::new();
    for node in &graph.nodes {
        if nodes.insert(node.id.as_str(), node).is_some() {
            return Err(GovernanceGraphError::DuplicateNodeId(node.id.clone()));
        }
        if node.role == "control" && node.control.is_none() {
            return Err(GovernanceGraphError::ControlNodeHasNoState(node.id.clone()));
        }
    }

    let mut edge_ids = HashSet::new();
    for edge in &graph.edges {
        if !edge_ids.insert(edge.id.as_str()) {
            return Err(GovernanceGraphError::DuplicateEdgeId(edge.id.clone()));
        }
        for node_id in [&edge.source_node_id, &edge.target_node_id] {
            if !nodes.contains_key(node_id.as_str()) {
                return Err(GovernanceGraphError::MissingNode(node_id.clone()));
            }
        }
        let requires_check = matches!(
            edge.governance.state.as_str(),
            "enforced" | "auditOnly" | "failsOpen"
        );
        let forbids_check = matches!(
            edge.governance.state.as_str(),
            "notChecked" | "bypass" | "notApplicable"
        );
        if let Some(check_node_id) = edge.governance.check_node_id.as_ref() {
            if forbids_check {
                return Err(GovernanceGraphError::UnexpectedCheckNode(edge.id.clone()));
            }
            let Some(check) = nodes.get(check_node_id.as_str()) else {
                return Err(GovernanceGraphError::MissingNode(check_node_id.clone()));
            };
            if check.role != "control" {
                return Err(GovernanceGraphError::CheckNodeIsNotControl(
                    check_node_id.clone(),
                ));
            }
            if requires_check
                && check
                    .control
                    .as_ref()
                    .is_none_or(|control| control.state.as_str() != edge.governance.state.as_str())
            {
                return Err(GovernanceGraphError::CheckStateMismatch(edge.id.clone()));
            }
        } else if requires_check {
            return Err(GovernanceGraphError::MissingCheckNode(edge.id.clone()));
        }
    }

    for node in &graph.nodes {
        if node.role != "instance" {
            continue;
        }
        let instance_links = graph
            .edges
            .iter()
            .filter(|edge| edge.source_node_id == node.id && edge.relation == "instanceOf")
            .collect::<Vec<_>>();
        if instance_links.len() != 1
            || nodes
                .get(instance_links[0].target_node_id.as_str())
                .is_none_or(|target| target.role != "agent")
        {
            return Err(GovernanceGraphError::InstanceHasNoAgent(node.id.clone()));
        }
    }

    for finding in &graph.findings {
        let Some(status) = capabilities.get(finding.capability.as_str()) else {
            return Err(GovernanceGraphError::FindingCapabilityMissing(
                finding.capability.clone(),
            ));
        };
        if *status == "notApplicable" {
            return Err(GovernanceGraphError::FindingForNotApplicableCapability(
                finding.capability.clone(),
            ));
        }
        for node_id in &finding.node_ids {
            if !nodes.contains_key(node_id.as_str()) {
                return Err(GovernanceGraphError::MissingNode(node_id.clone()));
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn graph() -> AgentInventoryGovernanceGraph {
        serde_json::from_value(json!({
            "backend": { "type": "example", "name": "Example backend" },
            "capabilities": [
                { "name": "admission", "status": "supported" },
                { "name": "networkEgress", "status": "notApplicable" }
            ],
            "nodes": [
                {
                    "id": "agent:one",
                    "role": "agent",
                    "displayName": "agent-one",
                    "nativeKind": "Example agent"
                },
                {
                    "id": "instance:one",
                    "role": "instance",
                    "displayName": "instance-one",
                    "nativeKind": "Example instance"
                },
                {
                    "id": "control:admission",
                    "role": "control",
                    "displayName": "Admission check",
                    "nativeKind": "Request check",
                    "control": { "state": "enforced" }
                }
            ],
            "edges": [
                {
                    "id": "edge:instance",
                    "sourceNodeId": "instance:one",
                    "targetNodeId": "agent:one",
                    "relation": "instanceOf",
                    "governance": { "state": "notApplicable" }
                },
                {
                    "id": "edge:admission",
                    "sourceNodeId": "control:admission",
                    "targetNodeId": "agent:one",
                    "relation": "controls",
                    "governance": {
                        "state": "enforced",
                        "checkNodeId": "control:admission"
                    }
                }
            ],
            "findings": [{
                "code": "start_not_governed",
                "severity": "medium",
                "state": "open",
                "summary": "Another start path is not governed.",
                "capability": "admission",
                "nodeIds": ["agent:one"],
                "fix": "Route starts through the admission check.",
                "evidence": {}
            }]
        }))
        .expect("valid test graph shape")
    }

    fn value(graph: AgentInventoryGovernanceGraph) -> Value {
        serde_json::to_value(graph).expect("serialize test graph")
    }

    fn changed(mut graph: Value, change: impl FnOnce(&mut Value)) -> AgentInventoryGovernanceGraph {
        change(&mut graph);
        serde_json::from_value(graph).expect("changed graph shape")
    }

    #[test]
    fn valid_graph_passes() {
        let graph = graph();
        assert_eq!(graph.findings[0].state, "open");
        assert_eq!(validate_governance_graph(&graph), Ok(()));
    }

    #[test]
    fn dangling_edge_and_finding_references_are_refused() {
        let edge = changed(value(graph()), |graph| {
            graph["edges"][0]["targetNodeId"] = json!("agent:missing");
        });
        assert_eq!(
            validate_governance_graph(&edge),
            Err(GovernanceGraphError::MissingNode("agent:missing".into()))
        );

        let finding = changed(value(graph()), |graph| {
            graph["findings"][0]["nodeIds"] = json!(["agent:missing"]);
        });
        assert_eq!(
            validate_governance_graph(&finding),
            Err(GovernanceGraphError::MissingNode("agent:missing".into()))
        );

        let optional_check = changed(value(graph()), |graph| {
            graph["edges"][0]["governance"] = json!({
                "state": "futureState",
                "checkNodeId": "control:missing"
            });
        });
        assert_eq!(
            validate_governance_graph(&optional_check),
            Err(GovernanceGraphError::MissingNode("control:missing".into()))
        );
    }

    #[test]
    fn enforcing_states_require_a_control_node() {
        for state in ["enforced", "auditOnly", "failsOpen"] {
            let missing = changed(value(graph()), |graph| {
                graph["edges"][1]["governance"] = json!({ "state": state });
            });
            assert_eq!(
                validate_governance_graph(&missing),
                Err(GovernanceGraphError::MissingCheckNode(
                    "edge:admission".into()
                ))
            );
        }

        let wrong_role = changed(value(graph()), |graph| {
            graph["edges"][1]["governance"]["checkNodeId"] = json!("agent:one");
        });
        assert_eq!(
            validate_governance_graph(&wrong_role),
            Err(GovernanceGraphError::CheckNodeIsNotControl(
                "agent:one".into()
            ))
        );

        let mismatched = changed(value(graph()), |graph| {
            graph["nodes"][2]["control"]["state"] = json!("auditOnly");
        });
        assert_eq!(
            validate_governance_graph(&mismatched),
            Err(GovernanceGraphError::CheckStateMismatch(
                "edge:admission".into()
            ))
        );
    }

    #[test]
    fn nonchecking_states_refuse_a_check_reference() {
        for state in ["notChecked", "bypass", "notApplicable"] {
            let graph = changed(value(graph()), |graph| {
                graph["edges"][1]["governance"] = json!({
                    "state": state,
                    "checkNodeId": "control:admission"
                });
            });
            assert_eq!(
                validate_governance_graph(&graph),
                Err(GovernanceGraphError::UnexpectedCheckNode(
                    "edge:admission".into()
                )),
                "{state} must not name a check"
            );
        }
    }

    #[test]
    fn not_applicable_capabilities_cannot_produce_findings() {
        let graph = changed(value(graph()), |graph| {
            graph["findings"][0]["capability"] = json!("networkEgress");
        });
        assert_eq!(
            validate_governance_graph(&graph),
            Err(GovernanceGraphError::FindingForNotApplicableCapability(
                "networkEgress".into()
            ))
        );
    }

    #[test]
    fn every_instance_names_exactly_one_agent() {
        let missing_link = changed(value(graph()), |graph| {
            graph["edges"].as_array_mut().expect("edges").remove(0);
        });
        assert_eq!(
            validate_governance_graph(&missing_link),
            Err(GovernanceGraphError::InstanceHasNoAgent(
                "instance:one".into()
            ))
        );

        let graph = changed(value(graph()), |graph| {
            graph["edges"].as_array_mut().expect("edges").push(json!({
                "id": "edge:instance-extra",
                "sourceNodeId": "instance:one",
                "targetNodeId": "control:admission",
                "relation": "instanceOf",
                "governance": { "state": "notApplicable" }
            }));
        });
        assert_eq!(
            validate_governance_graph(&graph),
            Err(GovernanceGraphError::InstanceHasNoAgent(
                "instance:one".into()
            ))
        );
    }
}
