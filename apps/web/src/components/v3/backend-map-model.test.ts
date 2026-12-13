import { describe, expect, it } from "vitest";

import type { BackendInventoryView } from "@/lib/backend-detail.ts";

import { buildBackendMapModel, connectedNodeIds } from "./backend-map-model";

function view(): BackendInventoryView {
  return {
    backendId: "backend-1",
    reportedAt: "2026-12-12T00:00:00Z",
    source: "scheduled",
    inventory: {
      graphStatus: { status: "reported" },
      graph: {
        backend: { type: "example", name: "Example backend" },
        capabilities: [{ name: "admission", status: "supported" }],
        nodes: [
          { id: "caller:users", role: "caller", displayName: "Users", nativeKind: "Caller set" },
          { id: "entry:main", role: "entry", displayName: "Main entry", nativeKind: "Ingress" },
          { id: "agent:review", role: "agent", displayName: "Review agent", nativeKind: "Agent template", status: "ready", nativeRef: "arn:example:agent/review", nativeDetail: { version: "4", replicas: 2 } },
          { id: "instance:review-1", role: "instance", displayName: "Review run 1", nativeKind: "Sandbox", status: "running" },
          { id: "control:admission", role: "control", displayName: "Admission", nativeKind: "Policy", control: { state: "enforced", note: "Refused starts stop here." } },
          { id: "control:gateway:tools:request", role: "control", displayName: "Request check", nativeKind: "Gateway interceptor", control: { state: "enforced", note: "The verified request check enforces this path." } },
          { id: "control:gateway:tools:response", role: "control", displayName: "Response check", nativeKind: "Gateway interceptor", control: { state: "bypass", note: "Another function occupies this slot." }, nativeRef: "arn:example:function/response" },
          { id: "gateway:tools", role: "toolGateway", displayName: "Tool gateway", nativeKind: "Proxy" },
          { id: "target:tickets", role: "toolTarget", displayName: "Tickets", nativeKind: "MCP server" },
          { id: "future:one", role: "futureRole", displayName: "Future resource", nativeKind: "Future kind" },
        ],
        edges: [
          { id: "edge:caller", sourceNodeId: "caller:users", targetNodeId: "entry:main", relation: "starts", governance: { state: "enforced", checkNodeId: "control:admission" } },
          { id: "edge:start", sourceNodeId: "entry:main", targetNodeId: "agent:review", relation: "starts", governance: { state: "enforced", checkNodeId: "control:admission" } },
          { id: "edge:direct", sourceNodeId: "caller:users", targetNodeId: "agent:review", relation: "starts", governance: { state: "bypass" } },
          { id: "edge:tools", sourceNodeId: "agent:review", targetNodeId: "gateway:tools", relation: "reachesToolsVia", governance: { state: "auditOnly", checkNodeId: "control:admission" } },
          { id: "edge:request-control", sourceNodeId: "control:gateway:tools:request", targetNodeId: "gateway:tools", relation: "controls", governance: { state: "enforced", checkNodeId: "control:gateway:tools:request" }, detail: { slot: "request" } },
          { id: "edge:response-control", sourceNodeId: "control:gateway:tools:response", targetNodeId: "gateway:tools", relation: "controls", governance: { state: "bypass" }, detail: { slot: "response" } },
          { id: "edge:target", sourceNodeId: "gateway:tools", targetNodeId: "target:tickets", relation: "targets", governance: { state: "notApplicable" } },
          { id: "edge:future", sourceNodeId: "agent:review", targetNodeId: "future:one", relation: "futureRelation", governance: { state: "futureState" } },
          { id: "edge:instance", sourceNodeId: "instance:review-1", targetNodeId: "agent:review", relation: "instanceOf", governance: { state: "notApplicable" } },
        ],
        findings: [
          {
            code: "tool_policy_audit_only",
            severity: "high",
            state: "open",
            summary: "Tool requests are recorded but cannot be refused.",
            capability: "admission",
            nodeIds: ["agent:review", "gateway:tools"],
            fix: "Make the policy enforce decisions.",
            evidence: {},
          },
          {
            code: "request_check_unverified",
            severity: "medium",
            state: "open",
            summary: "The request check could not be verified.",
            capability: "admission",
            nodeIds: ["control:gateway:tools:request"],
            fix: "Verify the request check.",
            evidence: {},
          },
        ],
      },
      runtimes: [{ agentRuntimeArn: "legacy:runtime", agentRuntimeId: "legacy", agentRuntimeName: "Legacy-only agent" }],
      gateways: [],
      findings: [],
    },
  };
}

describe("backend map model", () => {
  it("projects resource nodes and edges while keeping control evidence on the resources", () => {
    const model = buildBackendMapModel(view());

    expect(model.columns.map(({ label, nodeIds }) => [label, nodeIds.length])).toEqual([
      ["Callers", 1],
      ["Entry gateways", 1],
      ["Agents", 1],
      ["Dependencies", 2],
      ["Tool gateways", 1],
      ["Tool targets", 1],
    ]);
    expect(model.nodes.map((node) => node.title)).not.toContain("Legacy-only agent");
    expect(model.edges.map(({ id, governance }) => [id, governance])).toEqual([
      ["edge:caller", "enforced"],
      ["edge:start", "enforced"],
      ["edge:direct", "unchecked"],
      ["edge:tools", "audit"],
      ["edge:target", "not-applicable"],
      ["edge:future", "unknown"],
      ["edge:instance", "not-applicable"],
    ]);
    expect(model.nodeById["agent:review"]?.governance).toBe("unchecked");
    expect(model.nodeById["entry:main"]?.governance).toBe("enforced");
    expect(model.nodeById["instance:review-1"]).toMatchObject({ kind: "dependency", column: "dependencies" });
    expect(model.nodeById["instance:review-1"]?.href).toBeUndefined();
    expect(model.nodeById["future:one"]).toMatchObject({ kind: "resource", column: "dependencies" });
    expect(model.nodeById["control:admission"]).toBeUndefined();
    expect(model.nodeById["control:gateway:tools:request"]).toBeUndefined();
    expect(model.nodeById["control:gateway:tools:response"]).toBeUndefined();
    expect(model.nodeById["future:one"]?.facts).toContainEqual({ label: "Role", value: "Future role" });
    expect(model.edges.find(({ id }) => id === "edge:future")).toMatchObject({ label: "Future state" });
    expect(model.nodeById["gateway:tools"]?.slots?.map(({ facts: _, ...slot }) => slot)).toEqual([
      { position: "request", label: "HyperShell check", governance: "enforced", controlId: "control:gateway:tools:request" },
      { position: "response", label: "Your function", governance: "unchecked", controlId: "control:gateway:tools:response", ref: "arn:example:function/response" },
    ]);
  });

  it("uses the request path for a gateway state instead of its response slot", () => {
    const model = buildBackendMapModel(view());

    expect(model.nodeById["gateway:tools"]?.governance).toBe("audit");
    expect(model.nodeById["gateway:tools"]?.gaps).toContain("The request check could not be verified.");
    expect(model.nodeById["gateway:tools"]?.slots?.map(({ governance }) => governance)).toEqual([
      "enforced",
      "unchecked",
    ]);
  });

  it("marks a gateway as a gap when its request slot is not a HyperShell check, even with no finding", () => {
    const withSlots = (requestState: string, responseState: string) => {
      const shown = view();
      const graph = shown.inventory.graph!;
      graph.findings = [];
      graph.nodes = graph.nodes.map((node) => node.id === "control:gateway:tools:request"
        ? { ...node, control: { state: requestState } }
        : node.id === "control:gateway:tools:response" ? { ...node, control: { state: responseState } } : node);
      graph.edges = graph.edges.map((edge) => edge.id === "edge:request-control"
        ? { id: edge.id, sourceNodeId: edge.sourceNodeId, targetNodeId: edge.targetNodeId, relation: edge.relation, governance: { state: requestState }, detail: edge.detail }
        : edge);
      return buildBackendMapModel(shown).nodeById["gateway:tools"]!;
    };

    for (const [requestState, label] of [["notApplicable", "Free"], ["bypass", "Your function"], ["futureState", "Unknown"]]) {
      const gateway = withSlots(requestState!, "notApplicable");
      expect(gateway.slots?.[0]?.label).toBe(label);
      expect(gateway.gap, `${label} request slot`).toBe(true);
    }
    // Refused: a checked request path is not a gap, and the response slot alone never makes one.
    expect(withSlots("enforced", "notApplicable").gap).toBe(false);
    expect(withSlots("enforced", "bypass").gap).toBe(false);
  });

  it("lists an informational finding without marking its node as a gap", () => {
    const shown = view();
    const graph = shown.inventory.graph!;
    graph.findings = [{
      code: "rate_limit_missing",
      severity: "info",
      state: "open",
      summary: "The gateway sets no rate limit.",
      capability: "toolRequests",
      nodeIds: ["agent:review"],
      fix: "Set rate limits.",
      evidence: {},
    }];
    const agent = buildBackendMapModel(shown).nodeById["agent:review"]!;

    expect(agent.gaps).toEqual(["The gateway sets no rate limit."]);
    expect(agent.gap).toBe(false);
    expect(agent.chips.some((chip) => chip.label.endsWith("gap"))).toBe(false);
  });

  it("gives each slot the function name and reference the backend reported", () => {
    const shown = view();
    shown.inventory.graph!.nodes = shown.inventory.graph!.nodes.map((node) => node.id === "control:gateway:tools:response"
      ? { ...node, nativeDetail: { functionName: "response-hook" } }
      : node);
    const [request, response] = buildBackendMapModel(shown).nodeById["gateway:tools"]!.slots!;

    expect(response).toMatchObject({ functionName: "response-hook", ref: "arn:example:function/response" });
    expect(request?.functionName).toBeUndefined();
    expect(request?.ref).toBeUndefined();
  });

  it("shows neutral findings and safe native detail on their affected nodes", () => {
    const agent = buildBackendMapModel(view()).nodeById["agent:review"]!;
    expect(agent.gap).toBe(true);
    expect(agent.gaps).toEqual(["Tool requests are recorded but cannot be refused."]);
    expect(agent.chips).toContainEqual({ label: "1 gap", tone: "high" });
    expect(agent.facts).toContainEqual({ label: "Version", value: "4" });
    expect(agent.facts).toContainEqual({ label: "Replicas", value: "2" });
    expect(agent.href).toBe("/agents/arn%3Aexample%3Aagent%2Freview");
  });

  it("places a dependency that only tool targets use after the tool targets, so its edge reads left to right", () => {
    const shown = view();
    const graph = shown.inventory.graph!;
    graph.nodes.push(
      { id: "dependency:credential", role: "dependency", displayName: "Ticket sign-in", nativeKind: "Credential provider" },
      { id: "dependency:shared", role: "dependency", displayName: "Shared store", nativeKind: "Store" },
    );
    graph.edges.push(
      { id: "edge:credential", sourceNodeId: "target:tickets", targetNodeId: "dependency:credential", relation: "dependsOn", governance: { state: "notApplicable" } },
      { id: "edge:shared-target", sourceNodeId: "target:tickets", targetNodeId: "dependency:shared", relation: "dependsOn", governance: { state: "notApplicable" } },
      { id: "edge:shared-agent", sourceNodeId: "agent:review", targetNodeId: "dependency:shared", relation: "dependsOn", governance: { state: "notApplicable" } },
    );
    const model = buildBackendMapModel(shown);

    expect(model.nodeById["dependency:credential"]).toMatchObject({ kind: "dependency", column: "target-dependencies" });
    // Also used by an agent: it stays in the dependency column.
    expect(model.nodeById["dependency:shared"]?.column).toBe("dependencies");
    expect(model.columns.map(({ id }) => id).slice(-2)).toEqual(["tool-targets", "target-dependencies"]);
    // Without such a node the column is not shown.
    expect(buildBackendMapModel(view()).columns.map(({ id }) => id)).not.toContain("target-dependencies");
  });

  it("finds the complete connected path", () => {
    expect(connectedNodeIds("target:tickets", buildBackendMapModel(view()).edges)).toEqual(new Set([
      "target:tickets", "gateway:tools",
      "agent:review", "future:one", "instance:review-1", "entry:main", "caller:users",
    ]));
  });

  it("does not fall back to compatibility arrays when the graph was not reported", () => {
    const legacy = view();
    delete legacy.inventory.graph;
    legacy.inventory.graphStatus = { status: "notReported" };
    expect(buildBackendMapModel(legacy)).toEqual({ columns: [], nodes: [], edges: [], nodeById: {} });
  });

  it("does not derive gateway slots from provider compatibility arrays", () => {
    const report = view();
    report.inventory.graph!.nodes = report.inventory.graph!.nodes.filter((node) => !node.id.includes("control:gateway"));
    report.inventory.graph!.edges = report.inventory.graph!.edges.filter((edge) => edge.detail?.slot === undefined);
    report.inventory.gateways = [{
      gatewayArn: "arn:example:gateway/tools",
      gatewayId: "tools",
      name: "Tool gateway",
      targets: [],
      interceptorSlots: {
        request: { classification: "hypershell" },
        response: { classification: "customer", functionName: "private-detail" },
      },
    }];

    expect(buildBackendMapModel(report).nodeById["gateway:tools"]?.slots).toBeUndefined();
  });
});
