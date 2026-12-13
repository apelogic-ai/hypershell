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
  | "callers" | "entry-gateways" | "agents" | "dependencies" | "tool-gateways" | "tool-targets" | "target-dependencies";
export type MapNodeKind = "caller" | "entry-gateway" | "agent" | "dependency" | "resource" | "tool-gateway" | "tool-target" | "missing-entry";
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
}

const columnDefinitions: Array<{ id: MapColumnId; label: string; optional?: boolean }> = [
  { id: "callers", label: "Callers", optional: true },
  { id: "entry-gateways", label: "Entry gateways" },
  { id: "agents", label: "Agents" },
  { id: "dependencies", label: "Dependencies", optional: true },
  { id: "tool-gateways", label: "Tool gateways" },
  { id: "tool-targets", label: "Tool targets" },
  { id: "target-dependencies", label: "Used by tool targets", optional: true },
];

// A dependency that only tool targets use sits after them, so its edges read left to right instead of running back
// across the map.
function targetOnlyDependency(node: GovernanceNode, graph: GovernanceGraph): boolean {
  if (node.role !== "dependency") return false;
  const roles = new Map(graph.nodes.map((candidate) => [candidate.id, candidate.role]));
  const sources = graph.edges.filter((edge) => edge.targetNodeId === node.id).map((edge) => roles.get(edge.sourceNodeId));
  return sources.length > 0 && sources.every((role) => role === "toolTarget");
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
      { label: "Identity", value: inventoryText(node.identity.mode) },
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
  if (graph === undefined) return { columns: [], nodes: [], edges: [], nodeById: {} };

  const nodes = graph.nodes.filter((node) => node.role !== "control").map((node): BackendMapNode => {
    const placement = targetOnlyDependency(node, graph) ? { column: "target-dependencies" as const, kind: "dependency" as const }
      : nodePlacement(node.role);
    const evidenceNodeIds = new Set(graph.edges.flatMap((edge) =>
      edge.targetNodeId === node.id && edge.relation === "controls" ? [edge.sourceNodeId] : []));
    const findings = graph.findings.filter((finding) =>
      finding.nodeIds.includes(node.id) || finding.nodeIds.some((id) => evidenceNodeIds.has(id)));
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
      facts: nodeFacts(node),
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
  const nodeIds = new Set(nodes.map((node) => node.id));
  const edges = graph.edges
    .filter((edge) => nodeIds.has(edge.sourceNodeId) && nodeIds.has(edge.targetNodeId))
    .map((edge): BackendMapEdge => ({
      id: edge.id,
      source: edge.sourceNodeId,
      target: edge.targetNodeId,
      governance: governanceStyle(edge.governance.state),
      ...(edgeLabel(edge) === undefined ? {} : { label: edgeLabel(edge) }),
      ...(edge.relation === "reachesToolsVia" ? { route: "tool-path" } : {}),
      ...(edge.governance.state === "bypass" ? { path: "bypass" } : {}),
    }));
  const nodeById = Object.fromEntries(nodes.map((node) => [node.id, node]));
  const columns = columnDefinitions
    .map(({ id, label, optional }) => ({ id, label, optional, nodeIds: nodes.filter((node) => node.column === id).map((node) => node.id) }))
    .filter(({ optional, nodeIds }) => optional !== true || nodeIds.length > 0)
    .map(({ id, label, nodeIds }) => ({ id, label, nodeIds }));
  return { columns, nodes, edges, nodeById };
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
