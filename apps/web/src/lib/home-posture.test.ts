import assert from "node:assert/strict";
import { test } from "node:test";

import type { BackendInventoryView } from "./backend-detail.ts";
import {
  buildFleetPosture,
  recentRunAttention,
  type FleetInventoryRead,
} from "./home-posture.ts";
import type { BackendList } from "./onboarding.ts";
import type { RunSummary } from "./runs.ts";

const backends: BackendList = {
  items: [
    { metadata: { id: "backend-a", createdAt: "2026-12-01T09:00:00Z" }, spec: { capabilities: { driver: { kind: "agentcore" } } } },
    { metadata: { id: "backend-b" }, spec: { capabilities: { driver: { kind: "openshell" } } } },
    { metadata: { id: "backend-c" }, spec: { capabilities: { driver: { kind: "future-driver" } } } },
  ],
  identities: [
    { backendId: "backend-a", backendIdentity: "Production" },
    { backendId: "backend-b", backendIdentity: "Private cluster" },
  ],
  inventories: [{ backendId: "backend-a", reportedAt: "2026-12-12T09:58:00Z", source: "scheduled" }],
  heartbeats: [{ backendId: "backend-a", lastHeartbeatAt: "2026-12-12T09:59:00Z" }],
};

function reportedInventory(): BackendInventoryView {
  return {
    backendId: "backend-a",
    reportedAt: "2026-12-12T09:58:00Z",
    source: "scheduled",
    inventory: {
      graphStatus: { status: "reported" },
      graph: {
        backend: { type: "agentcore", name: "AgentCore" },
        capabilities: [],
        nodes: [
          { id: "agent:support", role: "agent", displayName: "Support agent", nativeKind: "Agent", nativeRef: "agent-native-support" },
          { id: "agent:triage", role: "agent", displayName: "Triage agent", nativeKind: "Agent" },
          { id: "caller:users", role: "caller", displayName: "Users", nativeKind: "Caller set" },
          { id: "entry:main", role: "entry", displayName: "Main entry", nativeKind: "Gateway" },
          { id: "control:entry", role: "control", displayName: "Admission", nativeKind: "Policy" },
          { id: "gateway:tools", role: "toolGateway", displayName: "Tools", nativeKind: "Gateway" },
          { id: "dependency:model", role: "dependency", displayName: "Model", nativeKind: "Model" },
        ],
        edges: [
          { id: "governed", sourceNodeId: "entry:main", targetNodeId: "agent:support", relation: "starts", governance: { state: "enforced", checkNodeId: "control:entry" } },
          { id: "audit", sourceNodeId: "agent:support", targetNodeId: "gateway:tools", relation: "reachesToolsVia", governance: { state: "auditOnly", checkNodeId: "control:entry" } },
          { id: "unchecked", sourceNodeId: "agent:triage", targetNodeId: "gateway:tools", relation: "reachesToolsVia", governance: { state: "notChecked" } },
          { id: "bypass", sourceNodeId: "caller:users", targetNodeId: "agent:triage", relation: "starts", governance: { state: "bypass" } },
          { id: "descriptive", sourceNodeId: "agent:support", targetNodeId: "dependency:model", relation: "dependsOn", governance: { state: "notApplicable" } },
          { id: "control-attachment", sourceNodeId: "control:entry", targetNodeId: "entry:main", relation: "controls", governance: { state: "enforced", checkNodeId: "control:entry" } },
          { id: "future", sourceNodeId: "agent:triage", targetNodeId: "dependency:model", relation: "futureRelation", governance: { state: "partlyChecked" } },
        ],
        findings: [
          { code: "agent-gap-1", severity: "high", state: "open", summary: "Support starts can bypass a check.", capability: "admission", nodeIds: ["agent:support"], fix: "Check every start.", evidence: {} },
          { code: "agent-gap-2", severity: "medium", state: "open", summary: "Support tool calls are audit only.", capability: "toolRequests", nodeIds: ["agent:support", "gateway:tools"], fix: "Enforce tool decisions.", evidence: {} },
          { code: "backend-drift", state: "open", summary: "A reported setting no longer matches.", capability: "evidenceCollection", nodeIds: ["control:entry"], fix: "Review the reported setting.", evidence: {} },
          { code: "legacy", severity: "critical", summary: "Lifecycle state was not reported.", capability: "evidenceCollection", nodeIds: ["agent:triage"], fix: "Scan again.", evidence: {} },
          { code: "future-state", severity: "low", state: "needsReview", summary: "A future lifecycle state was reported.", capability: "evidenceCollection", nodeIds: ["agent:triage"], fix: "Review it.", evidence: {} },
          { code: "accepted", severity: "low", state: "accepted", summary: "This finding was accepted.", capability: "admission", nodeIds: ["agent:triage"], fix: "No action.", evidence: {} },
        ],
      },
      runtimes: [],
      gateways: [],
      findings: [],
    },
  } as unknown as BackendInventoryView;
}

test("fleet posture counts neutral path states without counting descriptive controls", () => {
  const reads: FleetInventoryRead[] = [
    { backendId: "backend-a", status: "loaded", view: reportedInventory() },
    { backendId: "backend-b", status: "notFound" },
    { backendId: "backend-c", status: "unavailable" },
  ];

  const posture = buildFleetPosture(backends, reads);

  assert.deepEqual(posture.backends.map((backend) => ({
    id: backend.id,
    type: backend.type,
    graphMessage: backend.graphMessage,
    paths: backend.paths,
  })), [
    { id: "backend-a", type: "agentcore", graphMessage: undefined, paths: { governed: 1, gaps: 3, unknown: 1 } },
    { id: "backend-b", type: "openshell", graphMessage: "Graph not reported. This Governor has not reported a neutral graph yet.", paths: undefined },
    { id: "backend-c", type: "future-driver", graphMessage: "Posture unavailable. Try again shortly.", paths: undefined },
  ]);
  assert.equal(posture.backends[0]?.lastHeartbeatAt, "2026-12-12T09:59:00Z");
  assert.equal(posture.backends[0]?.lastScanAt, "2026-12-12T09:58:00Z");
  assert.equal(posture.backends[1]?.lastHeartbeatAt, undefined);
});

test("open findings keep neutral severity and links while unknown lifecycle state stays separate", () => {
  const posture = buildFleetPosture(backends, [{ backendId: "backend-a", status: "loaded", view: reportedInventory() }]);

  assert.deepEqual(posture.openFindings.map((finding) => ({
    summary: finding.summary,
    severity: finding.severity,
    resource: finding.resource,
    href: finding.href,
  })), [
    { summary: "Support starts can bypass a check.", severity: "high", resource: "Support agent", href: "/agents/agent-native-support" },
    { summary: "Support tool calls are audit only.", severity: "medium", resource: "Support agent", href: "/agents/agent-native-support" },
    { summary: "A reported setting no longer matches.", severity: "unknown", resource: "Production", href: "/backends/backend-a?tab=findings" },
  ]);
  assert.deepEqual(posture.findingSeverityCounts, [
    { severity: "high", count: 1 },
    { severity: "medium", count: 1 },
    { severity: "unknown", count: 1 },
  ]);
  assert.deepEqual(posture.unknownStateFindings.map((finding) => ({ summary: finding.summary, state: finding.state })), [
    { summary: "Lifecycle state was not reported.", state: undefined },
    { summary: "A future lifecycle state was reported.", state: "needsReview" },
  ]);
  assert.equal(posture.openFindings.some((finding) => finding.summary.includes("accepted")), false);
});

test("agents with gaps are the top neutral agent nodes directly named by open findings", () => {
  const posture = buildFleetPosture(backends, [{ backendId: "backend-a", status: "loaded", view: reportedInventory() }]);

  assert.deepEqual(posture.agentsWithGaps, [{
    backendId: "backend-a",
    id: "agent:support",
    name: "Support agent",
    href: "/agents/agent-native-support",
    findingCount: 2,
    severity: "high",
  }]);
});

test("a withheld graph keeps its reason and never becomes an optimistic zero", () => {
  const withheld = reportedInventory();
  withheld.inventory.graphStatus = { status: "withheld", reason: "The graph did not pass validation." };
  delete withheld.inventory.graph;

  const [backend] = buildFleetPosture(backends, [{ backendId: "backend-a", status: "loaded", view: withheld }]).backends;
  assert.equal(backend?.graphMessage, "Graph not reported. The graph did not pass validation.");
  assert.equal(backend?.paths, undefined);
});

test("recent run attention selects only refused and held results in newest-first order", () => {
  const runs: RunSummary[] = [
    { runId: "done", agentId: "a", backendId: "b", status: "Succeeded", result: "done", startedAt: "2026-12-12T09:59:00Z" },
    { runId: "refused", agentId: "agent-two", backendId: "backend-a", status: "Failed", result: "refused", startedAt: "2026-12-12T09:57:00Z" },
    { runId: "held", agentId: "agent-one", backendId: "backend-a", status: "Pending", result: "held", startedAt: "2026-12-12T09:58:00Z" },
    { runId: "future", agentId: "a", backendId: "b", status: "Future", result: "needsReview", startedAt: "2026-12-12T10:00:00Z" },
  ];

  assert.deepEqual(recentRunAttention(runs), [
    { runId: "held", agentId: "agent-one", backendId: "backend-a", startedAt: "2026-12-12T09:58:00Z", kind: "held", href: "/held-runs/held" },
    { runId: "refused", agentId: "agent-two", backendId: "backend-a", startedAt: "2026-12-12T09:57:00Z", kind: "refused", href: "/runs/refused" },
  ]);
});
