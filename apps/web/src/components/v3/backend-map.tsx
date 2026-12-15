"use client";

import {
  Background,
  BackgroundVariant,
  BaseEdge,
  Handle,
  MarkerType,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  useViewport,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import ELK from "elkjs/lib/elk.bundled.js";
import { Minus, Plus, RotateCcw, X } from "lucide-react";
import Link from "@/components/link.tsx";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { cardTone, graphNotReportedText, type BackendInventoryView } from "@/lib/backend-detail.ts";

import {
  buildBackendMapModel,
  connectedNodeIds,
  dimmedInGapsView,
  type BackendMapEdge,
  type BackendMapModel,
  type BackendMapNode,
  type MapColumnId,
  type MapGatewaySlot,
  type MapGovernance,
  type MapNodeKind,
} from "./backend-map-model";
import { laneCurvePath } from "./backend-map-path";
import { ToneChip } from "./tone-chip";
import { GovernancePlanDetails } from "./governance-plan";

const elk = new ELK();
const NODE_WIDTH = 150;
const NODE_HEIGHT = 88;
const COLUMN_GAP = 24;
const COLUMN_LEFT = 24;
const COLUMN_TOP = 16;
const ROW_GAP = 20;
const FIT_PADDING = "3%";
const MIN_ZOOM = 0.25;
const FIT_MAX_ZOOM = 1.15;
// The default view never shrinks the map below 100% to fit it in: a wide or tall map pans instead, so its text stays
// readable however many resources it shows. Manual zoom can still go down to MIN_ZOOM.
const FIT_MIN_ZOOM = 1;
const PANEL_WIDTH = 280;
const PANEL_GAP = 12;
const PANEL_MARGIN = 12;
interface PanelPosition {
  left: number;
  top: number;
  side: "left" | "right";
}
// Columns are placed in the model's order; the Callers column is present only when a report names direct callers.
const columnIndex = (model: BackendMapModel, column: MapColumnId) => model.columns.findIndex((candidate) => candidate.id === column);
const KINDS: Record<MapNodeKind, string> = {
  caller: "Caller",
  "entry-gateway": "Entry gateway",
  agent: "Agent",
  dependency: "Dependency",
  resource: "Resource",
  "tool-gateway": "Tool gateway",
  "tool-target": "Tool target",
  sink: "Model or tool",
  "missing-entry": "Missing entry gateway",
};
const GOVERNANCE_BORDER: Record<MapGovernance, string> = {
  enforced: "border-hunter border-solid",
  audit: "border-tangerine border-solid",
  unchecked: "border-tangerine border-dashed",
  "not-applicable": "border-muted-foreground border-dotted",
  unknown: "border-border border-solid",
};

function TypeIcon({ kind }: { kind: MapNodeKind }) {
  const content = (() => {
    switch (kind) {
      case "caller": return <><circle cx="8" cy="6" r="2.5" /><path d="M3.5 14c.7-3 2.3-4.5 4.5-4.5s3.8 1.5 4.5 4.5" /></>;
      case "entry-gateway": return <><rect x="2.5" y="3" width="8" height="10" rx="1.5" /><path d="m8 8 5.5 0m-2-2 2 2-2 2" /></>;
      case "agent": return <><rect x="2.5" y="2.5" width="11" height="11" rx="2" /><circle cx="6" cy="7" r="1" /><circle cx="10" cy="7" r="1" /><path d="M6 10h4" /></>;
      case "dependency": return <><path d="m8 2.5 5.5 5.5L8 13.5 2.5 8z" /><path d="M5.2 8h5.6" /></>;
      case "tool-gateway": return <><path d="M2.5 4.5h4v7h-4zM9.5 2.5h4v4h-4zM9.5 9.5h4v4h-4zM6.5 8h3" /></>;
      case "tool-target": return <><circle cx="8" cy="8" r="5.5" /><circle cx="8" cy="8" r="2" /></>;
      case "sink": return <><path d="M8 2.5 13.5 5.5v5L8 13.5 2.5 10.5v-5z" /><path d="M2.5 5.5 8 8.5l5.5-3M8 8.5v5" /></>;
      case "missing-entry": return <><path d="M8 2.5 14 13H2z" /><path d="M8 6v3M8 11h.01" /></>;
      default: return <><circle cx="8" cy="8" r="5.5" /><path d="M6.5 6.5a1.7 1.7 0 1 1 2.3 1.6c-.8.3-.8.8-.8 1.4M8 11.5h.01" /></>;
    }
  })();
  return <svg aria-hidden viewBox="0 0 16 16" className="size-4 fill-none stroke-current stroke-[1.4]">{content}</svg>;
}

function SlotMarker({ slot }: { slot: MapGatewaySlot }) {
  const style = slot.governance === "enforced"
    ? "border-hunter bg-good text-hunter"
    : slot.governance === "unchecked"
      ? "border-tangerine bg-warn text-foreground"
      : slot.governance === "not-applicable"
        ? "border-muted-foreground bg-card text-muted-foreground"
        : "border-border bg-table-head text-muted-foreground";
  const icon = slot.label === "Free" ? "○" : slot.label === "HyperShell check" ? "✓" : slot.label === "Your function" ? "◆" : "!";
  const name = `${slot.position === "request" ? "Request" : "Response"}: ${slot.label}`;
  // Hover adds what occupies the slot (its function name and reference), when the backend reported them.
  const title = [name, slot.functionName, slot.ref].filter((line) => line !== undefined).join("\n");
  return (
    <span
      aria-label={name}
      title={title}
      className={`flex min-w-0 items-center justify-center gap-1 rounded-[5px] border px-1 py-0.5 text-[13px] leading-tight ${style}`}
    >
      <span className="font-semibold capitalize">{slot.position}</span>
      <span aria-hidden className="font-bold">{icon}</span>
    </span>
  );
}

interface MapNodeData extends Record<string, unknown> {
  item: BackendMapNode;
  dimmed: boolean;
  selected: boolean;
  onFocus: (id: string | undefined) => void;
}

type FlowNode = Node<MapNodeData, "map">;

function NodeCard({ item, selected, dimmed, onFocus, showHandles = true, showChips = false }: MapNodeData & { showHandles?: boolean; showChips?: boolean }) {
  const tone = cardTone(item.chips);
  return (
    <button
      type="button"
      aria-label={`${KINDS[item.kind]} ${item.title}`}
      aria-pressed={selected}
      data-dimmed={String(dimmed)}
      data-tone={tone}
      data-governance={item.governance}
      onFocus={() => onFocus(item.id)}
      onBlur={() => onFocus(undefined)}
      className={`flex h-full w-full flex-col justify-center gap-1 rounded-[10px] border-2 bg-card px-2 py-1.5 text-left shadow-sm transition-[opacity,box-shadow] ${GOVERNANCE_BORDER[item.governance]} ${selected ? "ring-2 ring-tangerine ring-offset-2" : ""} ${dimmed ? "opacity-30" : "opacity-100"}`}
    >
      <span className="flex w-full min-w-0 items-center gap-1">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-[5px] border border-border bg-table-head text-foreground"><TypeIcon kind={item.kind} /></span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="line-clamp-2 whitespace-normal font-mono text-[13px] font-semibold leading-tight [overflow-wrap:anywhere]">{item.title}</span>
          <span className="flex min-w-0 items-center gap-1">
            <span className="shrink-0 rounded-full border border-border bg-table-head px-1 py-0.5 text-[13px] leading-none text-muted-foreground">{KINDS[item.kind]}</span>
            {item.sub === "" ? null : <span className="line-clamp-2 min-w-0 whitespace-pre-line text-[13px] leading-tight text-muted-foreground">{item.sub}</span>}
          </span>
          {showChips ? <span className="mt-1 flex flex-wrap gap-1">{item.chips.map((badge) => <ToneChip key={badge.label} chip={badge} />)}</span> : null}
        </span>
      </span>
      {item.slots === undefined ? null : <span className="grid w-full grid-cols-1 gap-0.5">{item.slots.map((slot) => <SlotMarker key={slot.position} slot={slot} />)}</span>}
      {showHandles ? <>
        <Handle type="target" position={Position.Left} className="!pointer-events-none !size-0 !border-0 !bg-transparent" />
        <Handle type="source" position={Position.Right} className="!pointer-events-none !size-0 !border-0 !bg-transparent" />
      </> : null}
    </button>
  );
}

function FlowNodeCard({ data }: NodeProps<FlowNode>) {
  return <NodeCard {...data} />;
}

const nodeTypes = { map: FlowNodeCard };

// A direct caller's path skips the entry-gateway column, so it runs through the gap above the agent's row
// instead of running behind a gateway card, where it would read as passing through that gateway.
function BypassEdge({ sourceX, sourceY, targetX, targetY, markerEnd, style }: EdgeProps) {
  const path = laneCurvePath(sourceX, sourceY, targetX, targetY, targetY - (NODE_HEIGHT + ROW_GAP) / 2, COLUMN_GAP / 2);
  return <BaseEdge path={path} {...(markerEnd === undefined ? {} : { markerEnd })} {...(style === undefined ? {} : { style })} />;
}

// A harness's tool path runs above its dependency cards instead of reading as if it came from one.
function ToolPathEdge({ sourceX, sourceY, targetX, targetY, markerEnd, style }: EdgeProps) {
  const path = laneCurvePath(sourceX, sourceY, targetX, targetY, COLUMN_TOP / 2, COLUMN_GAP / 2);
  return <BaseEdge path={path} {...(markerEnd === undefined ? {} : { markerEnd })} {...(style === undefined ? {} : { style })} />;
}

const edgeTypes = { bypass: BypassEdge, "tool-path": ToolPathEdge };

// The tallest column's node count, and how many rows the items on no path take under it (as many per row as there are
// columns, so the row is no wider than the graph above it).
const columnRows = (model: BackendMapModel) => Math.max(1, ...model.columns.map((column) => column.nodeIds.length));
const standaloneRows = (model: BackendMapModel) =>
  Math.ceil(model.standalone.length / Math.max(1, model.columns.length));
const STANDALONE_GAP = 32;

// An item on no path sits in its own row under the connected graph, left to right, never wired into it.
function standalonePosition(model: BackendMapModel, id: string): { x: number; y: number } {
  const index = model.standalone.indexOf(id);
  const perRow = Math.max(1, model.columns.length);
  return {
    x: COLUMN_LEFT + (index % perRow) * (NODE_WIDTH + COLUMN_GAP),
    y: COLUMN_TOP + columnRows(model) * (NODE_HEIGHT + ROW_GAP) + STANDALONE_GAP
      + Math.floor(index / perRow) * (NODE_HEIGHT + ROW_GAP),
  };
}

function fallbackNodes(model: BackendMapModel, onFocus: MapNodeData["onFocus"]): FlowNode[] {
  const rows = new Map<MapColumnId, number>();
  return model.nodes.map((item) => {
    const row = rows.get(item.column) ?? 0;
    rows.set(item.column, row + 1);
    return {
      id: item.id,
      type: "map",
      position: item.column === "standalone" ? standalonePosition(model, item.id) : {
        x: COLUMN_LEFT + columnIndex(model, item.column) * (NODE_WIDTH + COLUMN_GAP),
        y: COLUMN_TOP + row * (NODE_HEIGHT + ROW_GAP),
      },
      data: { item, dimmed: false, selected: false, onFocus },
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      ariaLabel: `${KINDS[item.kind]} ${item.title}`,
    };
  });
}

async function elkNodes(model: BackendMapModel, onFocus: MapNodeData["onFocus"]): Promise<FlowNode[]> {
  const laidOut = await elk.layout({
    id: "backend-map",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.partitioning.activate": "true",
      "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      "elk.spacing.nodeNode": "20",
      "elk.layered.spacing.nodeNodeBetweenLayers": "24",
      "elk.padding": `[top=${COLUMN_TOP},left=${COLUMN_LEFT},bottom=30,right=${COLUMN_LEFT}]`,
    },
    children: model.nodes.filter((item) => item.column !== "standalone").map((item) => ({
      id: item.id,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      layoutOptions: { "elk.partitioning.partition": String(columnIndex(model, item.column)) },
    })),
    edges: model.edges.map((edge) => ({ id: edge.id, sources: [edge.source], targets: [edge.target] })),
  });
  const rowById = new Map<string, number>();
  for (const column of model.columns) {
    const ordered = [...column.nodeIds].sort((left, right) => {
      const leftY = laidOut.children?.find((candidate) => candidate.id === left)?.y ?? 0;
      const rightY = laidOut.children?.find((candidate) => candidate.id === right)?.y ?? 0;
      return leftY - rightY;
    });
    ordered.forEach((id, row) => rowById.set(id, row));
  }
  return model.nodes.map((item) => {
    return {
      id: item.id,
      type: "map",
      position: item.column === "standalone" ? standalonePosition(model, item.id) : {
        x: COLUMN_LEFT + columnIndex(model, item.column) * (NODE_WIDTH + COLUMN_GAP),
        y: COLUMN_TOP + (rowById.get(item.id) ?? 0) * (NODE_HEIGHT + ROW_GAP),
      },
      data: { item, dimmed: false, selected: false, onFocus },
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      ariaLabel: `${KINDS[item.kind]} ${item.title}`,
    };
  });
}

function flowEdges(edges: readonly BackendMapEdge[], active: ReadonlySet<string> | undefined, gapsOnly: boolean): Edge[] {
  const colors: Record<MapGovernance, string> = {
    enforced: "#495f41",
    audit: "#c26206",
    unchecked: "#c26206",
    "not-applicable": "#9a9a9a",
    unknown: "#6b7280",
  };
  return edges.map((edge) => {
    const { route, path, ...relationship } = edge;
    const emphasized = active === undefined || (active.has(edge.source) && active.has(edge.target));
    const dimmed = !emphasized || (gapsOnly && (edge.governance === "enforced" || edge.governance === "not-applicable"));
    const dashed = edge.governance === "unchecked";
    const dotted = edge.governance === "not-applicable";
    return {
      ...relationship,
      ...(path === "bypass" ? { type: "bypass" } : route === undefined ? {} : { type: route }),
      className: `map-edge-${edge.governance}${dashed ? " map-edge-animated" : ""}`,
      markerEnd: { type: MarkerType.ArrowClosed, color: colors[edge.governance], width: 16, height: 16 },
      style: {
        stroke: colors[edge.governance],
        strokeWidth: emphasized ? 2.5 : 2,
        strokeDasharray: dashed ? "8 6" : dotted ? "2 6" : undefined,
        opacity: dimmed ? 0.12 : 1,
      },
    };
  });
}

const LEGEND_KINDS: Array<{ kind: MapNodeKind; label: string; count: (model: BackendMapModel) => number }> = [
  { kind: "caller", label: "Caller", count: (model) => model.nodes.filter((node) => node.kind === "caller").length },
  { kind: "entry-gateway", label: "Entry gateway", count: (model) => model.nodes.filter((node) => node.kind === "entry-gateway").length },
  { kind: "agent", label: "Agent", count: (model) => model.nodes.filter((node) => node.kind === "agent").length },
  { kind: "dependency", label: "Dependency", count: (model) => model.nodes.filter((node) => node.kind === "dependency" || node.kind === "resource").length },
  { kind: "tool-gateway", label: "Tool gateway", count: (model) => model.nodes.filter((node) => node.kind === "tool-gateway").length },
  { kind: "tool-target", label: "Tool target", count: (model) => model.nodes.filter((node) => node.kind === "tool-target").length },
  { kind: "sink", label: "Model or tool", count: (model) => model.nodes.filter((node) => node.kind === "sink").length },
];

function MapLegend({ model }: { model: BackendMapModel }) {
  return (
    <div aria-label="Map legend" className="flex flex-1 flex-wrap justify-end gap-x-4 gap-y-2 text-[11px] text-muted-foreground">
      <span className="flex flex-wrap gap-x-3 gap-y-1.5" aria-label="Resource types">
        {LEGEND_KINDS.map(({ kind, label, count }) => (
          <span key={kind} className="flex items-center gap-1">
            <span className="flex size-5 items-center justify-center rounded-[5px] border border-border bg-table-head text-foreground"><TypeIcon kind={kind} /></span>
            <span>{label}</span><span className="font-mono">{count(model)}</span>
          </span>
        ))}
      </span>
      <span className="flex flex-wrap gap-x-3 gap-y-1.5" aria-label="Governance states">
        <span className="flex items-center gap-1.5"><span className="h-0 w-6 border-t-2 border-hunter" />Enforced</span>
        <span className="flex items-center gap-1.5"><span className="h-0 w-6 border-t-2 border-tangerine" />Audit only / fails open</span>
        <span className="flex items-center gap-1.5"><span className="map-legend-dash h-0 w-6 border-t-2 border-dashed border-tangerine" />Not checked / bypass</span>
        <span className="flex items-center gap-1.5"><span className="h-0 w-6 border-t-2 border-dotted border-muted-foreground" />Not applicable</span>
      </span>
    </div>
  );
}

function MapControls({ onReset, onMove }: { onReset: () => void; onMove: () => void }) {
  const { zoomIn, zoomOut } = useReactFlow();
  const { zoom } = useViewport();
  return (
    <Panel position="bottom-left" className="!m-3">
      <div role="group" aria-label="Map controls" className="flex items-center overflow-hidden rounded-control border border-hunter bg-card shadow-sm">
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Zoom out" onClick={() => { onMove(); void zoomOut({ duration: 150 }); }} className="rounded-none">
          <Minus aria-hidden />
        </Button>
        <span className="w-12 border-x border-good text-center font-mono text-[11px] tabular-nums text-hunter">{Math.round(zoom * 100)}%</span>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Zoom in" onClick={() => { onMove(); void zoomIn({ duration: 150 }); }} className="rounded-none">
          <Plus aria-hidden />
        </Button>
        <Button type="button" variant="ghost" size="sm" aria-label="Reset layout" onClick={onReset} className="rounded-none border-l border-good">
          <RotateCcw aria-hidden className="size-3.5" />Reset
        </Button>
      </div>
    </Panel>
  );
}

function BackendMapCanvas({ model, selected, hovered, filter, onSelect, onHover, onPanelPosition }: {
  model: BackendMapModel;
  selected: string | undefined;
  hovered: string | undefined;
  filter: "all" | "gaps";
  onSelect: (id: string | undefined) => void;
  onHover: (id: string | undefined) => void;
  onPanelPosition: (position: PanelPosition | undefined) => void;
}) {
  const { fitView, getViewport, setViewport } = useReactFlow();
  const viewport = useViewport();
  const initial = useMemo(() => fallbackNodes(model, onHover), [model, onHover]);
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(initial);
  const [layout, setLayout] = useState<FlowNode[]>(initial);
  const canvasRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const rowCount = columnRows(model);
  const extraRows = standaloneRows(model);
  const minimumCanvasHeight = Math.max(220, COLUMN_TOP + rowCount * NODE_HEIGHT + (rowCount - 1) * ROW_GAP + 90
    + (extraRows === 0 ? 0 : STANDALONE_GAP + extraRows * (NODE_HEIGHT + ROW_GAP)));
  const [canvasHeight, setCanvasHeight] = useState(minimumCanvasHeight);

  useEffect(() => {
    const resize = () => {
      const top = canvasRef.current?.getBoundingClientRect().top;
      if (top === undefined) return;
      setCanvasHeight(Math.max(minimumCanvasHeight, Math.floor(window.innerHeight - top - 24)));
    };
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [minimumCanvasHeight]);

  const fitToTop = useCallback(async (next: FlowNode[]) => {
    await fitView({ padding: FIT_PADDING, minZoom: FIT_MIN_ZOOM, maxZoom: FIT_MAX_ZOOM, duration: 0 });
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const viewport = getViewport();
    const firstX = Math.min(...next.map((node) => node.position.x));
    const firstY = Math.min(...next.map((node) => node.position.y));
    await setViewport({ ...viewport, x: 14 - firstX * viewport.zoom, y: 14 - firstY * viewport.zoom }, { duration: 0 });
  }, [fitView, getViewport, setViewport]);

  useEffect(() => {
    let current = true;
    const fallback = fallbackNodes(model, onHover);
    setNodes(fallback);
    setLayout(fallback);
    void elkNodes(model, onHover).then((next) => {
      if (!current) return;
      setNodes(next);
      setLayout(next);
      requestAnimationFrame(() => requestAnimationFrame(() => void fitToTop(next)));
    });
    return () => { current = false; };
  }, [fitToTop, model, onHover, setNodes]);

  useEffect(() => {
    const node = selected === undefined ? undefined : nodes.find((candidate) => candidate.id === selected);
    const flow = flowRef.current;
    if (node === undefined || flow === null) {
      onPanelPosition(undefined);
      return;
    }
    const side = node.data.item.column === model.columns.at(-1)?.id ? "left" : "right";
    const nodeLeft = viewport.x + node.position.x * viewport.zoom;
    const nodeTop = flow.offsetTop + viewport.y + node.position.y * viewport.zoom;
    const nodeWidth = (node.measured?.width ?? node.width ?? NODE_WIDTH) * viewport.zoom;
    const rawLeft = side === "left"
      ? nodeLeft - PANEL_WIDTH - PANEL_GAP
      : nodeLeft + nodeWidth + PANEL_GAP;
    const left = Math.max(PANEL_MARGIN, Math.min(rawLeft, flow.clientWidth - PANEL_WIDTH - PANEL_MARGIN));
    const minimumVisibleHeight = Math.min(320, flow.clientHeight - PANEL_MARGIN * 2);
    const top = Math.max(
      flow.offsetTop + PANEL_MARGIN,
      Math.min(nodeTop, flow.offsetTop + flow.clientHeight - minimumVisibleHeight - PANEL_MARGIN),
    );
    onPanelPosition({ left, top, side });
  }, [model.columns, nodes, onPanelPosition, selected, viewport.x, viewport.y, viewport.zoom]);

  const activeId = hovered ?? selected;
  const active = activeId === undefined ? undefined : connectedNodeIds(activeId, model.edges);
  const displayNodes = nodes.map((node) => ({
    ...node,
    data: {
      ...node.data,
      selected: node.id === selected,
      dimmed: (active !== undefined && !active.has(node.id)) || (filter === "gaps" && dimmedInGapsView(node.data.item)),
    },
  }));
  const reset = useCallback(() => {
    setNodes(layout);
    requestAnimationFrame(() => requestAnimationFrame(() => void fitToTop(layout)));
  }, [fitToTop, layout, setNodes]);

  return (
    <div ref={canvasRef} data-testid="backend-map-canvas" style={{ height: canvasHeight }} className="flex min-w-0 flex-col overflow-hidden rounded-card border border-good bg-[#f7fbf1]">
      <div
        ref={flowRef}
        onPointerDown={(event) => {
          if (
            event.target instanceof Element
            && event.target.closest(".react-flow__pane") !== null
            && event.target.closest(".react-flow__node") === null
          ) onSelect(undefined);
        }}
        className="min-h-0 flex-1"
      >
        <ReactFlow<FlowNode>
          aria-label="Backend relationship map"
          forceColorMode="light"
          nodes={displayNodes}
          edges={flowEdges(model.edges, active, filter === "gaps")}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onNodeClick={(_, node) => onSelect(node.id)}
          onNodeMouseEnter={(_, node) => onHover(node.id)}
          onNodeMouseLeave={() => onHover(undefined)}
          onPaneClick={() => onSelect(undefined)}
          minZoom={MIN_ZOOM}
          maxZoom={1.5}
          nodesConnectable={false}
          elementsSelectable
        >
          <Background variant={BackgroundVariant.Dots} gap={18} size={1} color="#c5d5ad" />
          <MapControls onReset={reset} onMove={() => onSelect(undefined)} />
        </ReactFlow>
      </div>
    </div>
  );
}

function MobileColumn({ label, nodes, selected, active, gapsOnly, onSelect }: {
  label: string;
  nodes: BackendMapNode[];
  selected: string | undefined;
  active: ReadonlySet<string> | undefined;
  gapsOnly: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <section aria-label={label} className="flex flex-col gap-2.5 rounded-card border border-good bg-map-column p-3">
      <h3 className="m-0 flex items-center justify-between text-xs font-bold uppercase tracking-[.05em] text-hunter">
        {label}<span className="font-mono text-xs font-normal text-muted-foreground">{nodes.length}</span>
      </h3>
      {nodes.length === 0 ? <p className="m-0 text-xs text-muted-foreground">None reported.</p> : (
        <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
          {nodes.map((node) => (
            <li key={node.id} className="min-h-[88px]" onClick={() => onSelect(node.id)}>
              <NodeCard
                item={node}
                selected={selected === node.id}
                dimmed={(active !== undefined && !active.has(node.id)) || (gapsOnly && dimmedInGapsView(node))}
                onFocus={() => {}}
                showHandles={false}
                showChips
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DetailPanel({ backendId, node, onClose }: { backendId: string; node: BackendMapNode; onClose: () => void }) {
  return (
    <aside aria-label={`${node.title} details`} className="flex min-w-0 flex-col gap-3 rounded-card border border-border bg-card p-4 shadow-lg">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="m-0 text-[11px] font-bold uppercase tracking-[.06em] text-hunter">{KINDS[node.kind]}</p>
          <h3 className="m-0 font-mono text-sm font-semibold [overflow-wrap:anywhere]">{node.title}</h3>
        </div>
        <Button type="button" variant="outline" size="icon" aria-label="Close" onClick={onClose}><X aria-hidden /></Button>
      </div>
      <div className="flex flex-wrap gap-1.5">{node.chips.map((chip) => <ToneChip key={chip.label} chip={chip} />)}</div>
      {/* The page-wide two-column list layout does not fit these label-and-value rows. */}
      <dl className="m-0 !block">
        {node.facts.map((fact, index) => (
          <div key={`${index}:${fact.label}`} className="flex justify-between gap-3 border-t border-row-line py-2 text-xs">
            <dt className="text-muted-foreground">{fact.label}</dt><dd className="m-0 text-right [overflow-wrap:anywhere]">{fact.value}</dd>
          </div>
        ))}
      </dl>
      {node.slots === undefined ? null : (
        <div className="flex flex-col gap-2">
          <h4 className="m-0 text-xs font-bold text-hunter">Gateway slots</h4>
          {node.slots.map((slot) => (
            <details key={slot.position} className="rounded-control border border-row-line p-2 text-xs">
              <summary className="cursor-pointer"><SlotMarker slot={slot} /></summary>
              <dl className="m-0 mt-2 !block">
                {slot.facts.map((fact) => (
                  <div key={fact.label} className="flex justify-between gap-3 border-t border-row-line py-1.5 first:border-t-0">
                    <dt className="text-muted-foreground">{fact.label}</dt><dd className="m-0 text-right [overflow-wrap:anywhere]">{fact.value}</dd>
                  </div>
                ))}
              </dl>
            </details>
          ))}
        </div>
      )}
      <div className="flex flex-col gap-2">
        <h4 className="m-0 text-xs font-bold text-hunter">Gaps</h4>
        {node.gaps.length === 0
          ? <p className="m-0 text-xs text-muted-foreground">No gaps reported.</p>
          : <ul className="m-0 flex flex-col gap-1.5 pl-4 text-xs">{node.gaps.map((gap) => <li key={gap}>{gap}</li>)}</ul>}
      </div>
      {node.plans?.map((plan, index) => <GovernancePlanDetails key={index} plan={plan} />)}
      <div className="mt-auto flex flex-wrap gap-2 pt-1">
        {node.href === undefined ? null : <Button asChild><Link href={node.href}>Open agent</Link></Button>}
        {node.gaps.length === 0 ? null : <Button asChild variant="outline"><Link href={`/backends/${encodeURIComponent(backendId)}?tab=findings`}>View findings</Link></Button>}
      </div>
    </aside>
  );
}

function PositionedDetailPanel({ backendId, node, position, onClose }: {
  backendId: string;
  node: BackendMapNode;
  position: PanelPosition | undefined;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const preferredTop = position?.top ?? PANEL_MARGIN;
  const [top, setTop] = useState(preferredTop);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const container = panel?.offsetParent;
    if (panel === null || !(container instanceof HTMLElement)) return;
    const place = () => {
      const availableHeight = Math.max(0, container.clientHeight - PANEL_MARGIN * 2);
      const panelHeight = Math.min(panel.scrollHeight, availableHeight);
      setTop(Math.max(PANEL_MARGIN, Math.min(preferredTop, container.clientHeight - panelHeight - PANEL_MARGIN)));
    };
    place();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(container);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [node.id, preferredTop]);

  return (
    <div
      ref={panelRef}
      data-testid="backend-map-detail-position"
      data-side={position?.side}
      style={{ left: position?.left ?? PANEL_MARGIN, top }}
      className="mt-3 md:absolute md:z-20 md:mt-0 md:max-h-[calc(100%-24px)] md:w-[280px] md:overflow-y-auto"
    >
      <DetailPanel backendId={backendId} node={node} onClose={onClose} />
    </div>
  );
}

export function BackendMap({ view }: { view: BackendInventoryView }) {
  const model = useMemo(() => buildBackendMapModel(view), [view]);
  const [filter, setFilter] = useState<"all" | "gaps">("all");
  const [selected, setSelected] = useState<string>();
  const [hovered, setHovered] = useState<string>();
  const [panelPosition, setPanelPosition] = useState<PanelPosition>();
  const selectedNode = selected === undefined ? undefined : model.nodeById[selected];
  const activeId = hovered ?? selected;
  const active = activeId === undefined ? undefined : connectedNodeIds(activeId, model.edges);
  const onHover = useCallback((id: string | undefined) => setHovered(id), []);
  const onPanelPosition = useCallback((position: PanelPosition | undefined) => {
    setPanelPosition(position);
  }, []);

  useEffect(() => {
    if (selected === undefined) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelected(undefined);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [selected]);

  if (view.inventory.graphStatus?.status !== "reported" || view.inventory.graph === undefined) {
    return <p className="notice">{graphNotReportedText(view.inventory)}</p>;
  }
  if (model.nodes.length === 0) return <p className="notice">No resources were reported in this relationship map.</p>;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div aria-label="Map filter" className="flex rounded-control border border-border bg-card p-0.5">
          {(["all", "gaps"] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
              className={`h-8 rounded-[6px] px-3 text-xs font-semibold ${filter === value ? "bg-hunter text-white" : "text-hunter hover:bg-hover-hunter"}`}
            >
              {value === "all" ? "All paths" : "Gaps only"}
            </button>
          ))}
        </div>
        <MapLegend model={model} />
      </div>
      <div
        data-testid="backend-map-desktop"
        data-panel-open={String(selectedNode !== undefined)}
        data-map-filter={filter}
        className="relative min-w-0"
      >
        <div data-testid="backend-map-mobile" className="grid grid-cols-1 items-start gap-3 md:hidden">
          {model.columns.map((column) => (
            <MobileColumn
              key={column.id}
              label={column.label}
              nodes={column.nodeIds.map((id) => model.nodeById[id]!)}
              selected={selected}
              active={active}
              gapsOnly={filter === "gaps"}
              onSelect={setSelected}
            />
          ))}
          {model.standalone.length === 0 ? null : (
            <MobileColumn
              label="Not on any path"
              nodes={model.standalone.map((id) => model.nodeById[id]!)}
              selected={selected}
              active={active}
              gapsOnly={filter === "gaps"}
              onSelect={setSelected}
            />
          )}
        </div>
        <div className="hidden min-w-0 md:block">
          <ReactFlowProvider>
            <BackendMapCanvas
              model={model}
              selected={selected}
              hovered={hovered}
              filter={filter}
              onSelect={setSelected}
              onHover={onHover}
              onPanelPosition={onPanelPosition}
            />
          </ReactFlowProvider>
        </div>
        {selectedNode === undefined ? null : (
          <PositionedDetailPanel
            backendId={view.backendId}
            node={selectedNode}
            position={panelPosition}
            onClose={() => setSelected(undefined)}
          />
        )}
      </div>
    </div>
  );
}
