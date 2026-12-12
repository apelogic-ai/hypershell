import Link from "next/link";
import type { ReactNode } from "react";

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
  type GovernanceEdge,
  type GovernanceGraph,
  type GovernanceNode,
  type NeutralFinding,
} from "@/lib/backend-detail.ts";
import { relativeAge } from "@/lib/format.ts";
import { agentRows, type AgentReadItem } from "@/lib/onboarding.ts";
import type { RunDetail } from "@/lib/runs.ts";

import { AgentManagement } from "./agent-management.tsx";
import { AgentTestRun } from "./agent-test-run.tsx";
import { DataTable } from "./data-table.tsx";
import { Fact, Facts } from "./facts.tsx";
import { PageHeader } from "./page-header.tsx";
import { RunStop, type StopRunAction } from "./run-stop.tsx";
import { ToneChip } from "./tone-chip.tsx";

export type AgentTab = "overview" | "instances" | "envelope" | "findings" | "runs";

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

function stateTone(state: string | undefined): "good" | "warn" | "mute" {
  if (state === "enforced" || state === "governed" || state === "supported" || state === "fixed") return "good";
  if (state === undefined || state === "notReported" || state === "notApplicable" || state === "unknown") return "mute";
  return "warn";
}

function findingTone(severity: string): "high" | "warn" | "mute" {
  if (severity === "critical" || severity === "high") return "high";
  if (severity === "medium") return "warn";
  return "mute";
}

function AgentTabs({ agentId, current, vouched, findingCount }: {
  agentId: string;
  current: AgentTab;
  vouched: boolean;
  findingCount?: number;
}) {
  const tabs: Array<[AgentTab, string]> = [
    ["overview", "Overview"],
    ["instances", "Instances"],
    ...(vouched ? [["envelope", "Envelope"]] as Array<[AgentTab, string]> : []),
    ["findings", findingCount === undefined ? "Findings" : `Findings ${findingCount}`],
    ["runs", "Runs"],
  ];
  return (
    <nav aria-label="Agent sections" className="flex gap-5 overflow-x-auto border-b border-border">
      {tabs.map(([tab, label]) => (
        <Link
          key={tab}
          href={`/agents/${encodeURIComponent(agentId)}?tab=${tab}`}
          aria-current={tab === current ? "page" : undefined}
          className={`-mb-px flex h-[38px] shrink-0 items-center border-b-2 text-sm ${
            tab === current ? "border-hunter font-bold text-hunter" : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

function ReachedPath({ graph, node }: { graph: GovernanceGraph; node: GovernanceNode }) {
  const starts = graph.edges.filter((edge) => edge.relation === "starts" && edge.targetNodeId === node.id);
  return (
    <Section title="How it's reached">
      {starts.length === 0 ? <p className="notice">No start path available.</p> : (
        <DataTable
          label="How this agent is reached"
          stackOnPhone
          columns="minmax(0,1fr) minmax(0,1fr) minmax(0,.7fr) minmax(0,1.5fr)"
          head={["From", "To", "State", "Note"]}
          empty="No start path available."
          rows={starts.map((edge) => [
            <span key="from" className="text-sm font-semibold">{nodeName(graph, edge.sourceNodeId)}</span>,
            <span key="to" className="text-sm">{nodeName(graph, edge.targetNodeId)}</span>,
            <ToneChip key="state" chip={{ label: inventoryText(edge.governance.state), tone: stateTone(edge.governance.state) }} />,
            <span key="note" className="text-sm text-muted-foreground">{edge.governance.note ?? "No note."}</span>,
          ])}
        />
      )}
    </Section>
  );
}

function Controls({ nodes }: { nodes: GovernanceNode[] }) {
  const controls = nodes.filter((node) => node.role === "control");
  return (
    <Section title="Controls">
      {controls.length === 0 ? <p className="notice">No controls available.</p> : (
        <ul className="rows">
          {controls.map((node) => (
            <li key={node.id}>
              <span className="flex flex-wrap items-center gap-2">
                <strong>{node.displayName}</strong>
                <ToneChip chip={{ label: inventoryText(node.control?.state ?? "notReported"), tone: stateTone(node.control?.state) }} />
              </span>
              {node.control?.note === undefined ? null : <span>{node.control.note}</span>}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function Dependencies({ graph }: { graph: GovernanceGraph }) {
  const dependencies = graph.edges.filter((edge) => edge.relation === "dependsOn" || edge.relation === "runsAsIdentity");
  return (
    <Section title="Depends on">
      {dependencies.length === 0 ? <p className="notice">No dependencies available.</p> : (
        <ul className="rows">
          {dependencies.map((edge) => (
            <li key={edge.id}>
              <strong>{inventoryText(edge.relation)}</strong>
              <span>{nodeName(graph, edge.targetNodeId)}</span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function displayNative(value: unknown): string {
  if (value === null) return "None";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function BackendDetails({ node, backendType }: { node: GovernanceNode; backendType: string }) {
  const entries = Object.entries(node.nativeDetail ?? {});
  if (entries.length === 0) return null;
  return (
    <details className="rounded-card border border-border bg-card p-4">
      <summary className="cursor-pointer text-sm font-semibold">Backend details · {backendType}</summary>
      <dl className="mt-4">
        {entries.map(([field, value]) => (
          <div key={field}>
            <dt>{field}</dt>
            <dd className="break-all font-mono text-sm">{displayNative(value)}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function HighPrivilegeFinding({ detail }: { detail: AgentDetail }) {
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
      <h2 className="m-0 text-[15px] font-bold text-hunter">High-privilege tools on a shared runtime</h2>
      <p className="m-0 text-sm">This vouched agent can use high-privilege tools while sharing its launcher runtime.</p>
      {tools.length === 0 ? null : (
        <ul className="rows">{tools.map(({ name, action }) => (
          <li key={name}><span className="font-mono">{name}</span><span>{inventoryText(action)}</span></li>
        ))}</ul>
      )}
      <p className="m-0 text-sm"><strong>What to do:</strong> Move this agent to its own runtime so its high-privilege tools are isolated.</p>
    </section>
  );
}

function OverviewFindings({ findings }: { findings: NeutralFinding[] }) {
  if (findings.length === 0) return null;
  return (
    <Section title="What keeps it from being governed">
      <ul className="rows">
        {findings.map((finding) => (
          <li key={finding.code}>
            <strong>{finding.summary}</strong>
            <span>{finding.fix}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Overview({ detail, graph, node }: { detail: AgentDetail; graph?: GovernanceGraph; node?: GovernanceNode }) {
  if (graph === undefined || node === undefined) return <p className="notice">No data</p>;
  return (
    <div className="grid gap-6">
      <HighPrivilegeFinding detail={detail} />
      <OverviewFindings findings={graph.findings} />
      <ReachedPath graph={graph} node={node} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Controls nodes={graph.nodes} />
        <Dependencies graph={graph} />
      </div>
      <BackendDetails node={node} backendType={graph.backend.type} />
    </div>
  );
}

function Instances({ graph, node, agent }: { graph?: GovernanceGraph; node?: GovernanceNode; agent: AgentReadItem }) {
  if (graph === undefined || node === undefined) return <Section title="Instances"><p className="notice">No data</p></Section>;
  const instances = graph === undefined || node === undefined ? undefined : agentInstances(graph, node.id);
  const status = instances?.status ?? agent.instances?.status ?? "notReported";
  const note = instances?.note ?? agent.instances?.note;
  if (status !== "supported") {
    return <Section title="Instances"><p className="notice">{inventoryText(status)}{note === undefined ? "." : `. ${note}`}</p></Section>;
  }
  const items = instances?.items ?? [];
  return (
    <Section title="Instances">
      <DataTable
        label="Instances"
        stackOnPhone
        columns="minmax(0,1.5fr) minmax(0,.8fr) minmax(0,1fr)"
        head={["Instance", "Status", "Kind"]}
        empty="No instances are running."
        rows={items.map((instance) => [
          <span key="instance" className="font-mono text-sm [overflow-wrap:anywhere]">{instance.displayName}</span>,
          <span key="status" className="text-sm">{inventoryText(instance.status ?? "notReported")}</span>,
          <span key="kind" className="text-sm">{instance.nativeKind}</span>,
        ])}
      />
    </Section>
  );
}

function Envelope({ agent, launcher }: { agent: AgentReadItem; launcher?: AgentLauncher }) {
  const selected = new Set(agent.tools ?? []);
  const ceiling = new Map(launcher?.tools.map((tool) => [tool.name, tool]));
  const names = [...new Set([...(launcher?.tools.map(({ name }) => name) ?? []), ...(agent.tools ?? [])])];
  return (
    <div className="grid gap-3">
      <h2 className="m-0 text-[15px] font-bold text-hunter">What a run may use</h2>
      <p className="m-0 text-sm text-muted-foreground">A run may use only tools in both the agent envelope and the launcher's available tools.</p>
      <DataTable
        label="Envelope"
        stackOnPhone
        columns="minmax(0,1.5fr) minmax(0,.7fr) minmax(0,.7fr) minmax(0,.7fr) minmax(0,.8fr)"
        head={["Tool", "Effect", "Envelope", "Ceiling", "Run may use"]}
        empty="No envelope or launcher tools available."
        rows={names.map((name) => {
          const tool = ceiling.get(name);
          const inEnvelope = selected.has(name);
          const inCeiling = tool !== undefined;
          return [
            <span key="tool" className="font-mono text-sm [overflow-wrap:anywhere]">{name}</span>,
            <span key="effect" className="text-sm">{inventoryText(tool?.action ?? "notReported")}</span>,
            <span key="envelope" className="text-sm">{inEnvelope ? "Yes" : "No"}</span>,
            <span key="ceiling" className="text-sm">{launcher === undefined ? "Not reported" : inCeiling ? "Yes" : "No"}</span>,
            <ToneChip key="allowed" chip={{
              label: launcher === undefined ? "Not reported" : inEnvelope && inCeiling ? "Yes" : "No",
              tone: launcher !== undefined && inEnvelope && inCeiling ? "good" : "mute",
            }} />,
          ];
        })}
      />
    </div>
  );
}

function Findings({ findings, detail }: { findings: NeutralFinding[]; detail: AgentDetail }) {
  return (
    <div className="grid gap-4">
      <HighPrivilegeFinding detail={detail} />
      {findings.length === 0 ? (
        detail.findings?.length ? null : <p className="notice">No findings.</p>
      ) : (
        <DataTable
          label="Findings"
          stackOnPhone
          columns="minmax(0,1.5fr) minmax(0,.65fr) minmax(0,.7fr) minmax(0,1.5fr)"
          head={["Finding", "Severity", "State", "What to do"]}
          empty="No findings."
          rows={findings.map((finding) => [
            <span key="summary" className="grid gap-1 text-sm"><strong>{finding.summary}</strong><span className="font-mono text-xs text-muted-foreground">{finding.code}</span></span>,
            <ToneChip key="severity" chip={{ label: inventoryText(finding.severity), tone: findingTone(finding.severity) }} />,
            <ToneChip key="state" chip={{ label: inventoryText(finding.state ?? "notReported"), tone: stateTone(finding.state) }} />,
            <span key="fix" className="text-sm">{finding.fix}</span>,
          ])}
        />
      )}
    </div>
  );
}

function Runs({ runs, canManage, stop }: { runs: RunDetail[]; canManage: boolean; stop: StopRunAction }) {
  return (
    <DataTable
      label="Runs"
      stackOnPhone
      columns="minmax(0,1fr) minmax(0,1fr) minmax(0,1fr) minmax(0,.8fr) minmax(0,.8fr) minmax(0,1fr)"
      head={["Run", "Started by", "Harness", "Status", "Result", "Started"]}
      empty="No runs were recorded for this agent."
      rows={runs.map((run) => ({
        cells: [
          <Link key="run" href={`/runs/${encodeURIComponent(run.runId)}`} className="font-mono text-sm font-semibold underline decoration-link-underline underline-offset-[3px]">{run.runId}</Link>,
          <span key="actor" className="text-sm">{run.startedBy?.id ?? "Not recorded"}</span>,
          <span key="harness" className="text-sm">{run.harness ?? "Not recorded"}</span>,
          <span key="status" className="text-sm">{run.status}</span>,
          <span key="result" className="text-sm">{run.result === undefined ? "Not recorded" : inventoryText(run.result)}</span>,
          <time key="started" className="text-sm" dateTime={run.startedAt}>{new Date(run.startedAt).toLocaleString()}</time>,
        ],
        detail: canManage && run.canStop ? <RunStop runId={run.runId} stop={stop} /> : undefined,
      }))}
    />
  );
}

export function AgentDetailView({ detail, launcher, runs, tab, canManage, now, actions }: {
  detail: AgentDetail;
  launcher?: AgentLauncher;
  runs: RunDetail[];
  tab: AgentTab;
  canManage: boolean;
  now: number;
  actions: AgentDetailActions;
}) {
  const { agent } = detail;
  const [row] = agentRows([agent]);
  const graph = detail.graphStatus?.status === "reported" ? detail.graph : undefined;
  const node = agentNode({ ...detail, graph });
  const vouched = agent.assurance === "vouched";
  const current = tab === "envelope" && !vouched ? "overview" : tab;
  const legacyFindingCount = detail.findings?.length ?? 0;
  const findingCount = graph === undefined
    ? legacyFindingCount === 0 ? undefined : legacyFindingCount
    : graph.findings.length + legacyFindingCount;
  const instanceText = agent.instances?.status === "supported"
    ? `${agent.instances.count ?? 0} found`
    : inventoryText(agent.instances?.status ?? "notReported");
  return (
    <>
      <PageHeader
        title={agent.displayName}
        back={{ href: "/agents", label: "← Agents" }}
        badges={(
          <>
            {agent.backend === undefined ? null : <ToneChip chip={{ label: agent.backend.type, tone: "info" }} />}
            <ToneChip chip={{ label: row!.assurance, tone: vouched || agent.assurance === "attested" ? "good" : "mute" }} />
            <ToneChip chip={{ label: row!.governance, tone: stateTone(agent.governanceState) }} />
          </>
        )}
        actions={canManage ? (
          <>
            {agent.launcherArn === undefined ? <Button asChild variant="outline"><Link href="/agents/register">Register agent</Link></Button> : null}
            {agent.launcherArn === undefined ? null : <Button asChild><Link href="#test-run">Test run</Link></Button>}
          </>
        ) : undefined}
      />
      <Facts>
        <Fact label="Agent ID" mono>{agent.agentId}</Fact>
        <Fact label="Backend">{agent.backend === undefined ? "Not reported" : (
          <Link href={`/backends/${encodeURIComponent(agent.backend.id)}`}>{agent.backend.name}</Link>
        )}</Fact>
        <Fact label="Kind">{agent.kind ?? "Not reported"}</Fact>
        <Fact label="Identity">{row!.assurance}{agent.identityNote === undefined ? "" : ` · ${agent.identityNote}`}</Fact>
        <Fact label="Instances">{instanceText}{agent.instances?.note === undefined ? "" : ` · ${agent.instances.note}`}</Fact>
        <Fact label="Last seen">{agent.lastSeenAt === undefined ? "Never seen" : relativeAge(agent.lastSeenAt, now)}</Fact>
        {agent.owner === undefined ? null : <Fact label="Owner">{agent.owner}</Fact>}
        {agent.launcherArn === undefined ? null : <Fact label="Launcher" mono>{agent.launcherArn}</Fact>}
      </Facts>
      <AgentTabs agentId={agent.agentId} current={current} vouched={vouched} findingCount={findingCount} />
      {current === "overview" ? <Overview detail={detail} graph={graph} node={node} /> : null}
      {current === "instances" ? <Instances graph={graph} node={node} agent={agent} /> : null}
      {current === "envelope" ? <Envelope agent={agent} launcher={launcher} /> : null}
      {current === "findings" ? graph === undefined
        ? <p className="notice">No data</p>
        : <Findings findings={graph.findings} detail={detail} /> : null}
      {current === "runs" ? <Runs runs={runs} canManage={canManage} stop={actions.stop} /> : null}
      {canManage && agent.launcherArn !== undefined ? (
        <div id="test-run" className="grid gap-8 border-t border-border pt-6 lg:grid-cols-2">
          <AgentTestRun agentId={agent.agentId} envelopeTools={agent.tools ?? []} start={actions.start} />
          <AgentManagement
            agentId={agent.agentId}
            availableTools={launcher?.tools ?? (agent.tools ?? []).map((name) => ({ name }))}
            selectedTools={agent.tools ?? []}
            edit={actions.edit}
            remove={actions.remove}
          />
        </div>
      ) : null}
    </>
  );
}
