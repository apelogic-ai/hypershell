import assert from "node:assert/strict";
import { test } from "node:test";

import {
  agentInstances,
  backendTab,
  cardTone,
  findingGuidance,
  findingResource,
  findingResourceText,
  findingTitle,
  findingTopicText,
  targetCheckChip,
  bedrockAccessText,
  inferenceEndpointText,
  inferenceRouteText,
  coverageChip,
  authorizerText,
  gatewayConfiguration,
  interceptorSlotText,
  gatewayRole,
  graphNotReportedText,
  inventoryCount,
  openFindingCount,
  reportedFindingCount,
  scanRows,
  statusChip,
  targetTypeText,
  backendKindText,
  profileChip,
  profileText,
  targetToolsText,
  type BackendInventoryView,
  activeScan,
  scanOutcome,
  SCAN_WAIT_MINUTES,
  governancePlan,
  findingGovernancePlan,
  type DiscoveryRequestItem,
} from "./backend-detail.ts";

const runtimeArn = "arn:example:runtime/support";
const inventory: BackendInventoryView["inventory"] = {
  graphStatus: { status: "reported" },
  graph: {
    backend: { type: "example", name: "Example backend" },
    capabilities: [],
    nodes: [
      { id: "agent:support", role: "agent", displayName: "Support agent", nativeKind: "Agent" },
      { id: "entry:main", role: "entry", displayName: "Main entry", nativeKind: "Ingress" },
      { id: "gateway:tools", role: "toolGateway", displayName: "Tools", nativeKind: "Proxy" },
      { id: "caller:users", role: "caller", displayName: "Users", nativeKind: "Caller set" },
      { id: "control:admission", role: "control", displayName: "Admission", nativeKind: "Policy" },
      { id: "target:tickets", role: "toolTarget", displayName: "Tickets", nativeKind: "MCP server" },
    ],
    edges: [],
    findings: [],
  },
  runtimes: [{
    agentRuntimeArn: runtimeArn,
    agentRuntimeId: "support",
    agentRuntimeName: "Support agent",
    status: "READY",
    endpoints: [{ agentRuntimeEndpointArn: `${runtimeArn}/runtime-endpoint/DEFAULT`, id: "e1", name: "DEFAULT", status: "READY" }],
    governanceState: "ungoverned",
    governanceGaps: [{ kind: "entry-boundary", summary: "The resource policy admits callers outside the governed entry path." }],
  }],
  gateways: [
    {
      gatewayArn: "arn:example:gateway/entry",
      gatewayId: "entry",
      name: "entry",
      status: "READY",
      authorizerType: "CUSTOM_JWT",
      targets: [{ targetId: "t1", name: "support", status: "READY", targetType: "AGENTCORE_RUNTIME", detail: { kind: "AGENTCORE_RUNTIME", runtimeArn } }],
      interceptors: [{ interceptionPoints: ["REQUEST"], lambdaArn: "arn:example:function/check" }],
    },
    {
      gatewayArn: "arn:example:gateway/tools",
      gatewayId: "tools",
      name: "tools",
      status: "FAILED",
      authorizerType: "NONE",
      targets: [
        { targetId: "t2", name: "tickets", status: "READY", targetType: "OPEN_API_SCHEMA" },
        { targetId: "t3", name: "search", status: "READY", targetType: "LAMBDA" },
      ],
      interceptors: [],
      policyEngine: { arn: "arn:example:policy/engine", mode: "LOG_ONLY" },
    },
  ],
  findings: [
    { topic: "entry", code: "runtime-public", resourceRef: runtimeArn, evidence: {} },
    { topic: "tools", code: "target-open", resourceRef: "arn:example:gateway/entry/target/t1", evidence: {} },
    { topic: "tools", code: "other-agent", resourceRef: "arn:example:runtime/other", evidence: {} },
  ],
};

test("coverage chips say plainly how much of an agent is governed, and show states they do not know", () => {
  assert.deepEqual(coverageChip("ungoverned"), { label: "Not governed", tone: "warn" });
  assert.deepEqual(coverageChip("closed"), { label: "Entry governed", tone: "info" });
  assert.deepEqual(coverageChip("governed-tools"), { label: "Entry and tools governed", tone: "hu" });
  assert.deepEqual(coverageChip("governed"), { label: "Governed", tone: "good" });
  assert.deepEqual(coverageChip("something-new"), { label: "something-new", tone: "mute" });
  assert.deepEqual(coverageChip(undefined), { label: "Not reported", tone: "mute" });
});

test("status chips are plain words, with unknown statuses shown as they are", () => {
  assert.deepEqual(statusChip("READY"), { label: "Ready", tone: "good" });
  assert.deepEqual(statusChip("FAILED"), { label: "Failed", tone: "bad" });
  assert.deepEqual(statusChip("UPDATING"), { label: "Updating", tone: "mute" });
});

test("a gateway that routes to an agent runtime is an entry gateway; any other is a tools gateway", () => {
  assert.equal(gatewayRole(inventory.gateways[0]!), "Entry");
  assert.equal(gatewayRole(inventory.gateways[1]!), "Tools");
});

test("a gateway's configuration lists only what the inventory reports, in plain words", () => {
  assert.equal(gatewayConfiguration(inventory.gateways[0]!), "Token sign-in · 1 target · 1 interceptor");
  assert.equal(
    gatewayConfiguration(inventory.gateways[1]!),
    "No sign-in check · 2 targets · no interceptor · policy engine LOG_ONLY",
  );
});

test("interceptor slots use the owner-facing class names and keep unknown values conservative", () => {
  assert.equal(interceptorSlotText({ classification: "empty" }), "Empty");
  assert.equal(
    interceptorSlotText({ classification: "hypershell", functionName: "admission-check" }),
    "HyperShell check · admission-check",
  );
  assert.equal(
    interceptorSlotText({ classification: "customer", functionName: "custom-audit" }),
    "Your own function · custom-audit",
  );
  assert.equal(interceptorSlotText({ classification: "unknown", functionName: "outside" }), "Unknown · outside");
  assert.equal(interceptorSlotText({ classification: "future" }), "Unknown");
});

// The AgentCore values the Governor reports, in plain words; values not known here are shown as they are.
test("authorizer and target types are plain words, with unknown values shown as they are", () => {
  assert.equal(authorizerText("NONE"), "No sign-in check");
  assert.equal(authorizerText("CUSTOM_JWT"), "Token sign-in");
  assert.equal(authorizerText("AWS_IAM"), "AWS IAM sign-in");
  assert.equal(authorizerText("AUTHENTICATE_ONLY"), "Sign-in only");
  assert.equal(authorizerText("SOMETHING_NEW"), "SOMETHING_NEW");
  assert.deepEqual(
    ["AGENTCORE_RUNTIME", "API_GATEWAY", "CONNECTOR", "HTTP_CONNECTOR", "LAMBDA", "MCP_SERVER", "OPEN_API_SCHEMA",
      "PASSTHROUGH", "PROVIDER", "SMITHY_MODEL", "UNSPECIFIED", "SOMETHING_NEW"].map(targetTypeText),
    ["Agent runtime", "API Gateway", "Connector", "HTTP connector", "Lambda function", "MCP server", "OpenAPI",
      "HTTP endpoint", "Model provider", "Smithy model", "Type not reported", "SOMETHING_NEW"],
  );
  assert.equal(targetTypeText(undefined), "Type not reported");
});

test("an agent's open findings are those about its runtime, endpoints and the gateway targets that reach it", () => {
  assert.equal(openFindingCount(inventory, inventory.runtimes[0]!), 2);
});

test("tab counts use the map when present and legacy root data otherwise", () => {
  assert.equal(inventoryCount(inventory), 6);
  const legacy = {
    ...inventory,
    graph: undefined,
    graphStatus: { status: "notReported" },
    harnesses: [{
      harnessArn: "arn:example:harness/managed",
      harnessId: "managed",
      harnessName: "Managed triage",
      executionRoleArn: "arn:example:iam::role/harness",
      endpoints: [],
      versions: [],
      tools: [],
      hooks: [],
    }],
  };
  assert.equal(inventoryCount(legacy), 4);
  assert.equal(reportedFindingCount(legacy), 3);
  assert.equal(reportedFindingCount({ ...legacy, findings: [] }), undefined);
});

test("missing or withheld map data has one owner-facing message", () => {
  assert.equal(graphNotReportedText({ ...inventory, graph: undefined, graphStatus: { status: "notReported" } }), "No data");
  assert.equal(graphNotReportedText({
    ...inventory,
    graph: undefined,
    graphStatus: { status: "withheld", reason: "Internal validation detail." },
  }), "No data");
});

test("agent instances are listed only when the neutral capability says the list is complete", () => {
  const graph = structuredClone(inventory.graph!);
  graph.capabilities = [{ name: "instanceInventory", status: "supported" }];
  graph.nodes.push({ id: "instance:support-1", role: "instance", displayName: "Support run 1", nativeKind: "Sandbox", status: "ready" });
  graph.edges.push({
    id: "edge:instance",
    sourceNodeId: "instance:support-1",
    targetNodeId: "agent:support",
    relation: "instanceOf",
    governance: { state: "notApplicable" },
  });
  assert.deepEqual(agentInstances(graph, "agent:support"), {
    status: "supported",
    items: [graph.nodes.at(-1)],
  });

  graph.capabilities = [{ name: "instanceInventory", status: "notReported", note: "The backend did not list sessions." }];
  assert.deepEqual(agentInstances(graph, "agent:support"), {
    status: "notReported",
    note: "The backend did not list sessions.",
    items: [],
  });
});

test("scans are the latest report and each requested discovery, newest first, without repeating a request", () => {
  const latest: BackendInventoryView = {
    backendId: "b1", reportedAt: "2026-12-07T21:10:00Z", source: "requested", requestId: "r2", inventory,
  };
  const requests: DiscoveryRequestItem[] = [
    { requestId: "r3", status: "pending", createdAt: "2026-12-07T21:20:00Z" },
    { requestId: "r2", status: "done", createdAt: "2026-12-07T21:09:00Z", inventoryReportedAt: "2026-12-07T21:10:00Z" },
    { requestId: "r1", status: "failed", createdAt: "2026-12-07T20:00:00Z", failureReason: "The account could not be read." },
  ];
  assert.deepEqual(scanRows(latest, requests), [
    { when: "2026-12-07T21:20:00Z", trigger: "Requested", result: { label: "Queued", tone: "mute" }, detail: "" },
    { when: "2026-12-07T21:09:00Z", trigger: "Requested", result: { label: "Completed", tone: "good" }, detail: "1 runtime, 2 gateways" },
    { when: "2026-12-07T20:00:00Z", trigger: "Requested", result: { label: "Failed", tone: "bad" }, detail: "The account could not be read." },
  ]);

  const scheduled = { ...latest, source: "scheduled", requestId: undefined, reportedAt: "2026-12-07T21:30:00Z" };
  assert.deepEqual(scanRows(scheduled, [])[0], {
    when: "2026-12-07T21:30:00Z", trigger: "Schedule", result: { label: "Completed", tone: "good" }, detail: "1 runtime, 2 gateways",
  });
  assert.deepEqual(scanRows(undefined, []), []);
  assert.deepEqual(scanRows(undefined, [{ requestId: "r9", status: "running" }])[0]?.result, { label: "Running", tone: "info" });

  const notReported = structuredClone(latest);
  notReported.inventory.graphStatus = { status: "withheld", reason: "The graph was invalid." };
  delete notReported.inventory.graph;
  notReported.reports = [{ reportedAt: notReported.reportedAt, source: "scheduled" }];
  assert.equal(scanRows(notReported, [])[0]?.detail, "No data");
});

test("the backend page opens on the Map tab and knows its four tabs", () => {
  assert.equal(backendTab(undefined), "map");
  assert.equal(backendTab("inventory"), "inventory");
  assert.equal(backendTab("findings"), "findings");
  assert.equal(backendTab("governor"), "governor");
  assert.equal(backendTab("something-else"), "map");
  assert.equal(backendTab(["inventory", "governor"]), "map");
});

test("each known finding code reads as a plain sentence, and a new code shows as it is", () => {
  for (const code of [
    "gateway.interceptor.unapproved",
    "gateway.authorizer.none",
    "runtime.resource-policy.unrestricted",
    "runtime.network.public",
    "runtime.network.evidence-missing",
    "runtime.network.shared-governed-vpc",
    "connection.provisioner.network.open",
    "gateway.policy-enforcement.log-only",
    "gateway.policy-enforcement.evidence-missing",
    "policy.enforcement.log-only",
    "policy.enforcement.evidence-missing",
    "inventory.evidence-missing",
  ]) {
    const title = findingTitle(code);
    const guidance = findingGuidance(code, "governance");
    assert.notEqual(title, code, code);
    assert.equal(guidance.title, title);
    assert.match(guidance.why, /^[A-Z].*\.$/u, `${code}: why it matters is a plain sentence`);
    assert.match(guidance.whatToDo, /^[A-Z].*\.$/u, `${code}: what to do is a plain sentence`);
    assert.doesNotMatch(guidance.whatToDo, /admission/iu, `${code}: what to do is plain language`);
    assert.match(title, /^[A-Z].*[^.]$/u, `${code}: a sentence-case title without a full stop`);
    assert.doesNotMatch(title, /authorit|admission/iu, `${code}: plain language`);
  }
  assert.equal(findingTitle("future.finding.code"), "future.finding.code");
  assert.equal(
    findingTitle("connection.provisioner.network.open"),
    "Connection setup can reach the public internet",
  );
  assert.equal(findingTitle(undefined), "Unnamed finding");
  assert.deepEqual(findingGuidance("future.finding.code", "governance"), {
    title: "future.finding.code",
    severity: { label: "Needs review", tone: "mute" },
    why: "This finding is not described by this version of HyperShell.",
    whatToDo: "Review the resource and update HyperShell for the latest guidance.",
  });
  assert.equal(
    findingGuidance("gateway.interceptor.unapproved", "discovery").whatToDo,
    "Expected while this backend is discovery only. Switch it to governance to put HyperShell's check in front of it.",
  );
  assert.equal(
    findingGuidance("gateway.interceptor.unapproved", "governance").whatToDo,
    "Add the approved HyperShell request check to this gateway.",
  );
});

test("confirmed governance findings have data-driven HyperShell, customer and proof steps", () => {
  for (const [element, code, context] of [
    ["gateway", "gateway.interceptor.unapproved", {
      resourceName: "entry",
      resourceId: "gateway-1",
      resourceArn: "arn:example:gateway/gateway-1",
      expectedInterceptorArn: "arn:example:lambda/admission:live",
    }],
    ["runtime", "runtime.resource-policy.unrestricted", {
      resourceName: "Support agent",
      resourceId: "runtime-1",
      resourceArn: "arn:example:runtime/runtime-1",
      relatedGateways: [{ name: "entry", id: "gateway-1", arn: "arn:example:gateway/gateway-1" }],
    }],
    ["harness", "runtime.resource-policy.unrestricted", {
      resourceName: "Managed support",
      resourceId: "harness-1",
      resourceArn: "arn:example:harness/harness-1",
      relatedGateways: [{ name: "tools", id: "gateway-2", arn: "arn:example:gateway/gateway-2" }],
    }],
    ["gateway", "gateway.authorizer.none", {
      resourceName: "tools",
      resourceId: "gateway-2",
      resourceArn: "arn:example:gateway/gateway-2",
      expectedInterceptorArn: "arn:example:lambda/tools:live",
    }],
    ["runtime", "runtime.network.public", {
      resourceName: "Support agent",
      resourceId: "runtime-1",
      resourceArn: "arn:example:runtime/runtime-1",
    }],
    ["backend", "connection.provisioner.network.open", {
      resourceName: "this backend",
      resourceId: "inventory",
      resourceArn: "inventory",
    }],
    ["gateway", "gateway.policy-enforcement.log-only", {
      resourceName: "tools",
      resourceId: "gateway-2",
      resourceArn: "arn:example:gateway/gateway-2",
      relatedPolicies: [{ name: "Gateway policy", id: "policy-1", arn: "arn:example:policy/policy-1" }],
    }],
    ["policy", "policy.enforcement.log-only", {
      resourceName: "policy-1",
      resourceId: "policy-1",
      resourceArn: "arn:example:policy/policy-1",
    }],
    ["network", "runtime.network.shared-governed-vpc", {
      resourceName: "vpc-1",
      resourceId: "vpc-1",
      resourceArn: "vpc-1",
      relatedResources: [{ name: "Other runtime", id: "other-1", arn: "arn:example:runtime/other-1" }],
    }],
  ] as const) {
    const plan = governancePlan(element, code, context);
    assert.ok(plan, `${element}:${code}`);
    assert.match(plan.controlPlane, /HyperShell cannot/u);
    assert.ok(plan.customer.length >= 2);
    assert.ok(plan.test.length >= 3);
    assert.match(plan.test.at(-1)?.instruction ?? "", /Scan now/u);
    assert.match(plan.customer.map((step) => step.instruction).join(" "), new RegExp(context.resourceId));
    for (const command of [...plan.customer, ...plan.test].flatMap((step) => step.command ?? [])) {
      assert.equal(command.language, "shell");
      assert.doesNotMatch(command.text, /\b(?:module|resource)\s+"/u, "the UI publishes no unvalidated Terraform HCL");
    }
  }

  const context = { resourceName: "Support agent", resourceId: "runtime-1", resourceArn: "arn:example:runtime/runtime-1" };
  assert.deepEqual(
    governancePlan("runtime", "entry-boundary", context),
    governancePlan("runtime", "runtime.resource-policy.unrestricted", context),
  );
  assert.equal(governancePlan("runtime", "future-gap", context), undefined);
});

test("evidence-missing findings do not invent a remediation plan", () => {
  const context = { resourceName: "Support agent", resourceId: "runtime-1", resourceArn: "arn:example:runtime/runtime-1" };
  assert.equal(governancePlan("runtime", "runtime.network.evidence-missing", context), undefined);
  assert.equal(governancePlan("policy", "policy.enforcement.evidence-missing", context), undefined);
  assert.equal(governancePlan("backend", "inventory.evidence-missing", context), undefined);
});

test("a standalone policy finding selects its plan from the finding code and reported ARN", () => {
  const plan = findingGovernancePlan(inventory, {
    code: "policy.enforcement.log-only",
    resourceRef: "arn:example:policy/standalone-policy",
    evidence: { enforcementMode: "LOG_ONLY" },
  });
  assert.ok(plan);
  assert.match(plan.customer.map((step) => step.instruction).join(" "), /arn:example:policy\/standalone-policy/u);
});

test("managed harness guidance is honest that starts stay ungoverned and governs only tool calls", () => {
  const plan = governancePlan("harness", "entry-boundary", {
    resourceName: "Managed support",
    resourceId: "harness-1",
    resourceArn: "arn:example:harness/harness-1",
    relatedGateways: [{ name: "tools", id: "gateway-2", arn: "arn:example:gateway/gateway-2" }],
  });
  assert.ok(plan);
  const words = [plan.controlPlane, ...plan.customer.map((step) => step.instruction), ...plan.test.map((step) => step.instruction)].join(" ");
  assert.match(words, /starts stay ungoverned/u);
  assert.match(words, /gateway-2/u);
  assert.doesNotMatch(words, /runtime-closure/u);
});

test("finding topics read in plain words, and a new topic shows as it is", () => {
  assert.equal(findingTopicText("entry"), "Entry point");
  assert.equal(findingTopicText("runtime"), "Agent runtime");
  assert.equal(findingTopicText("network"), "Network");
  assert.equal(findingTopicText("tools"), "Tool calls");
  assert.equal(findingTopicText("upgrades"), "Updates");
  assert.equal(findingTopicText("future-topic"), "future-topic");
  assert.equal(findingTopicText(undefined), "Other");
});

test("a finding's resource is named by the agent or gateway it is about", () => {
  assert.equal(findingResourceText(inventory, runtimeArn), "Support agent");
  assert.equal(findingResourceText(inventory, inventory.gateways[0]!.gatewayArn), inventory.gateways[0]!.name);
  assert.equal(findingResourceText(inventory, "inventory"), "Whole backend");
  assert.equal(findingResourceText(inventory, "arn:aws:iam::123456789012:role/example-runtime"), "example-runtime");
  assert.equal(findingResourceText(inventory, "plain-ref"), "plain-ref");
  assert.deepEqual(findingResource(inventory, runtimeArn, "backend-1"), {
    label: "Support agent", type: "Agent", href: "/agents/arn%3Aexample%3Aruntime%2Fsupport",
  });
  assert.deepEqual(findingResource(inventory, inventory.gateways[0]!.gatewayArn, "backend-1"), {
    label: inventory.gateways[0]!.name, type: "Gateway", href: "/backends/backend-1?tab=map",
  });
  assert.deepEqual(findingResource(inventory, "inventory", "backend-1"), {
    label: "Whole backend", type: "Backend", href: "/backends/backend-1?tab=inventory",
  });
});

test("a tool target is checked only when its gateway runs an approved interceptor, from what discovery reported", () => {
  const gateway = { ...inventory.gateways[0]!, interceptors: [{ lambdaArn: "arn:example:function:check" }] };
  const subject = { ...inventory, gateways: [gateway] };
  assert.deepEqual(targetCheckChip(subject, gateway), { label: "Checked", tone: "good" });

  const unapproved = {
    ...subject,
    findings: [...subject.findings, { topic: "upgrades", code: "gateway.interceptor.unapproved", resourceRef: gateway.gatewayArn }],
  };
  assert.deepEqual(targetCheckChip(unapproved, gateway), { label: "Unchecked", tone: "warn" }, "an unapproved interceptor checks nothing");

  const none = { ...gateway, interceptors: [] };
  assert.deepEqual(targetCheckChip({ ...inventory, gateways: [none] }, none), { label: "Unchecked", tone: "warn" }, "no interceptor checks nothing");

  for (const classification of ["customer", "unknown", "empty"]) {
    const projected = {
      ...gateway,
      interceptorSlots: { request: { classification }, response: { classification: "empty" } },
    };
    assert.deepEqual(
      targetCheckChip({ ...inventory, gateways: [projected], findings: [] }, projected),
      { label: "Unchecked", tone: "warn" },
      `${classification} is not the verified HyperShell check`,
    );
  }
  const projected = {
    ...gateway,
    interceptorSlots: { request: { classification: "hypershell" }, response: { classification: "empty" } },
  };
  assert.deepEqual(
    targetCheckChip({ ...inventory, gateways: [projected], findings: [] }, projected),
    { label: "Checked", tone: "good" },
  );

  const unreported: typeof gateway = { ...gateway };
  delete (unreported as { interceptors?: unknown[] }).interceptors;
  assert.equal(targetCheckChip({ ...inventory, gateways: [unreported] }, unreported), undefined, "nothing shown when the data doesn't say");
});

test("a map card takes the strongest tone of its chips", () => {
  assert.equal(cardTone([{ label: "Ready", tone: "good" }]), "plain");
  assert.equal(cardTone([{ label: "Ready", tone: "good" }, { label: "Unchecked", tone: "warn" }]), "warn");
  assert.equal(cardTone([{ label: "Unchecked", tone: "warn" }, { label: "Not governed", tone: "bad" }]), "bad");
  assert.equal(cardTone([{ label: "2 gaps", tone: "high" }]), "bad");
});

const roleArn = "arn:example:role/support";
const withInference = (
  inference: BackendInventoryView["inventory"]["runtimes"][number]["inference"],
): BackendInventoryView["inventory"]["runtimes"][number] => ({
  ...inventory.runtimes[0]!,
  executionRoleArn: roleArn,
  ...(inference === undefined ? {} : { inference }),
});

test("the inference route reads in plain words, and a configured gateway shows its own label", () => {
  assert.equal(inferenceRouteText(withInference({ endpoints: [], route: "bedrock" })), "Amazon Bedrock (direct)");
  assert.equal(inferenceRouteText(withInference({ endpoints: [{ variableName: "A", host: "a.example.test" }], route: "gateway" })), "Model gateway");
  assert.equal(inferenceRouteText(withInference({ endpoints: [], route: "unknown" })), "Unknown");
  assert.equal(inferenceRouteText(withInference({ endpoints: [], route: "HyperShell LiteLLM" })), "HyperShell LiteLLM");
  assert.equal(inferenceRouteText(withInference({ endpoints: [] })), "Unknown");
  assert.equal(inferenceRouteText(withInference(undefined)), "Not reported");
});

test("model endpoints show hosts, and an endpoint reported without an address says so", () => {
  assert.equal(inferenceEndpointText(withInference({ endpoints: [] })), "None");
  assert.equal(inferenceEndpointText(withInference(undefined)), "Not reported");
  assert.equal(
    inferenceEndpointText(withInference({
      endpoints: [
        { variableName: "MODEL_URL", host: "llm.example.test" },
        { variableName: "OTHER_URL", host: "llm.example.test" },
        { variableName: "CREDENTIAL_URL" },
      ],
    })),
    "llm.example.test · CREDENTIAL_URL (address not shown)",
  );
});

test("Bedrock access counts the models and profiles the runtime's role is allowed to call", () => {
  const access = (effect: string, resourceType: string, resourceId: string) => ({ effect, resourceType, resourceId, resourceArn: `arn:example:${resourceId}`, actions: [] });
  const subject: BackendInventoryView["inventory"] = {
    ...inventory,
    inferenceAccess: [
      { executionRoleArn: roleArn, resources: [
        access("ALLOW", "FOUNDATION_MODEL", "model-a"),
        access("ALLOW", "FOUNDATION_MODEL", "model-b"),
        access("ALLOW", "INFERENCE_PROFILE", "profile-a"),
        access("DENY", "FOUNDATION_MODEL", "model-c"),
        access("ALLOW", "FUTURE_RESOURCE", "future-a"),
      ] },
      { executionRoleArn: "arn:example:role/other", resources: [access("ALLOW", "FOUNDATION_MODEL", "model-x")] },
    ],
  };
  assert.deepEqual(bedrockAccessText(subject, withInference({ endpoints: [] })), {
    text: "2 models · 1 profile · 1 other",
    detail: "model-a, model-b, profile-a, future-a",
  });
  assert.deepEqual(bedrockAccessText(subject, { ...withInference({ endpoints: [] }), executionRoleArn: "arn:example:role/none" }), { text: "None" });
  assert.deepEqual(bedrockAccessText(inventory, withInference({ endpoints: [] })), { text: "Not reported" });
});

test("the backend kind reads as the product it runs on, and a new kind shows as it is", () => {
  assert.equal(backendKindText("agentcore"), "Amazon Bedrock AgentCore");
  assert.equal(backendKindText("future-driver"), "future-driver");
  assert.equal(backendKindText(undefined), undefined);
});

test("the install profile reads in plain words, and says when the Governor hasn't been heard from", () => {
  assert.deepEqual(profileChip("discovery", true), { label: "Discovery only", tone: "info" });
  assert.deepEqual(profileChip("governance", true), { label: "Discovery and governance", tone: "good" });
  assert.deepEqual(profileChip("future-profile", true), { label: "future-profile", tone: "mute" });
  assert.deepEqual(profileChip(undefined, false), { label: "Waiting for Governor", tone: "mute" });
  assert.equal(profileChip(undefined, true), undefined, "an older Governor that doesn't report its profile shows none");
  assert.equal(profileText("discovery"), "Discovery only");
  assert.equal(profileText("governance"), "Discovery and governance");
  assert.equal(profileText(undefined), undefined);
});

test("a target's tool count shows only when discovery could count it", () => {
  const target = { targetId: "t", name: "t" };
  assert.equal(targetToolsText({ ...target, toolCount: 6 }), "6 tools");
  assert.equal(targetToolsText({ ...target, toolCount: 1 }), "1 tool");
  assert.equal(targetToolsText({ ...target, toolCount: 0 }), "0 tools");
  assert.equal(targetToolsText(target), undefined);
});

// With the report history, scheduled scans before the latest are listed too, and a requested scan is listed once,
// as its request, with what its report found.
test("scans list every recent report and each requested discovery, newest first", () => {
  const latest: BackendInventoryView = {
    backendId: "b1", reportedAt: "2026-12-07T22:00:00Z", source: "scheduled", inventory,
    reports: [
      { reportedAt: "2026-12-07T22:00:00Z", source: "scheduled", runtimeCount: 2, gatewayCount: 3, findingCount: 4 },
      { reportedAt: "2026-12-07T21:10:00Z", source: "requested", requestId: "r2", runtimeCount: 1, gatewayCount: 2, findingCount: 1 },
      { reportedAt: "2026-12-07T21:00:00Z", source: "scheduled", runtimeCount: 1, gatewayCount: 1, findingCount: 0 },
    ],
  };
  const requests: DiscoveryRequestItem[] = [
    { requestId: "r2", status: "done", createdAt: "2026-12-07T21:09:00Z", inventoryReportedAt: "2026-12-07T21:10:00Z" },
    { requestId: "r1", status: "failed", createdAt: "2026-12-07T20:00:00Z", failureReason: "The account could not be read." },
  ];
  assert.deepEqual(scanRows(latest, requests), [
    { when: "2026-12-07T22:00:00Z", trigger: "Schedule", result: { label: "Completed", tone: "good" }, detail: "2 runtimes, 3 gateways" },
    { when: "2026-12-07T21:09:00Z", trigger: "Requested", result: { label: "Completed", tone: "good" }, detail: "1 runtime, 2 gateways" },
    { when: "2026-12-07T21:00:00Z", trigger: "Schedule", result: { label: "Completed", tone: "good" }, detail: "1 runtime, 1 gateway" },
    { when: "2026-12-07T20:00:00Z", trigger: "Requested", result: { label: "Failed", tone: "bad" }, detail: "The account could not be read." },
  ]);
});

test("a scan counts as in progress only while it is queued or running, and recent", () => {
  const now = Date.parse("2026-12-09T12:00:00Z");
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
  // The newest unfinished request is the one to follow.
  assert.equal(activeScan([
    { requestId: "newest", status: "pending", createdAt: at(1) },
    { requestId: "older", status: "running", createdAt: at(3) },
  ], now), "newest");
  assert.equal(activeScan([{ requestId: "running", status: "running", createdAt: at(10) }], now), "running");
  // A finished or failed request, or one in a state added later, is not in progress.
  assert.equal(activeScan([
    { requestId: "done", status: "done", createdAt: at(1) },
    { requestId: "failed", status: "failed", createdAt: at(1) },
    { requestId: "later", status: "a-later-state", createdAt: at(1) },
  ], now), undefined);
  // A request nothing has answered for a long time does not keep the button disabled for ever.
  assert.equal(activeScan([{ requestId: "stuck", status: "pending", createdAt: at(SCAN_WAIT_MINUTES + 1) }], now), undefined);
  assert.equal(activeScan([{ requestId: "undated", status: "pending" }], now), undefined);
  assert.equal(activeScan([], now), undefined);
});

test("what a scan's progress means for the button, in plain words", () => {
  assert.deepEqual(scanOutcome({ status: "pending" }), { kind: "scanning" });
  assert.deepEqual(scanOutcome({ status: "running" }), { kind: "scanning" });
  assert.deepEqual(scanOutcome({ status: "done" }), { kind: "finished" });
  assert.deepEqual(scanOutcome({ status: "failed", failureReason: "The account's agents could not be read." }), {
    kind: "failed",
    message: "The scan failed. The account's agents could not be read.",
  });
  assert.deepEqual(scanOutcome({ status: "failed" }), { kind: "failed", message: "The scan failed." });
  // A state added later is not guessed at: the scan is treated as over and the page shows what was reported.
  assert.deepEqual(scanOutcome({ status: "a-later-state" }), { kind: "finished" });
});
