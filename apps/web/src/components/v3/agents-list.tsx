"use client";

import { useMemo, useState } from "react";

import { initials } from "@/components/shell/initials.ts";
import { Input } from "@/components/ui/input.tsx";
import { relativeAge } from "@/lib/format.ts";
import type { AgentRow } from "@/lib/onboarding.ts";

import { DataTable, MainCell } from "./data-table.tsx";
import { ToneChip } from "./tone-chip.tsx";

const HEAD = ["Agent", "Backend", "Identity", "Instances", "Governance", "Findings", "Last seen"] as const;
const COLUMNS = "minmax(180px,1.5fr) minmax(135px,1fr) minmax(105px,.8fr) minmax(90px,.7fr) minmax(105px,.8fr) 70px minmax(95px,.75fr)";

function plainValue(value: string): string {
  const words = value.replace(/([a-z0-9])([A-Z])/gu, "$1 $2").replace(/[_-]+/gu, " ").toLowerCase();
  return words.length === 0 ? words : `${words[0]!.toUpperCase()}${words.slice(1)}`;
}

function instanceText(row: AgentRow): string {
  if (row.instances?.status === "supported" && row.instances.count !== undefined) {
    return `${row.instances.count} active`;
  }
  return row.instances === undefined ? "Not reported" : plainValue(row.instances.status);
}

function assuranceTone(assurance: string): "good" | "info" | "mute" {
  if (assurance === "Attested") return "good";
  if (assurance === "Vouched") return "info";
  return "mute";
}

function governanceTone(state: string | undefined): "good" | "warn" | "mute" {
  if (state === "enforced" || state === "governed") return "good";
  if (state === undefined || state === "notApplicable") return "mute";
  return "warn";
}

function searchText(row: AgentRow): string {
  return [
    row.id,
    row.name,
    row.kind,
    row.backend?.id,
    row.backend?.type,
    row.backend?.name,
    row.assurance,
  ].filter(Boolean).join(" ").toLocaleLowerCase();
}

export function AgentsList({ rows, now }: { rows: readonly AgentRow[]; now: number }) {
  const [query, setQuery] = useState("");
  const [backend, setBackend] = useState("all");
  const [governance, setGovernance] = useState("all");
  const backendTypes = useMemo(() => [...new Set(rows.flatMap((row) => row.backend?.type ?? []))].sort(), [rows]);
  const governanceStates = useMemo(() => [...new Set(rows.flatMap((row) => row.governanceState ?? []))].sort(), [rows]);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const filtered = rows.filter((row) =>
    (normalizedQuery.length === 0 || searchText(row).includes(normalizedQuery)) &&
    (backend === "all" || row.backend?.type === backend) &&
    (governance === "all" || row.governanceState === governance)
  );

  return (
    <div className="grid gap-4">
      <div className="grid gap-3 rounded-card border border-border bg-card p-4 md:grid-cols-[minmax(220px,1fr)_180px_180px]">
        <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
          Search
          <Input
            aria-label="Search agents"
            type="search"
            placeholder="Name, ID or backend"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
          Backend
          <select
            aria-label="Backend"
            className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground"
            value={backend}
            onChange={(event) => setBackend(event.target.value)}
          >
            <option value="all">All backends</option>
            {backendTypes.map((type) => <option key={type} value={type}>{plainValue(type)}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
          Governance
          <select
            aria-label="Governance"
            className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground"
            value={governance}
            onChange={(event) => setGovernance(event.target.value)}
          >
            <option value="all">All states</option>
            {governanceStates.map((state) => (
              <option key={state} value={state}>{rows.find((row) => row.governanceState === state)!.governance}</option>
            ))}
          </select>
        </label>
      </div>
      <DataTable
        label="Agents"
        columns={COLUMNS}
        head={HEAD}
        stackOnPhone
        empty={rows.length === 0
          ? "No agents found yet. Connect an account and run discovery to list its agents."
          : "No agents match these filters."}
        rows={filtered.map((row) => [
          <MainCell
            key="agent"
            initials={initials(row.name)}
            title={row.name}
            href={`/agents/${encodeURIComponent(row.id)}`}
            sub={[row.kind, row.status === undefined ? undefined : plainValue(row.status)].filter(Boolean).join(" · ") || row.id}
          />,
          <span key="backend" className="grid min-w-0 gap-px">
            <span className="truncate text-sm font-medium" title={row.backend?.name}>{row.backend?.name ?? "Not reported"}</span>
            {row.backend === undefined ? null : <span className="truncate text-xs text-muted-foreground" title={row.backend.type}>{row.backend.type}</span>}
          </span>,
          <span key="identity" title={row.identityNote}>
            <ToneChip chip={{ label: row.assurance, tone: assuranceTone(row.assurance) }} />
          </span>,
          <span key="instances" className="text-sm" title={row.instances?.note}>{instanceText(row)}</span>,
          <ToneChip key="governance" chip={{ label: row.governance, tone: governanceTone(row.governanceState) }} />,
          <span key="findings" className={row.findingCount === 0 ? "text-sm text-muted-foreground" : "text-sm font-semibold text-bad-foreground"}>
            {row.findingCount === 0 ? "None" : row.findingCount}
          </span>,
          <time key="last-seen" className="font-mono text-xs text-muted-foreground" dateTime={row.lastSeenAt}>
            {row.lastSeenAt === undefined ? "Never seen" : relativeAge(row.lastSeenAt, now)}
          </time>,
        ])}
      />
    </div>
  );
}
