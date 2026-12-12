import {
  graphNotReportedText,
  type BackendInventoryView,
  type GovernanceGraph,
  type GovernanceNode,
  type NeutralFinding,
} from "./backend-detail.ts";
import { backendRows, type BackendList } from "./onboarding.ts";
import type { RunSummary } from "./runs.ts";

export type FleetInventoryRead =
  | { backendId: string; status: "loaded"; view: BackendInventoryView }
  | { backendId: string; status: "notFound" | "unavailable" };

export interface PathPosture {
  governed: number;
  gaps: number;
  unknown: number;
}

export interface BackendPosture {
  id: string;
  name: string;
  type: string;
  lastHeartbeatAt?: string;
  lastScanAt?: string;
  paths?: PathPosture;
  graphMessage?: string;
}

export interface PostureFinding {
  backendId: string;
  summary: string;
  severity: string;
  state?: string;
  resource: string;
  href: string;
}

export interface AgentGapPosture {
  backendId: string;
  id: string;
  name: string;
  href: string;
  findingCount: number;
  severity: string;
}

export interface FleetPosture {
  backends: BackendPosture[];
  openFindings: PostureFinding[];
  findingSeverityCounts: Array<{ severity: string; count: number }>;
  unknownStateFindings: PostureFinding[];
  agentsWithGaps: AgentGapPosture[];
}

export interface RunAttention {
  runId: string;
  agentId: string;
  backendId: string;
  startedAt: string;
  kind: "held" | "refused";
  href: string;
}

const GAP_STATES = new Set(["auditOnly", "failsOpen", "notChecked", "bypass"]);
const KNOWN_FINDING_STATES = new Set(["open", "waiting", "observing", "fixed", "accepted"]);
const SEVERITY_RANK: Readonly<Record<string, number>> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
  unknown: 0,
};

function reportedGraph(view: BackendInventoryView | undefined): GovernanceGraph | undefined {
  return view?.inventory.graphStatus?.status === "reported" ? view.inventory.graph : undefined;
}

function pathPosture(graph: GovernanceGraph): PathPosture {
  return graph.edges.reduce<PathPosture>((counts, edge) => {
    if (edge.relation === "controls") return counts;
    if (edge.governance.state === "enforced") counts.governed += 1;
    else if (GAP_STATES.has(edge.governance.state)) counts.gaps += 1;
    else if (edge.governance.state !== "notApplicable") counts.unknown += 1;
    return counts;
  }, { governed: 0, gaps: 0, unknown: 0 });
}

function textField(value: unknown, fallback: string): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function findingState(finding: NeutralFinding): string | undefined {
  const value = (finding as NeutralFinding & { state?: unknown }).state;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function findingSeverity(finding: NeutralFinding): string {
  return textField((finding as Partial<NeutralFinding>).severity, "unknown");
}

function findingAgent(graph: GovernanceGraph, finding: NeutralFinding): GovernanceNode | undefined {
  const nodeIds = new Set(finding.nodeIds);
  return graph.nodes.find((node) => node.role === "agent" && nodeIds.has(node.id));
}

function severityRank(severity: string): number {
  return SEVERITY_RANK[severity.toLowerCase()] ?? 0;
}

function postureFinding(
  backend: BackendPosture,
  graph: GovernanceGraph,
  finding: NeutralFinding,
): PostureFinding {
  const agent = findingAgent(graph, finding);
  const state = findingState(finding);
  return {
    backendId: backend.id,
    summary: finding.summary,
    severity: findingSeverity(finding),
    ...(state === undefined ? {} : { state }),
    resource: agent?.displayName ?? backend.name,
    href: agent === undefined
      ? `/backends/${encodeURIComponent(backend.id)}?tab=findings`
      : `/agents/${encodeURIComponent(agent.nativeRef ?? agent.id)}`,
  };
}

function backendPosture(
  row: ReturnType<typeof backendRows>[number],
  read: FleetInventoryRead | undefined,
): BackendPosture {
  const graph = read?.status === "loaded" ? reportedGraph(read.view) : undefined;
  const base = {
    id: row.id,
    name: row.name,
    type: graph?.backend.type ?? row.kind ?? "Unknown",
    ...(row.lastHeartbeatAt === undefined ? {} : { lastHeartbeatAt: row.lastHeartbeatAt }),
    ...(row.lastDiscoveryAt === undefined ? {} : { lastScanAt: row.lastDiscoveryAt }),
  };
  if (read?.status === "unavailable") {
    return { ...base, graphMessage: "Posture unavailable. Try again shortly." };
  }
  if (graph !== undefined) return { ...base, paths: pathPosture(graph) };
  return {
    ...base,
    graphMessage: read?.status === "loaded"
      ? graphNotReportedText(read.view.inventory)
      : "Graph not reported. This Governor has not reported a neutral graph yet.",
  };
}

function compareFindings(left: PostureFinding, right: PostureFinding): number {
  return severityRank(right.severity) - severityRank(left.severity)
    || left.summary.localeCompare(right.summary);
}

function severityCounts(findings: readonly PostureFinding[]): Array<{ severity: string; count: number }> {
  const counts = new Map<string, { severity: string; count: number }>();
  for (const finding of findings) {
    const key = finding.severity.toLowerCase();
    const current = counts.get(key);
    if (current === undefined) counts.set(key, { severity: finding.severity, count: 1 });
    else current.count += 1;
  }
  return [...counts.values()].sort((left, right) =>
    severityRank(right.severity) - severityRank(left.severity)
      || left.severity.localeCompare(right.severity));
}

export function buildFleetPosture(
  list: BackendList,
  inventories: readonly FleetInventoryRead[],
): FleetPosture {
  const reads = new Map(inventories.map((read) => [read.backendId, read]));
  const rows = backendRows(list);
  const backends = rows.map((row) => backendPosture(row, reads.get(row.id)));
  const openFindings: PostureFinding[] = [];
  const unknownStateFindings: PostureFinding[] = [];
  const agentGaps = new Map<string, AgentGapPosture>();

  for (const backend of backends) {
    const read = reads.get(backend.id);
    const graph = read?.status === "loaded" ? reportedGraph(read.view) : undefined;
    if (graph === undefined) continue;
    for (const finding of graph.findings) {
      const state = findingState(finding);
      const projected = postureFinding(backend, graph, finding);
      if (state === "open") {
        openFindings.push(projected);
        const agent = findingAgent(graph, finding);
        if (agent === undefined) continue;
        const key = `${backend.id}\u0000${agent.id}`;
        const existing = agentGaps.get(key);
        const severity = findingSeverity(finding);
        if (existing === undefined) {
          agentGaps.set(key, {
            backendId: backend.id,
            id: agent.id,
            name: agent.displayName,
            href: `/agents/${encodeURIComponent(agent.nativeRef ?? agent.id)}`,
            findingCount: 1,
            severity,
          });
        } else {
          existing.findingCount += 1;
          if (severityRank(severity) > severityRank(existing.severity)) existing.severity = severity;
        }
      } else if (state === undefined || !KNOWN_FINDING_STATES.has(state)) {
        unknownStateFindings.push(projected);
      }
    }
  }

  openFindings.sort(compareFindings);
  return {
    backends,
    openFindings,
    findingSeverityCounts: severityCounts(openFindings),
    unknownStateFindings: unknownStateFindings.sort(compareFindings),
    agentsWithGaps: [...agentGaps.values()]
      .sort((left, right) => right.findingCount - left.findingCount || left.name.localeCompare(right.name))
      .slice(0, 5),
  };
}

export function recentRunAttention(runs: readonly RunSummary[], limit = 5): RunAttention[] {
  return runs.flatMap((run): RunAttention[] => {
    if (run.result !== "held" && run.result !== "refused") return [];
    return [{
      runId: run.runId,
      agentId: run.agentId,
      backendId: run.backendId,
      startedAt: run.startedAt,
      kind: run.result,
      href: run.result === "held"
        ? `/held-runs/${encodeURIComponent(run.runId)}`
        : `/runs/${encodeURIComponent(run.runId)}`,
    }];
  }).sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt)).slice(0, limit);
}
