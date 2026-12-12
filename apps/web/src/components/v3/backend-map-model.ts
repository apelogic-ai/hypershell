import {
  coverageChip,
  findingTitle,
  gatewayConfiguration,
  gatewayRole,
  governancePlansForResource,
  interceptorSlotText,
  statusChip,
  targetCheckChip,
  targetToolsText,
  targetTypeText,
  type BackendInventoryView,
  type Chip,
  type GovernancePlan,
  type InventoryGateway,
  type InventoryHarness,
  type InventoryRuntime,
} from "@/lib/backend-detail.ts";

export type MapColumnId = "callers" | "entry-gateways" | "agents" | "dependencies" | "tool-gateways" | "tool-targets";
export type MapNodeKind = "caller" | "entry-gateway" | "agent" | "dependency" | "tool-gateway" | "tool-target" | "missing-entry";
export type MapEdgeTone = "checked" | "unchecked" | "bypass";

export interface MapFact { label: string; value: string }

export interface BackendMapNode {
  id: string;
  kind: MapNodeKind;
  column: MapColumnId;
  title: string;
  sub: string;
  chips: Chip[];
  gap: boolean;
  facts: MapFact[];
  gaps: string[];
  plans?: GovernancePlan[];
  href?: string;
}

export interface BackendMapEdge {
  id: string;
  source: string;
  target: string;
  tone: MapEdgeTone;
  route?: "tool-path";
}

export interface BackendMapColumn { id: MapColumnId; label: string; nodeIds: string[] }

export interface BackendMapModel {
  columns: BackendMapColumn[];
  nodes: BackendMapNode[];
  edges: BackendMapEdge[];
  nodeById: Record<string, BackendMapNode>;
}

const columns = (): BackendMapColumn[] => [
  { id: "entry-gateways", label: "Entry gateways", nodeIds: [] },
  { id: "agents", label: "Agents", nodeIds: [] },
  { id: "tool-gateways", label: "Tool gateways", nodeIds: [] },
  { id: "tool-targets", label: "Tool targets", nodeIds: [] },
];

const value = (input: string | undefined) => input ?? "Not reported";
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const edgeId = (source: string, target: string) => `${source}=>${target}`;
const HARNESS_LABELS: Record<string, string> = {
  BEDROCK: "Amazon Bedrock",
  OPENAI: "OpenAI",
  GEMINI: "Gemini",
  LITELLM: "LiteLLM",
  AGENTCORE_RUNTIME: "AgentCore runtime",
  AGENTCORE_GATEWAY: "AgentCore gateway",
  REMOTE_MCP: "Remote MCP",
  AGENTCORE_BROWSER: "AgentCore browser",
  AGENTCORE_CODE_INTERPRETER: "AgentCore code interpreter",
  INLINE_FUNCTION: "Inline function",
  AGENTCORE_MEMORY: "AgentCore memory",
  MANAGED: "Managed memory",
  DISABLED: "Disabled",
  BEFORE_INVOCATION: "Before invocation",
  AFTER_INVOCATION: "After invocation",
  BEFORE_TOOL_CALL: "Before tool call",
  AFTER_TOOL_CALL: "After tool call",
  LAMBDA: "Lambda",
  SNS: "Amazon SNS",
  EVENTBRIDGE: "Amazon EventBridge",
  NONE: "None",
  UNKNOWN: "Unknown",
};
const harnessLabel = (input: string) => HARNESS_LABELS[input]
  ?? `${input.replaceAll("_", " ").toLowerCase().slice(0, 1).toUpperCase()}${input.replaceAll("_", " ").toLowerCase().slice(1)}`;

function targetEdgeTone(inventory: BackendInventoryView["inventory"], gateway: InventoryGateway): MapEdgeTone | undefined {
  const chip = targetCheckChip(inventory, gateway);
  return chip?.tone === "good" ? "checked" : chip?.tone === "warn" ? "unchecked" : undefined;
}

function findingGaps(view: BackendInventoryView, references: ReadonlySet<string>): string[] {
  return matchingFindings(view, references).map((finding) => findingTitle(finding.code));
}

function matchingFindings(view: BackendInventoryView, references: ReadonlySet<string>) {
  return view.inventory.findings.filter((finding) => references.has(finding.resourceRef));
}

function gatewayNode(view: BackendInventoryView, gateway: InventoryGateway, entry: boolean): BackendMapNode {
  const references = new Set([
    gateway.gatewayArn,
    ...(gateway.workloadIdentityArn === undefined ? [] : [gateway.workloadIdentityArn]),
    ...(gateway.policyEngine === undefined ? [] : [gateway.policyEngine.arn]),
  ]);
  const findings = matchingFindings(view, references);
  const gaps = findings.map((finding) => findingTitle(finding.code));
  const slotFacts = gateway.interceptorSlots === undefined
    ? []
    : ([
        ["REQUEST", gateway.interceptorSlots.request],
        ["RESPONSE", gateway.interceptorSlots.response],
      ] as const).flatMap(([point, slot]) => [
        { label: `${point === "REQUEST" ? "Request" : "Response"} check`, value: interceptorSlotText(slot) },
        ...(slot.lambdaArn === undefined ? [] : [{ label: `${point === "REQUEST" ? "Request" : "Response"} check ARN`, value: slot.lambdaArn }]),
        ...(slot.reason === undefined ? [] : [{ label: `${point === "REQUEST" ? "Request" : "Response"} check evidence`, value: slot.reason }]),
      ]);
  return {
    id: gateway.gatewayArn,
    kind: entry ? "entry-gateway" : "tool-gateway",
    column: entry ? "entry-gateways" : "tool-gateways",
    title: gateway.name,
    sub: gateway.interceptorSlots === undefined
      ? gatewayConfiguration(gateway)
      : `Request check: ${interceptorSlotText(gateway.interceptorSlots.request)}\nResponse check: ${interceptorSlotText(gateway.interceptorSlots.response)}`,
    chips: [
      statusChip(gateway.status),
      ...(gaps.length === 0 ? [] : [{ label: plural(gaps.length, "gap"), tone: "high" } as Chip]),
    ],
    gap: gaps.length > 0,
    facts: [
      { label: "Role", value: entry ? "Entry" : "Tools" },
      { label: "Status", value: value(gateway.status) },
      { label: "Setup", value: gatewayConfiguration(gateway) },
      ...(gateway.callers === undefined ? [] : [{ label: "Who can call", value: gatewayCallerText(gateway) }]),
      ...slotFacts,
    ],
    gaps,
    plans: governancePlansForResource(view.inventory, "gateway", gateway.gatewayArn, [], findings),
  };
}

const ANY_IAM_PRINCIPAL = "Any IAM-allowed principal; access may extend beyond this account";
const ANY_TOKEN_HOLDER = "Anyone with an accepted token";
// The last path segment of a principal ARN, or the whole value when it has none.
const principalName = (arn: string) => arn.slice(arn.lastIndexOf("/") + 1) || arn;

function gatewayCallerText(gateway: InventoryGateway): string {
  switch (gateway.callers?.evaluation) {
    case "listed":
      return gateway.callers.subjects.length === 0
        ? "No one"
        : gateway.callers.subjects.map((subject) => subject.kind === "iamPrincipal" ? principalName(subject.value) : subject.value).join(", ");
    case "open":
      return gateway.authorizerType === "AWS_IAM"
        ? ANY_IAM_PRINCIPAL
        : gateway.authorizerType === "NONE" ? "Unauthenticated callers" : "Open caller access";
    default: return "Unknown";
  }
}

function inboundGatewayCallers(gateway: InventoryGateway): Array<{
  id: string;
  title: string;
  sub: string;
  facts: MapFact[];
  unknown: boolean;
}> {
  if (gateway.callers?.evaluation === "listed") {
    const audiences = gateway.callers.subjects.filter((subject) => subject.kind === "jwtAudience").map((subject) => subject.value);
    const clients = gateway.callers.subjects.filter((subject) => subject.kind === "jwtClient").map((subject) => subject.value);
    const callers = gateway.callers.subjects
      .filter((subject) => subject.kind !== "jwtAudience" && subject.kind !== "jwtClient")
      .map((subject) => ({
        id: `gateway-caller:${subject.kind}:${subject.value}`,
        title: subject.kind === "iamPrincipal" ? principalName(subject.value) : subject.value,
        sub: subject.kind === "iamPrincipal" ? subject.value : subject.kind,
        facts: [{
          label: subject.kind === "iamPrincipal" ? "Principal" : "Caller selector",
          value: subject.value,
        }],
        unknown: false,
      }));
    if (audiences.length > 0 || clients.length > 0) {
      callers.push({
        id: `gateway-caller:jwt:${gateway.gatewayArn}`,
        title: "Accepted JWT",
        sub: [
          ...(audiences.length === 0 ? [] : [`Audience ${audiences.join(", ")}`]),
          ...(clients.length === 0 ? [] : [`Client ${clients.join(", ")}`]),
        ].join(" · "),
        facts: [
          ...(audiences.length === 0 ? [] : [{ label: "JWT audience", value: audiences.join(", ") }]),
          ...(clients.length === 0 ? [] : [{ label: "JWT client", value: clients.join(", ") }]),
        ],
        unknown: false,
      });
    }
    return callers;
  }
  if (gateway.callers?.evaluation === "open") {
    if (gateway.authorizerType === "AWS_IAM") {
      return [{
        id: "gateway-caller:any-iam-principal",
        title: ANY_IAM_PRINCIPAL,
        sub: "",
        facts: [{ label: "Named in the report", value: "No" }],
        unknown: false,
      }];
    }
    if (gateway.authorizerType === "NONE") {
      return [{
        id: "gateway-caller:unauthenticated",
        title: "Unauthenticated caller",
        sub: "",
        facts: [{ label: "Authentication", value: "None" }],
        unknown: false,
      }];
    }
  }
  if (gateway.callers === undefined) return [];
  return [{
    id: `gateway-caller:unknown:${gateway.gatewayArn}`,
    title: "Unknown",
    sub: `Who may enter ${gateway.name}`,
    facts: [{ label: "Caller evidence", value: "The report could not name who may enter this gateway" }],
    unknown: true,
  }];
}

// Who can call the agent, in plain words, from the reported evaluation. Evaluations added later read as not known.
function whoCanCall(callers: NonNullable<InventoryRuntime["callers"]>): string {
  switch (callers.evaluation) {
    case "listed":
      return callers.principals.length === 0
        ? "No one"
        : `Only ${callers.principals.map((caller) => principalName(caller.principalArn)).join(", ")}`;
    case "open": return ANY_IAM_PRINCIPAL;
    case "tokenOnly": return ANY_TOKEN_HOLDER;
    default: return "Not known";
  }
}

// The callers that reach the agent without passing a gateway: each listed principal that is not an entry gateway's
// role, or one stand-in for an open or token-only agent. Open callers are never listed.
function directCallers(runtime: InventoryRuntime): Array<{ id: string; title: string; sub: string; fact: MapFact }> {
  switch (runtime.callers?.evaluation) {
    case "listed":
      return runtime.callers.principals
        .filter((caller) => caller.route !== "entryGateway")
        .map((caller) => ({
          id: `caller:${caller.principalArn}`,
          title: principalName(caller.principalArn),
          sub: caller.principalArn,
          fact: { label: "Principal", value: caller.principalArn },
        }));
    // A stand-in has no second line: its title is a sentence and takes the card's two lines.
    case "open": return [{ id: "caller:any-iam-principal", title: ANY_IAM_PRINCIPAL, sub: "", fact: { label: "Named in the report", value: "No" } }];
    case "tokenOnly": return [{ id: "caller:any-token-holder", title: ANY_TOKEN_HOLDER, sub: "", fact: { label: "Named in the report", value: "No" } }];
    default: return [];
  }
}

// Which tool gateways the agent's configuration names. A Governor that reports callers also reports these, so
// with callers present and no gateway named, that is said plainly; an older report gets no row at all.
function toolGatewayText(runtime: InventoryRuntime, named: string[]): string | undefined {
  const outside = (runtime.toolGatewayArns ?? []).length - named.length;
  const parts = [...named, ...(outside > 0 ? [outside === 1 ? "a gateway not in this report" : `${outside} gateways not in this report`] : [])];
  if (parts.length > 0) return parts.join(", ");
  return runtime.callers === undefined ? undefined : "None stated in its configuration";
}

function runtimeNode(view: BackendInventoryView, runtime: InventoryRuntime, reachedThrough: string[], toolGateways: string[]): BackendMapNode {
  const toolGatewayRow = toolGatewayText(runtime, toolGateways);
  const reportedGaps = runtime.governanceGaps ?? [];
  const governanceGaps = reportedGaps.flatMap((gap) => gap.summary === undefined ? [] : [gap.summary]);
  const references = new Set([
    runtime.agentRuntimeArn,
    ...(runtime.workloadIdentityArn === undefined ? [] : [runtime.workloadIdentityArn]),
    ...(runtime.endpoints ?? []).map((endpoint) => endpoint.agentRuntimeEndpointArn),
  ]);
  const findings = matchingFindings(view, references);
  const gaps = [...new Set([...governanceGaps, ...findings.map((finding) => findingTitle(finding.code))])];
  const coverage = coverageChip(runtime.governanceState);
  return {
    id: runtime.agentRuntimeArn,
    kind: "agent",
    column: "agents",
    title: runtime.agentRuntimeName ?? runtime.agentRuntimeId,
    sub: runtime.agentRuntimeId,
    chips: [
      coverage,
      ...(governanceGaps.length === 0 ? [] : [{ label: plural(governanceGaps.length, "gap"), tone: "high" } as Chip]),
    ],
    gap: gaps.length > 0,
    facts: [
      { label: "Runtime", value: runtime.agentRuntimeId },
      { label: "Status", value: value(runtime.status) },
      { label: "Coverage", value: coverage.label },
      { label: "Reached through", value: reachedThrough.join(", ") || "No entry gateway reported" },
      ...(runtime.callers === undefined ? [] : [{ label: "Who can call", value: whoCanCall(runtime.callers) }]),
      ...(toolGatewayRow === undefined ? [] : [{ label: "Calls tools through", value: toolGatewayRow }]),
    ],
    gaps,
    plans: governancePlansForResource(
      view.inventory,
      "runtime",
      runtime.agentRuntimeArn,
      reportedGaps.map((gap) => gap.kind),
      findings,
    ),
    href: `/agents/${encodeURIComponent(runtime.agentRuntimeArn)}`,
  };
}

function harnessEndpointText(endpoint: InventoryHarness["endpoints"][number]): string {
  const version = endpoint.liveVersion !== undefined && endpoint.targetVersion !== undefined
    ? endpoint.liveVersion === endpoint.targetVersion
      ? endpoint.liveVersion
      : `${endpoint.liveVersion} → ${endpoint.targetVersion}`
    : endpoint.liveVersion ?? endpoint.targetVersion ?? value(endpoint.status);
  return `${endpoint.name}: ${version}`;
}

function harnessNode(
  view: BackendInventoryView,
  harness: InventoryHarness,
  reachedThrough: string[],
  environmentRuntime: InventoryRuntime | undefined,
): BackendMapNode {
  const references = new Set([
    harness.harnessArn,
    harness.executionRoleArn,
    ...(harness.environment?.runtimeArn === undefined ? [] : [harness.environment.runtimeArn]),
    ...(environmentRuntime?.workloadIdentityArn === undefined ? [] : [environmentRuntime.workloadIdentityArn]),
    ...(environmentRuntime?.endpoints ?? []).map((endpoint) => endpoint.agentRuntimeEndpointArn),
    ...harness.endpoints.map((endpoint) => endpoint.harnessEndpointArn),
    ...harness.tools.flatMap((tool) => tool.resourceArn === undefined ? [] : [tool.resourceArn]),
    ...(harness.memory?.memoryArn === undefined ? [] : [harness.memory.memoryArn]),
    ...harness.hooks.flatMap((hook) => hook.targetArn === undefined ? [] : [hook.targetArn]),
  ]);
  const reportedGaps = environmentRuntime?.governanceGaps ?? [];
  const governanceGaps = reportedGaps
    .flatMap((gap) => gap.summary === undefined ? [] : [gap.summary]);
  const findings = matchingFindings(view, references);
  const gaps = [...new Set([...governanceGaps, ...findings.map((finding) => findingTitle(finding.code))])];
  return {
    id: harness.harnessArn,
    kind: "agent",
    column: "agents",
    title: harness.harnessName,
    sub: `Managed harness · ${harness.harnessId}`,
    chips: [
      statusChip(harness.status),
      ...(gaps.length === 0 ? [] : [{ label: plural(gaps.length, "gap"), tone: "high" } as Chip]),
    ],
    gap: gaps.length > 0,
    facts: [
      { label: "Agent type", value: "Managed harness" },
      { label: "Harness ID", value: harness.harnessId },
      { label: "Status", value: value(harness.status) },
      { label: "Version", value: value(harness.harnessVersion) },
      { label: "Execution role", value: harness.executionRoleArn },
      ...(harness.model === undefined ? [] : [{ label: "Model", value: `${harnessLabel(harness.model.provider)} · ${harness.model.modelId}` }]),
      ...(harness.environment === undefined ? [] : [{
        label: "Environment runtime",
        value: [harness.environment.runtimeName, harness.environment.runtimeId].filter((part) => part !== undefined).join(" · ") || harnessLabel(harness.environment.type),
      }]),
      { label: "Reached through", value: reachedThrough.join(", ") || "No entry gateway reported" },
      { label: "Endpoints", value: harness.endpoints.map(harnessEndpointText).join(", ") || "None reported" },
      { label: "Versions", value: harness.versions.map((version) => version.harnessVersion).join(", ") || "None reported" },
      { label: "Tools", value: harness.tools.map((tool) => `${harnessLabel(tool.type)}${tool.name === undefined ? "" : ` ${tool.name}`}`).join(", ") || "None reported" },
      ...(harness.memory === undefined ? [] : [{ label: "Memory", value: `${harnessLabel(harness.memory.type)}${harness.memory.memoryArn === undefined ? "" : ` · ${harness.memory.memoryArn}`}` }]),
      { label: "Hooks", value: harness.hooks.map((hook) => `${harnessLabel(hook.event)}${hook.name === undefined ? "" : ` ${hook.name}`} → ${harnessLabel(hook.targetType)}`).join(", ") || "None reported" },
    ],
    gaps,
    plans: governancePlansForResource(
      view.inventory,
      "harness",
      harness.harnessArn,
      reportedGaps.map((gap) => gap.kind),
      findings,
    ),
  };
}

function dependencyNode(id: string, title: string, sub: string, facts: MapFact[]): BackendMapNode {
  return {
    id,
    kind: "dependency",
    column: "dependencies",
    title,
    sub,
    chips: [],
    gap: false,
    facts,
    gaps: [],
  };
}

export function buildBackendMapModel(view: BackendInventoryView): BackendMapModel {
  const mapColumns = columns();
  const nodes: BackendMapNode[] = [];
  const edges: BackendMapEdge[] = [];
  const harnesses = view.inventory.harnesses ?? [];
  const runtimes = new Map(view.inventory.runtimes.map((runtime) => [runtime.agentRuntimeArn, runtime]));
  const harnessesByRuntime = new Map<string, InventoryHarness[]>();
  for (const harness of harnesses) {
    const runtimeArn = harness.environment?.runtimeArn;
    if (runtimeArn === undefined) continue;
    const list = harnessesByRuntime.get(runtimeArn) ?? [];
    list.push(harness);
    harnessesByRuntime.set(runtimeArn, list);
  }
  const reachedThrough = new Map<string, string[]>();
  const entryGateways = view.inventory.gateways.filter((gateway) => gatewayRole(gateway) === "Entry");

  for (const gateway of view.inventory.gateways) {
    const entry = gatewayRole(gateway) === "Entry";
    nodes.push(gatewayNode(view, gateway, entry));
    for (const target of gateway.targets) {
      const runtimeArn = target.detail?.runtimeArn;
      if (runtimeArn !== undefined && runtimes.has(runtimeArn)) {
        const tone = targetEdgeTone(view.inventory, gateway);
        const managedHarnesses = harnessesByRuntime.get(runtimeArn) ?? [];
        // An entry route to a harness's environment runtime is not a start route to the harness itself.
        if (managedHarnesses.length === 0) {
          const list = reachedThrough.get(runtimeArn) ?? [];
          list.push(gateway.name);
          reachedThrough.set(runtimeArn, list);
          if (tone !== undefined) edges.push({ id: edgeId(gateway.gatewayArn, runtimeArn), source: gateway.gatewayArn, target: runtimeArn, tone });
        }
        continue;
      }

      const id = `${gateway.gatewayArn}/target/${target.targetId}`;
      const check = targetCheckChip(view.inventory, gateway);
      const gatewayGaps = findingGaps(view, new Set([gateway.gatewayArn]));
      const targetGaps = findingGaps(view, new Set([target.targetId, id]));
      const gaps = [...new Set([...gatewayGaps, ...targetGaps])];
      nodes.push({
        id,
        kind: "tool-target",
        column: "tool-targets",
        title: target.name,
        sub: [targetTypeText(target.targetType), targetToolsText(target)].filter((part) => part !== undefined).join(" · "),
        chips: [statusChip(target.status), ...(check === undefined ? [] : [check])],
        gap: gaps.length > 0 || check?.tone === "warn",
        facts: [
          { label: "Behind", value: gateway.name },
          { label: "Type", value: targetTypeText(target.targetType) },
          { label: "Tools", value: targetToolsText(target) ?? "Not counted" },
          { label: "Status", value: value(target.status) },
          ...(check === undefined ? [] : [{ label: "Calls", value: check.label }]),
        ],
        gaps,
      });
      const tone = targetEdgeTone(view.inventory, gateway);
      if (tone !== undefined) edges.push({ id: edgeId(gateway.gatewayArn, id), source: gateway.gatewayArn, target: id, tone });
    }
  }

  const visibleRuntimes = view.inventory.runtimes.filter((runtime) => !harnessesByRuntime.has(runtime.agentRuntimeArn));
  if (entryGateways.length === 0 && visibleRuntimes.length + harnesses.length > 0) {
    const id = "missing-entry-gateway";
    nodes.unshift({
      id,
      kind: "missing-entry",
      column: "entry-gateways",
      title: "No entry gateway",
      sub: "No reported route to these agents",
      chips: [{ label: "Gap", tone: "high" }],
      gap: true,
      facts: [{ label: "Effect", value: "No entry gateway was reported for this backend" }],
      gaps: ["No entry gateway was reported."],
    });
  }

  const gateways = new Map(view.inventory.gateways.map((gateway) => [gateway.gatewayArn, gateway]));
  const callerNodes = new Map<string, BackendMapNode>();
  for (const gateway of entryGateways) {
    for (const caller of inboundGatewayCallers(gateway)) {
      const node = callerNodes.get(caller.id) ?? {
        id: caller.id,
        kind: "caller" as const,
        column: "callers" as const,
        title: caller.title,
        sub: caller.sub,
        chips: [{ label: caller.unknown ? "Unknown" : "Through gateway", tone: caller.unknown ? "mute" : "good" } as Chip],
        gap: false,
        facts: [{ label: "Route", value: "Calls through a reported entry gateway" }, ...caller.facts],
        gaps: [],
      };
      callerNodes.set(caller.id, node);
      edges.push({
        id: edgeId(caller.id, gateway.gatewayArn),
        source: caller.id,
        target: gateway.gatewayArn,
        tone: caller.unknown ? "unchecked" : "checked",
      });
    }
  }
  for (const runtime of visibleRuntimes) {
    const toolGateways = (runtime.toolGatewayArns ?? []).flatMap((arn) => gateways.get(arn) ?? []);
    nodes.push(runtimeNode(view, runtime, reachedThrough.get(runtime.agentRuntimeArn) ?? [], toolGateways.map((gateway) => gateway.name)));
    for (const caller of directCallers(runtime)) {
      const node = callerNodes.get(caller.id) ?? {
        id: caller.id,
        kind: "caller" as const,
        column: "callers" as const,
        title: caller.title,
        sub: caller.sub,
        chips: [{ label: "Direct", tone: "warn" } as Chip],
        gap: true,
        facts: [{ label: "Route", value: "Calls the agent directly, without passing an entry gateway" }, caller.fact],
        gaps: [],
      };
      callerNodes.set(caller.id, node);
      edges.push({ id: edgeId(caller.id, runtime.agentRuntimeArn), source: caller.id, target: runtime.agentRuntimeArn, tone: "bypass" });
    }
    for (const gateway of toolGateways) {
      const tone = targetEdgeTone(view.inventory, gateway);
      if (tone !== undefined) edges.push({ id: edgeId(runtime.agentRuntimeArn, gateway.gatewayArn), source: runtime.agentRuntimeArn, target: gateway.gatewayArn, tone });
    }
  }

  const dependencies = new Map<string, BackendMapNode>();
  const addDependency = (node: BackendMapNode) => {
    if (!dependencies.has(node.id)) dependencies.set(node.id, node);
  };
  const linkDependency = (harnessArn: string, node: BackendMapNode) => {
    addDependency(node);
    edges.push({ id: edgeId(harnessArn, node.id), source: harnessArn, target: node.id, tone: "checked" });
  };
  for (const harness of harnesses) {
    const callerId = `harness-caller:${harness.harnessArn}`;
    callerNodes.set(callerId, {
      id: callerId,
      kind: "caller",
      column: "callers",
      title: "Harness starters",
      sub: harness.harnessName,
      chips: [{ label: "Not checked", tone: "warn" }],
      gap: true,
      facts: [
        { label: "Route", value: "Starts the harness without passing an entry gateway" },
        { label: "Evidence", value: "Managed harness starts have no reported admission boundary" },
      ],
      gaps: ["Harness starts bypass admission."],
    });
    edges.push({ id: edgeId(callerId, harness.harnessArn), source: callerId, target: harness.harnessArn, tone: "bypass" });
    const environmentRuntime = harness.environment?.runtimeArn === undefined
      ? undefined
      : runtimes.get(harness.environment.runtimeArn);
    nodes.push(harnessNode(view, harness, reachedThrough.get(harness.harnessArn) ?? [], environmentRuntime));
    if (harness.model !== undefined) {
      const id = `harness-model:${harness.model.provider}:${harness.model.modelId}`;
      linkDependency(harness.harnessArn, dependencyNode(id, harness.model.modelId, "Model", [
        { label: "Provider", value: harnessLabel(harness.model.provider) },
        { label: "Model ID", value: harness.model.modelId },
        ...(harness.model.endpointHost === undefined ? [] : [{ label: "Endpoint host", value: harness.model.endpointHost }]),
      ]));
    }
    linkDependency(harness.harnessArn, dependencyNode(
      harness.executionRoleArn,
      principalName(harness.executionRoleArn),
      "Execution role",
      [{ label: "ARN", value: harness.executionRoleArn }],
    ));
    if (harness.environment !== undefined) {
      const environmentId = harness.environment.runtimeArn
        ?? (harness.environment.runtimeId === undefined ? undefined : `harness-runtime:${harness.environment.runtimeId}`);
      if (environmentId !== undefined) {
        const runtime = harness.environment.runtimeArn === undefined ? undefined : runtimes.get(harness.environment.runtimeArn);
        linkDependency(harness.harnessArn, dependencyNode(
          environmentId,
          harness.environment.runtimeName ?? harness.environment.runtimeId ?? principalName(environmentId),
          "Environment runtime",
          [
            { label: "Type", value: harnessLabel(harness.environment.type) },
            ...(harness.environment.runtimeArn === undefined ? [] : [{ label: "ARN", value: harness.environment.runtimeArn }]),
            ...(harness.environment.runtimeId === undefined ? [] : [{ label: "Runtime ID", value: harness.environment.runtimeId }]),
            ...(runtime?.status === undefined ? [] : [{ label: "Status", value: runtime.status }]),
          ],
        ));
      }
    }
    for (const tool of harness.tools) {
      if (tool.type === "AGENTCORE_GATEWAY" && tool.resourceArn !== undefined && gateways.has(tool.resourceArn)) {
        edges.push({
          id: edgeId(harness.harnessArn, tool.resourceArn),
          source: harness.harnessArn,
          target: tool.resourceArn,
          tone: "checked",
          route: "tool-path",
        });
        continue;
      }
      const id = tool.resourceArn
        ?? (tool.endpointHost === undefined
          ? tool.name === undefined ? undefined : `harness-inline:${harness.harnessArn}:${tool.name}`
          : `remote-mcp:${tool.endpointHost}`);
      if (id === undefined) continue;
      linkDependency(harness.harnessArn, dependencyNode(
        id,
        tool.name ?? tool.endpointHost ?? principalName(id),
        harnessLabel(tool.type),
        [
          { label: "Type", value: harnessLabel(tool.type) },
          ...(tool.resourceArn === undefined ? [] : [{ label: "ARN", value: tool.resourceArn }]),
          ...(tool.endpointHost === undefined ? [] : [{ label: "Endpoint host", value: tool.endpointHost }]),
        ],
      ));
    }
    if (harness.memory?.memoryArn !== undefined) {
      linkDependency(harness.harnessArn, dependencyNode(
        harness.memory.memoryArn,
        principalName(harness.memory.memoryArn),
        "Memory",
        [{ label: "Type", value: harnessLabel(harness.memory.type) }, { label: "ARN", value: harness.memory.memoryArn }],
      ));
    }
    for (const hook of harness.hooks) {
      if (hook.targetArn === undefined) continue;
      linkDependency(harness.harnessArn, dependencyNode(
        hook.targetArn,
        hook.name ?? principalName(hook.targetArn),
        `${harnessLabel(hook.targetType)} hook`,
        [
          { label: "Event", value: harnessLabel(hook.event) },
          { label: "Target type", value: harnessLabel(hook.targetType) },
          { label: "Target ARN", value: hook.targetArn },
        ],
      ));
    }
  }
  if (dependencies.size > 0) {
    mapColumns.splice(mapColumns.findIndex((column) => column.id === "agents") + 1, 0, {
      id: "dependencies",
      label: "Dependencies",
      nodeIds: [],
    });
    nodes.push(...dependencies.values());
  }
  // The Callers column appears only when a report names a direct caller, so older reports render as before.
  if (callerNodes.size > 0) {
    mapColumns.unshift({ id: "callers", label: "Callers", nodeIds: [] });
    nodes.unshift(...callerNodes.values());
  }

  const nodeById = Object.fromEntries(nodes.map((node) => [node.id, node]));
  for (const node of nodes) mapColumns.find((column) => column.id === node.column)!.nodeIds.push(node.id);
  return { columns: mapColumns, nodes, edges, nodeById };
}

export function connectedNodeIds(start: string, edges: readonly BackendMapEdge[]): Set<string> {
  const seen = new Set([start]);
  const pending = [start];
  while (pending.length > 0) {
    const current = pending.shift()!;
    for (const edge of edges) {
      const next = edge.source === current ? edge.target : edge.target === current ? edge.source : undefined;
      if (next === undefined || seen.has(next)) continue;
      seen.add(next);
      pending.push(next);
    }
  }
  return seen;
}
