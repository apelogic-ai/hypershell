import Link from "next/link";

import { findingGuidance, findingResource, type BackendInventoryView } from "@/lib/backend-detail.ts";
import { shortDateTime } from "@/lib/format.ts";

import { DataTable } from "./data-table";
import { ToneChip } from "./tone-chip";

export function BackendFindings({ view, profile }: { view: BackendInventoryView; profile?: string | undefined }) {
  const { inventory } = view;
  return (
    <DataTable
      label="Findings"
      stackOnPhone
      columns="minmax(0,1.1fr) minmax(0,2fr) minmax(0,0.7fr) minmax(0,1.6fr)"
      head={["Resource", "Finding", "Severity", "What to do"]}
      empty={`No findings. Last scanned ${shortDateTime(view.reportedAt)} UTC.`}
      rows={inventory.findings.map((finding) => {
        const resource = findingResource(inventory, finding.resourceRef, view.backendId);
        const guidance = findingGuidance(finding.code, profile);
        return [
          <span key="resource" className="flex min-w-0 flex-col gap-0.5">
            <Link href={resource.href} className="self-start text-sm font-semibold underline decoration-link-underline underline-offset-[3px] hover:bg-link-hover hover:decoration-tangerine">
              {resource.label}
            </Link>
            <span className="text-xs text-muted-foreground">{resource.type}</span>
          </span>,
          <span key="finding" className="flex min-w-0 flex-col gap-1">
            <span className="text-sm font-semibold">{guidance.title}</span>
            <span className="text-xs text-muted-foreground"><strong className="font-semibold text-foreground">Why it matters:</strong> {guidance.why}</span>
          </span>,
          <ToneChip key="severity" chip={guidance.severity} />,
          <span key="action" className="text-sm">{guidance.whatToDo}</span>,
        ];
      })}
    />
  );
}
