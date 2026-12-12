// Display logic for one backend's page: its latest inventory report and its scans. The API shapes are open:
// fields and values added later are ignored or shown as they are, and nothing absent is filled in.

export type Tone = "good" | "warn" | "bad" | "high" | "mute" | "info" | "hu";
export interface Chip { label: string; tone: Tone }
const INVENTORY_ACRONYMS: Record<string, string> = {
  api: "API",
  arn: "ARN",
  iam: "IAM",
  id: "ID",
  jwt: "JWT",
  mcp: "MCP",
  url: "URL",
};

export function inventoryText(value: string): string {
  const spaced = value
    .replaceAll(/([A-Z]+)([A-Z][a-z])/gu, "$1 $2")
    .replaceAll(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replaceAll(/[_-]+/gu, " ")
    .toLowerCase();
  const words = spaced.split(" ").map((word) => INVENTORY_ACRONYMS[word] ?? word).join(" ");
  return `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;
}

export interface InventoryRuntime {
  agentRuntimeArn: string;
  agentRuntimeId: string;
  agentRuntimeName?: string;
  status?: string;
  workloadIdentityArn?: string;
  endpoints?: Array<{ agentRuntimeEndpointArn: string; id?: string; name?: string; status?: string }>;
  governanceState?: string;
  governanceGaps?: Array<{ kind?: string; summary?: string }>;
  executionRoleArn?: string;
  // Where the runtime's model calls go: its Governor reports endpoints, the control plane sets the route.
  inference?: { endpoints: Array<{ variableName: string; host?: string }>; route?: string };
  // Who may invoke the runtime, as far as its authorizer and resource policy state it. Absent from older reports.
  callers?: { evaluation: string; principals: Array<{ principalArn: string; route: string; gatewayArn?: string }> };
  // The gateways the runtime's configuration points at. Absent when none is stated there, and from older reports.
  toolGatewayArns?: string[];
}

export interface RoleInferenceAccess {
  executionRoleArn: string;
  resources: Array<{ effect: string; resourceType: string; resourceId: string; resourceArn?: string; actions?: string[] }>;
}

export interface InventoryHarness {
  harnessArn: string;
  harnessId: string;
  harnessName: string;
  harnessVersion?: string;
  status?: string;
  executionRoleArn: string;
  model?: { provider: string; modelId: string; endpointHost?: string };
  environment?: { type: string; runtimeArn?: string; runtimeId?: string; runtimeName?: string };
  endpoints: Array<{
    harnessEndpointArn: string;
    name: string;
    status?: string;
    liveVersion?: string;
    targetVersion?: string;
  }>;
  versions: Array<{ harnessVersion: string; status?: string }>;
  tools: Array<{ type: string; name?: string; resourceArn?: string; endpointHost?: string }>;
  memory?: { type: string; memoryArn?: string };
  hooks: Array<{ event: string; name?: string; targetType: string; targetArn?: string }>;
}

export interface InventoryGatewayTarget {
  targetId: string;
  name: string;
  status?: string;
  targetType?: string;
  detail?: { kind?: string; runtimeArn?: string };
  // Counted only from inline tool definitions; absent when discovery couldn't count them.
  toolCount?: number;
}

export interface InventoryGatewayInterceptorSlot {
  classification: string;
  functionName?: string;
  lambdaArn?: string;
  reason?: string;
}

export interface InventoryGateway {
  gatewayArn: string;
  gatewayId: string;
  name: string;
  status?: string;
  authorizerType?: string;
  // Who may enter the gateway, from its inbound authorizer and resource policy. Absent from older reports.
  callers?: { evaluation: string; subjects: Array<{ kind: string; value: string }> };
  targets: InventoryGatewayTarget[];
  interceptors?: unknown[];
  // A Governor's safe projection of the two gateway interceptor positions. Absent from older reports.
  interceptorSlots?: {
    request: InventoryGatewayInterceptorSlot;
    response: InventoryGatewayInterceptorSlot;
  };
  policyEngine?: { arn: string; mode?: string };
  workloadIdentityArn?: string;
}

export interface GovernanceCapability {
  name: string;
  status: string;
  note?: string;
}

export interface GovernanceNode {
  id: string;
  role: string;
  displayName: string;
  nativeKind: string;
  status?: string;
  identity?: { mode: string; note: string };
  control?: { state: string; note?: string };
  nativeRef?: string;
  nativeDetail?: Record<string, unknown>;
}

export interface GovernanceEdge {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  relation: string;
  governance: { state: string; checkNodeId?: string; note?: string };
  detail?: Record<string, unknown>;
}

// A step form or check: kind is open (cli, terraform, policy, console, note, or one added later).
export interface FixEntry {
  kind: string;
  text: string;
}

export interface FixDetail {
  actor: { kind: string; text: string };
  before?: string;
  playbook: Array<FixEntry & { title: string }>;
  verify?: FixEntry;
  undo?: FixEntry;
}

export interface NeutralFinding {
  code: string;
  severity: string;
  state?: string;
  summary: string;
  capability: string;
  nodeIds: string[];
  fix: string;
  fixDetail?: FixDetail;
  evidence: Record<string, unknown>;
}

export interface GovernanceGraph {
  backend: { type: string; name: string };
  capabilities: GovernanceCapability[];
  nodes: GovernanceNode[];
  edges: GovernanceEdge[];
  findings: NeutralFinding[];
}

export interface AgentInstances {
  status: string;
  note?: string;
  items: GovernanceNode[];
}

export function agentInstances(graph: GovernanceGraph, agentId: string): AgentInstances {
  const capability = graph.capabilities.find(({ name }) => name === "instanceInventory");
  if (capability?.status !== "supported") {
    return {
      status: capability?.status ?? "notReported",
      ...(capability?.note === undefined ? {} : { note: capability.note }),
      items: [],
    };
  }
  const instanceIds = new Set(graph.edges
    .filter((edge) => edge.relation === "instanceOf" && edge.targetNodeId === agentId)
    .map((edge) => edge.sourceNodeId));
  return {
    status: "supported",
    ...(capability.note === undefined ? {} : { note: capability.note }),
    items: graph.nodes.filter((node) => node.role === "instance" && instanceIds.has(node.id)),
  };
}

export interface BackendInventoryView {
  backendId: string;
  reportedAt: string;
  source: string;
  requestId?: string | undefined;
  // The recent reports, newest first, with what each found. Absent from APIs that predate it.
  reports?: InventoryReport[];
  inventory: {
    graph?: GovernanceGraph;
    graphStatus?: {
      status: string;
      reason?: string;
      validationError?: { kind: string; referenceId: string };
    };
    runtimes: InventoryRuntime[];
    // Absent means the Governor version did not report harnesses; an empty array means it read none.
    harnesses?: InventoryHarness[];
    gateways: InventoryGateway[];
    findings: Array<{ topic?: string; code?: string; resourceRef: string; evidence?: unknown }>;
    inferenceAccess?: RoleInferenceAccess[];
  };
}

export interface InventoryReport {
  reportedAt: string;
  source: string;
  requestId?: string;
  runtimeCount?: number;
  gatewayCount?: number;
  findingCount?: number;
}

export interface DiscoveryRequestItem {
  requestId: string;
  status: string;
  createdAt?: string;
  failureReason?: string;
  inventoryReportedAt?: string;
}

// How long the page follows a requested scan before it stops waiting for it. A Governor collects requests every
// few minutes, so a request older than this has most likely not been picked up; the button must not stay disabled
// for ever because of it.
export const SCAN_WAIT_MINUTES = 15;

// The requested scan the page should show as in progress, if any: the newest one that is queued or running and
// was asked for recently.
export function activeScan(requests: readonly DiscoveryRequestItem[], now: number): string | undefined {
  return requests
    .filter((request) =>
      (request.status === "pending" || request.status === "running") &&
      request.createdAt !== undefined &&
      now - Date.parse(request.createdAt) < SCAN_WAIT_MINUTES * 60_000)
    .sort((left, right) => Date.parse(right.createdAt!) - Date.parse(left.createdAt!))[0]?.requestId;
}

export type ScanOutcome = { kind: "scanning" } | { kind: "finished" } | { kind: "failed"; message: string };

// What a scan's reported progress means for the Scan now button.
export function scanOutcome(progress: { status: string; failureReason?: string }): ScanOutcome {
  if (progress.status === "pending" || progress.status === "running") return { kind: "scanning" };
  if (progress.status === "failed") {
    return { kind: "failed", message: `The scan failed. ${progress.failureReason ?? ""}`.trim() };
  }
  return { kind: "finished" };
}

export type BackendTab = "map" | "inventory" | "findings" | "governor";

const BACKEND_TABS: readonly BackendTab[] = ["map", "inventory", "findings", "governor"];

// The prototype opens a backend on its Map.
export function backendTab(value: string | string[] | undefined): BackendTab {
  return BACKEND_TABS.find((tab) => tab === value) ?? "map";
}

// The Governor's own coverage states (its discovery assessment): entry first, then tools, then the rest.
export function coverageChip(state: string | undefined): Chip {
  switch (state) {
    case undefined: return { label: "Not reported", tone: "mute" };
    case "ungoverned": return { label: "Not governed", tone: "warn" };
    case "closed": return { label: "Entry governed", tone: "info" };
    case "governed-tools": return { label: "Entry and tools governed", tone: "hu" };
    case "governed": return { label: "Governed", tone: "good" };
    default: return { label: state, tone: "mute" };
  }
}

export function statusChip(status: string | undefined): Chip {
  if (status === "READY") return { label: "Ready", tone: "good" };
  if (status === "FAILED") return { label: "Failed", tone: "bad" };
  return { label: status === undefined ? "Not reported" : inventoryText(status), tone: "mute" };
}

// The Governor's rule: a gateway with a target that routes to an agent runtime is that agent's entry.
export function gatewayRole(gateway: InventoryGateway): "Entry" | "Tools" {
  return gateway.targets.some((target) => target.detail?.runtimeArn !== undefined) ? "Entry" : "Tools";
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

// AgentCore's gateway authorizer types, in plain words; others are shown as they are.
const AUTHORIZERS: Record<string, string> = {
  NONE: "No sign-in check",
  CUSTOM_JWT: "Token sign-in",
  AWS_IAM: "AWS IAM sign-in",
  AUTHENTICATE_ONLY: "Sign-in only",
};

export function authorizerText(type: string): string {
  return AUTHORIZERS[type] ?? type;
}

// AgentCore's gateway target types, in plain words; others are shown as they are.
const TARGET_TYPES: Record<string, string> = {
  AGENTCORE_RUNTIME: "Agent runtime",
  API_GATEWAY: "API Gateway",
  CONNECTOR: "Connector",
  HTTP_CONNECTOR: "HTTP connector",
  LAMBDA: "Lambda function",
  MCP_SERVER: "MCP server",
  OPEN_API_SCHEMA: "OpenAPI",
  PASSTHROUGH: "HTTP endpoint",
  PROVIDER: "Model provider",
  SMITHY_MODEL: "Smithy model",
  UNSPECIFIED: "Type not reported",
};

export function targetTypeText(type: string | undefined): string {
  return type === undefined ? "Type not reported" : TARGET_TYPES[type] ?? type;
}

export function gatewayConfiguration(gateway: InventoryGateway): string {
  const interceptors = gateway.interceptors?.length ?? 0;
  return [
    ...(gateway.authorizerType === undefined ? [] : [authorizerText(gateway.authorizerType)]),
    plural(gateway.targets.length, "target"),
    interceptors === 0 ? "no interceptor" : plural(interceptors, "interceptor"),
    ...(gateway.policyEngine === undefined ? [] : [`policy engine ${gateway.policyEngine.mode ?? "attached"}`]),
  ].join(" · ");
}

export function interceptorSlotText(slot: InventoryGatewayInterceptorSlot): string {
  const classification = slot.classification === "empty"
    ? "Empty"
    : slot.classification === "hypershell"
      ? "HyperShell check"
      : slot.classification === "customer"
        ? "Your own function"
        : "Unknown";
  return slot.functionName === undefined || slot.classification === "empty"
    ? classification
    : `${classification} · ${slot.functionName}`;
}

// The same references the API uses for one agent's findings: its runtime, identity and endpoints, and the
// gateways and gateway targets that route to it.
export function openFindingCount(inventory: BackendInventoryView["inventory"], runtime: InventoryRuntime): number {
  const references = new Set<string>([
    runtime.agentRuntimeArn,
    ...(runtime.workloadIdentityArn === undefined ? [] : [runtime.workloadIdentityArn]),
    ...(runtime.endpoints ?? []).map((endpoint) => endpoint.agentRuntimeEndpointArn),
  ]);
  for (const gateway of inventory.gateways) {
    const targets = gateway.targets.filter((target) => target.detail?.runtimeArn === runtime.agentRuntimeArn);
    if (targets.length === 0) continue;
    references.add(gateway.gatewayArn);
    if (gateway.workloadIdentityArn !== undefined) references.add(gateway.workloadIdentityArn);
    if (gateway.policyEngine !== undefined) references.add(gateway.policyEngine.arn);
    for (const target of targets) {
      references.add(target.targetId);
      references.add(`${gateway.gatewayArn}/target/${target.targetId}`);
    }
  }
  return inventory.findings.filter((finding) => references.has(finding.resourceRef)).length;
}

export function inventoryCount(inventory: BackendInventoryView["inventory"]): number | undefined {
  if (inventory.graphStatus?.status === "reported") return inventory.graph?.nodes.length ?? 0;
  return inventory.runtimes.length + (inventory.harnesses?.length ?? 0) + inventory.gateways.length;
}

export function reportedFindingCount(inventory: BackendInventoryView["inventory"]): number | undefined {
  if (inventory.graphStatus?.status === "reported") return inventory.graph?.findings.length ?? 0;
  return inventory.findings.length === 0 ? undefined : inventory.findings.length;
}

export function graphNotReportedText(_inventory: BackendInventoryView["inventory"]): string {
  return "No data";
}

export interface ScanRow { when: string; trigger: string; result: Chip; detail: string }

function requestResult(status: string): Chip {
  switch (status) {
    case "pending": return { label: "Queued", tone: "mute" };
    case "running": return { label: "Running", tone: "info" };
    case "done": return { label: "Completed", tone: "good" };
    case "failed": return { label: "Failed", tone: "bad" };
    default: return { label: status, tone: "mute" };
  }
}

function found(report: Pick<InventoryReport, "runtimeCount" | "gatewayCount">): string {
  return report.runtimeCount === undefined || report.gatewayCount === undefined
    ? "No data"
    : `${plural(report.runtimeCount, "runtime")}, ${plural(report.gatewayCount, "gateway")}`;
}

function triggerText(source: string): string {
  return source === "scheduled" ? "Schedule" : source === "requested" ? "Requested" : source;
}

// Each requested discovery is one row, with what its report found. Reports that answer no listed request (scheduled
// scans) get rows of their own. The recent reports come from the inventory read; an API that predates them sends only
// the latest report.
export function scanRows(latest: BackendInventoryView | undefined, requests: DiscoveryRequestItem[]): ScanRow[] {
  const latestGraph = latest?.inventory.graphStatus?.status === "reported" ? latest.inventory.graph : undefined;
  const reports: InventoryReport[] = latest === undefined ? [] : latest.reports ?? [{
    reportedAt: latest.reportedAt,
    source: latest.source,
    ...(latest.requestId === undefined ? {} : { requestId: latest.requestId }),
    ...(latestGraph === undefined ? {} : {
      runtimeCount: latestGraph.nodes.filter((node) => node.role === "agent").length,
      gatewayCount: latestGraph.nodes.filter((node) => node.role === "entry" || node.role === "toolGateway").length,
      findingCount: latestGraph.findings.length,
    }),
  }];
  const answering = (requestId: string) =>
    reports.find((report) => report.source === "requested" && report.requestId === requestId);
  const rows: ScanRow[] = requests.map((request) => {
    const report = answering(request.requestId);
    return {
      when: request.createdAt ?? request.inventoryReportedAt ?? "",
      trigger: "Requested",
      result: requestResult(request.status),
      detail: request.status === "failed"
        ? request.failureReason ?? ""
        : report === undefined ? "" : found(report),
    };
  });
  for (const report of reports) {
    if (report.requestId !== undefined && requests.some((request) => request.requestId === report.requestId)) continue;
    rows.push({
      when: report.reportedAt,
      trigger: triggerText(report.source),
      result: { label: "Completed", tone: "good" },
      detail: found(report),
    });
  }
  return rows.sort((left, right) => right.when.localeCompare(left.when));
}

const BACKEND_KINDS: Readonly<Record<string, string>> = { agentcore: "Amazon Bedrock AgentCore" };

// The product a backend runs on, from the driver its Governor registered with. A kind added later shows as it is.
export function backendKindText(kind: string | undefined): string | undefined {
  return kind === undefined ? undefined : BACKEND_KINDS[kind] ?? kind;
}

const PROFILES: Readonly<Record<string, Chip>> = {
  discovery: { label: "Discovery only", tone: "info" },
  governance: { label: "Discovery and governance", tone: "good" },
};

export function profileText(profile: string | undefined): string | undefined {
  return profile === undefined ? undefined : PROFILES[profile]?.label ?? profile;
}

// The install profile the Governor last reported. Before the Governor is first heard from, it says so; a Governor
// that doesn't report its profile shows none.
export function profileChip(profile: string | undefined, heard: boolean): Chip | undefined {
  if (profile !== undefined) return PROFILES[profile] ?? { label: profile, tone: "mute" };
  return heard ? undefined : { label: "Waiting for Governor", tone: "mute" };
}

export function targetToolsText(target: InventoryGatewayTarget): string | undefined {
  return target.toolCount === undefined ? undefined : plural(target.toolCount, "tool");
}

export interface FindingGuidance {
  title: string;
  severity: Chip;
  why: string;
  whatToDo: string;
}

// The reader-facing meaning and next step for every finding the current inventory contract defines.
const FINDING_CATALOGUE: Readonly<Record<string, FindingGuidance>> = {
  "gateway.interceptor.unapproved": {
    title: "Gateway has no approved HyperShell request check",
    severity: { label: "Medium", tone: "warn" },
    why: "HyperShell's check is not in front of calls to this gateway.",
    whatToDo: "Add the approved HyperShell request check to this gateway.",
  },
  "gateway.authorizer.none": {
    title: "Gateway accepts calls with no sign-in check",
    severity: { label: "High", tone: "bad" },
    why: "Anyone who can reach this gateway can use it.",
    whatToDo: "Turn on a sign-in check (JWT or IAM), or put HyperShell's check in front.",
  },
  "runtime.resource-policy.unrestricted": {
    title: "Agent can be started outside the governed entry point",
    severity: { label: "High", tone: "bad" },
    why: "Callers can start this agent without going through the governed entry point.",
    whatToDo: "Restrict the agent's resource policy to the governed entry gateway.",
  },
  "runtime.network.public": {
    title: "Agent runtime uses public networking",
    severity: { label: "Medium", tone: "warn" },
    why: "The agent can send and receive traffic outside a private network boundary.",
    whatToDo: "Run the agent in the governed VPC and restrict its security groups.",
  },
  "runtime.network.evidence-missing": {
    title: "Agent runtime network settings weren't reported",
    severity: { label: "Low", tone: "mute" },
    why: "HyperShell cannot tell whether the agent uses a private network boundary.",
    whatToDo: "Run another scan after the runtime reports its network settings.",
  },
  "runtime.network.shared-governed-vpc": {
    title: "Governed VPC also contains ungoverned runtimes",
    severity: { label: "High", tone: "bad" },
    why: "An ungoverned runtime shares the network boundary that is meant for governed runtimes.",
    whatToDo: "Govern each reported runtime or move it out of the governed VPC.",
  },
  "connection.provisioner.network.open": {
    title: "Connection setup can reach the public internet",
    severity: { label: "High", tone: "bad" },
    why: "Connection setup can send traffic to destinations outside the governed network.",
    whatToDo: "Route setup through the governed network path and restrict outbound access.",
  },
  "gateway.policy-enforcement.log-only": {
    title: "Gateway policy engine only logs, it doesn't block",
    severity: { label: "High", tone: "bad" },
    why: "Policy violations are recorded but calls are still allowed.",
    whatToDo: "Set the gateway policy engine to enforce.",
  },
  "gateway.policy-enforcement.evidence-missing": {
    title: "Gateway policy enforcement wasn't reported",
    severity: { label: "Low", tone: "mute" },
    why: "HyperShell cannot tell whether this gateway blocks policy violations.",
    whatToDo: "Run another scan after the gateway reports its policy enforcement mode.",
  },
  "policy.enforcement.log-only": {
    title: "Policy engine only logs, it doesn't block",
    severity: { label: "High", tone: "bad" },
    why: "Policy violations are recorded but calls are still allowed.",
    whatToDo: "Set the policy engine to enforce.",
  },
  "policy.enforcement.evidence-missing": {
    title: "Policy engine enforcement wasn't reported",
    severity: { label: "Low", tone: "mute" },
    why: "HyperShell cannot tell whether this policy engine blocks violations.",
    whatToDo: "Run another scan after the policy engine reports its enforcement mode.",
  },
  "inventory.evidence-missing": {
    title: "Part of the inventory couldn't be read",
    severity: { label: "Low", tone: "mute" },
    why: "HyperShell could not assess every resource in this scan.",
    whatToDo: "Fix the reported inventory read problem and run another scan.",
  },
};

export function findingGuidance(code: string | undefined, profile: string | undefined): FindingGuidance {
  const known = code === undefined ? undefined : FINDING_CATALOGUE[code];
  const guidance = known ?? {
    title: code ?? "Unnamed finding",
    severity: { label: "Needs review", tone: "mute" },
    why: "This finding is not described by this version of HyperShell.",
    whatToDo: "Review the resource and update HyperShell for the latest guidance.",
  } satisfies FindingGuidance;
  return code === "gateway.interceptor.unapproved" && profile === "discovery"
    ? {
        ...guidance,
        whatToDo: "Expected while this backend is discovery only. Switch it to governance to put HyperShell's check in front of it.",
      }
    : guidance;
}

export function findingTitle(code: string | undefined): string {
  return findingGuidance(code, undefined).title;
}

export type GovernanceElement = "backend" | "gateway" | "runtime" | "harness" | "network" | "policy";

export interface GovernanceCommand {
  language: "shell";
  text: string;
}

export interface GovernanceStep {
  instruction: string;
  command?: GovernanceCommand;
}

export interface GovernancePlan {
  controlPlane: string;
  customer: GovernanceStep[];
  test: GovernanceStep[];
}

export interface GovernancePlanContext {
  resourceName: string;
  resourceId: string;
  resourceArn: string;
  expectedInterceptorArn?: string;
  relatedGateways?: ReadonlyArray<{ name: string; id: string; arn: string }>;
  relatedPolicies?: ReadonlyArray<{ name: string; id: string; arn: string }>;
  relatedResources?: ReadonlyArray<{ name: string; id: string; arn: string }>;
}

const APPLY: GovernanceCommand = { language: "shell", text: "terraform plan\nterraform apply" };
const gatewayNames = (gateways: GovernancePlanContext["relatedGateways"]): string =>
  gateways === undefined || gateways.length === 0
    ? "No governed gateway was reported for this item."
    : gateways.map((gateway) => `${gateway.name} (${gateway.id}, ${gateway.arn})`).join(", ");
const resourceNames = (resources: GovernancePlanContext["relatedResources"]): string =>
  resources === undefined || resources.length === 0
    ? "No affected resource was reported."
    : resources.map((resource) => `${resource.name} (${resource.id}, ${resource.arn})`).join(", ");
const policyNames = (policies: GovernancePlanContext["relatedPolicies"]): string =>
  policies === undefined || policies.length === 0
    ? "No policy engine was reported for this gateway."
    : policies.map((policy) => `${policy.name} (${policy.id}, ${policy.arn})`).join(", ");

type GovernancePlanBuilder = (context: GovernancePlanContext) => GovernancePlan;

// Definitive next steps for gaps the current Governor reports. The key is deliberately the element type plus
// the stable gap code: the same signal can require different customer work for a runtime and its managed harness.
const GOVERNANCE_PLANS: Readonly<Record<string, GovernancePlanBuilder>> = {
  "gateway:gateway.interceptor.unapproved": (context) => ({
    controlPlane: `HyperShell cannot attach its check to customer-owned gateway ${context.resourceName} (${context.resourceId}) yet. Automatic gateway updates are not available.`,
    customer: [
      context.expectedInterceptorArn === undefined
        ? {
            instruction: `The scan for gateway ${context.resourceId} did not report the expected HyperShell request-check ARN. Reapply the HyperShell governance install, then choose Scan now before changing this gateway.`,
          }
        : {
            instruction: `In AWS Console → Bedrock AgentCore → Gateways → ${context.resourceName} (${context.resourceId}) → Interceptors, add the request check ${context.expectedInterceptorArn}.`,
          },
      {
        instruction: `In the Terraform that owns gateway ${context.resourceId}, make the same request-check change, allow its execution role to invoke the reported Lambda alias, then review and apply it.`,
        command: APPLY,
      },
      {
        instruction: `Return to AWS Console → Bedrock AgentCore → Gateways → ${context.resourceName} (${context.resourceId}) → Interceptors and confirm the request check shows the reported HyperShell alias.`,
      },
    ],
    test: [
      { instruction: `Call gateway ${context.resourceId} without a HyperShell-issued run token and confirm the request is refused.` },
      { instruction: `Admit a run in HyperShell, call gateway ${context.resourceId} with its run token, and confirm the request reaches the target.` },
      { instruction: "Choose Scan now and confirm this finding disappears." },
    ],
  }),
  "gateway:gateway.authorizer.none": (context) => ({
    controlPlane: `HyperShell cannot change the customer-owned sign-in configuration for gateway ${context.resourceName} (${context.resourceId}) yet. Automatic gateway updates are not available.`,
    customer: [
      {
        instruction: `In AWS Console → Bedrock AgentCore → Gateways → ${context.resourceName} (${context.resourceId}), change the sign-in type from None to AWS IAM or to the customer identity provider's JWT configuration.`,
      },
      context.expectedInterceptorArn === undefined
        ? {
            instruction: `The scan for gateway ${context.resourceId} did not report a HyperShell request-check ARN. Reapply the governance install and choose Scan now before adding the request check.`,
          }
        : {
            instruction: `On the same gateway, add the reported HyperShell request check ${context.expectedInterceptorArn} if it is not already present.`,
          },
      {
        instruction: `Make the same sign-in and request-check changes in the Terraform that owns gateway ${context.resourceId}, then review and apply it.`,
        command: APPLY,
      },
      {
        instruction: `Return to gateway ${context.resourceId} in AWS Console and confirm its sign-in type is not None and its request check shows the reported HyperShell alias.`,
      },
    ],
    test: [
      { instruction: `Call gateway ${context.resourceId} without its required AWS or JWT identity and confirm the gateway refuses the request.` },
      { instruction: `Admit a run in HyperShell, call gateway ${context.resourceId} with the required identity and run token, and confirm the request reaches the target.` },
      { instruction: "Choose Scan now and confirm this finding disappears." },
    ],
  }),
  "runtime:entry-boundary": (context) => ({
    controlPlane: `HyperShell cannot edit the customer-owned configuration for runtime ${context.resourceName} (${context.resourceId}) yet. Automatic runtime closure is not available.`,
    customer: [
      {
        instruction: "If this HyperShell install is discovery only, switch the install to governance and apply it before using the runtime-closure outputs below.",
      },
      {
        instruction: `In the Terraform that owns ${context.resourceArn}, use deploy/agentcore-runtime-closure with runtime_arn set to this discovered ARN and entry_gateway_role_arn set from the HyperShell install's runtime_closure_configuration output.`,
      },
      {
        instruction: `In that runtime's existing request_header_configuration, use the HyperShell install's runtime_closure_configuration.request_header_allowlist output. Governed entry gateways reported for this runtime: ${gatewayNames(context.relatedGateways)}`,
      },
      {
        instruction: `Review and apply the Terraform configuration that owns runtime ${context.resourceId}.`,
        command: APPLY,
      },
      {
        instruction: `In AWS Console → Bedrock AgentCore → Runtimes → ${context.resourceId}, confirm its resource policy admits only the reported governed entry-gateway role and its header allowlist includes the HyperShell run-token header.`,
      },
    ],
    test: [
      { instruction: `Invoke runtime ${context.resourceId} directly as a different IAM principal and confirm AWS refuses the request.` },
      { instruction: `Admit a run in HyperShell, invoke runtime ${context.resourceId} through its reported entry gateway, and confirm the runtime starts.` },
      { instruction: "Choose Scan now and confirm this finding disappears." },
    ],
  }),
  "runtime:runtime.network.public": (context) => ({
    controlPlane: `HyperShell cannot change the customer-owned network configuration for runtime ${context.resourceName} (${context.resourceId}) yet. Automatic runtime network updates are not available.`,
    customer: [
      {
        instruction: `In the Terraform that owns ${context.resourceArn}, set the runtime network mode to VPC and select private subnets with no route to the public internet plus security groups that allow only the runtime's required private paths. The AgentCore agent kit inputs are network.mode, network.subnet_ids and network.security_group_ids.`,
      },
      {
        instruction: `Review and apply the Terraform configuration that owns runtime ${context.resourceId}.`,
        command: APPLY,
      },
      {
        instruction: `In AWS Console → Bedrock AgentCore → Runtimes → ${context.resourceId}, confirm the network mode is VPC and the listed subnets and security groups are the private ones selected above.`,
      },
    ],
    test: [
      { instruction: `From runtime ${context.resourceId}, try its previously reachable public destination and confirm the private network refuses the connection.` },
      { instruction: `Invoke runtime ${context.resourceId} through its governed entry path and confirm its required private dependencies still work.` },
      { instruction: "Choose Scan now and confirm this finding disappears." },
    ],
  }),
  "harness:entry-boundary": (context) => ({
    controlPlane: `HyperShell cannot govern starts for managed harness ${context.resourceName} (${context.resourceId}). AgentCore exposes no resource policy or gateway target for a managed-harness start, so starts stay ungoverned.`,
    customer: [
      {
        instruction: `Leave starts for ${context.resourceArn} marked ungoverned because this managed harness has no resource policy or entry-gateway target.`,
      },
      context.relatedGateways === undefined || context.relatedGateways.length === 0
        ? {
            instruction: `The scan reported no HyperShell tool gateway for harness ${context.resourceId}. Add a governed tool gateway to the harness configuration and choose Scan now before changing its tools.`,
          }
        : {
            instruction: `In the configuration that owns harness ${context.resourceId}, route every tool call through the reported HyperShell gateway and remove direct tool credentials or direct remote endpoints. Reported tool gateways: ${gatewayNames(context.relatedGateways)}`,
          },
      {
        instruction: `Deploy the harness configuration, then confirm every tool reported for ${context.resourceId} points to one of the gateway ARNs listed above. Starts stay ungoverned.`,
      },
    ],
    test: [
      { instruction: `Start harness ${context.resourceId} and confirm HyperShell continues to label the start as ungoverned.` },
      { instruction: `Call one of harness ${context.resourceId}'s tools without an admitted run and confirm the HyperShell gateway refuses it.` },
      { instruction: `Admit a run, call the same tool through the reported gateway, and confirm it succeeds.` },
      { instruction: "Choose Scan now and confirm the tool path is checked while starts stay ungoverned." },
    ],
  }),
  "backend:connection.provisioner.network.open": (context) => ({
    controlPlane: "HyperShell cannot select customer subnets for the connection provisioner. The install reports the boundary after the customer applies it.",
    customer: [
      {
        instruction: `In the Terraform for ${context.resourceId}, set the HyperShell install's connection_provisioner_network to existing private subnets with no route to the internet. Name existing endpoint security groups when the VPC already has private KMS, AgentCore control API or Secrets Manager endpoints.`,
      },
      {
        instruction: "Set require_restricted_provisioner_network to true so future plans refuse to reopen this path, then review and apply the install.",
        command: APPLY,
      },
      {
        instruction: "In AWS Console → Lambda → Functions, confirm the HyperShell connection-provisioner function is attached to those private subnets and only the selected security groups.",
      },
    ],
    test: [
      { instruction: "Ask the provisioner to set up a system for which the backend has no recipe and confirm its failure log reaches CloudWatch from the private subnets." },
      { instruction: "Confirm the provisioner cannot connect to a public internet address but can still reach its required private AWS endpoints." },
      { instruction: "Choose Scan now and confirm the inventory network finding disappears." },
    ],
  }),
  "gateway:gateway.policy-enforcement.log-only": (context) => ({
    controlPlane: `HyperShell cannot change the customer-owned policy mode for gateway ${context.resourceName} (${context.resourceId}) yet. Automatic policy updates are not available.`,
    customer: [
      {
        instruction: `In the Terraform that owns gateway ${context.resourceId}, set its reported policy engine mode to ENFORCE. Reported policy engine: ${policyNames(context.relatedPolicies)}`,
      },
      {
        instruction: `Review and apply the Terraform configuration that owns gateway ${context.resourceId}.`,
        command: APPLY,
      },
      {
        instruction: `In AWS Console → Bedrock AgentCore → Gateways → ${context.resourceName} (${context.resourceId}), confirm the reported policy engine is attached in enforce mode.`,
      },
    ],
    test: [
      { instruction: `Send a request to gateway ${context.resourceId} that violates the attached policy and confirm the gateway refuses it.` },
      { instruction: `Send a request allowed by the same policy to gateway ${context.resourceId} and confirm it succeeds.` },
      { instruction: "Choose Scan now and confirm this finding disappears." },
    ],
  }),
  "policy:policy.enforcement.log-only": (context) => ({
    controlPlane: `HyperShell cannot change customer-owned policy ${context.resourceName} (${context.resourceId}) yet. Automatic policy updates are not available.`,
    customer: [
      {
        instruction: `In AWS Console → Bedrock AgentCore → Policy engines, open policy ${context.resourceArn} and change its enforcement mode from LOG_ONLY to ACTIVE.`,
      },
      {
        instruction: `Make the same ACTIVE enforcement-mode change in the configuration that owns policy ${context.resourceId}, then review and apply it.`,
        command: APPLY,
      },
    ],
    test: [
      { instruction: `Send a request that violates policy ${context.resourceId} and confirm the policy engine refuses it.` },
      { instruction: `Send a request allowed by policy ${context.resourceId} and confirm it succeeds.` },
      { instruction: "Choose Scan now and confirm this finding disappears." },
    ],
  }),
  "network:runtime.network.shared-governed-vpc": (context) => ({
    controlPlane: `HyperShell cannot move customer-owned runtimes out of governed network ${context.resourceId}. The scan reports every ungoverned runtime it found there.`,
    customer: [
      {
        instruction: `For each reported runtime in network ${context.resourceId}, either apply the HyperShell runtime entry boundary or move it to a different VPC. Reported runtimes: ${resourceNames(context.relatedResources)}`,
      },
      {
        instruction: `Review and apply the Terraform configurations that own network ${context.resourceId} and the reported runtimes.`,
        command: APPLY,
      },
      {
        instruction: `In AWS Console, confirm network ${context.resourceId} contains only runtimes governed by this HyperShell private-network boundary.`,
      },
    ],
    test: [
      { instruction: `Invoke each reported runtime directly and confirm its entry boundary refuses callers outside its governed gateway, or confirm the runtime no longer uses network ${context.resourceId}.` },
      { instruction: `Invoke each governed runtime through its reported entry gateway and confirm it still starts.` },
      { instruction: "Choose Scan now and confirm this finding disappears." },
    ],
  }),
};

// The finding and governance assessment describe the same open entry boundary with different stable codes.
const GOVERNANCE_GAP_ALIASES: Readonly<Record<string, string>> = {
  "runtime.resource-policy.unrestricted": "entry-boundary",
  "runtime-authorizer": "entry-boundary",
};

export function governancePlan(
  element: GovernanceElement,
  code: string | undefined,
  context: GovernancePlanContext,
): GovernancePlan | undefined {
  if (code === undefined) return undefined;
  return GOVERNANCE_PLANS[`${element}:${GOVERNANCE_GAP_ALIASES[code] ?? code}`]?.(context);
}

function governancePlanKey(element: GovernanceElement, code: string | undefined): string | undefined {
  if (code === undefined) return undefined;
  const key = `${element}:${GOVERNANCE_GAP_ALIASES[code] ?? code}`;
  return GOVERNANCE_PLANS[key] === undefined ? undefined : key;
}

export function governanceElement(
  inventory: BackendInventoryView["inventory"],
  resourceRef: string,
  code?: string,
): GovernanceElement | undefined {
  const harness = inventory.harnesses?.find((item) =>
    item.harnessArn === resourceRef || item.environment?.runtimeArn === resourceRef);
  if (harness !== undefined) return "harness";
  if (inventory.runtimes.some((item) => item.agentRuntimeArn === resourceRef)) return "runtime";
  if (inventory.gateways.some((item) => item.gatewayArn === resourceRef)) return "gateway";
  if (inventory.gateways.some((item) => item.policyEngine?.arn === resourceRef)) return "policy";
  if (resourceRef === "inventory") return "backend";
  if (code === "runtime.network.shared-governed-vpc") return "network";
  if (code?.startsWith("policy.enforcement.") === true) return "policy";
  return undefined;
}

function evidenceString(evidence: unknown, key: string): string | undefined {
  if (typeof evidence !== "object" || evidence === null || Array.isArray(evidence)) return undefined;
  const value = (evidence as Record<string, unknown>)[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function evidenceResources(evidence: unknown, key: string): GovernancePlanContext["relatedResources"] {
  if (typeof evidence !== "object" || evidence === null || Array.isArray(evidence)) return undefined;
  const value = (evidence as Record<string, unknown>)[key];
  if (!Array.isArray(value)) return undefined;
  const resources = value.flatMap((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return [];
    const record = item as Record<string, unknown>;
    const arn = typeof record.arn === "string" ? record.arn : undefined;
    if (arn === undefined) return [];
    const id = arn.split(/[/:]/u).filter((part) => part !== "").at(-1) ?? arn;
    return [{ name: typeof record.name === "string" ? record.name : id, id, arn }];
  });
  return resources.length === 0 ? undefined : resources;
}

export function governancePlanContext(
  inventory: BackendInventoryView["inventory"],
  resourceRef: string,
): GovernancePlanContext | undefined {
  const harness = inventory.harnesses?.find((item) =>
    item.harnessArn === resourceRef || item.environment?.runtimeArn === resourceRef);
  if (harness !== undefined) {
    const gatewayArns = new Set(harness.tools.flatMap((tool) => tool.resourceArn === undefined ? [] : [tool.resourceArn]));
    return {
      resourceName: harness.harnessName,
      resourceId: harness.harnessId,
      resourceArn: harness.harnessArn,
      relatedGateways: inventory.gateways
        .filter((gateway) => gatewayArns.has(gateway.gatewayArn))
        .map((gateway) => ({ name: gateway.name, id: gateway.gatewayId, arn: gateway.gatewayArn })),
    };
  }
  const runtime = inventory.runtimes.find((item) => item.agentRuntimeArn === resourceRef);
  if (runtime !== undefined) {
    return {
      resourceName: runtime.agentRuntimeName ?? runtime.agentRuntimeId,
      resourceId: runtime.agentRuntimeId,
      resourceArn: runtime.agentRuntimeArn,
      relatedGateways: inventory.gateways
        .filter((gateway) => gateway.targets.some((target) => target.detail?.runtimeArn === runtime.agentRuntimeArn))
        .map((gateway) => ({ name: gateway.name, id: gateway.gatewayId, arn: gateway.gatewayArn })),
    };
  }
  const gateway = inventory.gateways.find((item) => item.gatewayArn === resourceRef);
  if (gateway !== undefined) {
    return {
      resourceName: gateway.name,
      resourceId: gateway.gatewayId,
      resourceArn: gateway.gatewayArn,
      relatedPolicies: gateway.policyEngine === undefined ? [] : [{
        name: "Gateway policy",
        id: gateway.policyEngine.arn.split(/[/:]/u).filter((part) => part !== "").at(-1) ?? gateway.policyEngine.arn,
        arn: gateway.policyEngine.arn,
      }],
    };
  }
  const policyGateway = inventory.gateways.find((item) => item.policyEngine?.arn === resourceRef);
  if (policyGateway !== undefined) {
    const resourceId = resourceRef.split(/[/:]/u).filter((part) => part !== "").at(-1) ?? resourceRef;
    return {
      resourceName: resourceId,
      resourceId,
      resourceArn: resourceRef,
      relatedGateways: [{ name: policyGateway.name, id: policyGateway.gatewayId, arn: policyGateway.gatewayArn }],
    };
  }
  const resourceId = resourceRef === "inventory"
    ? "inventory"
    : resourceRef.split(/[/:]/u).filter((part) => part !== "").at(-1) ?? resourceRef;
  return {
    resourceName: resourceRef === "inventory" ? "this backend" : resourceId,
    resourceId,
    resourceArn: resourceRef,
  };
}

export function governancePlansForResource(
  inventory: BackendInventoryView["inventory"],
  element: GovernanceElement,
  resourceRef: string,
  gapCodes: readonly (string | undefined)[],
  findings: readonly BackendInventoryView["inventory"]["findings"][number][] = [],
): GovernancePlan[] {
  const context = governancePlanContext(inventory, resourceRef);
  if (context === undefined) return [];
  const seen = new Set<string>();
  const expectedInterceptorArn = findings
    .map((finding) => evidenceString(finding.evidence, "expectedInterceptorArn"))
    .find((value) => value !== undefined);
  return [
    ...findings.map((finding) => ({ code: finding.code, evidence: finding.evidence })),
    ...gapCodes.map((code) => ({ code, evidence: undefined })),
  ].flatMap(({ code, evidence }) => {
    const key = governancePlanKey(element, code);
    if (key === undefined || seen.has(key)) return [];
    seen.add(key);
    const plan = governancePlan(element, code, {
      ...context,
      expectedInterceptorArn: evidenceString(evidence, "expectedInterceptorArn") ?? expectedInterceptorArn,
      relatedResources: evidenceResources(evidence, "ungovernedRuntimes") ?? context.relatedResources,
    });
    return plan === undefined ? [] : [plan];
  });
}

export function findingGovernancePlan(
  inventory: BackendInventoryView["inventory"],
  finding: BackendInventoryView["inventory"]["findings"][number],
): GovernancePlan | undefined {
  const element = governanceElement(inventory, finding.resourceRef, finding.code);
  const context = governancePlanContext(inventory, finding.resourceRef);
  if (element === undefined || context === undefined) return undefined;
  return governancePlan(element, finding.code, {
    ...context,
    expectedInterceptorArn: evidenceString(finding.evidence, "expectedInterceptorArn") ?? inventory.findings
      .filter((item) => item.resourceRef === finding.resourceRef)
      .map((item) => evidenceString(item.evidence, "expectedInterceptorArn"))
      .find((value) => value !== undefined),
    relatedResources: evidenceResources(finding.evidence, "ungovernedRuntimes") ?? context.relatedResources,
  });
}

const FINDING_TOPICS: Readonly<Record<string, string>> = {
  entry: "Entry point",
  runtime: "Agent runtime",
  network: "Network",
  tools: "Tool calls",
  upgrades: "Updates",
};

export function findingTopicText(topic: string | undefined): string {
  if (topic === undefined) return "Other";
  return FINDING_TOPICS[topic] ?? topic;
}

// What a finding is about: the agent or gateway with that ARN, the whole backend, or the ARN's last part.
export function findingResourceText(inventory: BackendInventoryView["inventory"], resourceRef: string): string {
  if (resourceRef === "inventory") return "Whole backend";
  const harness = inventory.harnesses?.find((item) =>
    item.harnessArn === resourceRef || item.environment?.runtimeArn === resourceRef);
  if (harness) return harness.harnessName;
  const runtime = inventory.runtimes.find((item) => item.agentRuntimeArn === resourceRef);
  if (runtime) return runtime.agentRuntimeName ?? runtime.agentRuntimeId;
  const gateway = inventory.gateways.find((item) => item.gatewayArn === resourceRef);
  if (gateway) return gateway.name;
  return resourceRef.split(/[/:]/u).filter((part) => part !== "").at(-1) ?? resourceRef;
}

export interface FindingResource {
  label: string;
  type: "Agent" | "Managed harness" | "Gateway" | "Backend" | "Resource";
  href: string;
}

export function findingResource(
  inventory: BackendInventoryView["inventory"],
  resourceRef: string,
  backendId: string,
): FindingResource {
  const harness = inventory.harnesses?.find((item) =>
    item.harnessArn === resourceRef || item.environment?.runtimeArn === resourceRef);
  if (harness) {
    return {
      label: harness.harnessName,
      type: "Managed harness",
      href: `/backends/${encodeURIComponent(backendId)}?tab=map`,
    };
  }
  const runtime = inventory.runtimes.find((item) => item.agentRuntimeArn === resourceRef);
  if (runtime) {
    return {
      label: runtime.agentRuntimeName ?? runtime.agentRuntimeId,
      type: "Agent",
      href: `/agents/${encodeURIComponent(runtime.agentRuntimeArn)}`,
    };
  }
  const gateway = inventory.gateways.find((item) => item.gatewayArn === resourceRef);
  if (gateway) {
    return {
      label: gateway.name,
      type: "Gateway",
      href: `/backends/${encodeURIComponent(backendId)}?tab=map`,
    };
  }
  if (resourceRef === "inventory") {
    return {
      label: "Whole backend",
      type: "Backend",
      href: `/backends/${encodeURIComponent(backendId)}?tab=inventory`,
    };
  }
  return {
    label: findingResourceText(inventory, resourceRef),
    type: "Resource",
    href: `/backends/${encodeURIComponent(backendId)}?tab=inventory`,
  };
}

// Whether a path through a gateway is checked, from what discovery reported: a current report must identify the
// request slot as the verified HyperShell check. Older reports fall back to their raw interceptor list and finding.
export function targetCheckChip(inventory: BackendInventoryView["inventory"], gateway: InventoryGateway): Chip | undefined {
  const unapproved = inventory.findings.some((finding) =>
    finding.code === "gateway.interceptor.unapproved" && finding.resourceRef === gateway.gatewayArn);
  if (gateway.interceptorSlots !== undefined) {
    return gateway.interceptorSlots.request.classification === "hypershell" && !unapproved
      ? { label: "Checked", tone: "good" }
      : { label: "Unchecked", tone: "warn" };
  }
  if (gateway.interceptors === undefined) return undefined;
  return gateway.interceptors.length > 0 && !unapproved
    ? { label: "Checked", tone: "good" }
    : { label: "Unchecked", tone: "warn" };
}

// A map card's border follows its strongest chip, as in the prototype.
export function cardTone(chips: readonly Chip[]): "bad" | "warn" | "plain" {
  if (chips.some((chip) => chip.tone === "bad" || chip.tone === "high")) return "bad";
  if (chips.some((chip) => chip.tone === "warn")) return "warn";
  return "plain";
}

// The route the control plane set. A configured model gateway's label is shown as it is, and so is any route
// value added later. A runtime without inference evidence comes from an older Governor.
export function inferenceRouteText(runtime: InventoryRuntime): string {
  if (runtime.inference === undefined) return "Not reported";
  switch (runtime.inference.route) {
    case undefined:
    case "unknown":
      return "Unknown";
    case "bedrock":
      return "Amazon Bedrock (direct)";
    case "gateway":
      return "Model gateway";
    default:
      return runtime.inference.route;
  }
}

// Each distinct model endpoint host. An endpoint the Governor reported without an address (its value could hold
// a credential) is named by its setting.
export function inferenceEndpointText(runtime: InventoryRuntime): string {
  if (runtime.inference === undefined) return "Not reported";
  const endpoints = runtime.inference.endpoints;
  if (endpoints.length === 0) return "None";
  const hosts = [...new Set(endpoints.flatMap((endpoint) => (endpoint.host === undefined ? [] : [endpoint.host])))];
  const unnamed = endpoints
    .filter((endpoint) => endpoint.host === undefined)
    .map((endpoint) => `${endpoint.variableName} (address not shown)`);
  return [...hosts, ...unnamed].join(" · ");
}

// The Bedrock models and inference profiles the runtime's role may call, counted by kind, with their IDs as
// detail. Kinds added later are counted as "other".
export function bedrockAccessText(
  inventory: BackendInventoryView["inventory"],
  runtime: InventoryRuntime,
): { text: string; detail?: string } {
  if (inventory.inferenceAccess === undefined) return { text: "Not reported" };
  const allowed = inventory.inferenceAccess
    .filter((access) => runtime.executionRoleArn !== undefined && access.executionRoleArn === runtime.executionRoleArn)
    .flatMap((access) => access.resources)
    .filter((resource) => resource.effect === "ALLOW");
  if (allowed.length === 0) return { text: "None" };
  const count = (kind: string) => allowed.filter((resource) => resource.resourceType === kind).length;
  const models = count("FOUNDATION_MODEL");
  const profiles = count("INFERENCE_PROFILE");
  const other = allowed.length - models - profiles;
  const parts = [
    models === 0 ? "" : `${models} model${models === 1 ? "" : "s"}`,
    profiles === 0 ? "" : `${profiles} profile${profiles === 1 ? "" : "s"}`,
    other === 0 ? "" : `${other} other`,
  ].filter((part) => part !== "");
  return { text: parts.join(" · "), detail: allowed.map((resource) => resource.resourceId).join(", ") };
}
