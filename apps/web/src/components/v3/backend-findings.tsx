import { findingResourceText, findingTitle, findingTopicText, type BackendInventoryView } from "@/lib/backend-detail.ts";

import { DataTable } from "./data-table";

// The prototype's Findings list, with what the inventory reports today. Severity and state aren't reported yet,
// so those columns are left out.
export function BackendFindings({ view }: { view: BackendInventoryView }) {
  const { inventory } = view;
  return (
    <DataTable
      label="Findings"
      columns="minmax(0,2.2fr) minmax(0,1.1fr) minmax(0,0.9fr)"
      head={["Finding", "Resource", "Topic"]}
      empty="No findings for this backend."
      rows={inventory.findings.map((finding, index) => [
        <span key="finding" className="text-sm font-semibold">{findingTitle(finding.code)}</span>,
        <span key="resource" className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {findingResourceText(inventory, finding.resourceRef)}
        </span>,
        <span key={`topic-${index}`} className="text-sm">{findingTopicText(finding.topic)}</span>,
      ])}
    />
  );
}
