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
import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { cardTone, type BackendInventoryView } from "@/lib/backend-detail.ts";

import {
  buildBackendMapModel,
  connectedNodeIds,
  type BackendMapEdge,
  type BackendMapModel,
  type BackendMapNode,
  type MapColumnId,
  type MapEdgeTone,
  type MapNodeKind,
} from "./backend-map-model";
import { ToneChip } from "./tone-chip";
import { GovernancePlanDetails } from "./governance-plan";

const elk = new ELK();
const NODE_WIDTH = 292;
const NODE_HEIGHT = 82;
const COLUMN_GAP = 44;
const COLUMN_LEFT = 24;
const COLUMN_TOP = 16;
const ROW_GAP = 28;
const FIT_PADDING = "3%";
const MIN_ZOOM = 1;
const FIT_MAX_ZOOM = 1.15;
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
const BORDERS = { bad: "border-foreground", warn: "border-tangerine", plain: "border-good" } as const;
const LETTERS: Record<MapNodeKind, string> = {
  caller: "C",
  "entry-gateway": "E",
  agent: "A",
  dependency: "D",
  "tool-gateway": "G",
  "tool-target": "T",
  "missing-entry": "!",
};
const KINDS: Record<MapNodeKind, string> = {
  caller: "Caller",
  "entry-gateway": "Entry gateway",
  agent: "Agent",
  dependency: "Dependency",
  "tool-gateway": "Tool gateway",
  "tool-target": "Tool target",
  "missing-entry": "Missing entry gateway",
};

interface MapNodeData extends Record<string, unknown> {
  item: BackendMapNode;
  dimmed: boolean;
  selected: boolean;
  onFocus: (id: string | undefined) => void;
}

type FlowNode = Node<MapNodeData, "map">;

function NodeCard({ item, selected, dimmed, onFocus, showHandles = true, showChips = false }: MapNodeData & { showHandles?: boolean; showChips?: boolean }) {
  const tone = cardTone(item.chips);
  const chip = item.kind === "agent"
    ? "bg-hunter text-white"
    : item.kind === "tool-target" || item.kind === "dependency"
      ? "border border-muted-foreground bg-white text-foreground"
      : item.kind === "missing-entry" || item.kind === "caller"
        ? "bg-foreground text-background"
        : "bg-olive text-foreground";
  return (
    <button
      type="button"
      aria-label={`${KINDS[item.kind]} ${item.title}`}
      aria-pressed={selected}
      data-dimmed={String(dimmed)}
      data-tone={tone}
      onFocus={() => onFocus(item.id)}
      onBlur={() => onFocus(undefined)}
      className={`flex h-full w-full items-center gap-2 rounded-[10px] border bg-card px-2.5 text-left shadow-sm transition-[opacity,box-shadow] ${BORDERS[tone]} ${item.kind === "missing-entry" ? "border-dashed" : ""} ${selected ? "ring-2 ring-tangerine ring-offset-2" : ""} ${dimmed ? "opacity-30" : "opacity-100"}`}
    >
      <span className={`flex size-6 shrink-0 items-center justify-center rounded-[6px] text-xs font-bold ${chip}`}>{LETTERS[item.kind]}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={`font-mono text-[13px] font-semibold ${item.sub === "" ? "line-clamp-3 whitespace-normal leading-snug [overflow-wrap:anywhere]" : "truncate"}`}>{item.title}</span>
        {item.sub === "" ? null : <span className={`text-[11px] leading-tight text-muted-foreground ${item.sub.includes("\n") ? "line-clamp-2 whitespace-pre-line" : "truncate"}`}>{item.sub}</span>}
        {showChips ? <span className="mt-1 flex flex-wrap gap-1">{item.chips.map((badge) => <ToneChip key={badge.label} chip={badge} />)}</span> : null}
      </span>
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
// instead of behind a gateway card, where it would read as passing through that gateway.
function BypassEdge({ sourceX, sourceY, targetX, targetY, markerEnd, style }: EdgeProps) {
  const radius = 10;
  const laneY = targetY - (NODE_HEIGHT + ROW_GAP) / 2;
  const leave = sourceX + 14;
  const arrive = targetX - 14;
  const toLane = sourceY > laneY ? -radius : radius;
  const path = [
    `M ${sourceX},${sourceY} L ${leave - radius},${sourceY}`,
    `Q ${leave},${sourceY} ${leave},${sourceY + toLane} L ${leave},${laneY - toLane}`,
    `Q ${leave},${laneY} ${leave + radius},${laneY} L ${arrive - radius},${laneY}`,
    `Q ${arrive},${laneY} ${arrive},${laneY + radius} L ${arrive},${targetY - radius}`,
    `Q ${arrive},${targetY} ${arrive + radius},${targetY} L ${targetX},${targetY}`,
  ].join(" ");
  return <BaseEdge path={path} {...(markerEnd === undefined ? {} : { markerEnd })} {...(style === undefined ? {} : { style })} />;
}

// A harness's tool path skips over its dependency cards instead of reading as if it came from one.
function ToolPathEdge({ sourceX, sourceY, targetX, targetY, markerEnd, style }: EdgeProps) {
  const radius = 10;
  const laneY = COLUMN_TOP / 2;
  const leave = sourceX + 14;
  const arrive = targetX - 14;
  const path = [
    `M ${sourceX},${sourceY} L ${leave - radius},${sourceY}`,
    `Q ${leave},${sourceY} ${leave},${sourceY - radius} L ${leave},${laneY + radius}`,
    `Q ${leave},${laneY} ${leave + radius},${laneY} L ${arrive - radius},${laneY}`,
    `Q ${arrive},${laneY} ${arrive},${laneY + radius} L ${arrive},${targetY - radius}`,
    `Q ${arrive},${targetY} ${arrive + radius},${targetY} L ${targetX},${targetY}`,
  ].join(" ");
  return <BaseEdge path={path} {...(markerEnd === undefined ? {} : { markerEnd })} {...(style === undefined ? {} : { style })} />;
}

const edgeTypes = { bypass: BypassEdge, "tool-path": ToolPathEdge };

function fallbackNodes(model: BackendMapModel, onFocus: MapNodeData["onFocus"]): FlowNode[] {
  const rows = new Map<MapColumnId, number>();
  return model.nodes.map((item) => {
    const row = rows.get(item.column) ?? 0;
    rows.set(item.column, row + 1);
    return {
      id: item.id,
      type: "map",
      position: {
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
      "elk.spacing.nodeNode": "28",
      "elk.layered.spacing.nodeNodeBetweenLayers": "44",
      "elk.padding": `[top=${COLUMN_TOP},left=${COLUMN_LEFT},bottom=30,right=${COLUMN_LEFT}]`,
    },
    children: model.nodes.map((item) => ({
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
      position: {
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
  const colors: Record<MapEdgeTone, string> = { checked: "#495f41", unchecked: "#ed8332", bypass: "#000000", neutral: "#829078" };
  return edges.map((edge) => {
    const { route, ...relationship } = edge;
    const emphasized = active === undefined || (active.has(edge.source) && active.has(edge.target));
    const dimmed = !emphasized || (gapsOnly && (edge.tone === "checked" || edge.tone === "neutral"));
    const dashed = edge.tone === "unchecked" || edge.tone === "bypass";
    return {
      ...relationship,
      ...(edge.tone === "bypass" ? { type: "bypass" } : route === undefined ? {} : { type: route }),
      className: dashed ? "map-edge-animated" : "",
      markerEnd: { type: MarkerType.ArrowClosed, color: colors[edge.tone], width: 16, height: 16 },
      style: {
        stroke: colors[edge.tone],
        strokeWidth: emphasized ? 2.5 : 2,
        strokeDasharray: dashed ? "8 6" : undefined,
        opacity: dimmed ? 0.12 : 1,
      },
    };
  });
}

function MapLegend() {
  return (
    <div aria-label="Path legend" className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-muted-foreground">
      <span className="flex items-center gap-1.5"><span className="h-0 w-8 border-t-2 border-hunter" />Enforced</span>
      <span className="flex items-center gap-1.5"><span className="map-legend-dash h-0 w-8 border-t-2 border-dashed border-tangerine" />Not enforced</span>
      <span className="flex items-center gap-1.5"><span className="map-legend-dash h-0 w-8 border-t-2 border-dashed border-foreground" />Bypass</span>
      <span className="flex items-center gap-1.5"><span className="h-0 w-8 border-t-2 border-muted-foreground" />Descriptive</span>
    </div>
  );
}

function ColumnLabels({ model, nodes, viewport }: {
  model: BackendMapModel;
  nodes: FlowNode[];
  viewport: { x: number; zoom: number };
}) {
  return (
    <div data-testid="backend-map-column-labels" className="relative h-[33px] shrink-0 overflow-hidden border-b border-good bg-map-column/95">
      {model.columns.map((column, index) => {
        const columnX = nodes.find((node) => node.data.item.column === column.id)?.position.x
          ?? COLUMN_LEFT + index * (NODE_WIDTH + COLUMN_GAP);
        return (
          <span
            key={column.id}
            data-column-id={column.id}
            style={{ left: viewport.x + columnX * viewport.zoom, width: NODE_WIDTH * viewport.zoom }}
            className="absolute inset-y-0 flex items-center justify-between gap-2 px-2 text-[11px] font-bold uppercase tracking-[.05em] text-hunter"
          >
            {column.label}<span className="font-mono font-normal text-muted-foreground">{column.nodeIds.length}</span>
          </span>
        );
      })}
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
  const rowCount = Math.max(1, ...model.columns.map((column) => column.nodeIds.length));
  const minimumCanvasHeight = Math.max(220, COLUMN_TOP + rowCount * NODE_HEIGHT + (rowCount - 1) * ROW_GAP + 90);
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
    await fitView({ padding: FIT_PADDING, minZoom: MIN_ZOOM, maxZoom: FIT_MAX_ZOOM, duration: 0 });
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
      dimmed: (active !== undefined && !active.has(node.id)) || (filter === "gaps" && !node.data.item.gap),
    },
  }));
  const reset = useCallback(() => {
    setNodes(layout);
    requestAnimationFrame(() => requestAnimationFrame(() => void fitToTop(layout)));
  }, [fitToTop, layout, setNodes]);

  return (
    <div ref={canvasRef} data-testid="backend-map-canvas" style={{ height: canvasHeight }} className="flex min-w-0 flex-col overflow-hidden rounded-card border border-good bg-[#f7fbf1]">
      <ColumnLabels model={model} nodes={layout} viewport={viewport} />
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
            <li key={node.id} className="min-h-[78px]" onClick={() => onSelect(node.id)}>
              <NodeCard
                item={node}
                selected={selected === node.id}
                dimmed={(active !== undefined && !active.has(node.id)) || (gapsOnly && !node.gap)}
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
        {node.facts.map((fact) => (
          <div key={fact.label} className="flex justify-between gap-3 border-t border-row-line py-2 text-xs">
            <dt className="text-muted-foreground">{fact.label}</dt><dd className="m-0 text-right [overflow-wrap:anywhere]">{fact.value}</dd>
          </div>
        ))}
      </dl>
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
    const reason = view.inventory.graphStatus?.status === "withheld"
      ? view.inventory.graphStatus.reason ?? "The Governor withheld an invalid relationship map."
      : "This Governor has not reported a neutral relationship map yet. Scan again after it is upgraded.";
    return <p className="notice">{reason}</p>;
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
        <MapLegend />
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
