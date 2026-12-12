# Governance graph

The Governor inventory carries a backend-neutral graph of agents, execution instances, paths, controls, identities, dependencies, and findings. A driver author should be able to produce this graph without knowing how another backend represents those resources.

The canonical schema is `contract/governor/v0/agent-inventory.schema.json#/$defs/governanceGraph`. Roles, relations, capabilities, lifecycle states, and finding codes are open strings. The values documented here are known values, not an allowlist.

## Inventory envelope

New inventory reports set:

- `graph`: the neutral graph described here;
- `driverDetail`: an opaque, non-secret object owned by the driver;
- the v0 compatibility fields required by the existing inventory envelope.

The compatibility fields are temporary inputs for older consumers. A new non-AgentCore driver may report their required arrays as empty. Generic consumers must use `graph`, never inspect `driverDetail`, and never infer governance from a compatibility field. AgentCore repeats its current discovery arrays in `driverDetail.agentcore` while v0 consumers migrate.

Every graph has `backend`, `capabilities`, `nodes`, `edges`, and `findings`. Backend `type` is a stable open driver identifier. Backend `name` is suitable for display.

## Stable IDs

Node and edge IDs are stable within one backend. A rescan of the same native resource produces the same node ID. IDs are identifiers, not labels: changing a display name must not change an ID. Prefixes are driver-owned and may describe a native kind, but consumers must not parse them.

Native resource identifiers belong in `nativeRef`. Generic consumers may display but must not parse them. Put additional safe provider fields in `nativeDetail`. Never put credentials, headers, prompts, environment values, personal data, or unrestricted provider payloads in either field.

## Nodes

Known roles are:

| Role | Meaning |
| --- | --- |
| `caller` | A person, workload, or caller set that begins a path. |
| `entry` | The backend entry through which an agent is started. |
| `agent` | The durable agent definition, template, or launcher. |
| `instance` | One execution, session, sandbox, or other live copy of an agent. |
| `dependency` | An image, model, memory, workspace, or external dependency. |
| `toolGateway` | A gateway or proxy through which tools are reached. |
| `toolTarget` | A target, server, or endpoint behind a tool gateway. |
| `identity` | An execution or workload identity. |
| `control` | A check or policy control that gives an edge its governance state. |

Every node has `id`, `role`, `displayName`, and `nativeKind`. `status` is an open native lifecycle status. `nativeKind` is the driver-provided label shown to operators.

### Agent and instance

An agent is durable; an instance is one execution of it. Do not emit each live instance as another agent. Every `instance` node has exactly one outgoing `instanceOf` edge to an `agent` node. Its edge state is normally `notApplicable`, because membership is data rather than a boundary.

Report the `instanceInventory` capability as:

- `supported` when the driver reports the complete current instance list; an empty list then means zero instances;
- `notReported` when the backend has instances but the driver cannot list them; consumers show “not reported,” not zero;
- `notApplicable` only when the backend genuinely has no agent-instance distinction.

### Identity

An agent or instance may carry `identity.mode` and a plain `identity.note`:

- `attested`: the driver independently observed the identity from backend state;
- `vouched`: another attested resource or a control-plane registration declares the identity.

A shared supervisor, launcher, or process is not automatically a vouched identity. Represent shared execution with `runsAsIdentity` edges to the same identity node and raise a neutral finding when that sharing creates risk. A human principal belongs to a run or instance, not to the durable agent unless the backend actually binds it there.

### Controls

A `control` node includes `control.state` and may include a plain `control.note`. Examples are an admission check, request interceptor, policy engine, egress policy, approval switch, or identity check. An edge in `enforced`, `auditOnly`, or `failsOpen` state names its control node in `governance.checkNodeId`.

## Edges and governance states

Known relations include `starts`, `reachesToolsVia`, `dependsOn`, `runsAsIdentity`, `instanceOf`, `controls`, and `targets`. Every edge carries a governance state, including edges that are merely descriptive.

| State | Required semantics | Generic example |
| --- | --- | --- |
| `enforced` | The named control evaluates the path and blocks a refused action. The edge must name that control. | A caller starts an agent only after an admission control allows it. |
| `auditOnly` | The named control evaluates and records the path but cannot block it. The edge must name that control. | An egress proxy records destinations while allowing every request. |
| `failsOpen` | The named control enforces while healthy but permits the path when the control is unavailable. The edge must name that control. | A policy webhook timeout allows the request to continue. |
| `notChecked` | No effective check was observed for the path, or available evidence cannot establish one. It has no enforcing control reference. | A tool gateway is present but its request policy cannot be read. |
| `bypass` | The path avoids a control that governs another path to the same action. It has no enforcing control reference. | A direct start reaches an agent around the governed entry. |
| `notApplicable` | The relation has no meaningful governance boundary. It is not a gap and has no enforcing control reference. | An instance is linked to its agent with `instanceOf`. |

Do not use `notApplicable` to hide missing evidence. If the boundary exists but cannot be assessed, use `notChecked`, `auditOnly`, or `failsOpen` as observed and report the relevant capability as `notReported` when its evidence is unavailable.

## Capabilities: not applicable versus a gap

A capability record says whether the backend can express and report a class of evidence. Known statuses are:

| Status | Meaning | Finding rule | Generic example |
| --- | --- | --- | --- |
| `supported` | The driver reports this evidence. | A reported weak state may produce a finding. | Admission is supported and one start edge is `bypass`; report `start_not_governed`. |
| `notReported` | The backend has the concept, but this driver cannot currently provide the evidence. | A missing-evidence finding is allowed. | Instances exist but the driver cannot list them; report `evidence_loss_risk`, not a count of zero. |
| `notApplicable` | The backend genuinely has no such boundary. | It must not produce a finding for that capability. | A relation has no network path, so network egress is not applicable and is not an egress gap. |

Capabilities are open data. They do not enable or refuse platform behavior. A later driver may add capability names without a contract change.

Every finding names the capability that produced it. Semantic validation refuses a finding whose capability is absent or `notApplicable`.

## Findings

A finding contains:

- an open, backend-neutral `code`;
- an open `severity`;
- a plain `summary`;
- the affected graph `nodeIds`;
- the capability that produced it;
- a driver-supplied plain `fix` that fits this backend;
- open, non-secret `evidence`.

Known neutral codes include `start_not_governed`, `admission_fails_open`, `egress_audit_only`, `unattended_policy_widening`, `credential_reflection_risk`, `admin_without_roles`, `evidence_loss_risk`, `high_privilege_on_shared_identity`, and `cluster_internal_reachable`. Drivers may add neutral codes. Do not expose a provider error code as the finding code; keep safe native evidence inside `evidence` or `driverDetail`.

## Generic example

This example intentionally uses no real provider resource shape:

```json
{
  "backend": { "type": "example", "name": "Example backend" },
  "capabilities": [
    { "name": "instanceInventory", "status": "supported" },
    { "name": "admission", "status": "supported" },
    { "name": "networkEgress", "status": "notApplicable", "note": "This agent has no network path." }
  ],
  "nodes": [
    { "id": "caller:users", "role": "caller", "displayName": "Tenant users", "nativeKind": "Caller set" },
    { "id": "agent:review", "role": "agent", "displayName": "review-agent", "nativeKind": "Agent template", "identity": { "mode": "attested", "note": "Each instance receives a distinct identity." } },
    { "id": "instance:123", "role": "instance", "displayName": "review-agent-123", "nativeKind": "Agent instance", "status": "ready" },
    { "id": "control:admission", "role": "control", "displayName": "Admission", "nativeKind": "Request check", "control": { "state": "enforced", "note": "Refused starts do not reach the agent." } }
  ],
  "edges": [
    { "id": "edge:start", "sourceNodeId": "caller:users", "targetNodeId": "agent:review", "relation": "starts", "governance": { "state": "enforced", "checkNodeId": "control:admission" } },
    { "id": "edge:instance", "sourceNodeId": "instance:123", "targetNodeId": "agent:review", "relation": "instanceOf", "governance": { "state": "notApplicable" } }
  ],
  "findings": []
}
```

## Validation checklist

Before reporting a graph, a driver validates all of these rules:

1. Node IDs, edge IDs, and capability names are unique.
2. Every edge source and target exists.
3. Every `enforced`, `auditOnly`, or `failsOpen` edge names an existing `control` node.
4. Every control node carries its observed state.
5. Every instance has exactly one `instanceOf` edge to an agent.
6. Every finding references existing nodes and an existing capability.
7. A `notApplicable` capability has no finding.
8. Native references and detail are non-secret and are not parsed by generic behavior.

Rust drivers can call `hypershell_governor_core::governance_graph::validate_governance_graph` before reporting. The JSON Schema also enforces the structural fields and the required check reference for enforcing or observing states.
