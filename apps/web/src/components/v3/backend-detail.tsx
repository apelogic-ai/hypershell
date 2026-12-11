import Link from "next/link";
import type { ReactNode } from "react";

import { initials } from "@/components/shell/initials";
import {
  backendKindText,
  bedrockAccessText,
  coverageChip,
  inferenceEndpointText,
  inferenceRouteText,
  openFindingCount,
  profileChip,
  scanRows,
  type BackendInventoryView,
  type BackendTab,
  type DiscoveryRequestItem,
} from "@/lib/backend-detail.ts";
import { relativeAge, shortDate, shortDateTime } from "@/lib/format.ts";

import { DataTable, MainCell } from "./data-table";
import { Fact, Facts } from "./facts";
import { GatewayTable } from "./gateway-table";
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

// Owner and envelope are not reported yet, so those columns are left out. Tool targets are listed inside their gateway.
export function BackendInventoryTables({ view, backendName }: { view: BackendInventoryView; backendName: string }) {
  const { runtimes, gateways } = view.inventory;
  return (
    <div className="flex flex-col gap-6">
      <Section title="Agents">
        <DataTable
          label="Agents"
          columns="minmax(0,1.6fr) minmax(0,1.2fr) minmax(0,1.4fr) 100px"
          head={["Agent", "Backend", "Coverage", "Open findings"]}
          empty="No agents were found in this backend."
          rows={runtimes.map((runtime) => {
            const name = runtime.agentRuntimeName ?? runtime.agentRuntimeId;
            const gaps = runtime.governanceGaps?.length ?? 0;
            return [
              <MainCell key="agent" initials={initials(name)} title={name} href={`/agents/${encodeURIComponent(runtime.agentRuntimeArn)}`} sub={runtime.agentRuntimeId} />,
              <span key="backend">{muted(backendName)}</span>,
              <span key="coverage" className="flex flex-wrap gap-1.5">
                <ToneChip chip={coverageChip(runtime.governanceState)} />
                {gaps === 0 ? null : <ToneChip chip={{ label: `${gaps} gap${gaps === 1 ? "" : "s"}`, tone: "high" }} />}
              </span>,
              <span key="findings" className="font-mono text-sm">{openFindingCount(view.inventory, runtime)}</span>,
            ];
          })}
        />
      </Section>
      <Section title="Inference">
        <DataTable
          label="Inference"
          columns="minmax(0,1.4fr) minmax(0,1fr) minmax(0,1.6fr) minmax(0,1fr)"
          head={["Agent", "Route", "Model endpoint", "Bedrock access"]}
          empty="No agents, so no model calls to show."
          rows={runtimes.map((runtime) => {
            const name = runtime.agentRuntimeName ?? runtime.agentRuntimeId;
            const access = bedrockAccessText(view.inventory, runtime);
            return [
              <MainCell key="agent" initials={initials(name)} title={name} href={`/agents/${encodeURIComponent(runtime.agentRuntimeArn)}`} sub={runtime.agentRuntimeId} />,
              <span key="route" className="text-sm">{inferenceRouteText(runtime)}</span>,
              <span key="endpoint" className="font-mono text-sm [overflow-wrap:anywhere]">{inferenceEndpointText(runtime)}</span>,
              <span key="access" className="text-sm text-muted-foreground" title={access.detail}>{access.text}</span>,
            ];
          })}
        />
      </Section>
      <Section title="Gateways">
        <GatewayTable gateways={gateways} />
      </Section>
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
