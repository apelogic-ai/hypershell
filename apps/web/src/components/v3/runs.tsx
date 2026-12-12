import Link from "next/link";

import type { RunDetail, RunEvent, RunFilters, RunSummary } from "@/lib/runs.ts";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { DataTable } from "./data-table.tsx";
import { Fact, Facts } from "./facts.tsx";
import { PageHeader } from "./page-header.tsx";

const NOT_RECORDED = "Not recorded";

function display(value: string | undefined): string {
  return value === undefined || value.length === 0 ? NOT_RECORDED : value;
}

function title(value: string): string {
  return value.length === 0 ? value : `${value[0]!.toUpperCase()}${value.slice(1).toLowerCase()}`;
}

function dateTime(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

export function RunListView({ items, filters }: { items: RunSummary[]; filters: RunFilters }) {
  return (
    <>
      <form action="/runs" method="get" className="grid gap-3 rounded-card border border-border bg-card p-4 md:grid-cols-4">
        {([
          ["Agent", "agent"],
          ["Backend", "backend"],
          ["Status", "status"],
          ["Person or service", "person"],
        ] as const).map(([label, name]) => (
          <label key={name} className="grid gap-1 text-xs font-semibold text-muted-foreground">
            {label}
            <Input name={name} defaultValue={filters[name] ?? ""} />
          </label>
        ))}
        <div className="flex flex-wrap gap-2 md:col-span-4">
          <Button type="submit">Filter</Button>
          <Button asChild type="button" variant="outline"><Link href="/runs">Clear</Link></Button>
        </div>
      </form>
      <DataTable
        label="Runs"
        columns="minmax(150px,1.3fr) repeat(3,minmax(120px,1fr)) repeat(4,minmax(95px,.8fr))"
        head={["Run", "Agent", "Backend", "Started by", "Harness", "Status", "Result", "Started"]}
        empty="No runs found."
        stackOnPhone
        rows={items.map((run) => [
          <Link key="run" href={`/runs/${encodeURIComponent(run.runId)}`} className="break-all font-mono text-sm font-semibold">{run.runId}</Link>,
          <span key="agent" className="break-all">{run.agentId}</span>,
          <span key="backend" className="break-all">{run.backendId}</span>,
          <span key="actor" className="break-all">{run.startedBy.id}</span>,
          <span key="harness">{display(run.harness)}</span>,
          <span key="status">{run.status}</span>,
          <span key="result">{display(run.result)}</span>,
          <time key="started" dateTime={run.startedAt}>{dateTime(run.startedAt)}</time>,
        ])}
      />
    </>
  );
}

function toolCall(event: RunEvent): {
  toolName: string;
  effect: string;
  reason: string;
  outcome: string;
} | undefined {
  if (event.eventType !== "toolCall") return undefined;
  const toolName = event.payload.toolName;
  const decision = event.payload.decision;
  const outcome = event.payload.outcome;
  if (typeof toolName !== "string" || typeof decision !== "object" || decision === null ||
      typeof outcome !== "object" || outcome === null) return undefined;
  const { effect, reason } = decision as { effect?: unknown; reason?: unknown };
  const { status } = outcome as { status?: unknown };
  if (typeof effect !== "string" || typeof reason !== "string" || typeof status !== "string") return undefined;
  return { toolName, effect, reason, outcome: status };
}

function verdict(effect: string): string {
  if (effect === "allow") return "Allowed";
  if (effect === "deny") return "Refused";
  if (effect === "ask") return "Held";
  return title(effect);
}

function Section({ id, title: heading, children }: {
  id: string;
  title: string;
  children: React.ReactNode;
}) {
  return <section aria-labelledby={id} className="grid gap-3"><h2 id={id}>{heading}</h2>{children}</section>;
}

export function RunDetailView({ detail, events }: { detail: RunDetail; events: RunEvent[] }) {
  const calls = events.flatMap((event) => {
    const call = toolCall(event);
    return call === undefined ? [] : [{ event, call }];
  });
  return (
    <>
      <PageHeader title="Run" back={{ href: "/runs", label: "← Runs" }} />
      <Facts>
        <Fact label="Run" mono>{detail.runId}</Fact>
        <Fact label="Agent" mono>{detail.agentId}</Fact>
        <Fact label="Status">{detail.status}</Fact>
        <Fact label="Result">{display(detail.result)}</Fact>
        <Fact label="Started">{dateTime(detail.startedAt)}</Fact>
      </Facts>
      <Section id="admission" title="Admission">
        <p className="m-0"><strong>{title(detail.admission.decision)}</strong>{detail.admission.reason ? ` — ${detail.admission.reason}` : ""}</p>
      </Section>
      <section aria-label="Run token" className="grid gap-3">
        <h2>Run token</h2>
        <dl>
          <dt>Agent</dt><dd>{display(detail.runToken.agent)}</dd>
          <dt>Launcher</dt><dd>{display(detail.runToken.launcher)}</dd>
          <dt>Harness</dt><dd>{display(detail.runToken.harness)}</dd>
          <dt>Tools</dt><dd>{detail.runToken.tools?.length ? detail.runToken.tools.join(", ") : NOT_RECORDED}</dd>
          <dt>Expires</dt><dd>{detail.runToken.expiresAt ? dateTime(detail.runToken.expiresAt) : NOT_RECORDED}</dd>
        </dl>
      </section>
      <Section id="tool-calls" title="Tool calls">
        {calls.length === 0 ? <p className="notice">No tool calls recorded.</p> : (
          <ol className="rows">
            {calls.map(({ event, call }) => (
              <li key={event.eventId}>
                <strong>{call.toolName}</strong>
                <span>{verdict(call.effect)}</span>
                <span>{call.reason}</span>
                <span>Outcome: {title(call.outcome)}</span>
                <time dateTime={event.occurredAt}>{dateTime(event.occurredAt)}</time>
              </li>
            ))}
          </ol>
        )}
      </Section>
      <Section id="approvals" title="Approvals">
        {detail.approvals.length === 0 ? <p className="notice">No approvals recorded.</p> : (
          <ul className="rows">{detail.approvals.map((approval) => (
            <li key={`${approval.href}-${approval.state}`}><Link href={approval.href}>{title(approval.state)}</Link></li>
          ))}</ul>
        )}
      </Section>
      <Section id="outputs" title="Outputs">
        {detail.outputs.length === 0 ? <p className="notice">No outputs recorded.</p> : (
          <ul className="rows">{detail.outputs.map((output) => (
            <li key={`${output.name}-${output.ref}`}><strong>{output.name}</strong><span>{output.mediaType}</span><span className="break-all font-mono text-sm">{output.ref}</span></li>
          ))}</ul>
        )}
      </Section>
      <Section id="artifact-access" title="Artifact access requests">
        {detail.artifactAccessRequests.length === 0
          ? <p className="notice">No artifact access requests recorded.</p>
          : <p className="notice">{detail.artifactAccessRequests.length} recorded.</p>}
      </Section>
      <Section id="backend" title="Backend">
        <dl><dt>Backend</dt><dd className="break-all font-mono text-sm">{detail.backendId}</dd></dl>
      </Section>
    </>
  );
}
