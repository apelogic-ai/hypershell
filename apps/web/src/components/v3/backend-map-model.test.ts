import { describe, expect, it } from "vitest";

import type { BackendInventoryView } from "@/lib/backend-detail.ts";

import { buildBackendMapModel, connectedNodeIds } from "./backend-map-model";

const runtimeArn = (name: string) => `arn:example:runtime/${name}`;
const gatewayArn = (name: string) => `arn:example:gateway/${name}`;

function view(): BackendInventoryView {
  return {
    backendId: "backend-1",
    reportedAt: "2026-12-09T00:00:00Z",
    source: "scheduled",
    inventory: {
      runtimes: [
        {
          agentRuntimeArn: runtimeArn("checked"),
          agentRuntimeId: "checked-agent",
          agentRuntimeName: "Checked agent",
          status: "READY",
          governanceState: "governed",
          governanceGaps: [],
        },
        {
          agentRuntimeArn: runtimeArn("bypass"),
          agentRuntimeId: "bypass-agent",
          agentRuntimeName: "Bypass agent",
          status: "READY",
          governanceState: "ungoverned",
          governanceGaps: [{ summary: "The agent can be started directly." }],
        },
      ],
      gateways: [
        {
          gatewayArn: gatewayArn("entry-checked"),
          gatewayId: "entry-checked",
          name: "entry-checked",
          status: "READY",
          authorizerType: "CUSTOM_JWT",
          interceptors: [{}],
          targets: [{
            targetId: "runtime-checked",
            name: "checked-runtime",
            status: "READY",
            targetType: "AGENTCORE_RUNTIME",
            detail: { kind: "AGENTCORE_RUNTIME", runtimeArn: runtimeArn("checked") },
          }],
        },
        {
          gatewayArn: gatewayArn("entry-bypass"),
          gatewayId: "entry-bypass",
          name: "entry-bypass",
          status: "READY",
          authorizerType: "NONE",
          interceptors: [],
          targets: [{
            targetId: "runtime-bypass",
            name: "bypass-runtime",
            status: "READY",
            targetType: "AGENTCORE_RUNTIME",
            detail: { kind: "AGENTCORE_RUNTIME", runtimeArn: runtimeArn("bypass") },
          }],
        },
        {
          gatewayArn: gatewayArn("tools-checked"),
          gatewayId: "tools-checked",
          name: "tools-checked",
          status: "READY",
          authorizerType: "CUSTOM_JWT",
          interceptors: [{}],
          targets: [{ targetId: "target-checked", name: "checked-tools", status: "READY", targetType: "LAMBDA", toolCount: 2 }],
        },
        {
          gatewayArn: gatewayArn("tools-unchecked"),
          gatewayId: "tools-unchecked",
          name: "tools-unchecked",
          status: "READY",
          authorizerType: "NONE",
          interceptors: [],
          targets: [{ targetId: "target-unchecked", name: "unchecked-tools", status: "READY", targetType: "OPEN_API_SCHEMA" }],
        },
      ],
      findings: [
        { topic: "runtime", code: "runtime.resource-policy.unrestricted", resourceRef: runtimeArn("bypass") },
        { topic: "upgrades", code: "gateway.interceptor.unapproved", resourceRef: gatewayArn("tools-unchecked") },
      ],
    },
  };
}

describe("backend map model", () => {
  it("builds only the relationships discovery actually reported", () => {
    const model = buildBackendMapModel(view());

    expect(model.columns.map(({ label, nodeIds }) => [label, nodeIds.length])).toEqual([
      ["Entry gateways", 2],
      ["Agents", 2],
      ["Tool gateways", 2],
      ["Tool targets", 2],
    ]);
    expect(model.nodes.map((node) => node.kind)).not.toContain("caller");
    expect(model.nodes.filter((node) => node.kind === "tool-target").map((node) => node.title))
      .toEqual(["checked-tools", "unchecked-tools"]);
    expect(model.edges.map(({ source, target, tone }) => [source, target, tone])).toEqual([
      [gatewayArn("entry-checked"), runtimeArn("checked"), "checked"],
      [gatewayArn("entry-bypass"), runtimeArn("bypass"), "unchecked"],
      [gatewayArn("tools-checked"), `${gatewayArn("tools-checked")}/target/target-checked`, "checked"],
      [gatewayArn("tools-unchecked"), `${gatewayArn("tools-unchecked")}/target/target-unchecked`, "unchecked"],
    ]);
    expect(model.edges.some((edge) =>
      model.nodeById[edge.source]?.kind === "agent" && model.nodeById[edge.target]?.kind === "tool-gateway"))
      .toBe(false);
    expect(model.nodeById[gatewayArn("tools-unchecked")]?.chips).toContainEqual({ label: "1 gap", tone: "bad" });
  });

  it("finds both upstream and downstream path context without crossing disconnected components", () => {
    const model = buildBackendMapModel(view());
    expect([...connectedNodeIds(gatewayArn("entry-checked"), model.edges)]).toEqual([
      gatewayArn("entry-checked"),
      runtimeArn("checked"),
    ]);
    expect([...connectedNodeIds(`${gatewayArn("tools-checked")}/target/target-checked`, model.edges)]).toEqual([
      `${gatewayArn("tools-checked")}/target/target-checked`,
      gatewayArn("tools-checked"),
    ]);
  });

  it("shows a missing-entry placeholder without inventing relationships to agents", () => {
    const missing = view();
    missing.inventory.gateways = missing.inventory.gateways.filter((gateway) =>
      gateway.targets.every((target) => target.detail?.runtimeArn === undefined));

    const model = buildBackendMapModel(missing);
    const placeholder = model.nodes.find((node) => node.kind === "missing-entry");
    expect(placeholder).toMatchObject({ title: "No entry gateway", gap: true });
    expect(model.columns[0]?.nodeIds).toEqual([placeholder?.id]);
    expect(model.edges.filter((edge) => edge.source === placeholder?.id)).toEqual([]);
  });

  it("styles each entry route from that gateway's check facts, not the agent's aggregate coverage", () => {
    const routeFacts = view();
    routeFacts.inventory.runtimes[0]!.governanceState = "ungoverned";
    routeFacts.inventory.runtimes[1]!.governanceState = "governed";

    const model = buildBackendMapModel(routeFacts);
    expect(model.edges.find((edge) => edge.source === gatewayArn("entry-checked"))?.tone).toBe("checked");
    expect(model.edges.find((edge) => edge.source === gatewayArn("entry-bypass"))?.tone).toBe("unchecked");
  });

  it("omits an edge when discovery has no fact that supports one of the required styles", () => {
    const partial = view();
    partial.inventory.gateways[0]!.interceptors = undefined;
    partial.inventory.gateways[2]!.interceptors = undefined;

    const model = buildBackendMapModel(partial);
    expect(model.edges.some((edge) => edge.source === gatewayArn("entry-checked"))).toBe(false);
    expect(model.edges.some((edge) => edge.source === gatewayArn("tools-checked"))).toBe(false);
  });
});
