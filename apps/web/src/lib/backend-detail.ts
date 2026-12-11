// Display logic for one backend's page: its latest inventory report and its scans. The API shapes are open:
// fields and values added later are ignored or shown as they are, and nothing absent is filled in.

export type Tone = "good" | "warn" | "bad" | "high" | "mute" | "info" | "hu";
export interface Chip { label: string; tone: Tone }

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

export interface BackendInventoryView {
  backendId: string;
  reportedAt: string;
  source: string;
  requestId?: string | undefined;
  // The recent reports, newest first, with what each found. Absent from APIs that predate it.
  reports?: InventoryReport[];
  inventory: {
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
  runtimeCount: number;
  gatewayCount: number;
  findingCount: number;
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
  return { label: status ?? "Not reported", tone: "mute" };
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

export function inventoryCount(inventory: BackendInventoryView["inventory"]): number {
  return inventory.runtimes.length + (inventory.harnesses?.length ?? 0) + inventory.gateways.length +
    inventory.gateways.reduce((total, gateway) => total + gateway.targets.length, 0);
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

function found(runtimes: number, gateways: number): string {
  return `${plural(runtimes, "runtime")}, ${plural(gateways, "gateway")}`;
}

function triggerText(source: string): string {
  return source === "scheduled" ? "Schedule" : source === "requested" ? "Requested" : source;
}

// Each requested discovery is one row, with what its report found. Reports that answer no listed request (scheduled
// scans) get rows of their own. The recent reports come from the inventory read; an API that predates them sends only
// the latest report.
export function scanRows(latest: BackendInventoryView | undefined, requests: DiscoveryRequestItem[]): ScanRow[] {
  const reports: InventoryReport[] = latest === undefined ? [] : latest.reports ?? [{
    reportedAt: latest.reportedAt,
    source: latest.source,
    ...(latest.requestId === undefined ? {} : { requestId: latest.requestId }),
    runtimeCount: latest.inventory.runtimes.length,
    gatewayCount: latest.inventory.gateways.length,
    findingCount: latest.inventory.findings.length,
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
        : report === undefined ? "" : found(report.runtimeCount, report.gatewayCount),
    };
  });
  for (const report of reports) {
    if (report.requestId !== undefined && requests.some((request) => request.requestId === report.requestId)) continue;
    rows.push({
      when: report.reportedAt,
      trigger: triggerText(report.source),
      result: { label: "Completed", tone: "good" },
      detail: found(report.runtimeCount, report.gatewayCount),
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
    title: "Gateway has no approved HyperShell interceptor",
    severity: { label: "Medium", tone: "warn" },
    why: "HyperShell's check is not in front of calls to this gateway.",
    whatToDo: "Restore the approved HyperShell interceptor on requests to this gateway.",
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
  const runtime = inventory.runtimes.find((item) => item.agentRuntimeArn === resourceRef);
  if (runtime) return runtime.agentRuntimeName ?? runtime.agentRuntimeId;
  const gateway = inventory.gateways.find((item) => item.gatewayArn === resourceRef);
  if (gateway) return gateway.name;
  return resourceRef.split(/[/:]/u).filter((part) => part !== "").at(-1) ?? resourceRef;
}

export interface FindingResource {
  label: string;
  type: "Agent" | "Gateway" | "Backend" | "Resource";
  href: string;
}

export function findingResource(
  inventory: BackendInventoryView["inventory"],
  resourceRef: string,
  backendId: string,
): FindingResource {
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
