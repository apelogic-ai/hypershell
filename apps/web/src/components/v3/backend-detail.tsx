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
  profileText,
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
export function BackendTabs({ backendId, current, inventoryCount, findingCount }: {
  backendId: string;
  current: BackendTab;
  inventoryCount?: number | undefined;
  findingCount?: number | undefined;
}) {
  const tabs: Array<[BackendTab, string, number | undefined]> = [
    ["map", "Map", undefined],
    ["inventory", "Inventory", inventoryCount],
    ["findings", "Findings", findingCount],
    ["governor", "Governor", undefined],
  ];
  return (
    <nav aria-label="Backend sections" className="flex gap-5 overflow-x-auto border-b border-border">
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
              <MainCell key="agent" initials={initials(name)} title={name} href={`/agents/${encodeURIComponent(runtime.agentRuntimeId)}`} sub={runtime.agentRuntimeId} />,
              <span key="backend">{muted(backendName)}</span>,
              <span key="coverage" className="flex flex-wrap gap-1.5">
                <ToneChip chip={coverageChip(runtime.governanceState)} />
                {gaps === 0 ? null : <ToneChip chip={{ label: `${gaps} gap${gaps === 1 ? "" : "s"}`, tone: "bad" }} />}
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
              <MainCell key="agent" initials={initials(name)} title={name} href={`/agents/${encodeURIComponent(runtime.agentRuntimeId)}`} sub={runtime.agentRuntimeId} />,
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

// The Governor's version and profile are not reported yet, so those facts are left out.
// The backend's kind and the install profile its Governor reports, beside its name.
export function BackendBadges({ kind, profile, heard }: {
  kind: string | undefined;
  profile: string | undefined;
  heard: boolean;
}) {
  const kindText = backendKindText(kind);
  const profileBadge = profileChip(profile, heard);
  return (
    <>
      {kindText === undefined ? null : <ToneChip chip={{ label: kindText, tone: "mute" }} />}
      {profileBadge === undefined ? null : <ToneChip chip={profileBadge} />}
    </>
  );
}

export function BackendGovernorFacts({ now, apiVersion, lastHeartbeatAt, registeredAt, governorVersion, profile }: {
  now: number;
  apiVersion: string | undefined;
  lastHeartbeatAt: string | undefined;
  registeredAt: string | undefined;
  governorVersion?: string | undefined;
  profile?: string | undefined;
}) {
  const profileLabel = profileText(profile);
  return (
    <Facts>
      {governorVersion === undefined ? null : <Fact label="Governor" mono>{governorVersion}</Fact>}
      {apiVersion === undefined ? null : <Fact label="Contract" mono>{`governor/${apiVersion}`}</Fact>}
      {profileLabel === undefined ? null : <Fact label="Profile">{profileLabel}</Fact>}
      <Fact label="Connection">Outbound only</Fact>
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
