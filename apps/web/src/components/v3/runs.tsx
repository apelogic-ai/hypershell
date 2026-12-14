import Link from "next/link";

import type { RunDetail, RunEvent, RunFilters, RunSummary, TestRunRequest } from "@/lib/runs.ts";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { DataTable } from "./data-table.tsx";
import { Fact, Facts } from "./facts.tsx";
import { PageHeader } from "./page-header.tsx";
import { RunStop, type StopRunAction } from "./run-stop.tsx";
import { ToneChip } from "./tone-chip.tsx";
import type { Chip } from "@/lib/backend-detail.ts";

const NOT_RECORDED = "Not recorded";

function display(value: string | undefined): string {
  return value === undefined || value.length === 0 ? NOT_RECORDED : value;
}

function title(value: string): string {
  const words = value.replace(/([a-z0-9])([A-Z])/gu, "$1 $2").replace(/[_-]+/gu, " ").toLowerCase();
  return words.length === 0 ? words : `${words[0]!.toUpperCase()}${words.slice(1)}`;
}

function dateTime(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function nextPageHref(filters: RunFilters, cursor: string): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(filters)) {
    if (value !== undefined) query.set(name, value);
  }
  query.set("cursor", cursor);
  return `/runs?${query.toString()}`;
}

export function RunListView({ items, filters, nextCursor }: {
  items: RunSummary[];
  filters: RunFilters;
  nextCursor?: string;
}) {
  return (
    <>
      <form action="/runs" method="get" className="grid gap-3 rounded-card border border-border bg-card p-4 md:grid-cols-4">
        {([
          ["Agent", "agent"],
          ["Backend", "backend"],
          ["Status", "status"],
          ["Role", "role"],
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
        columns="minmax(115px,1.2fr) repeat(3,minmax(85px,1fr)) repeat(4,minmax(72px,.75fr))"
        head={["Run", "Agent", "Backend", "Started by", "Harness", "Status", "Result", "Started"]}
        empty="No runs found."
        stackOnPhone
        rows={items.map((run) => [
          <span key="run" className="grid min-w-0 gap-1">
            <Link href={`/runs/${encodeURIComponent(run.runId)}`} className="truncate font-mono text-sm font-semibold" title={run.runId}>{run.runId}</Link>
            <span className="truncate text-xs text-muted-foreground" title={run.roleRef}>Role: {display(run.roleRef)}</span>
          </span>,
          <span key="agent" className="block truncate" title={run.agentId}>{run.agentId}</span>,
          <span key="backend" className="block truncate" title={run.backendId}>{run.backendId}</span>,
          <span key="actor" className="block truncate" title={run.startedBy?.id}>{display(run.startedBy?.id)}</span>,
          <span key="harness" className="block truncate" title={run.harness}>{display(run.harness)}</span>,
          <span key="status">{run.status}</span>,
          <span key="result">{run.result === undefined ? NOT_RECORDED : title(run.result)}</span>,
          <time key="started" dateTime={run.startedAt}>{dateTime(run.startedAt)}</time>,
        ])}
      />
      {nextCursor === undefined ? null : (
        <p className="m-0 flex justify-end"><Button asChild variant="outline"><Link href={nextPageHref(filters, nextCursor)}>Next</Link></Button></p>
      )}
    </>
  );
}

export function PendingTestRunView({ request }: { request: TestRunRequest }) {
  const failed = request.phase === "Failed";
  return (
    <>
      <PageHeader title="Run" back={{ href: "/runs", label: "← Runs" }} />
      <section className="grid gap-3">
        <h2>{failed ? "The test run could not start." : "Waiting for the backend…"}</h2>
        <p className="m-0 text-sm text-muted-foreground">
          {failed
            ? request.failureReason ?? "The backend could not prepare this run."
            : "Refresh this page to see the run when it starts."}
        </p>
      </section>
      <Facts>
        <Fact label="Request" mono>{request.requestId}</Fact>
        <Fact label="Agent" mono>{request.agentId}</Fact>
        <Fact label="Status">{title(request.phase)}</Fact>
        <Fact label="Expires">{dateTime(request.expiresAt)}</Fact>
      </Facts>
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
  const call = event.toolCall;
  if (call === undefined) return undefined;
  return {
    toolName: call.toolName,
    effect: call.decision.effect,
    reason: call.decision.reason,
    outcome: call.outcome.status,
  };
}

function verdict(effect: string): string {
  if (effect === "allow") return "Allowed";
  if (effect === "deny") return "Refused";
  if (effect === "ask") return "Needs approval";
  return title(effect);
}

// The run's status as the Run page shows it: the stop record wins, then the backend's status in plain words.
function runStatus(detail: RunDetail): Chip {
  if (detail.stop?.state === "revoked") return { label: "Revoked", tone: "warn" };
  if (detail.stop !== undefined) return { label: "Stopping", tone: "warn" };
  switch (detail.status.toLowerCase()) {
    case "admitted": return { label: "Admitted", tone: "mute" };
    case "running": return { label: "Running", tone: "info" };
    case "completed":
    case "succeeded": return { label: "Done", tone: "good" };
    case "responded": return { label: "Answered", tone: "good" };
    case "failed": return { label: "Failed", tone: "bad" };
    case "refused": return { label: "Refused", tone: "bad" };
    default: return { label: title(detail.status), tone: "mute" };
  }
}

function grantText(token: RunDetail["runToken"]): string {
  if (token.tools === undefined) return NOT_RECORDED;
  const tools = token.tools.length === 0 ? "No tools" : `Tools: ${token.tools.join(", ")}`;
  return token.expiresAt === undefined ? tools : `${tools} · expires ${dateTime(token.expiresAt)}`;
}

// What the run's model calls cost, summed per currency from the events the backend reported.
function spendText(events: RunEvent[]): string {
  const totals = new Map<string, number>();
  for (const event of events) {
    const cost = event.modelUsage?.cost as { amount?: unknown; currency?: unknown } | undefined;
    if (typeof cost?.amount !== "number" || typeof cost.currency !== "string") continue;
    totals.set(cost.currency, (totals.get(cost.currency) ?? 0) + cost.amount);
  }
  if (totals.size === 0) return "No spend recorded";
  return [...totals].map(([currency, amount]) => `${Number(amount.toFixed(6))} ${currency}`).join(", ");
}

function Section({ id, title: heading, children }: {
  id: string;
  title: string;
  children: React.ReactNode;
}) {
  return <section aria-labelledby={id} className="grid gap-3"><h2 id={id}>{heading}</h2>{children}</section>;
}

export function RunDetailView({ detail, events, requestStop }: {
  detail: RunDetail;
  events: RunEvent[];
  requestStop?: StopRunAction;
}) {
  const calls = events.flatMap((event) => {
    const call = toolCall(event);
    return call === undefined ? [] : [{ event, call }];
  });
  const status = runStatus(detail);
  const connectionHref = `/connections?backend=${encodeURIComponent(detail.backendId)}`;
  return (
    <>
      <PageHeader
        title="Run"
        back={{ href: "/runs", label: "← Runs" }}
        badges={<span data-testid="run-status"><ToneChip chip={status} /></span>}
      />
      <Facts label="Run facts">
        <Fact label="Run" mono>{detail.runId}</Fact>
        <Fact label="Agent" mono><Link href={`/agents/${encodeURIComponent(detail.agentId)}`}>{detail.agentId}</Link></Fact>
        <Fact label="Role" mono>{display(detail.roleRef)}</Fact>
        <Fact label="Started by">{display(detail.startedBy?.id)}</Fact>
        <Fact label="Grant">{grantText(detail.runToken)}</Fact>
        <Fact label="Spend">{spendText(events)}</Fact>
        <Fact label="Result">{detail.result === undefined ? NOT_RECORDED : title(detail.result)}</Fact>
        <Fact label="Started">{dateTime(detail.startedAt)}</Fact>
      </Facts>
      <Section id="tool-calls" title="Tool calls">
        <DataTable
          label="Tool calls"
          columns="minmax(0,1fr) 130px minmax(0,1.6fr)"
          head={["Tool call", "Result", "Detail"]}
          empty="No tool calls yet"
          stackOnPhone
          rows={calls.map(({ event, call }) => [
            <strong key="tool" className="break-all font-mono text-sm">{call.toolName}</strong>,
            <ToneChip key="result" chip={{ label: verdict(call.effect), tone: call.effect === "allow" ? "good" : "warn" }} />,
            <span key="detail" className="grid gap-0.5 text-sm">
              {call.effect === "ask" ? null : <span>{call.reason}</span>}
              <span className="text-xs text-muted-foreground">
                Outcome: {title(call.outcome)} · <time dateTime={event.occurredAt}>{dateTime(event.occurredAt)}</time>
              </span>
            </span>,
          ])}
        />
      </Section>
      {detail.stop === undefined ? null : (
        <Section id="stop" title="Stop">
          <dl>
            <dt>Requested by</dt><dd>{detail.stop.requestedBy.id}</dd>
            <dt>Reason</dt><dd>{detail.stop.reason}</dd>
            <dt>Requested</dt><dd><time dateTime={detail.stop.requestedAt}>{dateTime(detail.stop.requestedAt)}</time></dd>
          </dl>
        </Section>
      )}
      {detail.canStop && requestStop !== undefined
        ? <RunStop runId={detail.runId} stop={requestStop} />
        : null}
      <Section id="connections" title="Connections">
        {detail.connections.length === 0 ? <p className="notice">No connections recorded.</p> : (
          <ul className="rows">{detail.connections.map((connection) => (
            <li key={connection.id}><Link href={connectionHref}>{connection.id}</Link></li>
          ))}</ul>
        )}
      </Section>
      <Section id="admission" title="Admission">
        <p className="m-0"><strong>{title(detail.admission.decision)}</strong>{detail.admission.reason ? ` — ${detail.admission.reason}` : ""}</p>
      </Section>
      <section aria-label="Run token" className="grid gap-3">
        <h2>Run token</h2>
        <dl>
          <dt>Run</dt><dd>{display(detail.runToken.runId)}</dd>
          <dt>Envelope</dt><dd>{display(detail.runToken.envelope)}</dd>
          <dt>Agent</dt><dd>{display(detail.runToken.agent)}</dd>
          <dt>Launcher</dt><dd>{display(detail.runToken.launcher)}</dd>
          <dt>Harness</dt><dd>{display(detail.runToken.harness)}</dd>
          <dt>Tools</dt><dd>{detail.runToken.tools?.length ? detail.runToken.tools.join(", ") : NOT_RECORDED}</dd>
          <dt>Expires</dt><dd>{detail.runToken.expiresAt ? dateTime(detail.runToken.expiresAt) : NOT_RECORDED}</dd>
        </dl>
      </section>
      <Section id="approvals" title="Approvals">
        {detail.approvals.length === 0 ? <p className="notice">No approvals recorded.</p> : (
          <ul className="rows">{detail.approvals.map((approval) => (
            <li key={`${approval.runId}-${approval.state}`}><Link href={`/held-runs/${encodeURIComponent(approval.runId)}`}>{title(approval.state)}</Link></li>
          ))}</ul>
        )}
      </Section>
      <Section id="outputs" title="Outputs">
        {detail.outputs.length === 0 ? <p className="notice">No outputs recorded.</p> : (
          <ul className="rows">{detail.outputs.map((output) => (
            <li key={`${output.name}-${output.mediaType}`}><strong>{output.name}</strong><span>{output.mediaType}</span></li>
          ))}</ul>
        )}
      </Section>
      <Section id="artifact-access" title="Artifact access requests">
        {detail.artifactAccessRequests.length === 0
          ? <p className="notice">No artifact access requests recorded.</p>
          : <p className="notice">{detail.artifactAccessRequests.length} recorded.</p>}
      </Section>
      <Section id="backend" title="Backend">
        <dl><dt>Backend</dt><dd className="break-all font-mono text-sm"><Link href={`/backends/${encodeURIComponent(detail.backendId)}`}>{detail.backendId}</Link></dd></dl>
      </Section>
    </>
  );
}
