// Display logic for one backend's page: its latest inventory report and its scans. The API shapes are open:
// fields and values added later are ignored or shown as they are, and nothing absent is filled in.

export type Tone = "good" | "warn" | "bad" | "mute" | "info" | "hu";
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
}

export interface InventoryGatewayTarget {
  targetId: string;
  name: string;
  status?: string;
  targetType?: string;
  detail?: { kind?: string; runtimeArn?: string };
}

export interface InventoryGateway {
  gatewayArn: string;
  gatewayId: string;
  name: string;
  status?: string;
  authorizerType?: string;
  targets: InventoryGatewayTarget[];
  interceptors?: unknown[];
  policyEngine?: { arn: string; mode?: string };
  workloadIdentityArn?: string;
}

export interface BackendInventoryView {
  backendId: string;
  reportedAt: string;
  source: string;
  requestId?: string | undefined;
  inventory: {
    runtimes: InventoryRuntime[];
    gateways: InventoryGateway[];
    findings: Array<{ topic?: string; code?: string; resourceRef: string; evidence?: unknown }>;
  };
}

export interface DiscoveryRequestItem {
  requestId: string;
  status: string;
  createdAt?: string;
  failureReason?: string;
  inventoryReportedAt?: string;
}

export type BackendTab = "inventory" | "governor";

export function backendTab(value: string | string[] | undefined): BackendTab {
  return value === "governor" ? "governor" : "inventory";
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
  return inventory.runtimes.length + inventory.gateways.length +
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

function found(inventory: BackendInventoryView["inventory"]): string {
  return `${plural(inventory.runtimes.length, "runtime")}, ${plural(inventory.gateways.length, "gateway")}`;
}

// Only the latest report is kept per backend, plus each requested discovery. The latest report's counts go on
// the request it answered, or on a row of its own when it ran on the schedule.
export function scanRows(latest: BackendInventoryView | undefined, requests: DiscoveryRequestItem[]): ScanRow[] {
  const answered = latest?.source === "requested" ? latest.requestId : undefined;
  const rows: ScanRow[] = requests.map((request) => ({
    when: request.createdAt ?? request.inventoryReportedAt ?? "",
    trigger: "Requested",
    result: requestResult(request.status),
    detail: request.status === "failed"
      ? request.failureReason ?? ""
      : request.requestId === answered && latest !== undefined ? found(latest.inventory) : "",
  }));
  if (latest !== undefined && (answered === undefined || !requests.some((request) => request.requestId === answered))) {
    rows.push({
      when: latest.reportedAt,
      trigger: latest.source === "scheduled" ? "Schedule" : latest.source === "requested" ? "Requested" : latest.source,
      result: { label: "Completed", tone: "good" },
      detail: found(latest.inventory),
    });
  }
  return rows.sort((left, right) => right.when.localeCompare(left.when));
}
