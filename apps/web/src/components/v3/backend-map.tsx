import Link from "next/link";

import {
  cardTone,
  coverageChip,
  gatewayConfiguration,
  gatewayRole,
  statusChip,
  targetCheckChip,
  targetToolsText,
  targetTypeText,
  type BackendInventoryView,
  type Chip,
} from "@/lib/backend-detail.ts";

import { ToneChip } from "./tone-chip";

interface MapNode { key: string; title: string; href?: string; sub: string; chips: Chip[] }

const BORDERS = { bad: "border-foreground", warn: "border-tangerine", plain: "border-good" } as const;

function MapColumn({ label, nodes }: { label: string; nodes: MapNode[] }) {
  return (
    <section aria-label={label} className="flex flex-col gap-2.5 rounded-card border border-good bg-map-column p-3">
      <h3 className="m-0 flex items-center justify-between text-xs font-bold uppercase tracking-[.05em] text-hunter">
        {label}
        <span className="font-mono text-xs font-normal text-muted-foreground">{nodes.length}</span>
      </h3>
      {nodes.length === 0 ? (
        <p className="m-0 text-xs text-muted-foreground">None reported.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
          {nodes.map((node) => {
            const tone = cardTone(node.chips);
            return (
              <li key={node.key} data-tone={tone} className={`flex flex-col gap-1.5 rounded-[8px] border bg-card px-3 py-2.5 ${BORDERS[tone]}`}>
                {node.href === undefined
                  ? <span className="font-mono text-[13px] font-semibold [overflow-wrap:anywhere]">{node.title}</span>
                  : (
                    <Link
                      href={node.href}
                      className="self-start font-mono text-[13px] font-semibold text-foreground underline decoration-link-underline underline-offset-[3px] [overflow-wrap:anywhere] hover:bg-link-hover hover:decoration-tangerine"
                    >
                      {node.title}
                    </Link>
                  )}
                <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{node.sub}</span>
                <span className="flex flex-wrap gap-1.5">
                  {node.chips.map((chip) => <ToneChip key={chip.label} chip={chip} />)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// The prototype's Map: gateways, agents and tool targets as cards with their status. Callers, agent owners and
// envelopes aren't reported yet, so the Callers column and those details are left out.
export function BackendMap({ view }: { view: BackendInventoryView }) {
  const { inventory } = view;
  const gateways: MapNode[] = inventory.gateways.map((gateway) => ({
    key: gateway.gatewayArn,
    title: gateway.name,
    sub: `${gatewayRole(gateway)} · ${gatewayConfiguration(gateway)}`,
    chips: [statusChip(gateway.status)],
  }));
  const agents: MapNode[] = inventory.runtimes.map((runtime) => {
    const gaps = runtime.governanceGaps?.length ?? 0;
    return {
      key: runtime.agentRuntimeArn,
      title: runtime.agentRuntimeName ?? runtime.agentRuntimeId,
      href: `/agents/${encodeURIComponent(runtime.agentRuntimeId)}`,
      sub: runtime.agentRuntimeId,
      chips: [
        coverageChip(runtime.governanceState),
        ...(gaps === 0 ? [] : [{ label: `${gaps} gap${gaps === 1 ? "" : "s"}`, tone: "bad" } as Chip]),
      ],
    };
  });
  const targets: MapNode[] = inventory.gateways.flatMap((gateway) => gateway.targets.map((target) => ({
    key: `${gateway.gatewayArn}/${target.targetId}`,
    title: target.name,
    sub: [targetTypeText(target.targetType), `behind ${gateway.name}`, targetToolsText(target)]
      .filter((part) => part !== undefined).join(" · "),
    chips: [targetCheckChip(inventory, gateway)].filter((chip) => chip !== undefined),
  })));
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(210px,1fr))] items-start gap-3">
      <MapColumn label="Gateways" nodes={gateways} />
      <MapColumn label="Agents" nodes={agents} />
      <MapColumn label="Tool targets" nodes={targets} />
    </div>
  );
}
