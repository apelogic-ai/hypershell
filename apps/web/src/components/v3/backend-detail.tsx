import Link from "next/link";
import type { ReactNode } from "react";

import { initials } from "@/components/shell/initials";
import {
  backendKindText,
  inventoryText,
  profileChip,
  scanRows,
  type BackendInventoryView,
  type BackendTab,
  type DiscoveryRequestItem,
} from "@/lib/backend-detail.ts";
import { relativeAge, shortDate, shortDateTime } from "@/lib/format.ts";

import { DataTable, MainCell } from "./data-table";
import { Fact, Facts } from "./facts";
import { ToneChip } from "./tone-chip";

export { ToneChip };

// The prototype's tab bar, as links so each tab is its own server-rendered address. Map and Findings come later.
export function BackendTabs({ backendId, current, inventoryCount, findingCount, controls }: {
  backendId: string;
  current: BackendTab;
  inventoryCount?: number | undefined;
  findingCount?: number | undefined;
  controls?: ReactNode;
}) {
  const tabs: Array<[BackendTab, string, number | undefined]> = [
    ["map", "Map", undefined],
    ["inventory", "Inventory", inventoryCount],
    ["findings", "Findings", findingCount],
    ["governor", "Governor", undefined],
  ];
  return (
    <div data-testid="backend-tabs-row" className="flex flex-wrap items-end gap-x-4 gap-y-2 border-b border-border">
      <nav aria-label="Backend sections" className="flex min-w-0 flex-[1_1_420px] gap-5 overflow-x-auto">
        {tabs.map(([tab, label, count]) => (
          <Link
            key={tab}
            href={`/backends/${encodeURIComponent(backendId)}?tab=${tab}`}
            aria-current={tab === current ? "page" : undefined}
            className={`-mb-px flex h-[38px] items-center gap-1.5 whitespace-nowrap border-b-2 text-sm ${
              tab === current ? "border-hunter font-bold text-hunter" : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {label}
            {count === undefined ? null : <>{" "}<span className="font-mono text-xs">{count}</span></>}
          </Link>
        ))}
      </nav>
      {controls === undefined ? null : <div className="ml-auto shrink-0 pb-1">{controls}</div>}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2.5">
      <h2 className="m-0 text-[15px] font-bold text-hunter">{title}</h2>
      {children}
    </section>
  );
}

const muted = (text: string) => <span className="font-mono text-xs text-muted-foreground">{text}</span>;

function displayValue(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null) return "None";
  return JSON.stringify(value);
}

export function BackendInventoryTables({ view }: { view: BackendInventoryView }) {
  const graph = view.inventory.graphStatus?.status === "reported" ? view.inventory.graph : undefined;
  if (graph === undefined) {
    const reason = view.inventory.graphStatus?.status === "withheld"
      ? view.inventory.graphStatus.reason ?? "The Governor withheld an invalid neutral inventory."
      : "This Governor has not reported a neutral inventory yet. Scan again after it is upgraded.";
    return <p className="notice">{reason}</p>;
  }
  const detailRows = graph.nodes.flatMap((node) => Object.entries(node.nativeDetail ?? {}).map(([field, value]) => ({
    node,
    field,
    value,
  })));
  return (
    <div className="flex flex-col gap-6">
      <Section title="Resources">
        <DataTable
          label="Resources"
          columns="minmax(0,1.6fr) minmax(0,1fr) minmax(0,1.3fr) minmax(0,.8fr) 90px"
          head={["Resource", "Role", "Native kind", "Status", "Findings"]}
          empty="No resources were reported in this inventory."
          rows={graph.nodes.map((node) => {
            const findings = graph.findings.filter((finding) => finding.nodeIds.includes(node.id)).length;
            return [
              <MainCell
                key="resource"
                initials={initials(node.displayName)}
                title={node.displayName}
                href={node.role === "agent" ? `/agents/${encodeURIComponent(node.id)}` : undefined}
                sub={node.id}
              />,
              <span key="role" className="text-sm">{inventoryText(node.role)}</span>,
              <span key="kind" className="text-sm">{node.nativeKind}</span>,
              <span key="status">{muted(node.status === undefined && node.control === undefined
                ? "Not reported"
                : inventoryText(node.status ?? node.control!.state))}</span>,
              <span key="findings" className="font-mono text-sm">{findings}</span>,
            ];
          })}
        />
      </Section>
      <Section title="Capabilities">
        <DataTable
          label="Capabilities"
          columns="minmax(0,1fr) minmax(0,.8fr) minmax(0,2fr)"
          head={["Capability", "Status", "Note"]}
          empty="No discovery capabilities were reported."
          rows={graph.capabilities.map((capability) => [
            <span key="name" className="font-mono text-sm">{inventoryText(capability.name)}</span>,
            <span key="status" className="text-sm">{inventoryText(capability.status)}</span>,
            <span key="note" className="text-sm text-muted-foreground">{capability.note ?? ""}</span>,
          ])}
        />
      </Section>
      {detailRows.length === 0 ? null : (
        <Section title="Native detail">
          <DataTable
            label="Native detail"
            columns="minmax(0,1.2fr) minmax(0,1fr) minmax(0,2fr)"
            head={["Resource", "Field", "Value"]}
            empty="No native detail was reported."
            rows={detailRows.map(({ node, field, value }) => [
              <span key="resource" className="text-sm">{node.displayName}</span>,
              <span key="field" className="font-mono text-sm">{inventoryText(field)}</span>,
              <span key="value" className="font-mono text-xs [overflow-wrap:anywhere]">{displayValue(value)}</span>,
            ])}
          />
        </Section>
      )}
    </div>
  );
}

export function BackendMetadata({ backendId, kind, profile, heard }: {
  backendId: string;
  kind: string | undefined;
  profile: string | undefined;
  heard: boolean;
}) {
  const mode = profileChip(profile, heard)?.label ?? "Unknown";
  return (
    <dl data-testid="backend-metadata" className="m-0 flex flex-col gap-1 text-xs text-muted-foreground">
      <div className="flex min-w-0 gap-2">
        <dt className="shrink-0">Backend ID</dt>
        <dd className="m-0 min-w-0 font-mono [overflow-wrap:anywhere]">{backendId}</dd>
      </div>
      <div className="flex min-w-0 gap-2">
        <dt className="shrink-0">Type</dt>
        <dd className="m-0 min-w-0">{backendKindText(kind) ?? "Unknown"}</dd>
      </div>
      <div className="flex min-w-0 gap-2">
        <dt className="shrink-0">Mode</dt>
        <dd className="m-0 min-w-0">{mode}</dd>
      </div>
    </dl>
  );
}

export function BackendGovernorFacts({ now, apiVersion, lastHeartbeatAt, registeredAt, governorVersion }: {
  now: number;
  apiVersion: string | undefined;
  lastHeartbeatAt: string | undefined;
  registeredAt: string | undefined;
  governorVersion?: string | undefined;
}) {
  return (
    <Facts>
      {governorVersion === undefined ? null : <Fact label="Governor" mono>{governorVersion}</Fact>}
      {apiVersion === undefined ? null : <Fact label="Contract" mono>{`governor/${apiVersion}`}</Fact>}
      <Fact label="Heartbeat" mono>{lastHeartbeatAt ? relativeAge(lastHeartbeatAt, now) : "Never"}</Fact>
      <Fact label="Enrolled">{registeredAt ? shortDate(registeredAt) : "Unknown"}</Fact>
    </Facts>
  );
}

export function BackendScans({ latest, requests }: {
  latest: BackendInventoryView | undefined;
  requests: DiscoveryRequestItem[];
}) {
  return (
    <Section title="Scans">
      <DataTable
        label="Scans"
        columns="130px minmax(0,1fr) 110px minmax(0,2fr)"
        head={["When", "Trigger", "Result", "Detail"]}
        empty="No scans yet. Use Scan now to ask the Governor for one."
        rows={scanRows(latest, requests).map((row) => [
          <span key="when">{muted(row.when ? shortDateTime(row.when) : "Unknown")}</span>,
          <span key="trigger" className="text-sm">{row.trigger}</span>,
          <ToneChip key="result" chip={row.result} />,
          <span key="detail" className="text-sm text-muted-foreground">{row.detail}</span>,
        ])}
      />
    </Section>
  );
}
