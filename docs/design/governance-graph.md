# Governance graph

The Governor inventory carries a backend-neutral graph of agents, execution instances, paths, controls, identities, dependencies, and findings. A driver author should be able to produce this graph without knowing how another backend represents those resources.

The canonical schema is `contract/governor/v0/agent-inventory.schema.json#/$defs/governanceGraph`. Roles, relations, capabilities, lifecycle states, and finding codes are open strings. The values documented here are known values, not an allowlist.

## Inventory envelope

New inventory reports set:

- `graphStatus`: `reported` when `graph` is present, `withheld` with a plain reason and the validation error kind and referenced ID when the driver built an invalid graph, or `notReported` when the Governor did not report a graph;
- `graph`: the neutral graph described here when `graphStatus` is `reported`;
- `driverDetail`: an opaque, non-secret object owned by the driver;
- the v0 compatibility fields required by the existing inventory envelope.

The compatibility fields are temporary inputs for older consumers. A new non-AgentCore driver may report their required arrays as empty. Generic consumers must use `graph`, never inspect `driverDetail`, and never infer governance from a compatibility field. AgentCore repeats its current discovery arrays in `driverDetail.agentcore` while v0 consumers migrate.

A report without `graph` means the graph was not reported, whether `graphStatus.status` is `notReported` or the status is absent on an older report. A consumer shows that state and must not describe an agent, path, or backend as governed—or as having no findings—on the strength of a missing graph. The same rule applies when `graphStatus.status` is `withheld`. Until consumers move to the graph, the existing root `findings` remain the source of governance gaps; withholding an invalid graph does not remove or change those root findings or the resource inventory.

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

A control's state describes the control itself, independently of any one path:

| Control state | Meaning |
| --- | --- |
| `enforced` | The control evaluates the action and can block a refusal. |
| `auditOnly` | The control evaluates and records the action but cannot block it. |
| `failsOpen` | The control can block while healthy but allows the action when unavailable. |
| `notChecked` | The driver did not observe an effective check or cannot establish how it behaves. |

`bypass` and `notApplicable` describe paths or descriptive relations, not control behavior. A known checking edge (`enforced`, `auditOnly`, or `failsOpen`) must have exactly the same state as the control it names. For example, an `enforced` edge cannot name an `auditOnly` control.

## Edges and governance states

Known relations have these directions. Relations remain open strings, so another backend may add a relation with its own documented role pairing.

| Relation | Source role | Target role | Meaning |
| --- | --- | --- | --- |
| `starts` | `caller` or `entry` | `entry` or `agent` | The source can begin execution through the target. Known paths are caller to entry, caller directly to agent, and entry to agent. |
| `reachesToolsVia` | `agent` or `instance` | `toolGateway` | The agent or instance reaches tools through this gateway. |
| `dependsOn` | `agent`, `instance`, or `toolTarget` | `dependency` | The source uses the model, image, memory, workspace, or other dependency. |
| `runsAsIdentity` | `agent`, `instance`, `entry`, or `toolGateway` | `identity` | The source executes with the target identity. |
| `instanceOf` | `instance` | `agent` | The execution instance belongs to the durable agent. |
| `controls` | `control` | `entry`, `agent`, `instance`, `toolGateway`, `toolTarget`, `dependency`, or `identity` | The control is attached to the target resource. A governed path still names that control directly with `checkNodeId`; consumers do not infer path enforcement from this relation alone. |
| `targets` | `toolGateway` | `toolTarget` | The gateway routes requests to the target behind it. |

Known relations include `starts`, `reachesToolsVia`, `dependsOn`, `runsAsIdentity`, `instanceOf`, `controls`, and `targets`. Every edge carries a governance state, including edges that are merely descriptive.

A `dependsOn` edge may say what its dependency is for in `detail.dependency`: `model`, `tool`, `memory`, `credential`, or `environment`. It is data, like the edge itself (`notApplicable`), and lets a view place a dependency without reading its display kind. The web map draws a model or tool as a sink the source acts on; a memory, credential, or identity that only one resource uses as a row on that resource; and anything else, including an unmarked dependency, apart from the paths. Consumers must handle a missing or unknown value.

| State | Required semantics | Generic example |
| --- | --- | --- |
| `enforced` | The named control evaluates the path and blocks a refused action. The edge must name that control. | A caller starts an agent only after an admission control allows it. |
| `auditOnly` | The named control evaluates and records the path but cannot block it. The edge must name that control. | An egress proxy records destinations while allowing every request. |
| `failsOpen` | The named control enforces while healthy but permits the path when the control is unavailable. The edge must name that control. | A policy webhook timeout allows the request to continue. |
| `notChecked` | No effective check was observed for the path, or available evidence cannot establish one. It has no enforcing control reference. | A tool gateway is present but its request policy cannot be read. |
| `bypass` | The path avoids a control that governs another path to the same action. It has no enforcing control reference. | A direct start reaches an agent around the governed entry. |
| `notApplicable` | The relation has no meaningful governance boundary. It is not a gap and has no enforcing control reference. | An instance is linked to its agent with `instanceOf`. |

Do not use `notApplicable` to hide missing evidence. If the boundary exists but cannot be assessed, use `notChecked`, `auditOnly`, or `failsOpen` as observed and report the relevant capability as `notReported` when its evidence is unavailable.

Edges in `notChecked`, `bypass`, or `notApplicable` state must not carry `checkNodeId`. They may describe a missing or alternate path, but they must not imply that a named control checked it. An unknown future state may define its own reference rule; consumers must not reinterpret it as one of the known states.

## Capabilities: not applicable versus a gap

A capability record says whether the backend can express and report a class of evidence. Known statuses are:

| Status | Meaning | Finding rule | Generic example |
| --- | --- | --- | --- |
| `supported` | The driver reports this evidence. | A reported weak state may produce a finding. | Admission is supported and one start edge is `bypass`; report `start_not_governed`. |
| `notReported` | The backend has the concept, but this driver cannot currently provide the evidence. | A missing-evidence finding is allowed. | Instances exist but the driver cannot list them; report `evidence_loss_risk`, not a count of zero. |
| `notApplicable` | The backend genuinely has no such boundary. | It must not produce a finding for that capability. | A relation has no network path, so network egress is not applicable and is not an egress gap. |

Capabilities are open data. They do not enable or refuse platform behavior. A later driver may add capability names without a contract change.

Every finding names the capability that produced it. Semantic validation refuses a finding whose capability is absent or `notApplicable`.

Known capability names cover these evidence classes:

| Capability | Evidence covered | Relations or findings that depend on it |
| --- | --- | --- |
| `instanceInventory` | Whether current agent instances are completely listed. | `instanceOf`; missing instance evidence may produce `evidence_loss_risk`. |
| `admission` | Who can start an agent and which checks govern each start path. | `starts`; admission, unauthenticated-entry, and ungoverned-start findings. |
| `toolRequests` | How agents reach tools and which request or policy controls apply. | `reachesToolsVia`, `targets`, and tool-policy findings. |
| `networkEgress` | Which outbound network paths exist and how they are restricted. | Network `dependsOn` paths and egress/network findings. |
| `identityAttribution` | Which execution or workload identity an agent or instance uses. | `runsAsIdentity` and shared/high-privilege identity findings. |
| `evidenceCollection` | Whether the driver completed the reads needed to support its graph. | `evidence_loss_risk` and the `governance_gap` fallback for an unmapped native finding. |

## Findings

A finding contains:

- an open, backend-neutral `code`;
- an open `severity`;
- an open lifecycle `state`;
- a plain `summary`;
- the affected graph `nodeIds`;
- the capability that produced it;
- a driver-supplied plain `fix` that fits this backend;
- open, non-secret `evidence`.

Finding codes are open strings. The table below defines the known neutral meanings; drivers may add codes. Do not expose a provider error code as the finding code. A mapped driver may keep its safe native code in `evidence.nativeCode`, and other safe native evidence belongs in `evidence` or `driverDetail`.

Known severities are ordered by operator impact, not by a backend's native label:

| Severity | Meaning |
| --- | --- |
| `info` | An observation with no current control weakness. |
| `low` | A limited weakness with small reach or impact. |
| `medium` | A meaningful weakness that should be corrected but is not an immediate broad control failure. |
| `high` | A likely or demonstrated control failure with substantial reach or impact. |
| `critical` | An immediate, broadly exploitable loss of a primary security boundary. |

Known finding states describe the driver's current lifecycle observation. They are open values, not a control-plane state machine:

| State | Meaning |
| --- | --- |
| `open` | The weak condition is currently observed and needs action. |
| `waiting` | The condition remains, but the next action depends on an external change or decision. |
| `observing` | A change was made and the driver is waiting for enough evidence to confirm the result. |
| `fixed` | The driver has evidence that the weak condition is no longer present. |
| `accepted` | The condition is intentionally retained as an accepted risk. |

Known finding codes have these meanings. “Related state” is the state normally present on the affected edge or control; a finding may also be based on capability evidence rather than one edge.

| Code | Meaning | Capability | Related state |
| --- | --- | --- | --- |
| `start_not_governed` | A start path reaches an agent outside the governed entry. | `admission` | `bypass`, or `notChecked` when no governed alternate path is observed |
| `admission_fails_open` | The admission control allows starts when that control is unavailable. | `admission` | `failsOpen` |
| `admission_not_verified` | A purported admission check is present but the driver cannot verify its behavior. | `admission` | `notChecked` |
| `entry_unauthenticated` | An entry path accepts callers without authenticating them. | `admission` | `notChecked` |
| `egress_audit_only` | A network egress control records destinations but cannot refuse them. | `networkEgress` | `auditOnly` |
| `unattended_policy_widening` | A policy can be widened without an observed approval or admission control. | the policy's capability | `notChecked` |
| `credential_reflection_risk` | A credential can be returned through an agent or tool result instead of remaining behind the identity boundary. | `identityAttribution` or `toolRequests` | `notChecked` |
| `admin_without_roles` | Administrative actions are available without an observed separation of administrative roles. | `identityAttribution` or `toolRequests` | `notChecked` or `bypass` |
| `evidence_loss_risk` | A required discovery read is missing, so the driver cannot support a governance conclusion. | `evidenceCollection` or the affected capability | `notChecked`; capability is normally `notReported` |
| `high_privilege_on_shared_identity` | Multiple agents share an identity whose privilege creates cross-agent impact. | `identityAttribution` | the `runsAsIdentity` relation remains `notApplicable`; the risk is in the shared identity |
| `cluster_internal_reachable` | A cluster-internal agent or dependency is reachable through an ungoverned path. | `networkEgress` or `admission` | `bypass` or `notChecked` |
| `network_not_restricted` | The observed network path is not restricted to the intended governed boundary. | `networkEgress` | `bypass` or `notChecked` |
| `tool_policy_audit_only` | A tool policy records decisions but cannot refuse the tool request. | `toolRequests` | `auditOnly` |
| `governance_gap` | The driver reported a native gap for which it has no more specific neutral mapping. The native code belongs in `evidence.nativeCode`. | `evidenceCollection` | depends on the safe native evidence; never infer enforcement from this code |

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
3. Every `enforced`, `auditOnly`, or `failsOpen` edge names an existing `control` node with the same state.
4. A `notChecked`, `bypass`, or `notApplicable` edge does not name a check node.
5. Every control node carries its observed state.
6. Every instance has exactly one `instanceOf` edge to an agent.
7. Every finding references existing nodes and an existing capability.
8. A `notApplicable` capability has no finding.
9. Native references and detail are non-secret and are not parsed by generic behavior.

Rust drivers can call `hypershell_governor_core::governance_graph::validate_governance_graph` before reporting. The JSON Schema also enforces the structural fields and the required check reference for enforcing or observing states.

A graph validation failure must not discard an otherwise successful inventory. Set `graphStatus` to `withheld`, include the plain reason plus the validator's error kind and referenced non-secret ID, and omit the invalid `graph` so the inventory remains usable and the graph defect is diagnosable.
