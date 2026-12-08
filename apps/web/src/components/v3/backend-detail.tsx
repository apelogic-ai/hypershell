import Link from "next/link";
import type { ReactNode } from "react";

import { initials } from "@/components/shell/initials";
import {
  bedrockAccessText,
  coverageChip,
  inferenceEndpointText,
  inferenceRouteText,
  gatewayConfiguration,
  gatewayRole,
  openFindingCount,
  scanRows,
  statusChip,
  targetTypeText,
  type BackendInventoryView,
  type BackendTab,
  type Chip,
  type DiscoveryRequestItem,
} from "@/lib/backend-detail.ts";
import { relativeAge, shortDate, shortDateTime } from "@/lib/format.ts";

import { DataTable, MainCell } from "./data-table";
import { Fact, Facts } from "./facts";

const TONES: Record<Chip["tone"], string> = {
  good: "bg-good text-good-foreground",
  warn: "bg-warn text-warn-foreground",
  bad: "bg-bad text-bad-foreground",
  mute: "bg-mute text-mute-foreground",
  info: "bg-info text-info-foreground",
  hu: "bg-hu text-hu-foreground",
};

// The prototype's status badge.
export function ToneChip({ chip }: { chip: Chip }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-[5px] px-2 py-[3px] text-xs font-semibold leading-[1.3] ${TONES[chip.tone]}`}>
      {chip.label}
    </span>
  );
}

// The prototype's tab bar, as links so each tab is its own server-rendered address. Map and Findings come later.
export function BackendTabs({ backendId, current, inventoryCount }: {
  backendId: string;
  current: BackendTab;
  inventoryCount?: number | undefined;
}) {
  const tabs: Array<[BackendTab, string, number | undefined]> = [
    ["inventory", "Inventory", inventoryCount],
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

// Owner, envelope and tool counts are not reported yet, so those columns are left out.
export function BackendInventoryTables({ view, backendName }: { view: BackendInventoryView; backendName: string }) {
  const { runtimes, gateways } = view.inventory;
  const targets = gateways.flatMap((gateway) => gateway.targets.map((target) => ({ gateway, target })));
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
        <DataTable
          label="Gateways"
          columns="minmax(0,1.3fr) minmax(0,0.7fr) minmax(0,2fr) 110px"
          head={["Gateway", "Role", "Configuration", "State"]}
          empty="No gateways were found in this backend."
          rows={gateways.map((gateway) => [
            <MainCell key="gateway" initials={initials(gateway.name)} title={gateway.name} sub={gateway.gatewayId} />,
            <span key="role" className="text-sm">{gatewayRole(gateway)}</span>,
            <span
              key="configuration"
              className="text-sm text-muted-foreground"
              title={gateway.authorizerType === undefined ? undefined : `Authorizer type: ${gateway.authorizerType}`}
            >
              {gatewayConfiguration(gateway)}
            </span>,
            <ToneChip key="state" chip={statusChip(gateway.status)} />,
          ])}
        />
      </Section>
      <Section title="Tool targets">
        <DataTable
          label="Tool targets"
          columns="minmax(0,1.3fr) minmax(0,1.3fr) 110px"
          head={["Target", "Behind gateway", "State"]}
          empty="No tool targets were found in this backend."
          rows={targets.map(({ gateway, target }) => [
            <MainCell key="target" initials={initials(target.name)} title={target.name} sub={targetTypeText(target.targetType)} />,
            <span key="gateway">{muted(gateway.name)}</span>,
            <ToneChip key="state" chip={statusChip(target.status)} />,
          ])}
        />
      </Section>
    </div>
  );
}

// The Governor's version and profile are not reported yet, so those facts are left out.
export function BackendGovernorFacts({ now, apiVersion, lastHeartbeatAt, registeredAt }: {
  now: number;
  apiVersion: string | undefined;
  lastHeartbeatAt: string | undefined;
  registeredAt: string | undefined;
}) {
  return (
    <Facts>
      {apiVersion === undefined ? null : <Fact label="Contract" mono>{`governor/${apiVersion}`}</Fact>}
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
