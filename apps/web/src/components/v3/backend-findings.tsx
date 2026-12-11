import Link from "next/link";

import {
  findingGuidance,
  findingGovernancePlan,
  findingResource,
  type BackendInventoryView,
  type Chip,
} from "@/lib/backend-detail.ts";
import { shortDateTime } from "@/lib/format.ts";

import { DataTable } from "./data-table";
import { GovernancePlanDetails } from "./governance-plan";

function SeverityChip({ chip }: { chip: Chip }) {
  const palette = chip.label === "High"
    ? "bg-red-50 text-red-700"
    : chip.label === "Medium"
      ? "bg-warn text-warn-foreground"
      : "bg-mute text-mute-foreground";
  return (
    <span className={`inline-block whitespace-nowrap rounded-[5px] px-2 py-[3px] text-xs font-semibold leading-[1.3] ${palette}`}>
      {chip.label}
    </span>
  );
}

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
        const plan = findingGovernancePlan(inventory, finding);
        return {
          cells: [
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
            <SeverityChip key="severity" chip={guidance.severity} />,
            <span key="action" className="text-sm">{guidance.whatToDo}</span>,
          ],
          detail: plan === undefined ? undefined : <GovernancePlanDetails plan={plan} />,
        };
      })}
    />
  );
}
