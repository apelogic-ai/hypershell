import type { GovernanceGraph } from "./backend-detail.ts";

export interface RunActor {
  kind: string;
  id: string;
  // A person's recorded name; never sent for a service.
  name?: string;
}

export interface RunViewer {
  id: string;
  name?: string;
}

// Who started a run, in words. A person is named, or is the viewer, or is "Another person": never their identifier.
// A service is shown by its reference.
export function startedByLabel(actor: RunActor | undefined, viewer?: RunViewer): string | undefined {
  if (actor === undefined) return undefined;
  if (actor.kind !== "person") return actor.id;
  if (viewer !== undefined && actor.id === viewer.id) return viewer.name ?? actor.name ?? "You";
  return actor.name ?? "Another person";
}

export interface RunSummary {
  runId: string;
  agentId: string;
  backendId: string;
  roleRef?: string;
  startedBy?: RunActor;
  harness?: string;
  status: string;
  result?: string;
  startedAt: string;
}

export interface RunApproval {
  state: string;
  runId: string;
}

export interface RunOutput {
  name: string;
  mediaType: string;
}

export interface RunDetail extends RunSummary {
  canStop: boolean;
  connections: Array<{ id: string }>;
  stop?: {
    state: string;
    requestedBy: { id: string };
    reason: string;
    requestedAt: string;
  };
  admission: { decision: string; reason?: string };
  runToken: {
    runId?: string;
    envelope?: string;
    agent?: string;
    launcher?: string;
    harness?: string;
    tools?: string[];
    expiresAt?: string;
  };
  // What the owner asked for, when the run came from a test run.
  testRun?: {
    prompt: string;
    tools: string[];
    spendCap: { amount: string; currency: string };
    expiresAt?: string;
  };
  approvals: RunApproval[];
  outputs: RunOutput[];
  artifactAccessRequests: Array<Record<string, unknown>>;
}

export interface TestRunRequest {
  requestId: string;
  agentId: string;
  phase: string;
  expiresAt: string;
  runId?: string;
  failureReason?: string;
}

export interface RunEvent {
  eventId: string;
  sequence: number;
  eventType: string;
  occurredAt: string;
  step?: { name: string; phase: string; reason?: string };
  toolCall?: {
    toolName: string;
    // Who reported the call: the gateway's own verdict, or the agent's report.
    source?: string;
    decision: { effect: string; reason: string };
    outcome: { status: string; reason?: string };
  };
  modelUsage?: Record<string, unknown>;
  log?: { stream: string; byteLength?: number };
  outputs?: Array<{ name: string; mediaType: string }>;
  answer?: { text: string; part: number; parts: number };
}

export type RunAnswer =
  | { kind: "none" }
  | { kind: "complete"; text: string }
  | { kind: "incomplete" };

// The agent's answer from its ordered parts: joined only when every part from 1 to the count is there exactly
// once, all with the same count. Anything else is incomplete, never a guess.
export function runAnswer(events: RunEvent[]): RunAnswer {
  const parts = events.flatMap((event) => event.answer === undefined ? [] : [event.answer]);
  if (parts.length === 0) return { kind: "none" };
  const count = parts[0]!.parts;
  const byPart = new Map(parts.map((part) => [part.part, part]));
  const complete = parts.length === count && byPart.size === count &&
    parts.every((part) => part.parts === count && part.part >= 1 && part.part <= count);
  if (!complete) return { kind: "incomplete" };
  return { kind: "complete", text: Array.from({ length: count }, (_, index) => byPart.get(index + 1)!.text).join("") };
}

export interface RunFilters {
  agent?: string;
  backend?: string;
  status?: string;
  role?: string;
}

// The names of the entries that start an agent, as its backend's graph reports them.
export function agentEntries(graph: GovernanceGraph | undefined, agentId: string): string[] {
  if (graph === undefined) return [];
  const agent = graph.nodes.find((node) => node.role === "agent" && (node.id === agentId || node.nativeRef === agentId));
  if (agent === undefined) return [];
  const names = graph.edges
    .filter((edge) => edge.relation === "starts" && edge.targetNodeId === agent.id)
    .flatMap((edge) => graph.nodes.filter((node) => node.id === edge.sourceNodeId && node.role === "entry"))
    .map((node) => node.displayName);
  return [...new Set(names)];
}
