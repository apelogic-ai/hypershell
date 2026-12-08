"use client";

import { ChevronRight } from "lucide-react";
import { Fragment, useId, useState } from "react";

import { initials } from "@/components/shell/initials";
import {
  gatewayConfiguration,
  gatewayRole,
  statusChip,
  targetTypeText,
  type InventoryGateway,
} from "@/lib/backend-detail.ts";

import { MainCell } from "./data-table";
import { ToneChip } from "./tone-chip";

const COLUMNS = "minmax(0,1.3fr) minmax(0,0.7fr) minmax(0,2fr) 110px";
const TARGET_COLUMNS = "minmax(0,1.3fr) minmax(0,1fr) 110px";

// The prototype's list card for gateways. Each gateway with targets expands to list them (name, type and state),
// collapsed by default. Tool counts per target aren't reported yet, so they aren't shown.
export function GatewayTable({ gateways }: { gateways: readonly InventoryGateway[] }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const baseId = useId();
  if (gateways.length === 0) {
    return (
      <div className="rounded-card border border-dashed border-input px-6 py-8 text-center text-sm text-muted-foreground">
        No gateways were found in this backend.
      </div>
    );
  }
  const toggle = (id: string) => setOpen((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  return (
    <div className="overflow-x-auto rounded-card border border-border bg-card">
      <div role="table" aria-label="Gateways" className="min-w-[720px]">
        <div role="row" className="grid gap-4 bg-table-head px-4 py-[9px] text-xs font-semibold text-muted-foreground" style={{ gridTemplateColumns: COLUMNS }}>
          {["Gateway", "Role", "Configuration", "State"].map((cell) => <span key={cell} role="columnheader">{cell}</span>)}
        </div>
        {gateways.map((gateway, index) => {
          const expanded = open.has(gateway.gatewayId);
          const panelId = `${baseId}-targets-${index}`;
          return (
            <Fragment key={gateway.gatewayId}>
              <div role="row" className="grid items-center gap-4 border-t border-row-line px-4 py-[11px]" style={{ gridTemplateColumns: COLUMNS }}>
                <span role="cell" className="flex min-w-0 items-center gap-1.5">
                  {gateway.targets.length === 0 ? <span aria-hidden="true" className="size-6 shrink-0" /> : (
                    <button
                      type="button"
                      aria-expanded={expanded}
                      aria-controls={panelId}
                      aria-label={`${expanded ? "Hide" : "Show"} the targets of ${gateway.name}`}
                      onClick={() => toggle(gateway.gatewayId)}
                      className="inline-grid size-6 shrink-0 place-items-center rounded-nav text-muted-foreground hover:bg-link-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <ChevronRight aria-hidden="true" className={`size-4 ${expanded ? "rotate-90" : ""}`} />
                    </button>
                  )}
                  <MainCell initials={initials(gateway.name)} title={gateway.name} sub={gateway.gatewayId} />
                </span>
                <span role="cell" className="min-w-0 text-sm">{gatewayRole(gateway)}</span>
                <span
                  role="cell"
                  className="min-w-0 text-sm text-muted-foreground"
                  title={gateway.authorizerType === undefined ? undefined : `Authorizer type: ${gateway.authorizerType}`}
                >
                  {gatewayConfiguration(gateway)}
                </span>
                <span role="cell" className="min-w-0"><ToneChip chip={statusChip(gateway.status)} /></span>
              </div>
              {expanded ? (
                <div role="row" className="border-t border-row-line bg-background px-4 py-3">
                  <span role="cell" className="block pl-[30px]">
                    <div id={panelId} role="table" aria-label={`Targets of ${gateway.name}`} className="rounded-card border border-border bg-card">
                      <div role="row" className="grid gap-4 bg-table-head px-4 py-[7px] text-xs font-semibold text-muted-foreground" style={{ gridTemplateColumns: TARGET_COLUMNS }}>
                        {["Target", "Type", "State"].map((cell) => <span key={cell} role="columnheader">{cell}</span>)}
                      </div>
                      {gateway.targets.map((target) => (
                        <div key={target.targetId} role="row" className="grid items-center gap-4 border-t border-row-line px-4 py-[9px]" style={{ gridTemplateColumns: TARGET_COLUMNS }}>
                          <span role="cell" className="min-w-0">
                            <MainCell initials={initials(target.name)} title={target.name} />
                          </span>
                          <span role="cell" className="min-w-0 text-sm text-muted-foreground">{targetTypeText(target.targetType)}</span>
                          <span role="cell" className="min-w-0"><ToneChip chip={statusChip(target.status)} /></span>
                        </div>
                      ))}
                    </div>
                  </span>
                </div>
              ) : null}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
