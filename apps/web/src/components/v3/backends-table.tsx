import { initials } from "@/components/shell/initials";
import { relativeAge, shortDate, shortDateTime } from "@/lib/format.ts";
import type { BackendRow } from "@/lib/onboarding.ts";

import { DataTable, MainCell } from "./data-table";

// Only the columns the API provides today. Location, Governor and agent counts arrive with their API fields.
const HEAD = ["Backend", "Heartbeat", "Last scan", "Registered"] as const;
const COLUMNS = "minmax(0,1.6fr) 110px 110px 110px";

export function BackendsTable({ rows, now }: { rows: readonly BackendRow[]; now: number }) {
  return (
    <DataTable
      label="Backends"
      columns={COLUMNS}
      head={HEAD}
      empty="No backends registered. Register one to start discovery."
      rows={rows.map((row) => [
        <MainCell
          key="backend"
          initials={initials(row.name)}
          title={row.name}
          href={`/backends/${encodeURIComponent(row.id)}`}
          sub={row.name === row.id ? undefined : row.id}
        />,
        <span key="heartbeat" className="font-mono text-xs text-muted-foreground">
          {row.lastHeartbeatAt ? relativeAge(row.lastHeartbeatAt, now) : "Never"}
        </span>,
        <span key="scan" className="font-mono text-xs text-muted-foreground">
          {row.lastDiscoveryAt ? shortDateTime(row.lastDiscoveryAt) : "Not yet"}
        </span>,
        <span key="registered" className="font-mono text-xs text-muted-foreground">
          {row.registeredAt ? shortDate(row.registeredAt) : ""}
        </span>,
      ])}
    />
  );
}
