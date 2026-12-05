// Display logic for connecting an account, backends and agents. The API shapes here are
// open: fields and values the API adds later are ignored or shown as they are.

export interface EnrollmentCreated {
  enrollmentId: string;
  code: string;
  expiresAt: string;
}

export interface EnrollmentView {
  enrollmentId: string;
  state: string;
  expiresAt: string;
  backend?: {
    id: string;
    registeredAt: string;
    lastHeartbeatAt?: string;
    inventoryReportedAt?: string;
  };
}

export interface BackendResource {
  metadata: { id: string; createdAt?: string };
  spec?: { displayName?: string };
}

export interface BackendList {
  items: BackendResource[];
  inventories?: Array<{ backendId: string; reportedAt: string; source: string }>;
  heartbeats?: Array<{ backendId: string; lastHeartbeatAt: string }>;
}

export interface DiscoveryView {
  requestId: string;
  status: string;
  failureReason?: string;
  inventoryReportedAt?: string;
}

export interface AgentRuntime {
  agentRuntimeId: string;
  agentRuntimeName?: string;
  status?: string;
  governanceState?: string;
  governanceGaps?: Array<{ summary?: string }>;
}

export function enrollmentText(view: EnrollmentView): string {
  switch (view.state) {
    case "pending":
      return "Waiting for your account to register with this code.";
    case "expired":
      return "This code expired before it was used. Start again to get a new code.";
    case "registered":
      return "Your account registered. Waiting for its first heartbeat.";
    case "online":
      return "Your account is online. Waiting for it to report its agents.";
    case "discovered":
      return "Your account is connected and its agents are listed.";
    default:
      return `Your account's status is "${view.state}".`;
  }
}

// Enrollment IDs are the "enr_" token ID part of a code, so the relay can only reach that one route.
export function isEnrollmentId(value: string): boolean {
  return /^enr_[A-Za-z0-9-]+$/.test(value);
}

export function startFailureMessage(status: number): string {
  return status === 403
    ? "Only the owner of this HyperShell organization can connect an account. The owner is the first person who signed in."
    : "HyperShell could not create a code right now. Try again in a moment.";
}

export function isSettledEnrollment(state: string): boolean {
  return state === "expired" || state === "discovered";
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

export function secretCommand(code: string): string {
  return `aws secretsmanager create-secret --name <secret-name> --secret-string ${shellQuote(code)}`;
}

export function bootstrapSnippet(apiUrl: string): string {
  return [
    "registration = {",
    `  api_url          = ${JSON.stringify(apiUrl)}`,
    `  backend_identity = "<a name for this account>"`,
    "}",
    "",
    "governor_credential_secret = {",
    `  secret_arn = "<secret ARN from step 1>"`,
    "}",
  ].join("\n");
}

// The three real setup steps, as one block for the register page.
export function registerSnippet(code: string, apiUrl: string): string {
  return [
    "# 1. Store the code in a secret in your AWS account",
    secretCommand(code),
    "",
    "# 2. Register: apply deploy/agentcore-bootstrap with",
    bootstrapSnippet(apiUrl),
    "",
    "# 3. Install: apply deploy/agentcore with the same secret and API URL",
  ].join("\n");
}

// The start and end of a code, for a glance; the full code is in the setup steps.
export function tokenPreview(code: string): string {
  return code.length <= 20 ? code : `${code.slice(0, 12)}…${code.slice(-4)}`;
}

export function discoveryText(view: DiscoveryView): string {
  switch (view.status) {
    case "pending":
      return "Discovery is queued.";
    case "running":
      return "Discovery is running.";
    case "done":
      return "Discovery finished.";
    case "failed":
      return `Discovery failed. ${view.failureReason ?? ""}`.trim();
    default:
      return `Discovery is ${view.status}.`;
  }
}

export interface BackendRow {
  id: string;
  name: string;
  registeredAt: string | undefined;
  lastDiscoveryAt: string | undefined;
  lastHeartbeatAt: string | undefined;
}

export function backendRows(list: BackendList): BackendRow[] {
  return list.items.map((backend) => ({
    id: backend.metadata.id,
    name: backend.spec?.displayName ?? backend.metadata.id,
    registeredAt: backend.metadata.createdAt,
    lastDiscoveryAt: list.inventories?.find((inventory) => inventory.backendId === backend.metadata.id)?.reportedAt,
    lastHeartbeatAt: list.heartbeats?.find((heartbeat) => heartbeat.backendId === backend.metadata.id)?.lastHeartbeatAt,
  }));
}

export interface AgentRow {
  id: string;
  name: string;
  status: string | undefined;
  governance: string;
}

export function governanceText(state: string | undefined): string {
  if (state === "governed") return "Governed";
  if (state === "ungoverned") return "Not governed";
  return state ?? "Unknown";
}

export function agentRows(agents: AgentRuntime[]): AgentRow[] {
  return agents.map((agent) => ({
    id: agent.agentRuntimeId,
    name: agent.agentRuntimeName ?? agent.agentRuntimeId,
    status: agent.status,
    governance: governanceText(agent.governanceState),
  }));
}
