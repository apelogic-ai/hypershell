import Link from "@/components/link.tsx";

import {
  type BackendInventoryView,
  type Chip,
  type GovernanceNode,
  inventoryText,
} from "@/lib/backend-detail.ts";
import { shortDateTime } from "@/lib/format.ts";

import { DataTable } from "./data-table";
import { findingDetailHref } from "./backend-finding-detail";
import { ToneChip } from "./tone-chip";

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

function FindingResource({ node }: { node: GovernanceNode }) {
  const label = node.displayName;
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      {node.role === "agent" ? (
        <Link href={`/agents/${encodeURIComponent(node.nativeRef ?? node.id)}`} className="self-start text-sm font-semibold underline decoration-link-underline underline-offset-[3px] hover:bg-link-hover hover:decoration-tangerine">
          {label}
        </Link>
      ) : <span className="text-sm font-semibold">{label}</span>}
      <span className="text-xs text-muted-foreground">{inventoryText(node.role)}</span>
    </span>
  );
}

export function BackendFindings({ view }: { view: BackendInventoryView }) {
  const { inventory } = view;
  const graph = inventory.graph;
  const nodes = new Map(graph?.nodes.map((node) => [node.id, node]));
  return (
    <DataTable
      label="Findings"
      stackOnPhone
      columns="minmax(0,1.25fr) minmax(0,1.8fr) minmax(0,0.65fr) minmax(0,0.7fr) minmax(0,1.5fr)"
      head={["Resource", "Finding", "Severity", "State", "What to do"]}
      empty={`No findings. Last scanned ${shortDateTime(view.reportedAt)} UTC.`}
      rows={(graph?.findings ?? []).map((finding, findingIndex) => [
        <span key="resource" className="flex min-w-0 flex-col gap-2">
          {finding.nodeIds.map((nodeId) => {
            const node = nodes.get(nodeId) ?? {
              id: nodeId,
              role: "resource",
              displayName: nodeId,
              nativeKind: "Unknown",
            };
            return <FindingResource key={nodeId} node={node} />;
          })}
        </span>,
        <Link
          key="finding"
          href={findingDetailHref(view, findingIndex)}
          className="self-start text-sm font-semibold underline decoration-link-underline underline-offset-[3px] hover:bg-link-hover hover:decoration-tangerine"
        >
          {finding.summary}
        </Link>,
        <ToneChip key="severity" chip={severityChip(finding.severity)} />,
        <ToneChip key="state" chip={stateChip(finding.state)} />,
        <span key="action" className="text-sm">{finding.fix}</span>,
      ])}
    />
  );
}
