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

export type MapColumnId = "callers" | "entry-gateways" | "agents" | "tool-gateways" | "tool-targets";
export type MapNodeKind = "caller" | "entry-gateway" | "agent" | "tool-gateway" | "tool-target" | "missing-entry";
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

const ANY_IAM_PRINCIPAL = "Any principal this account's IAM allows";
const ANY_TOKEN_HOLDER = "Anyone with an accepted token";
// The last path segment of a principal ARN, or the whole value when it has none.
const principalName = (arn: string) => arn.slice(arn.lastIndexOf("/") + 1) || arn;

// Who can call the agent, in plain words, from the reported evaluation. Evaluations added later read as not known.
function whoCanCall(callers: NonNullable<InventoryRuntime["callers"]>): string {
  switch (callers.evaluation) {
    case "listed":
      return callers.principals.length === 0
        ? "No one"
        : `Only ${callers.principals.map((caller) => principalName(caller.principalArn)).join(", ")}`;
    case "open": return ANY_IAM_PRINCIPAL;
    case "tokenOnly": return ANY_TOKEN_HOLDER;
    default: return "Not known";
  }
}

// The callers that reach the agent without passing a gateway: each listed principal that is not an entry gateway's
// role, or one stand-in for an open or token-only agent. Open callers are never listed.
function directCallers(runtime: InventoryRuntime): Array<{ id: string; title: string; sub: string; fact: MapFact }> {
  switch (runtime.callers?.evaluation) {
    case "listed":
      return runtime.callers.principals
        .filter((caller) => caller.route !== "entryGateway")
        .map((caller) => ({
          id: `caller:${caller.principalArn}`,
          title: principalName(caller.principalArn),
          sub: caller.principalArn,
          fact: { label: "Principal", value: caller.principalArn },
        }));
    // A stand-in has no second line: its title is a sentence and takes the card's two lines.
    case "open": return [{ id: "caller:any-iam-principal", title: ANY_IAM_PRINCIPAL, sub: "", fact: { label: "Named in the report", value: "No" } }];
    case "tokenOnly": return [{ id: "caller:any-token-holder", title: ANY_TOKEN_HOLDER, sub: "", fact: { label: "Named in the report", value: "No" } }];
    default: return [];
  }
}

// Which tool gateways the agent's configuration names. A Governor that reports callers also reports these, so
// with callers present and no gateway named, that is said plainly; an older report gets no row at all.
function toolGatewayText(runtime: InventoryRuntime, named: string[]): string | undefined {
  const outside = (runtime.toolGatewayArns ?? []).length - named.length;
  const parts = [...named, ...(outside > 0 ? [outside === 1 ? "a gateway not in this report" : `${outside} gateways not in this report`] : [])];
  if (parts.length > 0) return parts.join(", ");
  return runtime.callers === undefined ? undefined : "None stated in its configuration";
}

function runtimeNode(view: BackendInventoryView, runtime: InventoryRuntime, reachedThrough: string[], toolGateways: string[]): BackendMapNode {
  const toolGatewayRow = toolGatewayText(runtime, toolGateways);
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
      ...(runtime.callers === undefined ? [] : [{ label: "Who can call", value: whoCanCall(runtime.callers) }]),
      ...(toolGatewayRow === undefined ? [] : [{ label: "Calls tools through", value: toolGatewayRow }]),
    ],
    gaps,
    href: `/agents/${encodeURIComponent(runtime.agentRuntimeArn)}`,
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
        const tone = targetEdgeTone(view.inventory, gateway);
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
  }

  const gateways = new Map(view.inventory.gateways.map((gateway) => [gateway.gatewayArn, gateway]));
  const callerNodes = new Map<string, BackendMapNode>();
  for (const runtime of view.inventory.runtimes) {
    const toolGateways = (runtime.toolGatewayArns ?? []).flatMap((arn) => gateways.get(arn) ?? []);
    nodes.push(runtimeNode(view, runtime, reachedThrough.get(runtime.agentRuntimeArn) ?? [], toolGateways.map((gateway) => gateway.name)));
    for (const caller of directCallers(runtime)) {
      const node = callerNodes.get(caller.id) ?? {
        id: caller.id,
        kind: "caller" as const,
        column: "callers" as const,
        title: caller.title,
        sub: caller.sub,
        chips: [{ label: "Direct", tone: "warn" } as Chip],
        gap: true,
        facts: [{ label: "Route", value: "Calls the agent directly, without passing an entry gateway" }, caller.fact],
        gaps: [],
      };
      callerNodes.set(caller.id, node);
      edges.push({ id: edgeId(caller.id, runtime.agentRuntimeArn), source: caller.id, target: runtime.agentRuntimeArn, tone: "bypass" });
    }
    for (const gateway of toolGateways) {
      const tone = targetEdgeTone(view.inventory, gateway);
      if (tone !== undefined) edges.push({ id: edgeId(runtime.agentRuntimeArn, gateway.gatewayArn), source: runtime.agentRuntimeArn, target: gateway.gatewayArn, tone });
    }
  }
  // The Callers column appears only when a report names a direct caller, so older reports render as before.
  if (callerNodes.size > 0) {
    mapColumns.unshift({ id: "callers", label: "Callers", nodeIds: [] });
    nodes.unshift(...callerNodes.values());
  }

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
