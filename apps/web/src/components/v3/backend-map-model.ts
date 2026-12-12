import {
  inventoryText,
  statusChip,
  type BackendInventoryView,
  type Chip,
  type GovernanceEdge,
  type GovernanceNode,
  type GovernancePlan,
} from "@/lib/backend-detail.ts";

export type MapColumnId = "callers" | "entry-gateways" | "agents" | "dependencies" | "tool-gateways" | "tool-targets";
export type MapNodeKind = "caller" | "entry-gateway" | "agent" | "dependency" | "resource" | "tool-gateway" | "tool-target" | "missing-entry";
export type MapEdgeTone = "checked" | "unchecked" | "bypass" | "neutral";

export interface MapFact { label: string; value: string }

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
  plans?: GovernancePlan[];
  href?: string;
}

export interface BackendMapEdge {
  id: string;
  source: string;
  target: string;
  tone: MapEdgeTone;
  label?: string;
  route?: "tool-path";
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
  { id: "dependencies", label: "Dependencies and controls", optional: true },
  { id: "tool-gateways", label: "Tool gateways" },
  { id: "tool-targets", label: "Tool targets" },
];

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
    { label: "Native kind", value: node.nativeKind },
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

function edgeTone(edge: GovernanceEdge): MapEdgeTone {
  switch (edge.governance.state) {
    case "enforced": return "checked";
    case "bypass": return "bypass";
    case "notApplicable": return "neutral";
    case "auditOnly":
    case "failsOpen":
    case "notChecked": return "unchecked";
    default: return "neutral";
  }
}

function edgeLabel(edge: GovernanceEdge): string | undefined {
  return ["enforced", "bypass", "notApplicable", "auditOnly", "failsOpen", "notChecked"].includes(edge.governance.state)
    ? undefined
    : inventoryText(edge.governance.state);
}

export function buildBackendMapModel(view: BackendInventoryView): BackendMapModel {
  const graph = view.inventory.graphStatus?.status === "reported" ? view.inventory.graph : undefined;
  if (graph === undefined) return { columns: [], nodes: [], edges: [], nodeById: {} };

  const nodes = graph.nodes.map((node): BackendMapNode => {
    const placement = nodePlacement(node.role);
    const findings = graph.findings.filter((finding) => finding.nodeIds.includes(node.id));
    return {
      id: node.id,
      ...placement,
      title: node.displayName,
      sub: node.nativeKind,
      chips: [
        ...(node.status === undefined ? [] : [statusChip(node.status)]),
        ...(node.control === undefined ? [] : [governanceChip(node.control.state)]),
        ...(findings.length === 0 ? [] : [{ label: `${findings.length} gap${findings.length === 1 ? "" : "s"}`, tone: "high" } as Chip]),
      ],
      gap: findings.length > 0,
      facts: nodeFacts(node),
      gaps: findings.map((finding) => finding.summary),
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
      tone: edgeTone(edge),
      ...(edgeLabel(edge) === undefined ? {} : { label: edgeLabel(edge) }),
      ...(edge.relation === "reachesToolsVia" ? { route: "tool-path" } : {}),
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
