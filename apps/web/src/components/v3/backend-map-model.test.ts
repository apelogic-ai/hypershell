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
    expect(model.nodeById[gatewayArn("tools-unchecked")]?.chips).toContainEqual({ label: "1 gap", tone: "high" });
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

  it("draws the reported inbound callers to each entry gateway and says Unknown plainly", () => {
    const facts = view();
    facts.inventory.gateways[0]!.callers = {
      evaluation: "listed",
      subjects: [
        { kind: "iamPrincipal", value: "arn:example:iam::role/team/operator" },
        { kind: "jwtAudience", value: "runtime-audience" },
        { kind: "jwtClient", value: "entry-client" },
      ],
    };
    facts.inventory.gateways[1]!.callers = { evaluation: "unknown", subjects: [] };

    const model = buildBackendMapModel(facts);

    expect(model.columns.map(({ label, nodeIds }) => [label, nodeIds.length])).toEqual([
      ["Callers", 3],
      ["Entry gateways", 2],
      ["Agents", 2],
      ["Tool gateways", 2],
      ["Tool targets", 2],
    ]);
    expect(model.nodes.filter((node) => node.kind === "caller").map(({ title, sub, gap }) => [title, sub, gap])).toEqual([
      ["operator", "arn:example:iam::role/team/operator", false],
      ["Accepted JWT", "Audience runtime-audience · Client entry-client", false],
      ["Unknown", "Who may enter entry-bypass", false],
    ]);
    expect(model.edges.filter((edge) => edge.source.startsWith("gateway-caller:")).map(({ source, target }) => [source, target])).toEqual([
      ["gateway-caller:iamPrincipal:arn:example:iam::role/team/operator", gatewayArn("entry-checked")],
      [`gateway-caller:jwt:${gatewayArn("entry-checked")}`, gatewayArn("entry-checked")],
      [`gateway-caller:unknown:${gatewayArn("entry-bypass")}`, gatewayArn("entry-bypass")],
    ]);
    expect(model.nodeById[`gateway-caller:jwt:${gatewayArn("entry-checked")}`]!.facts).toEqual([
      { label: "Route", value: "Calls through a reported entry gateway" },
      { label: "JWT audience", value: "runtime-audience" },
      { label: "JWT client", value: "entry-client" },
    ]);
    const checkedFacts = Object.fromEntries(model.nodeById[gatewayArn("entry-checked")]!.facts.map(({ label, value }) => [label, value]));
    const unknownFacts = Object.fromEntries(model.nodeById[gatewayArn("entry-bypass")]!.facts.map(({ label, value }) => [label, value]));
    expect(checkedFacts["Who can call"]).toBe("operator, runtime-audience, entry-client");
    expect(unknownFacts["Who can call"]).toBe("Unknown");
  });

  it("draws direct callers and agent-to-tool-gateway paths only from reported facts", () => {
    const facts = view();
    const [checked, bypass] = facts.inventory.runtimes;
    checked!.callers = {
      evaluation: "listed",
      principals: [
        { principalArn: "arn:example:iam::role/entry-role", route: "entryGateway", gatewayArn: gatewayArn("entry-checked") },
        { principalArn: "arn:example:iam::role/team/operator", route: "direct" },
        { principalArn: "arn:example:iam::role/later-kind", route: "a-route-added-later" },
      ],
    };
    checked!.toolGatewayArns = [gatewayArn("tools-checked"), gatewayArn("tools-unchecked"), gatewayArn("not-in-report")];
    bypass!.callers = { evaluation: "listed", principals: [{ principalArn: "arn:example:iam::role/team/operator", route: "direct" }] };

    const model = buildBackendMapModel(facts);

    expect(model.columns.map(({ label, nodeIds }) => [label, nodeIds.length])).toEqual([
      ["Callers", 2],
      ["Entry gateways", 2],
      ["Agents", 2],
      ["Tool gateways", 2],
      ["Tool targets", 2],
    ]);
    const callers = model.nodes.filter((node) => node.kind === "caller");
    expect(callers.map(({ title, sub, gap }) => [title, sub, gap])).toEqual([
      ["operator", "arn:example:iam::role/team/operator", true],
      ["later-kind", "arn:example:iam::role/later-kind", true],
    ]);
    expect(callers[0]!.facts).toContainEqual({ label: "Principal", value: "arn:example:iam::role/team/operator" });
    expect(model.edges.filter((edge) => edge.tone === "bypass").map(({ source, target }) => [source, target])).toEqual([
      ["caller:arn:example:iam::role/team/operator", runtimeArn("checked")],
      ["caller:arn:example:iam::role/later-kind", runtimeArn("checked")],
      ["caller:arn:example:iam::role/team/operator", runtimeArn("bypass")],
    ]);
    expect(model.edges.filter((edge) => edge.source === runtimeArn("checked")).map(({ target, tone }) => [target, tone])).toEqual([
      [gatewayArn("tools-checked"), "checked"],
      [gatewayArn("tools-unchecked"), "unchecked"],
    ]);
    const facts_ = Object.fromEntries(model.nodeById[runtimeArn("checked")]!.facts.map(({ label, value }) => [label, value]));
    expect(facts_["Who can call"]).toBe("Only entry-role, operator, later-kind");
    // A gateway the agent names but this report does not contain is said so, not dropped.
    expect(facts_["Calls tools through"]).toBe("tools-checked, tools-unchecked, a gateway not in this report");
    // The other agent reports callers but names no gateway: that is stated, not left blank.
    const other = Object.fromEntries(model.nodeById[runtimeArn("bypass")]!.facts.map(({ label, value }) => [label, value]));
    expect(other["Calls tools through"]).toBe("None stated in its configuration");
  });

  it("shows open and token callers as one node each and never as a list", () => {
    const facts = view();
    const [checked, bypass] = facts.inventory.runtimes;
    checked!.callers = { evaluation: "open", principals: [{ principalArn: "arn:example:iam::role/ignored", route: "direct" }] };
    bypass!.callers = { evaluation: "open", principals: [] };
    facts.inventory.runtimes.push(
      { agentRuntimeArn: runtimeArn("token"), agentRuntimeId: "token-agent", callers: { evaluation: "tokenOnly", principals: [] } },
      { agentRuntimeArn: runtimeArn("unknown"), agentRuntimeId: "unknown-agent", callers: { evaluation: "unknown", principals: [] } },
      { agentRuntimeArn: runtimeArn("later"), agentRuntimeId: "later-agent", callers: { evaluation: "an-evaluation-added-later", principals: [] } },
      { agentRuntimeArn: runtimeArn("closed"), agentRuntimeId: "closed-agent", callers: { evaluation: "listed", principals: [] } },
    );

    const model = buildBackendMapModel(facts);

    expect(model.nodes.filter((node) => node.kind === "caller").map(({ title, sub }) => [title, sub])).toEqual([
      ["Any IAM-allowed principal; access may extend beyond this account", ""],
      ["Anyone with an accepted token", ""],
    ]);
    for (const node of model.nodes.filter((candidate) => candidate.kind === "caller")) {
      expect(node.facts).toContainEqual({ label: "Named in the report", value: "No" });
    }
    expect(model.edges.filter((edge) => edge.tone === "bypass").map(({ source, target }) => [source, target])).toEqual([
      ["caller:any-iam-principal", runtimeArn("checked")],
      ["caller:any-iam-principal", runtimeArn("bypass")],
      ["caller:any-token-holder", runtimeArn("token")],
    ]);
    const whoCanCall = (name: string) =>
      model.nodeById[runtimeArn(name)]!.facts.find((fact) => fact.label === "Who can call")?.value;
    expect(whoCanCall("checked")).toBe("Any IAM-allowed principal; access may extend beyond this account");
    expect(whoCanCall("token")).toBe("Anyone with an accepted token");
    expect(whoCanCall("unknown")).toBe("Not known");
    expect(whoCanCall("later")).toBe("Not known");
    expect(whoCanCall("closed")).toBe("No one");
  });

  it("uses the same account-neutral warning for an open IAM entry gateway", () => {
    const facts = view();
    facts.inventory.gateways[0]!.authorizerType = "AWS_IAM";
    facts.inventory.gateways[0]!.callers = { evaluation: "open", subjects: [] };

    const model = buildBackendMapModel(facts);
    const gateway = model.nodeById[gatewayArn("entry-checked")]!;
    expect(gateway.facts).toContainEqual({
      label: "Who can call",
      value: "Any IAM-allowed principal; access may extend beyond this account",
    });
    expect(model.nodeById["gateway-caller:any-iam-principal"]?.title)
      .toBe("Any IAM-allowed principal; access may extend beyond this account");
  });

  it("renders a report without caller or tool-gateway facts as before", () => {
    const model = buildBackendMapModel(view());

    expect(model.columns.map((column) => column.id)).toEqual(["entry-gateways", "agents", "tool-gateways", "tool-targets"]);
    expect(model.nodeById[runtimeArn("checked")]!.facts.map((fact) => fact.label))
      .toEqual(["Runtime", "Status", "Coverage", "Reached through"]);
  });

  it("shows both interceptor slots on a gateway card and the complete slot evidence in its details", () => {
    const facts = view();
    facts.inventory.gateways[0]!.interceptorSlots = {
      request: {
        classification: "customer",
        functionName: "custom-audit",
        lambdaArn: "arn:example:lambda/custom-audit:live",
      },
      response: { classification: "unknown", reason: "The function is outside this gateway's account." },
    };

    const node = buildBackendMapModel(facts).nodeById[gatewayArn("entry-checked")]!;
    expect(node.sub).toBe("Request check: Your own function · custom-audit\nResponse check: Unknown");
    expect(Object.fromEntries(node.facts.map(({ label, value }) => [label, value]))).toMatchObject({
      "Request check": "Your own function · custom-audit",
      "Request check ARN": "arn:example:lambda/custom-audit:live",
      "Response check": "Unknown",
      "Response check evidence": "The function is outside this gateway's account.",
    });
    expect(node.facts.map(({ label }) => label)).not.toContain("Request check function");
  });

  it.each(["customer", "unknown", "empty"])(
    "does not show a %s request slot as a checked path even when an older finding is absent",
    (classification) => {
      const facts = view();
      facts.inventory.gateways[0]!.interceptorSlots = {
        request: { classification },
        response: { classification: "empty" },
      };

      expect(buildBackendMapModel(facts).edges.find((edge) => edge.source === gatewayArn("entry-checked"))?.tone)
        .toBe("unchecked");
    },
  );

  it("leaves older gateway cards and details unchanged when slot evidence is absent", () => {
    const node = buildBackendMapModel(view()).nodeById[gatewayArn("entry-checked")]!;
    expect(node.sub).toBe("Token sign-in · 1 target · 1 interceptor");
    expect(node.facts.map(({ label }) => label)).toEqual(["Role", "Status", "Setup"]);
  });

  it("projects a harness as the agent and its reported references as relationships", () => {
    const facts = view();
    const harnessArn = "arn:example:harness/managed";
    const environmentRuntimeArn = runtimeArn("checked");
    (facts.inventory as typeof facts.inventory & { harnesses: unknown[] }).harnesses = [{
      harnessArn,
      harnessId: "managed",
      harnessName: "Managed triage",
      harnessVersion: "3",
      status: "READY",
      executionRoleArn: "arn:example:iam::role/harness",
      model: { provider: "OPENAI", modelId: "model-public", endpointHost: "models.example.test" },
      environment: {
        type: "AGENTCORE_RUNTIME",
        runtimeArn: environmentRuntimeArn,
        runtimeId: "checked-agent",
        runtimeName: "Checked agent",
      },
      endpoints: [{ harnessEndpointArn: "arn:example:harness-endpoint/live", name: "live", status: "READY", liveVersion: "2", targetVersion: "3" }],
      versions: [{ harnessVersion: "2", status: "READY" }, { harnessVersion: "3", status: "READY" }],
      tools: [
        { type: "AGENTCORE_GATEWAY", name: "gateway", resourceArn: gatewayArn("tools-checked") },
        { type: "REMOTE_MCP", name: "remote", endpointHost: "mcp.example.test" },
        { type: "AGENTCORE_BROWSER", name: "browser", resourceArn: "arn:example:browser/tool" },
        { type: "AGENTCORE_CODE_INTERPRETER", name: "code", resourceArn: "arn:example:code-interpreter/tool" },
        { type: "INLINE_FUNCTION", name: "lookup" },
      ],
      memory: { type: "AGENTCORE_MEMORY", memoryArn: "arn:example:memory/managed" },
      hooks: [{ event: "AFTER_INVOCATION", name: "audit", targetType: "SNS", targetArn: "arn:example:sns/audit" }],
    }];
    facts.inventory.findings.push({
      topic: "runtime",
      code: "runtime.resource-policy.unrestricted",
      resourceRef: environmentRuntimeArn,
    });

    const model = buildBackendMapModel(facts);
    const harness = model.nodeById[harnessArn]!;

    expect(model.nodes.filter((node) => node.kind === "agent").map((node) => node.title))
      .toEqual(["Bypass agent", "Managed triage"]);
    expect(model.nodeById[environmentRuntimeArn]).toMatchObject({ kind: "dependency", title: "Checked agent" });
    expect(harness).toMatchObject({ kind: "agent", title: "Managed triage", sub: "Managed harness · managed" });
    expect(harness.chips).toContainEqual({ label: "1 gap", tone: "high" });
    expect(harness.gaps).toContain("Agent can be started outside the governed entry point");
    expect(model.nodeById[`harness-caller:${harnessArn}`]).toMatchObject({
      kind: "caller",
      title: "Harness starters",
      sub: "Managed triage",
      gap: true,
    });
    expect(model.edges).toContainEqual({
      id: `harness-caller:${harnessArn}=>${harnessArn}`,
      source: `harness-caller:${harnessArn}`,
      target: harnessArn,
      tone: "bypass",
    });
    expect(Object.fromEntries(harness.facts.map(({ label, value }) => [label, value]))).toMatchObject({
      "Agent type": "Managed harness",
      "Execution role": "arn:example:iam::role/harness",
      Model: "OpenAI · model-public",
      "Environment runtime": "Checked agent · checked-agent",
      Endpoints: "live: 2 → 3",
      Versions: "2, 3",
      Memory: "AgentCore memory · arn:example:memory/managed",
      Hooks: "After invocation audit → Amazon SNS",
    });
    expect(model.edges.filter((edge) => edge.source === harnessArn).map((edge) => edge.target)).toEqual([
      "harness-model:OPENAI:model-public",
      "arn:example:iam::role/harness",
      environmentRuntimeArn,
      gatewayArn("tools-checked"),
      "remote-mcp:mcp.example.test",
      "arn:example:browser/tool",
      "arn:example:code-interpreter/tool",
      "harness-inline:arn:example:harness/managed:lookup",
      "arn:example:memory/managed",
      "arn:example:sns/audit",
    ]);
    expect(model.edges.find((edge) => edge.source === harnessArn && edge.target === gatewayArn("tools-checked")))
      .toMatchObject({ route: "tool-path" });
  });

  it("does not add harness or dependency presentation to an older report", () => {
    const model = buildBackendMapModel(view());
    expect(model.columns.map((column) => column.id)).not.toContain("dependencies");
    expect(model.nodes.map((node) => node.kind)).not.toContain("dependency");
    expect(model.nodes.filter((node) => node.kind === "agent")).toHaveLength(2);
  });
});
