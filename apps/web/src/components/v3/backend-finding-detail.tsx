import Link from "next/link";

import {
  type BackendInventoryView,
  type Chip,
  type GovernanceNode,
  inventoryText,
} from "@/lib/backend-detail.ts";

import { PageHeader } from "./page-header";
import { ToneChip } from "./tone-chip";

function currentFindingsHref(backendId: string): string {
  return `/backends/${encodeURIComponent(backendId)}?tab=findings`;
}

export function findingDetailHref(view: BackendInventoryView, findingIndex: number): string {
  return `/backends/${encodeURIComponent(view.backendId)}/findings/${findingIndex}?report=${encodeURIComponent(view.reportedAt)}`;
}

function severityChip(severity: string): Chip {
  return {
    label: inventoryText(severity),
    tone: severity === "critical" || severity === "high"
      ? "high"
      : severity === "medium"
        ? "warn"
        : "mute",
  };
}

function stateChip(state: string | undefined): Chip {
  return {
    label: inventoryText(state ?? "unknown"),
    tone: state === "open"
      ? "warn"
      : state === "waiting" || state === "observing"
        ? "info"
        : state === "fixed"
          ? "good"
          : "mute",
  };
}

function evidenceText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (value === null) return "None";
  if (Array.isArray(value) && value.every((item) => typeof item === "string" || typeof item === "number")) {
    return value.join(", ");
  }
  return JSON.stringify(value) ?? "Unknown";
}

function Resource({ node, nodeId }: { node: GovernanceNode | undefined; nodeId: string }) {
  const label = node?.displayName ?? nodeId;
  return (
    <li className="flex min-w-0 flex-col gap-0.5 rounded-control border border-border bg-background px-3 py-2">
      {node?.role === "agent" ? (
        <Link
          href={`/agents/${encodeURIComponent(node.nativeRef ?? node.id)}`}
          className="self-start text-sm font-semibold underline decoration-link-underline underline-offset-[3px] hover:bg-link-hover hover:decoration-tangerine"
        >
          {label}
        </Link>
      ) : <span className="text-sm font-semibold">{label}</span>}
      <span className="text-xs text-muted-foreground">{inventoryText(node?.role ?? "resource")}</span>
    </li>
  );
}

function FindingUnavailable({ backendId, message }: { backendId: string; message: string }) {
  return (
    <>
      <PageHeader title="Finding" back={{ href: currentFindingsHref(backendId), label: "← Findings" }} />
      <p className="notice">{message}</p>
      <Link
        href={currentFindingsHref(backendId)}
        className="self-start text-sm font-semibold underline decoration-link-underline underline-offset-[3px] hover:bg-link-hover hover:decoration-tangerine"
      >
        Back to current findings
      </Link>
    </>
  );
}

export function BackendFindingDetail({ view, findingIndex, expectedReportedAt }: {
  view: BackendInventoryView;
  findingIndex: number;
  expectedReportedAt: string;
}) {
  if (view.reportedAt !== expectedReportedAt) {
    return <FindingUnavailable backendId={view.backendId} message="This finding came from an older inventory report." />;
  }
  const graph = view.inventory.graphStatus?.status === "reported" ? view.inventory.graph : undefined;
  const finding = graph?.findings[findingIndex];
  if (graph === undefined || finding === undefined) {
    return <FindingUnavailable backendId={view.backendId} message="This finding is no longer in the current inventory report." />;
  }
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  return (
    <>
      <PageHeader
        title={finding.summary}
        back={{ href: currentFindingsHref(view.backendId), label: "← Findings" }}
        badges={(
          <>
            <ToneChip chip={severityChip(finding.severity)} />
            <ToneChip chip={stateChip(finding.state)} />
          </>
        )}
      />
      <p className="m-0 font-mono text-xs text-muted-foreground">{finding.code}</p>

      <dl>
        <dt>Topic</dt><dd>{inventoryText(finding.capability)}</dd>
        <dt>Report</dt><dd>{view.reportedAt}</dd>
      </dl>

      <section className="flex flex-col gap-2">
        <h2 className="m-0 text-lg font-bold text-hunter">Affected resources</h2>
        <ul aria-label="Affected resources" className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2">
          {finding.nodeIds.map((nodeId) => <Resource key={nodeId} node={nodes.get(nodeId)} nodeId={nodeId} />)}
        </ul>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="m-0 text-lg font-bold text-hunter">Evidence</h2>
        {Object.keys(finding.evidence).length === 0 ? (
          <p className="m-0 text-sm text-muted-foreground">The driver did not report additional evidence.</p>
        ) : (
          <div className="overflow-x-auto rounded-control border border-border bg-background">
            <table aria-label="Evidence" className="w-full min-w-[28rem] border-collapse text-left text-sm">
              <tbody>
                {Object.entries(finding.evidence).map(([name, value]) => (
                  <tr key={name} className="border-t border-border first:border-t-0">
                    <th className="w-1/3 px-3 py-2 font-semibold">{inventoryText(name)}</th>
                    <td className="break-all px-3 py-2 font-mono text-xs">{evidenceText(value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="m-0 text-lg font-bold text-hunter">Proposed fix</h2>
        <p className="m-0 rounded-control border border-border bg-background px-3 py-3 text-sm">{finding.fix}</p>
      </section>
    </>
  );
}
