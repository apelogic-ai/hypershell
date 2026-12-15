import {
  inventoryText,
  statusChip,
  type BackendInventoryView,
  type Chip,
  type GovernanceEdge,
  type GovernanceGraph,
  type GovernanceNode,
  type GovernancePlan,
} from "@/lib/backend-detail.ts";

export type MapColumnId =
  | "callers" | "entry-gateways" | "agents" | "dependencies" | "tool-gateways" | "tool-targets" | "sinks" | "standalone";
export type MapNodeKind =
  | "caller" | "entry-gateway" | "agent" | "dependency" | "resource" | "tool-gateway" | "tool-target" | "sink"
  | "missing-entry";
export type MapGovernance = "enforced" | "audit" | "unchecked" | "not-applicable" | "unknown";
export type MapSlotPosition = "request" | "response";

export interface MapFact { label: string; value: string }
export interface MapGatewaySlot {
  position: MapSlotPosition;
  label: "Free" | "HyperShell check" | "Your function" | "Unknown";
  governance: MapGovernance;
  controlId: string;
  facts: MapFact[];
  // What occupies the slot, as the backend reported it.
  functionName?: string;
  ref?: string;
}

export interface BackendMapNode {
  id: string;
  kind: MapNodeKind;
  column: MapColumnId;
  title: string;
  sub: string;
  chips: Chip[];
  gap: boolean;
  facts: MapFact[];
  gaps: string[];
  governance: MapGovernance;
  slots?: MapGatewaySlot[];
  plans?: GovernancePlan[];
  href?: string;
  /** An end of a model or tool call no gateway checks: shown in the gaps view with its bright, dashed edge. */
  onUncheckedCall?: true;
}

/** Whether the gaps view dims this card: only one that is neither a gap nor an end of an unchecked call. */
export function dimmedInGapsView(node: BackendMapNode): boolean {
  return !node.gap && node.onUncheckedCall !== true;
}

export interface BackendMapEdge {
  id: string;
  source: string;
  target: string;
  governance: MapGovernance;
  label?: string;
  route?: "tool-path";
  path?: "bypass";
}

export interface BackendMapColumn { id: MapColumnId; label: string; nodeIds: string[] }

export interface BackendMapModel {
  columns: BackendMapColumn[];
  nodes: BackendMapNode[];
  edges: BackendMapEdge[];
  nodeById: Record<string, BackendMapNode>;
  /** Items that are on no path, drawn in their own row under the connected graph (column "standalone"). */
  standalone: string[];
}

const columnDefinitions: Array<{ id: MapColumnId; label: string; optional?: boolean }> = [
  { id: "callers", label: "Callers", optional: true },
  { id: "entry-gateways", label: "Entry gateways" },
  { id: "agents", label: "Agents" },
  { id: "dependencies", label: "Dependencies", optional: true },
  { id: "tool-gateways", label: "Tool gateways" },
  { id: "tool-targets", label: "Tool targets" },
  { id: "sinks", label: "Models and tools", optional: true },
];

// What a dependsOn edge says its dependency is for (detail.dependency); undefined when the backend doesn't say.
function dependencyUse(edge: GovernanceEdge): string | undefined {
  const use = edge.detail?.dependency;
  return typeof use === "string" ? use : undefined;
}

// Where the map draws an identity or dependency, from the graph's relations (never from a display kind):
// - one that belongs to exactly one node (an identity, a memory, or a credential of one tool target) is a row on it;
// - a model or tool an agent uses is a sink after the tool targets, its edges drawn as not checked;
// - anything else (an identity no node owns, a shared memory, an environment, an unmarked dependency) is on no path,
//   and sits in its own row under the connected graph.
type Disposition = { as: "row"; owner: string } | { as: "sink" } | { as: "standalone" } | { as: "box" };

function disposition(node: GovernanceNode, graph: GovernanceGraph, roles: ReadonlyMap<string, string>,
  hasFinding: boolean): Disposition {
  if (node.role !== "identity" && node.role !== "dependency") return { as: "box" };
  const incoming = graph.edges.filter((edge) => edge.targetNodeId === node.id);
  const outgoing = graph.edges.some((edge) => edge.sourceNodeId === node.id);
  if (node.role === "identity") {
    const owners = [...new Set(incoming.filter((edge) => edge.relation === "runsAsIdentity").map((edge) => edge.sourceNodeId))];
    if (hasFinding) return { as: "box" };
    return owners.length === 1 && !outgoing && incoming.length === 1 ? { as: "row", owner: owners[0]! } : { as: "standalone" };
  }
  const uses = new Set(incoming.map(dependencyUse));
  if (incoming.length > 0 && incoming.every((edge) => edge.relation === "dependsOn")
    && [...uses].every((use) => use === "model" || use === "tool")) return { as: "sink" };
  if (hasFinding) return { as: "box" };
  const owners = [...new Set(incoming.map((edge) => edge.sourceNodeId))];
  const single = owners.length === 1 && incoming.length === 1 && !outgoing && incoming[0]!.relation === "dependsOn";
  const use = dependencyUse(incoming[0] ?? ({} as GovernanceEdge));
  if (single && (use === "memory" || (use === "credential" && roles.get(owners[0]!) === "toolTarget"))) {
    return { as: "row", owner: owners[0]! };
  }
  return { as: "standalone" };
}

function nodePlacement(role: string): { column: MapColumnId; kind: MapNodeKind } {
  switch (role) {
    case "caller": return { column: "callers", kind: "caller" };
    case "entry": return { column: "entry-gateways", kind: "entry-gateway" };
    case "agent": return { column: "agents", kind: "agent" };
    case "instance": return { column: "dependencies", kind: "dependency" };
    case "toolGateway": return { column: "tool-gateways", kind: "tool-gateway" };
    case "toolTarget": return { column: "tool-targets", kind: "tool-target" };
    case "dependency":
    case "identity":
    case "control": return { column: "dependencies", kind: "dependency" };
    default: return { column: "dependencies", kind: "resource" };
  }
}

function governanceChip(state: string): Chip {
  switch (state) {
    case "enforced": return { label: "Enforced", tone: "good" };
    case "notApplicable": return { label: "Not applicable", tone: "mute" };
    case "bypass": return { label: "Bypass", tone: "bad" };
    case "auditOnly": return { label: "Audit only", tone: "warn" };
    case "failsOpen": return { label: "Fails open", tone: "warn" };
    case "notChecked": return { label: "Not checked", tone: "warn" };
    default: return { label: inventoryText(state), tone: "mute" };
  }
}

function detailValue(value: unknown): string | undefined {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null) return "None";
  if (Array.isArray(value) && value.every((item) => ["string", "number", "boolean"].includes(typeof item))) {
    return value.map(String).join(", ");
  }
  return undefined;
}

function nodeFacts(node: GovernanceNode): MapFact[] {
  return [
    { label: "Role", value: inventoryText(node.role) },
    { label: "Type", value: node.nativeKind },
    ...(node.status === undefined ? [] : [{ label: "Status", value: node.status }]),
    ...(node.identity === undefined ? [] : [
      { label: "Identity mode", value: inventoryText(node.identity.mode) },
      { label: "Identity evidence", value: node.identity.note },
    ]),
    ...(node.control === undefined ? [] : [
      { label: "Control", value: inventoryText(node.control.state) },
      ...(node.control.note === undefined ? [] : [{ label: "Control evidence", value: node.control.note }]),
    ]),
    ...(node.nativeRef === undefined ? [] : [{ label: "Native reference", value: node.nativeRef }]),
    ...Object.entries(node.nativeDetail ?? {}).flatMap(([label, value]) => {
      const shown = detailValue(value);
      return shown === undefined ? [] : [{ label: inventoryText(label), value: shown }];
    }),
  ];
}

function governanceStyle(state: string): MapGovernance {
  switch (state) {
    case "enforced": return "enforced";
    case "auditOnly":
    case "failsOpen": return "audit";
    case "notChecked":
    case "bypass": return "unchecked";
    case "notApplicable": return "not-applicable";
    default: return "unknown";
  }
}

const governanceStrength: Record<MapGovernance, number> = {
  unknown: 0,
  unchecked: 1,
  audit: 2,
  enforced: 3,
  "not-applicable": 4,
};

function weakestIncomingGovernance(
  nodeId: string,
  edges: readonly GovernanceEdge[],
  ignoreControlEdges = false,
): MapGovernance {
  const incoming = edges
    .filter((edge) => edge.targetNodeId === nodeId && (!ignoreControlEdges || edge.relation !== "controls"))
    .map((edge) => governanceStyle(edge.governance.state));
  return incoming.reduce((weakest, candidate) =>
    governanceStrength[candidate] < governanceStrength[weakest] ? candidate : weakest,
  incoming[0] ?? "unknown");
}

function gatewaySlots(
  nodeId: string,
  nodes: readonly GovernanceNode[],
  edges: readonly GovernanceEdge[],
): MapGatewaySlot[] | undefined {
  const controls = new Map(nodes.map((node) => [node.id, node]));
  const slots = edges.flatMap((edge): MapGatewaySlot[] => {
    if (edge.targetNodeId !== nodeId || edge.relation !== "controls") return [];
    const position = edge.detail?.slot;
    if (position !== "request" && position !== "response") return [];
    const control = controls.get(edge.sourceNodeId);
    if (control?.role !== "control") return [];
    const governance = governanceStyle(control.control?.state ?? edge.governance.state);
    const label = governance === "enforced"
      ? "HyperShell check"
      : governance === "unchecked" && control.control?.state === "bypass"
        ? "Your function"
        : governance === "not-applicable"
          ? "Free"
          : "Unknown";
    const functionName = control.nativeDetail?.functionName;
    return [{
      position,
      label,
      governance,
      controlId: control.id,
      facts: nodeFacts(control),
      ...(typeof functionName === "string" && functionName !== "" ? { functionName } : {}),
      ...(control.nativeRef === undefined ? {} : { ref: control.nativeRef }),
    }];
  });
  if (slots.length === 0) return undefined;
  return (["request", "response"] as const).flatMap((position) =>
    slots.filter((slot) => slot.position === position).slice(0, 1));
}

function edgeLabel(edge: GovernanceEdge): string | undefined {
  return ["enforced", "bypass", "notApplicable", "auditOnly", "failsOpen", "notChecked"].includes(edge.governance.state)
    ? undefined
    : inventoryText(edge.governance.state);
}

export function buildBackendMapModel(view: BackendInventoryView): BackendMapModel {
  const graph = view.inventory.graphStatus?.status === "reported" ? view.inventory.graph : undefined;
  if (graph === undefined) return { columns: [], nodes: [], edges: [], nodeById: {}, standalone: [] };

  const roles = new Map(graph.nodes.map((node) => [node.id, node.role]));
  const nodeFindings = (node: GovernanceNode) => {
    const evidenceNodeIds = new Set(graph.edges.flatMap((edge) =>
      edge.targetNodeId === node.id && edge.relation === "controls" ? [edge.sourceNodeId] : []));
    return graph.findings.filter((finding) =>
      finding.nodeIds.includes(node.id) || finding.nodeIds.some((id) => evidenceNodeIds.has(id)));
  };
  // Any finding of its own keeps a node a box, an informational one too, so its finding stays listed on the map.
  const dispositions = new Map(graph.nodes.map((node) => [node.id,
    disposition(node, graph, roles, nodeFindings(node).length > 0)]));
  // Rows each owner gets from what belongs to it alone, in the graph's order.
  const ownedRows = new Map<string, MapFact[]>();
  for (const node of graph.nodes) {
    const shown = dispositions.get(node.id);
    if (shown?.as !== "row") continue;
    ownedRows.set(shown.owner, [...(ownedRows.get(shown.owner) ?? []), { label: node.nativeKind, value: node.displayName }]);
  }

  const nodes = graph.nodes.filter((node) => node.role !== "control" && dispositions.get(node.id)?.as !== "row")
    .map((node): BackendMapNode => {
    const shown = dispositions.get(node.id)?.as;
    const placement = shown === "sink" ? { column: "sinks" as const, kind: "sink" as const }
      : shown === "standalone" ? { column: "standalone" as const, kind: nodePlacement(node.role).kind }
        : nodePlacement(node.role);
    const findings = nodeFindings(node);
    // An informational finding is listed, but does not mark the node as a gap.
    const gapCount = findings.filter((finding) => finding.severity !== "info").length;
    const slots = node.role === "entry" || node.role === "toolGateway"
      ? gatewaySlots(node.id, graph.nodes, graph.edges)
      : undefined;
    return {
      id: node.id,
      ...placement,
      title: node.displayName,
      sub: node.nativeKind,
      chips: [
        ...(node.status === undefined ? [] : [statusChip(node.status)]),
        ...(node.control === undefined ? [] : [governanceChip(node.control.state)]),
        ...(gapCount === 0 ? [] : [{ label: `${gapCount} gap${gapCount === 1 ? "" : "s"}`, tone: "high" } as Chip]),
      ],
      // A gateway whose request slot isn't HyperShell's check leaves its path unchecked, finding or not.
      gap: gapCount > 0 || (slots?.some((slot) => slot.position === "request" && slot.governance !== "enforced") ?? false),
      facts: [...nodeFacts(node), ...(ownedRows.get(node.id) ?? [])],
      gaps: findings.map((finding) => finding.summary),
      governance: weakestIncomingGovernance(
        node.id,
        graph.edges,
        node.role === "entry" || node.role === "toolGateway",
      ),
      ...(slots === undefined ? {} : { slots }),
      ...(node.role === "agent" ? { href: `/agents/${encodeURIComponent(node.nativeRef ?? node.id)}` } : {}),
    };
  });
  const nodeIds = new Set(nodes.filter((node) => node.column !== "standalone").map((node) => node.id));
  const edges = graph.edges
    .filter((edge) => nodeIds.has(edge.sourceNodeId) && nodeIds.has(edge.targetNodeId))
    .map((edge): BackendMapEdge => dispositions.get(edge.targetNodeId)?.as === "sink"
      // A model or tool the agent calls directly, past any tool gateway: nothing checks that call, so it's drawn as
      // not checked (the legend's dashed line). The graph keeps the edge as data (notApplicable), so paths and findings
      // don't count it.
      ? { id: edge.id, source: edge.sourceNodeId, target: edge.targetNodeId, governance: "unchecked" }
      : {
        id: edge.id,
        source: edge.sourceNodeId,
        target: edge.targetNodeId,
        governance: governanceStyle(edge.governance.state),
        ...(edgeLabel(edge) === undefined ? {} : { label: edgeLabel(edge) }),
        ...(edge.relation === "reachesToolsVia" ? { route: "tool-path" } : {}),
        ...(edge.governance.state === "bypass" ? { path: "bypass" } : {}),
      });
  const uncheckedCallEnds = new Set(edges.flatMap((edge) =>
    dispositions.get(edge.target)?.as === "sink" ? [edge.source, edge.target] : []));
  for (const node of nodes) if (uncheckedCallEnds.has(node.id)) node.onUncheckedCall = true;
  const nodeById = Object.fromEntries(nodes.map((node) => [node.id, node]));
  const columns = columnDefinitions
    .map(({ id, label, optional }) => ({ id, label, optional, nodeIds: nodes.filter((node) => node.column === id).map((node) => node.id) }))
    .filter(({ optional, nodeIds }) => optional !== true || nodeIds.length > 0)
    .map(({ id, label, nodeIds }) => ({ id, label, nodeIds }));
  const standalone = nodes.filter((node) => node.column === "standalone").map((node) => node.id);
  return { columns, nodes, edges, nodeById, standalone };
}

export function connectedNodeIds(nodeId: string, edges: readonly BackendMapEdge[]): Set<string> {
  const connected = new Set([nodeId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of edges) {
      if (connected.has(edge.source) && !connected.has(edge.target)) {
        connected.add(edge.target);
        changed = true;
      }
      if (connected.has(edge.target) && !connected.has(edge.source)) {
        connected.add(edge.source);
        changed = true;
      }
    }
  }
  return connected;
}
