import { Check, Minus, X } from "lucide-react";
import Link from "@/components/link.tsx";
import type { ComponentProps, ReactNode } from "react";

import { Button } from "@/components/ui/button.tsx";
import type {
  AgentLauncher,
  AgentRemoveResult,
  AgentSaveResult,
  AgentTestRunInput,
  AgentTestRunResult,
} from "@/lib/agent-registration.ts";
import {
  agentInstances,
  inventoryText,
  type GovernanceGraph,
  type GovernanceNode,
  type NeutralFinding,
} from "@/lib/backend-detail.ts";
import { relativeAge } from "@/lib/format.ts";
import { agentRows, type AgentReadItem } from "@/lib/onboarding.ts";
import { startedByLabel, type RunDetail, type RunViewer } from "@/lib/runs.ts";

import { AgentManagement } from "./agent-management.tsx";
import { AgentTestRun } from "./agent-test-run.tsx";
import { CopyButton } from "./copy-button.tsx";
import { DataTable } from "./data-table.tsx";
import { FindingFix } from "./finding-fix.tsx";
import { PageHeader } from "./page-header.tsx";
import { RunStop, type StopRunAction } from "./run-stop.tsx";
import { ScanNow } from "./scan-now.tsx";
import { TabCount } from "./tab-count.tsx";

export type AgentTab = "overview" | "instances" | "findings" | "runs";

export interface AgentDetail {
  agent: AgentReadItem;
  graph?: GovernanceGraph;
  graphStatus?: { status: string; reason?: string };
  findings?: Array<{ code?: string; evidence?: unknown }>;
}

interface AgentDetailActions {
  edit(agentId: string, tools: string[]): Promise<AgentSaveResult>;
  remove(agentId: string): Promise<AgentRemoveResult>;
  start(agentId: string, input: AgentTestRunInput): Promise<AgentTestRunResult>;
  stop: StopRunAction;
  scan?: Pick<ComponentProps<typeof ScanNow>, "start" | "progress">;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="grid gap-3">
      <h2 className="m-0 text-[15px] font-bold text-hunter">{title}</h2>
      {children}
    </section>
  );
}

function agentNode(detail: AgentDetail): GovernanceNode | undefined {
  return detail.graph?.nodes.find((node) => node.role === "agent" && (
    node.id === detail.agent.agentId ||
    node.nativeRef === detail.agent.agentId ||
    node.nativeRef === detail.agent.launcherArn
  ));
}

function nodeName(graph: GovernanceGraph, nodeId: string): string {
  return graph.nodes.find((node) => node.id === nodeId)?.displayName ?? nodeId;
}

function isPass(state: string | undefined): boolean {
  return state === "enforced" || state === "governed" || state === "supported" || state === "fixed";
}

function AgentTabs({ agentId, current, findingCount, instanceCount }: {
  agentId: string;
  current: AgentTab;
  findingCount: number;
  instanceCount?: number;
}) {
  const tabs: Array<[AgentTab, string, number | undefined]> = [
    ["overview", "Overview", undefined],
    ...(instanceCount === undefined ? [] : [["instances", "Instances", instanceCount] as [AgentTab, string, number]]),
    ["findings", "Findings", findingCount > 0 ? findingCount : undefined],
    ["runs", "Runs", undefined],
  ];
  return (
    <nav aria-label="Agent sections" className="flex gap-5 overflow-x-auto border-b border-border">
      {tabs.map(([tab, label, count]) => (
        <Link
          key={tab}
          href={`/agents/${encodeURIComponent(agentId)}?tab=${tab}`}
          aria-current={tab === current ? "page" : undefined}
          className={`-mb-px flex h-[38px] shrink-0 items-center gap-1.5 border-b-2 text-sm ${
            tab === current ? "border-hunter font-bold text-hunter" : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          {label}{count === undefined ? null : <>{" "}<TabCount count={count} /></>}
        </Link>
      ))}
    </nav>
  );
}

type SignalState = "pass" | "gap" | "unknown";

interface AgentSignal {
  label: "Admission" | "Tools" | "Network" | "Identity";
  state: SignalState;
  text: string;
  finding: boolean;
}

function capabilityNote(graph: GovernanceGraph | undefined, name: string): string | undefined {
  return graph?.capabilities.find((capability) => capability.name === name)?.note;
}

function capabilityFinding(graph: GovernanceGraph | undefined, name: string): NeutralFinding | undefined {
  return graph?.findings.find((finding) => finding.capability === name);
}

function admissionSignal(graph: GovernanceGraph | undefined, node: GovernanceNode | undefined): AgentSignal {
  if (graph === undefined || node === undefined) {
    return { label: "Admission", state: "unknown", text: "No data", finding: false };
  }
  const edges = graph.edges.filter((edge) => edge.relation === "starts" && edge.targetNodeId === node.id);
  const finding = capabilityFinding(graph, "admission");
  const gap = edges.find((edge) => !isPass(edge.governance.state));
  if (finding !== undefined || gap !== undefined) {
    const check = gap?.governance.checkNodeId === undefined
      ? undefined
      : graph.nodes.find((candidate) => candidate.id === gap.governance.checkNodeId)?.control?.note;
    return {
      label: "Admission",
      state: "gap",
      text: finding?.summary ?? gap?.governance.note ?? check ?? "A start path is not checked.",
      finding: finding !== undefined,
    };
  }
  if (edges.length === 0) {
    return { label: "Admission", state: "unknown", text: capabilityNote(graph, "admission") ?? "No data", finding: false };
  }
  const sources = [...new Set(edges.map((edge) => nodeName(graph, edge.sourceNodeId)))];
  return { label: "Admission", state: "pass", text: `Only through ${sources.join(", ")}`, finding: false };
}

function toolsSignal(agent: AgentReadItem, graph: GovernanceGraph | undefined, node: GovernanceNode | undefined): AgentSignal {
  if (graph === undefined || node === undefined) {
    return { label: "Tools", state: "unknown", text: "No data", finding: false };
  }
  const edges = graph.edges.filter((edge) => edge.relation === "reachesToolsVia" && edge.sourceNodeId === node.id);
  const finding = capabilityFinding(graph, "toolRequests");
  const state = (edge: (typeof edges)[number]) => edge.governance.checkNodeId === undefined
    ? edge.governance.state
    : graph.nodes.find((candidate) => candidate.id === edge.governance.checkNodeId)?.control?.state ?? edge.governance.state;
  const gap = edges.find((edge) => !isPass(state(edge)));
  if (finding !== undefined || gap !== undefined) {
    return {
      label: "Tools",
      state: "gap",
      text: finding?.summary ?? gap?.governance.note ?? "A tool path is not checked.",
      finding: finding !== undefined,
    };
  }
  if (edges.length === 0) {
    return {
      label: "Tools",
      state: "unknown",
      text: agent.tools?.length ? agent.tools.join(", ") : capabilityNote(graph, "toolRequests") ?? "No data",
      finding: false,
    };
  }
  const gateways = [...new Set(edges.map((edge) => nodeName(graph, edge.targetNodeId)))];
  const tools = agent.tools?.length ? `${agent.tools.join(", ")} through ` : "Through ";
  return { label: "Tools", state: "pass", text: `${tools}${gateways.join(", ")} (checked)`, finding: false };
}

function networkSignal(graph: GovernanceGraph | undefined): AgentSignal {
  if (graph === undefined) return { label: "Network", state: "unknown", text: "No data", finding: false };
  const finding = capabilityFinding(graph, "networkEgress");
  if (finding !== undefined) return { label: "Network", state: "gap", text: finding.summary, finding: true };
  const capability = graph.capabilities.find(({ name }) => name === "networkEgress");
  if (capability?.status === "supported") {
    return { label: "Network", state: "pass", text: capability.note ?? "No gap reported.", finding: false };
  }
  return { label: "Network", state: "unknown", text: capability?.note ?? "No data", finding: false };
}

function identitySignal(launcher: AgentLauncher | undefined, detail: AgentDetail): AgentSignal {
  const finding = detail.findings?.find(({ code }) => code === "agent.shared-runtime.high-privilege");
  return {
    label: "Identity",
    state: "gap",
    text: finding === undefined
      ? `Shared with ${launcher?.name ?? "its launcher"}`
      : "Write access shares the launcher's identity.",
    finding: finding !== undefined,
  };
}

function agentSignals(detail: AgentDetail, launcher: AgentLauncher | undefined, graph: GovernanceGraph | undefined, node: GovernanceNode | undefined): AgentSignal[] {
  const common = [admissionSignal(graph, node), toolsSignal(detail.agent, graph, node)];
  return detail.agent.assurance === "vouched"
    ? [...common, identitySignal(launcher, detail)]
    : [...common, networkSignal(graph)];
}

function SignalMark({ state }: { state: SignalState }) {
  const Icon = state === "pass" ? Check : state === "gap" ? X : Minus;
  return <Icon aria-hidden="true" className={`size-4 shrink-0 ${state === "pass" ? "text-hunter" : state === "gap" ? "text-warn-foreground" : "text-muted-foreground"}`} />;
}

function Overview({ detail, graph, node, launcher, runs, now }: {
  detail: AgentDetail;
  graph?: GovernanceGraph;
  node?: GovernanceNode;
  launcher?: AgentLauncher;
  runs: RunDetail[];
  now: number;
}) {
  const signals = agentSignals(detail, launcher, graph, node);
  const latest = [...runs].sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))[0];
  const startPaths = graph === undefined || node === undefined ? [] : graph.edges.filter((edge) => edge.relation === "starts" && edge.targetNodeId === node.id);
  const controls = graph?.nodes.filter((item) => item.role === "control") ?? [];
  const dependencies = graph === undefined || node === undefined ? [] : graph.edges.filter((edge) =>
    edge.sourceNodeId === node.id && (edge.relation === "dependsOn" || edge.relation === "runsAsIdentity"));
  return (
    <div className="grid gap-4">
      <ul aria-label="Agent checks" className="m-0 grid list-none overflow-hidden rounded-card border border-border p-0">
        {signals.map((signal) => (
          <li className="grid grid-cols-[minmax(90px,120px)_minmax(0,1fr)_auto] items-center gap-3 border-t border-row px-4 py-3 first:border-t-0 max-[560px]:grid-cols-[minmax(0,1fr)_auto]" key={signal.label}>
            <strong className="text-sm max-[560px]:col-span-2">{signal.label}</strong>
            <span className="flex min-w-0 items-center gap-2 text-sm"><SignalMark state={signal.state} /><span>{signal.text}</span></span>
            {signal.finding ? <Link className="text-sm" href={`/agents/${encodeURIComponent(detail.agent.agentId)}?tab=findings`}>Findings</Link> : <span />}
          </li>
        ))}
        <li className="grid grid-cols-[minmax(90px,120px)_minmax(0,1fr)_auto] items-center gap-3 border-t border-row px-4 py-3 max-[560px]:grid-cols-[minmax(0,1fr)_auto]">
          <strong className="text-sm max-[560px]:col-span-2">Last run</strong>
          <span className="text-sm">{latest === undefined ? "None yet" : `${latest.result === undefined ? latest.status : inventoryText(latest.result)} · ${relativeAge(latest.startedAt, now)}`}</span>
          <Link className="text-sm" href={`/agents/${encodeURIComponent(detail.agent.agentId)}?tab=runs`}>Runs</Link>
        </li>
      </ul>
      <details className="rounded-card border border-border px-4 py-3">
        <summary className="cursor-pointer text-sm font-semibold">Details</summary>
        {graph === undefined || node === undefined ? <p className="mb-0 text-sm text-muted-foreground">No data</p> : (
          <dl className="mt-3 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm max-[560px]:grid-cols-1">
            <dt className="font-semibold">Admission path</dt>
            <dd className="m-0">{startPaths.length === 0 ? "No data" : startPaths.map((edge) => `${nodeName(graph, edge.sourceNodeId)} → ${nodeName(graph, edge.targetNodeId)}`).join("; ")}</dd>
            <dt className="font-semibold">Checks</dt>
            <dd className="m-0">{controls.length === 0 ? "No data" : controls.map((control) => `${control.displayName}: ${inventoryText(control.control?.state ?? "notReported")}`).join("; ")}</dd>
            <dt className="font-semibold">Dependencies</dt>
            <dd className="m-0">{dependencies.length === 0 ? "No data" : dependencies.map((edge) => nodeName(graph, edge.targetNodeId)).join(", ")}</dd>
          </dl>
        )}
      </details>
    </div>
  );
}

function Instances({ graph, node }: { graph?: GovernanceGraph; node?: GovernanceNode }) {
  const instances = graph === undefined || node === undefined ? undefined : agentInstances(graph, node.id);
  const items = instances?.items ?? [];
  return (
    <Section title="Instances">
      <DataTable
        label="Instances"
        stackOnPhone
        columns="minmax(0,1.5fr) minmax(0,.8fr) minmax(0,1fr)"
        head={["Instance", "Status", "Kind"]}
        empty="No data"
        rows={items.map((instance) => [
          <span key="instance" className="font-mono text-sm [overflow-wrap:anywhere]">{instance.displayName}</span>,
          <span key="status" className="text-sm">{inventoryText(instance.status ?? "notReported")}</span>,
          <span key="kind" className="text-sm">{instance.nativeKind}</span>,
        ])}
      />
    </Section>
  );
}

function SharedIdentityFinding({ detail }: { detail: AgentDetail }) {
  const finding = detail.findings?.find(({ code }) => code === "agent.shared-runtime.high-privilege");
  const tools = typeof finding?.evidence === "object" && finding.evidence !== null && Array.isArray((finding.evidence as { tools?: unknown }).tools)
    ? (finding.evidence as { tools: unknown[] }).tools.flatMap((tool) => {
      if (typeof tool !== "object" || tool === null) return [];
      const { name, action } = tool as { name?: unknown; action?: unknown };
      return typeof name === "string" && typeof action === "string" ? [{ name, action }] : [];
    })
    : [];
  if (finding === undefined) return null;
  return (
    <section className="grid gap-3 rounded-card border border-warn bg-warn/30 p-4">
      <h2 className="m-0 text-[15px] font-bold text-hunter">Write access uses a shared identity</h2>
      <p className="m-0 text-sm">Move this agent to its own runtime so its write access is isolated.</p>
      {tools.length === 0 ? null : (
        <ul className="rows">{tools.map(({ name, action }) => (
          <li key={name}><span className="font-mono">{name}</span><span>{inventoryText(action)}</span></li>
        ))}</ul>
      )}
    </section>
  );
}

function Findings({ findings, detail, scan }: { findings: NeutralFinding[]; detail: AgentDetail; scan?: ReactNode }) {
  return (
    <div className="grid gap-4">
      <SharedIdentityFinding detail={detail} />
      {findings.length === 0 ? (
        detail.findings?.length ? null : <p className="notice">No data</p>
      ) : findings.map((finding, index) => (
        <FindingFix key={`${finding.code}-${index}`} finding={finding} scan={scan} />
      ))}
    </div>
  );
}

function Runs({ runs, canManage, stop, now, viewer }: {
  runs: RunDetail[];
  canManage: boolean;
  stop: StopRunAction;
  now: number;
  viewer?: RunViewer;
}) {
  return (
    <DataTable
      label="Runs"
      stackOnPhone
      columns="minmax(0,1fr) minmax(0,1fr) minmax(0,.8fr) minmax(0,1fr)"
      head={["Run", "Started by", "Result", "When"]}
      empty="No data"
      rows={runs.map((run) => ({
        cells: [
          <Link key="run" href={`/runs/${encodeURIComponent(run.runId)}`} className="font-mono text-sm font-semibold underline decoration-link-underline underline-offset-[3px]">{run.runId}</Link>,
          <span key="actor" className="text-sm">{startedByLabel(run.startedBy, viewer) ?? "Not recorded"}</span>,
          <span key="result" className="text-sm">{inventoryText(run.result ?? run.status)}</span>,
          <time key="started" className="text-sm" dateTime={run.startedAt}>{relativeAge(run.startedAt, now)}</time>,
        ],
        detail: canManage && run.canStop ? <RunStop runId={run.runId} stop={stop} /> : undefined,
      }))}
    />
  );
}

function Metadata({ detail, launcher, now }: { detail: AgentDetail; launcher?: AgentLauncher; now: number }) {
  const { agent } = detail;
  const row = agentRows([agent])[0]!;
  const vouched = agent.assurance === "vouched";
  const kind = vouched ? `Agent on ${launcher?.name ?? "a launcher"}` : agent.kind ?? "Not reported";
  const identity = vouched ? `Shared with ${launcher?.name ?? "its launcher"}` : agent.assurance === "attested" ? "Own" : row.assurance;
  return (
    <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm max-[560px]:grid-cols-1 max-[560px]:gap-y-0">
      <dt className="font-semibold">Backend</dt>
      <dd className="m-0">{agent.backend === undefined ? "Not reported" : <Link href={`/backends/${encodeURIComponent(agent.backend.id)}`}>{agent.backend.name}</Link>}</dd>
      <dt className="font-semibold">Kind</dt><dd className="m-0">{kind}</dd>
      <dt className="font-semibold">Identity</dt><dd className="m-0">{identity}</dd>
      <dt className="font-semibold">Last seen</dt><dd className="m-0">{agent.lastSeenAt === undefined ? "Never seen" : relativeAge(agent.lastSeenAt, now)}</dd>
      <dt className="font-semibold">ID</dt>
      <dd className="m-0 flex min-w-0 items-center gap-1">
        <span id="agent-id-value" className="min-w-0 break-all font-mono text-[13px]">{agent.agentId}</span>
        <CopyButton label="Copy ID" value={agent.agentId} selectTargetId="agent-id-value" />
      </dd>
    </dl>
  );
}

// What a test run may grant: a registered agent's envelope, or for a discovered runtime run as itself, the tools
// its backend offers it. Names of the entries that start the agent and of where its tools come from, as reported.
function testRunFacts(agent: AgentReadItem, runtime: AgentLauncher | undefined, graph: GovernanceGraph | undefined,
  node: GovernanceNode | undefined) {
  const tools = agent.assurance === "vouched" ? agent.tools ?? [] : runtime?.tools.map(({ name }) => name) ?? [];
  if (graph === undefined || node === undefined) return { tools, entries: [], toolSources: [] };
  const names = (ids: string[]) => [...new Set(ids.map((id) => nodeName(graph, id)))];
  const roleOf = (id: string) => graph.nodes.find((candidate) => candidate.id === id)?.role;
  return {
    tools,
    entries: names(graph.edges
      .filter((edge) => edge.relation === "starts" && edge.targetNodeId === node.id && roleOf(edge.sourceNodeId) === "entry")
      .map((edge) => edge.sourceNodeId)),
    toolSources: names(graph.edges
      .filter((edge) => edge.relation === "reachesToolsVia" && edge.sourceNodeId === node.id)
      .map((edge) => edge.targetNodeId)),
  };
}

export function AgentDetailView({ detail, launcher, runtime, runs, tab, canManage, isLauncher, now, actions, viewer }: {
  detail: AgentDetail;
  launcher?: AgentLauncher;
  // This agent as a runtime its backend reports, when it is one: what it may be test-run with as itself.
  runtime?: AgentLauncher;
  runs: RunDetail[];
  tab: AgentTab;
  canManage: boolean;
  isLauncher: boolean;
  now: number;
  actions: AgentDetailActions;
  // The signed-in person, so their own runs read as theirs.
  viewer?: RunViewer;
}) {
  const { agent } = detail;
  const graph = detail.graphStatus?.status === "reported" ? detail.graph : undefined;
  const node = agentNode({ ...detail, graph });
  const vouched = agent.assurance === "vouched";
  const findingCount = (graph?.findings.length ?? 0) + (detail.findings?.length ?? 0);
  const instances = graph === undefined || node === undefined ? undefined : agentInstances(graph, node.id);
  const instanceCount = instances?.status === "supported" ? instances.items.length : undefined;
  const current = tab === "instances" && instanceCount === undefined ? "overview" : tab;
  const signals = agentSignals(detail, launcher, graph, node);
  const passing = signals.filter((signal) => signal.state === "pass").length;
  const actionsView = canManage ? (
    <>
      {isLauncher ? (
        <Button asChild variant="outline"><Link href={`/agents/register?launcher=${encodeURIComponent(agent.agentId)}`}>Add agent to this launcher</Link></Button>
      ) : null}
      <AgentTestRun
        agentId={agent.agentId}
        agentName={agent.displayName}
        {...testRunFacts(agent, runtime, graph, node)}
        start={actions.start}
      />
      {vouched ? <Button asChild variant="outline"><Link href="#manage-agent">Edit tools</Link></Button> : null}
      {vouched ? <Button asChild variant="outline"><Link href="#manage-agent">Unregister</Link></Button> : null}
    </>
  ) : undefined;
  return (
    <>
      <PageHeader
        title={agent.displayName}
        back={{ href: "/agents", label: "← Agents" }}
        badges={<span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${passing === signals.length ? "bg-good text-good-foreground" : "bg-warn text-warn-foreground"}`}>{passing} of {signals.length} checks</span>}
        actions={actionsView}
      />
      <Metadata detail={detail} launcher={launcher} now={now} />
      <AgentTabs agentId={agent.agentId} current={current} findingCount={findingCount} instanceCount={instanceCount} />
      {current === "overview" ? <Overview detail={detail} graph={graph} node={node} launcher={launcher} runs={runs} now={now} /> : null}
      {current === "instances" ? <Instances graph={graph} node={node} /> : null}
      {current === "findings" ? (
        <Findings
          findings={graph?.findings ?? []}
          detail={detail}
          scan={canManage && agent.backend !== undefined && actions.scan !== undefined
            ? <ScanNow bare backendId={agent.backend.id} start={actions.scan.start} progress={actions.scan.progress} />
            : undefined}
        />
      ) : null}
      {current === "runs" ? <Runs runs={runs} canManage={canManage} stop={actions.stop} now={now} viewer={viewer} /> : null}
      {canManage ? (
        vouched ? (
          <div className="grid gap-8 border-t border-border pt-6">
            <div id="manage-agent"><AgentManagement
              agentId={agent.agentId}
              availableTools={launcher?.tools ?? (agent.tools ?? []).map((name) => ({ name }))}
              selectedTools={agent.tools ?? []}
              edit={actions.edit}
              remove={actions.remove}
            /></div>
          </div>
        ) : null
      ) : null}
    </>
  );
}
