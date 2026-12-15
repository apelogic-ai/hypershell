import Link from "@/components/link.tsx";
import type { ReactNode } from "react";

import { initials } from "@/components/shell/initials.ts";
import { inventoryText, type Chip } from "@/lib/backend-detail.ts";
import type { FleetPosture, PostureFinding, RunAttention } from "@/lib/home-posture.ts";
import { relativeAge, shortDateTime } from "@/lib/format.ts";

import { DataTable, MainCell } from "./data-table.tsx";
import { ToneChip } from "./tone-chip.tsx";

function Section({ id, title, action, children }: {
  id: string;
  title: string;
  action?: { href: string; label: string };
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="grid gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id={id} className="m-0 text-lg font-bold text-hunter">{title}</h2>
        {action === undefined ? null : (
          <Link href={action.href} className="text-sm font-semibold underline decoration-link-underline underline-offset-[3px] hover:bg-link-hover hover:decoration-tangerine">
            {action.label}
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

function severityChip(severity: string): Chip {
  const known = severity.toLowerCase();
  return {
    label: inventoryText(severity),
    tone: known === "critical" || known === "high"
      ? "high"
      : known === "medium"
        ? "warn"
        : "mute",
  };
}

function pathText(paths: FleetPosture["backends"][number]["paths"], graphMessage: string | undefined): string {
  if (paths === undefined) return graphMessage ?? "No data";
  return `${paths.governed} governed · ${paths.gaps} gap${paths.gaps === 1 ? "" : "s"} · ${paths.unknown} unknown`;
}

function FindingTable({ label, findings, empty, stateNotReported = false }: {
  label: string;
  findings: PostureFinding[];
  empty: string;
  stateNotReported?: boolean;
}) {
  return (
    <DataTable
      label={label}
      stackOnPhone
      columns={stateNotReported ? "minmax(0,1fr) minmax(0,2fr) 110px 130px" : "minmax(0,1fr) minmax(0,2fr) 110px"}
      head={stateNotReported ? ["Resource", "Finding", "Severity", "State"] : ["Resource", "Finding", "Severity"]}
      empty={empty}
      rows={findings.map((finding) => [
        <Link key="resource" href={finding.href} className="text-sm font-semibold underline decoration-link-underline underline-offset-[3px] hover:bg-link-hover hover:decoration-tangerine">
          {finding.resource}
        </Link>,
        <span key="finding" className="text-sm font-semibold">{finding.summary}</span>,
        <ToneChip key="severity" chip={severityChip(finding.severity)} />,
        ...(stateNotReported ? [
          <span key="state" className="text-sm text-muted-foreground">
            {finding.state === undefined ? "State not reported" : inventoryText(finding.state)}
          </span>,
        ] : []),
      ])}
    />
  );
}

export function FleetPostureView({ posture, now }: { posture: FleetPosture; now: number }) {
  return (
    <>
      <Section id="backend-posture" title="Backends">
        <DataTable
          label="Backend posture"
          stackOnPhone
          columns="minmax(0,1.3fr) minmax(90px,.7fr) minmax(100px,.7fr) minmax(110px,.8fr) minmax(0,1.5fr)"
          head={["Backend", "Type", "Governor", "Last scan", "Path posture"]}
          empty="No backends registered."
          rows={posture.backends.map((backend) => [
            <MainCell
              key="backend"
              initials={initials(backend.name)}
              title={backend.name}
              href={`/backends/${encodeURIComponent(backend.id)}`}
              sub={backend.name === backend.id ? undefined : backend.id}
            />,
            <span key="type" className="text-sm">{inventoryText(backend.type)}</span>,
            <span key="heartbeat" className="font-mono text-xs text-muted-foreground">
              {backend.lastHeartbeatAt === undefined ? "Never reported" : relativeAge(backend.lastHeartbeatAt, now)}
            </span>,
            <span key="scan" className="font-mono text-xs text-muted-foreground">
              {backend.lastScanAt === undefined ? "Not yet" : shortDateTime(backend.lastScanAt)}
            </span>,
            <span key="paths" className="text-sm">{pathText(backend.paths, backend.graphMessage)}</span>,
          ])}
        />
      </Section>

      <Section id="open-findings" title="Open findings">
        {posture.findingSeverityCounts.length === 0 ? null : (
          <div aria-label="Open findings by severity" className="flex flex-wrap gap-2">
            {posture.findingSeverityCounts.map(({ severity, count }) => (
              <ToneChip key={severity} chip={{ ...severityChip(severity), label: `${inventoryText(severity)} ${count}` }} />
            ))}
          </div>
        )}
        <FindingTable label="Open findings" findings={posture.openFindings} empty="No open findings reported." />
        {posture.unknownStateFindings.length === 0 ? null : (
          <FindingTable
            label="Findings with state not reported"
            findings={posture.unknownStateFindings}
            empty="No findings with an unknown state."
            stateNotReported
          />
        )}
      </Section>

      <Section id="agents-with-gaps" title="Agents with gaps" action={{ href: "/agents", label: "View all agents" }}>
        <DataTable
          label="Agents with gaps"
          stackOnPhone
          columns="minmax(0,1.5fr) minmax(0,1fr) minmax(120px,.7fr) minmax(110px,.7fr)"
          head={["Agent", "Backend", "Open findings", "Highest severity"]}
          empty="No agents with open findings reported."
          rows={posture.agentsWithGaps.map((agent) => [
            <MainCell key="agent" initials={initials(agent.name)} title={agent.name} href={agent.href} />,
            <span key="backend" className="font-mono text-xs text-muted-foreground">{agent.backendId}</span>,
            <span key="count" className="text-sm">{agent.findingCount} open finding{agent.findingCount === 1 ? "" : "s"}</span>,
            <ToneChip key="severity" chip={severityChip(agent.severity)} />,
          ])}
        />
      </Section>
    </>
  );
}

export function RecentRunAttention({ items }: { items: RunAttention[] }) {
  return (
    <Section id="recent-run-attention" title="Recent refusals and held runs" action={{ href: "/runs", label: "View all runs" }}>
      <DataTable
        label="Recent refusals and held runs"
        stackOnPhone
        columns="minmax(110px,1fr) minmax(0,1fr) minmax(0,1fr) 100px 120px"
        head={["Run", "Agent", "Backend", "Result", "Started"]}
        empty="No recent refusals or held runs."
        rows={items.map((item) => [
          <Link key="run" href={item.href} className="font-mono text-sm font-semibold underline decoration-link-underline underline-offset-[3px] hover:bg-link-hover hover:decoration-tangerine">
            {item.runId}
          </Link>,
          <span key="agent" className="text-sm">{item.agentId}</span>,
          <span key="backend" className="font-mono text-xs text-muted-foreground">{item.backendId}</span>,
          <ToneChip key="result" chip={{ label: inventoryText(item.kind), tone: item.kind === "refused" ? "bad" : "warn" }} />,
          <time key="started" dateTime={item.startedAt} className="font-mono text-xs text-muted-foreground">{shortDateTime(item.startedAt)}</time>,
        ])}
      />
    </Section>
  );
}
