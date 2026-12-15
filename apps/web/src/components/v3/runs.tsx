import Link from "@/components/link.tsx";

import { runAnswer, startedByLabel, type RunDetail, type RunEvent, type RunFilters, type RunSummary, type RunViewer, type TestRunRequest } from "@/lib/runs.ts";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { DataTable } from "./data-table.tsx";
import { PageHeader } from "./page-header.tsx";
import { PendingRefresh } from "./pending-refresh.tsx";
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

export function RunListView({ items, filters, nextCursor, viewer }: {
  items: RunSummary[];
  filters: RunFilters;
  nextCursor?: string;
  viewer?: RunViewer;
}) {
  return (
    <>
      <PendingRefresh active={items.some((item) => !statusEnded(item.status))} />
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
          <span key="actor" className="block truncate" title={startedByLabel(run.startedBy, viewer)}>{display(startedByLabel(run.startedBy, viewer))}</span>,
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

export { PENDING_REFRESH_MS } from "./pending-refresh.tsx";

export function PendingTestRunView({ request }: { request: TestRunRequest }) {
  const failed = request.phase === "Failed";
  return (
    <>
      <PendingRefresh active={!failed} />
      <PageHeader
        title={request.requestId}
        back={{ href: "/runs", label: "← Runs" }}
        badges={<ToneChip chip={failed ? { label: "Failed", tone: "bad" } : { label: title(request.phase), tone: "mute" }} />}
      />
      <dl aria-label="Run facts" role="group" className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-1.5">
        <Row label="Agent"><Link href={`/agents/${encodeURIComponent(request.agentId)}`}>{request.agentId}</Link></Row>
        <Row label="Status">{failed ? request.failureReason ?? "Failed" : title(request.phase)}</Row>
        <Row label="Expires"><time dateTime={request.expiresAt}>{dateTime(request.expiresAt)}</time></Row>
      </dl>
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
// A run's last states: its page stops refreshing once it reaches one.
const FINAL_RUN_STATUSES = new Set(["completed", "succeeded", "responded", "failed", "refused", "stopped", "cancelled", "lost"]);

function runEnded(detail: RunDetail): boolean {
  return detail.stop?.state === "revoked" || FINAL_RUN_STATUSES.has(detail.status.toLowerCase());
}

function statusEnded(status: string): boolean {
  return FINAL_RUN_STATUSES.has(status.toLowerCase());
}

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

// The tools the run may call and when that ends: from the run token, or from the test run that started it.
function grantText(detail: RunDetail): string {
  const grant = detail.runToken.tools === undefined ? detail.testRun : detail.runToken;
  if (grant?.tools === undefined) return NOT_RECORDED;
  const tools = grant.tools.length === 0 ? "No tools" : `Tools: ${grant.tools.join(", ")}`;
  return grant.expiresAt === undefined ? tools : `${tools} · expires ${dateTime(grant.expiresAt)}`;
}

// What the run's model calls cost, summed per currency from the events the backend reported, against a test run's
// spend cap when it has one.
function spendText(events: RunEvent[], cap: { amount: string; currency: string } | undefined): string {
  const totals = new Map<string, number>();
  for (const event of events) {
    const cost = event.modelUsage?.cost as { amount?: unknown; currency?: unknown } | undefined;
    if (typeof cost?.amount !== "number" || typeof cost.currency !== "string") continue;
    totals.set(cost.currency, (totals.get(cost.currency) ?? 0) + cost.amount);
  }
  if (cap !== undefined && [...totals.keys()].every((currency) => currency === cap.currency)) {
    return `${Number((totals.get(cap.currency) ?? 0).toFixed(6))} of ${cap.amount} ${cap.currency}`;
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

// What the run page knows beyond the run itself: who the viewer is, and for a test run, the agent it ran and the
// entries that start it, so the page can name them and lead back to the agent.
export interface RunContext {
  viewer?: RunViewer;
  testRun?: { agentName: string; entries: string[] };
}

// What the Answer card says before an answer, or instead of a partial one.
function answerNote(detail: RunDetail, status: string): string {
  if (detail.stop?.state === "revoked") return "Stopped before an answer. Later tool calls are refused.";
  if (detail.stop !== undefined) return "Stopping: waiting for the backend to confirm…";
  return status === "Admitted" || status === "Running" ? "Waiting for the agent…" : "No answer recorded.";
}

function startedByText(detail: RunDetail, context: RunContext): string | undefined {
  const actor = detail.startedBy;
  if (actor === undefined) return undefined;
  const who = startedByLabel(actor, context.viewer)!;
  return context.testRun === undefined ? who : `${who} · test run`;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="m-0 min-w-0 text-sm [overflow-wrap:anywhere]">{children}</dd>
    </>
  );
}

export function RunDetailView({ detail, events, requestStop, context = {} }: {
  detail: RunDetail;
  events: RunEvent[];
  requestStop?: StopRunAction;
  context?: RunContext;
}) {
  // The gateway's verdicts are the record of a run's calls when it reported any; the agent's own reports of the same
  // calls would only list them twice.
  const gatewayReported = events.some((event) => event.toolCall?.source === "gateway");
  const calls = events.flatMap((event) => {
    const call = toolCall(event);
    if (call === undefined || (gatewayReported && event.toolCall?.source !== "gateway")) return [];
    return [{ event, call }];
  });
  const status = runStatus(detail);
  const connectionHref = `/connections?backend=${encodeURIComponent(detail.backendId)}`;
  const agentHref = `/agents/${encodeURIComponent(detail.agentId)}`;
  const agentName = context.testRun?.agentName ?? detail.agentId;
  const startedBy = startedByText(detail, context);
  const grant = grantText(detail);
  const tokenRows = ([
    ["Run", detail.runToken.runId],
    ["Envelope", detail.runToken.envelope],
    ["Agent", detail.runToken.agent],
    ["Launcher", detail.runToken.launcher],
    ["Harness", detail.runToken.harness],
    ["Tools", detail.runToken.tools?.length ? detail.runToken.tools.join(", ") : undefined],
    ["Expires", detail.runToken.expiresAt === undefined ? undefined : dateTime(detail.runToken.expiresAt)],
  ] as Array<[string, string | undefined]>).filter((row): row is [string, string] => row[1] !== undefined && row[1].length > 0);
  return (
    <>
      <PendingRefresh active={!runEnded(detail)} />
      <PageHeader
        title={detail.runId}
        back={context.testRun === undefined
          ? { href: "/runs", label: "← Runs" }
          : { href: agentHref, label: `← ${agentName}` }}
        badges={<span data-testid="run-status"><ToneChip chip={status} /></span>}
      />
      <dl aria-label="Run facts" role="group" className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-1.5">
        <Row label="Agent"><Link href={agentHref}>{agentName}</Link></Row>
        {startedBy === undefined ? null : <Row label="Started by">{startedBy}</Row>}
        {context.testRun?.entries.length ? <Row label="Entry">{context.testRun.entries.join(", ")}</Row> : null}
        {detail.roleRef === undefined ? null : <Row label="Role">{detail.roleRef}</Row>}
        {grant === NOT_RECORDED ? null : <Row label="Grant">{grant}</Row>}
        <Row label="Spend">{spendText(events, detail.testRun?.spendCap)}</Row>
        {detail.result === undefined ? null : <Row label="Result">{title(detail.result)}</Row>}
        <Row label="Started"><time dateTime={detail.startedAt}>{dateTime(detail.startedAt)}</time></Row>
      </dl>
      {detail.testRun === undefined ? null : (
        <section aria-label="Prompt" className="grid gap-2 rounded-card border border-border bg-background p-4">
          <h2 className="m-0">Prompt</h2>
          <p className="m-0 whitespace-pre-wrap text-sm">{detail.testRun.prompt}</p>
        </section>
      )}
      {detail.testRun === undefined && runAnswer(events).kind === "none" ? null : (() => {
        const answer = runAnswer(events);
        return (
          <section aria-label="Answer" className="grid gap-2 rounded-card border border-border bg-background p-4">
            <h2 className="m-0">Answer</h2>
            {answer.kind === "complete"
              ? <p className="m-0 whitespace-pre-wrap text-sm">{answer.text}</p>
              : (
                <p className="m-0 text-sm text-muted-foreground">
                  {answer.kind === "incomplete" ? "The answer is incomplete." : answerNote(detail, status.label)}
                </p>
              )}
          </section>
        );
      })()}
      <Section id="tool-calls" title="Tool calls">
        <DataTable
          label="Tool calls"
          columns="minmax(0,1fr) minmax(0,1.4fr)"
          head={["Tool call", "Result"]}
          empty="No tool calls yet"
          stackOnPhone
          rows={calls.map(({ event, call }) => [
            <strong key="tool" className="break-all font-mono text-sm">{call.toolName}</strong>,
            <span key="result" className="grid justify-items-start gap-1 text-sm">
              <ToneChip chip={{ label: verdict(call.effect), tone: call.effect === "allow" ? "good" : "warn" }} />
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
            <dt>Requested by</dt><dd>{detail.stop.requestedBy.id === context.viewer?.id ? context.viewer.name ?? "You" : detail.stop.requestedBy.id}</dd>
            <dt>Reason</dt><dd>{detail.stop.reason}</dd>
            <dt>Requested</dt><dd><time dateTime={detail.stop.requestedAt}>{dateTime(detail.stop.requestedAt)}</time></dd>
          </dl>
        </Section>
      )}
      {detail.canStop && requestStop !== undefined
        ? <RunStop runId={detail.runId} stop={requestStop} />
        : null}
      {detail.approvals.length === 0 ? null : (
        <Section id="approvals" title="Approvals">
          <ul className="rows">{detail.approvals.map((approval) => (
            <li key={`${approval.runId}-${approval.state}`}><Link href={`/held-runs/${encodeURIComponent(approval.runId)}`}>{title(approval.state)}</Link></li>
          ))}</ul>
        </Section>
      )}
      <details className="rounded-card border border-border bg-background px-4 py-3">
        <summary className="cursor-pointer text-sm font-semibold">Details</summary>
        <div className="mt-3 grid gap-4">
          <Section id="admission" title="Admission">
            <p className="m-0"><strong>{title(detail.admission.decision)}</strong>{detail.admission.reason ? ` — ${detail.admission.reason}` : ""}</p>
          </Section>
          {detail.connections.length === 0 ? null : (
            <Section id="connections" title="Connections">
              <ul className="rows">{detail.connections.map((connection) => (
                <li key={connection.id}><Link href={connectionHref}>{connection.id}</Link></li>
              ))}</ul>
            </Section>
          )}
          {detail.outputs.length === 0 ? null : (
            <Section id="outputs" title="Outputs">
              <ul className="rows">{detail.outputs.map((output) => (
                <li key={`${output.name}-${output.mediaType}`}><strong>{output.name}</strong><span>{output.mediaType}</span></li>
              ))}</ul>
            </Section>
          )}
          {tokenRows.length === 0 ? null : (
            <section aria-label="Run token" className="grid gap-3">
              <h2>Run token</h2>
              <dl>{tokenRows.map(([label, value]) => <Row key={label} label={label}>{value}</Row>)}</dl>
            </section>
          )}
          {detail.artifactAccessRequests.length === 0 ? null : (
            <Section id="artifact-access" title="Artifact access requests">
              <p className="notice">{detail.artifactAccessRequests.length} recorded.</p>
            </Section>
          )}
          <Section id="backend" title="Backend">
            <p className="m-0 break-all font-mono text-sm"><Link href={`/backends/${encodeURIComponent(detail.backendId)}`}>{detail.backendId}</Link></p>
          </Section>
        </div>
      </details>
    </>
  );
}
