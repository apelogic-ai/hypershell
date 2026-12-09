import {
  coverageChip,
  findingTitle,
  gatewayConfiguration,
  gatewayRole,
  statusChip,
  targetCheckChip,
  targetToolsText,
  targetTypeText,
  type BackendInventoryView,
  type Chip,
  type InventoryGateway,
  type InventoryRuntime,
} from "@/lib/backend-detail.ts";

export type MapColumnId = "entry-gateways" | "agents" | "tool-gateways" | "tool-targets";
export type MapNodeKind = "entry-gateway" | "agent" | "tool-gateway" | "tool-target" | "missing-entry";
export type MapEdgeTone = "checked" | "unchecked" | "bypass";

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
  href?: string;
}

export interface BackendMapEdge {
  id: string;
  source: string;
  target: string;
  tone: MapEdgeTone;
}

export interface BackendMapColumn { id: MapColumnId; label: string; nodeIds: string[] }

export interface BackendMapModel {
  columns: BackendMapColumn[];
  nodes: BackendMapNode[];
  edges: BackendMapEdge[];
  nodeById: Record<string, BackendMapNode>;
}

const columns = (): BackendMapColumn[] => [
  { id: "entry-gateways", label: "Entry gateways", nodeIds: [] },
  { id: "agents", label: "Agents", nodeIds: [] },
  { id: "tool-gateways", label: "Tool gateways", nodeIds: [] },
  { id: "tool-targets", label: "Tool targets", nodeIds: [] },
];

const value = (input: string | undefined) => input ?? "Not reported";
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const edgeId = (source: string, target: string) => `${source}=>${target}`;

function runtimeEdgeTone(runtime: InventoryRuntime): MapEdgeTone | undefined {
  switch (runtime.governanceState) {
    case "closed":
    case "governed-tools":
    case "governed":
      return "checked";
    case "ungoverned":
      return "bypass";
    default:
      return undefined;
  }
}

function targetEdgeTone(inventory: BackendInventoryView["inventory"], gateway: InventoryGateway): MapEdgeTone | undefined {
  const chip = targetCheckChip(inventory, gateway);
  return chip?.tone === "good" ? "checked" : chip?.tone === "warn" ? "unchecked" : undefined;
}

function findingGaps(view: BackendInventoryView, references: ReadonlySet<string>): string[] {
  return view.inventory.findings
    .filter((finding) => references.has(finding.resourceRef))
    .map((finding) => findingTitle(finding.code));
}

function gatewayNode(view: BackendInventoryView, gateway: InventoryGateway, entry: boolean): BackendMapNode {
  const gaps = findingGaps(view, new Set([
    gateway.gatewayArn,
    ...(gateway.workloadIdentityArn === undefined ? [] : [gateway.workloadIdentityArn]),
    ...(gateway.policyEngine === undefined ? [] : [gateway.policyEngine.arn]),
  ]));
  return {
    id: gateway.gatewayArn,
    kind: entry ? "entry-gateway" : "tool-gateway",
    column: entry ? "entry-gateways" : "tool-gateways",
    title: gateway.name,
    sub: gatewayConfiguration(gateway),
    chips: [
      statusChip(gateway.status),
      ...(gaps.length === 0 ? [] : [{ label: plural(gaps.length, "gap"), tone: "bad" } as Chip]),
    ],
    gap: gaps.length > 0,
    facts: [
      { label: "Role", value: entry ? "Entry" : "Tools" },
      { label: "Status", value: value(gateway.status) },
      { label: "Setup", value: gatewayConfiguration(gateway) },
    ],
    gaps,
  };
}

function runtimeNode(view: BackendInventoryView, runtime: InventoryRuntime, reachedThrough: string[]): BackendMapNode {
  const governanceGaps = (runtime.governanceGaps ?? []).flatMap((gap) => gap.summary === undefined ? [] : [gap.summary]);
  const findings = findingGaps(view, new Set([
    runtime.agentRuntimeArn,
    ...(runtime.workloadIdentityArn === undefined ? [] : [runtime.workloadIdentityArn]),
    ...(runtime.endpoints ?? []).map((endpoint) => endpoint.agentRuntimeEndpointArn),
  ]));
  const gaps = [...new Set([...governanceGaps, ...findings])];
  const coverage = coverageChip(runtime.governanceState);
  return {
    id: runtime.agentRuntimeArn,
    kind: "agent",
    column: "agents",
    title: runtime.agentRuntimeName ?? runtime.agentRuntimeId,
    sub: runtime.agentRuntimeId,
    chips: [
      coverage,
      ...(governanceGaps.length === 0 ? [] : [{ label: plural(governanceGaps.length, "gap"), tone: "bad" } as Chip]),
    ],
    gap: gaps.length > 0,
    facts: [
      { label: "Runtime", value: runtime.agentRuntimeId },
      { label: "Status", value: value(runtime.status) },
      { label: "Coverage", value: coverage.label },
      { label: "Reached through", value: reachedThrough.join(", ") || "No entry gateway reported" },
    ],
    gaps,
    href: `/agents/${encodeURIComponent(runtime.agentRuntimeId)}`,
  };
}

export function buildBackendMapModel(view: BackendInventoryView): BackendMapModel {
  const mapColumns = columns();
  const nodes: BackendMapNode[] = [];
  const edges: BackendMapEdge[] = [];
  const runtimes = new Map(view.inventory.runtimes.map((runtime) => [runtime.agentRuntimeArn, runtime]));
  const reachedThrough = new Map<string, string[]>();
  const entryGateways = view.inventory.gateways.filter((gateway) => gatewayRole(gateway) === "Entry");

  for (const gateway of view.inventory.gateways) {
    const entry = gatewayRole(gateway) === "Entry";
    nodes.push(gatewayNode(view, gateway, entry));
    for (const target of gateway.targets) {
      const runtimeArn = target.detail?.runtimeArn;
      if (runtimeArn !== undefined && runtimes.has(runtimeArn)) {
        const list = reachedThrough.get(runtimeArn) ?? [];
        list.push(gateway.name);
        reachedThrough.set(runtimeArn, list);
        const tone = runtimeEdgeTone(runtimes.get(runtimeArn)!);
        if (tone !== undefined) edges.push({ id: edgeId(gateway.gatewayArn, runtimeArn), source: gateway.gatewayArn, target: runtimeArn, tone });
        continue;
      }

      const id = `${gateway.gatewayArn}/target/${target.targetId}`;
      const check = targetCheckChip(view.inventory, gateway);
      const gatewayGaps = findingGaps(view, new Set([gateway.gatewayArn]));
      const targetGaps = findingGaps(view, new Set([target.targetId, id]));
      const gaps = [...new Set([...gatewayGaps, ...targetGaps])];
      nodes.push({
        id,
        kind: "tool-target",
        column: "tool-targets",
        title: target.name,
        sub: [targetTypeText(target.targetType), targetToolsText(target)].filter((part) => part !== undefined).join(" · "),
        chips: [statusChip(target.status), ...(check === undefined ? [] : [check])],
        gap: gaps.length > 0 || check?.tone === "warn",
        facts: [
          { label: "Behind", value: gateway.name },
          { label: "Type", value: targetTypeText(target.targetType) },
          { label: "Tools", value: targetToolsText(target) ?? "Not counted" },
          { label: "Status", value: value(target.status) },
          ...(check === undefined ? [] : [{ label: "Calls", value: check.label }]),
        ],
        gaps,
      });
      const tone = targetEdgeTone(view.inventory, gateway);
      if (tone !== undefined) edges.push({ id: edgeId(gateway.gatewayArn, id), source: gateway.gatewayArn, target: id, tone });
    }
  }

  if (entryGateways.length === 0 && view.inventory.runtimes.length > 0) {
    const id = "missing-entry-gateway";
    nodes.unshift({
      id,
      kind: "missing-entry",
      column: "entry-gateways",
      title: "No entry gateway",
      sub: "No reported route to these agents",
      chips: [{ label: "Gap", tone: "bad" }],
      gap: true,
      facts: [{ label: "Effect", value: "No entry gateway was reported for this backend" }],
      gaps: ["No entry gateway was reported."],
    });
    for (const runtime of view.inventory.runtimes) {
      if (runtimeEdgeTone(runtime) === "bypass") {
        edges.push({ id: edgeId(id, runtime.agentRuntimeArn), source: id, target: runtime.agentRuntimeArn, tone: "bypass" });
      }
    }
  }

  for (const runtime of view.inventory.runtimes) nodes.push(runtimeNode(view, runtime, reachedThrough.get(runtime.agentRuntimeArn) ?? []));

  const nodeById = Object.fromEntries(nodes.map((node) => [node.id, node]));
  for (const node of nodes) mapColumns.find((column) => column.id === node.column)!.nodeIds.push(node.id);
  return { columns: mapColumns, nodes, edges, nodeById };
}

export function connectedNodeIds(start: string, edges: readonly BackendMapEdge[]): Set<string> {
  const seen = new Set([start]);
  const pending = [start];
  while (pending.length > 0) {
    const current = pending.shift()!;
    for (const edge of edges) {
      const next = edge.source === current ? edge.target : edge.target === current ? edge.source : undefined;
      if (next === undefined || seen.has(next)) continue;
      seen.add(next);
      pending.push(next);
    }
  }
  return seen;
}
