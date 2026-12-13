// Display logic for connecting an account, backends and agents. The API shapes here are
// open: fields and values the API adds later are ignored or shown as they are.

import { governorModuleSource } from "./release-source.ts";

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
  apiVersion?: string;
  metadata: { id: string; createdAt?: string };
  spec?: { displayName?: string; capabilities?: { driver?: { kind?: string } } };
}

export interface BackendList {
  items: BackendResource[];
  identities?: Array<{ backendId: string; backendIdentity: string }>;
  inventories?: Array<{ backendId: string; reportedAt: string; source: string }>;
  heartbeats?: Array<{ backendId: string; lastHeartbeatAt: string; governorVersion?: string; profile?: string }>;
}

export interface AgentRuntime {
  agentRuntimeArn: string;
  agentRuntimeId: string;
  agentRuntimeName?: string;
  status?: string;
  governanceState?: string;
  governanceGaps?: Array<{ summary?: string }>;
}

export interface AgentReadItem {
  agentId: string;
  displayName: string;
  assurance: string;
  backend?: { id: string; type: string; name: string };
  kind?: string;
  identityNote?: string;
  status?: string;
  governanceState?: string;
  instances?: { status: string; count?: number; note?: string };
  lastSeenAt?: string;
  launcherArn?: string;
  owner?: string;
  tools?: string[];
  definitionHash?: string;
  findingCount: number;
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

// The secret the region-only install reads, by its fixed documented name (deploy/agentcore's default prefix).
export const GOVERNOR_CREDENTIAL_SECRET_NAME = "hypershell/governor-credential";

export function governorSecretCommand(code: string): string {
  return `aws secretsmanager create-secret --name ${GOVERNOR_CREDENTIAL_SECRET_NAME} --secret-string ${shellQuote(code)}`;
}

// The whole region-only install: one root module whose only placeholder is the AWS region. The module source and
// the Governor package come from the same release version, so they can't diverge.
export function regionOnlySnippet(apiUrl: string, governorPackage: { version: string; sha256: string }): string {
  return [
    "locals {",
    `  aws_region = "<your AWS region>"`,
    "}",
    "",
    "module \"hypershell\" {",
    `  source         = "${governorModuleSource}?ref=${governorPackage.version}"`,
    "  aws_region     = local.aws_region",
    "  discovery_only = true",
    "",
    `  handler_contract = { api_url = ${JSON.stringify(apiUrl)} }`,
    "  governor_package = {",
    `    version = ${JSON.stringify(governorPackage.version)}`,
    `    sha256  = ${JSON.stringify(governorPackage.sha256)}`,
    "  }",
    "}",
    "",
    "output \"backend_id\" {",
    "  value = module.hypershell.backend_id",
    "}",
  ].join("\n");
}

// The code as shown until the reader asks to see it: the enr_ prefix and a fixed run of bullets, so the
// length gives nothing away. Copy buttons always copy the real code.
export function maskCode(code: string): string {
  return `${code.startsWith("enr_") ? "enr_" : ""}${"•".repeat(16)}`;
}

export interface BackendRow {
  id: string;
  name: string;
  registeredAt: string | undefined;
  lastDiscoveryAt: string | undefined;
  lastHeartbeatAt: string | undefined;
  // What the Governor's last heartbeat reported about itself, and the driver it registered with.
  governorVersion?: string | undefined;
  profile?: string | undefined;
  kind?: string | undefined;
}

export function backendRows(list: BackendList): BackendRow[] {
  return list.items.map((backend) => ({
    id: backend.metadata.id,
    // The identity the backend registered with, when the API sends it; the API's display name is the backend ID.
    name: list.identities?.find((identity) => identity.backendId === backend.metadata.id)?.backendIdentity
      ?? backend.spec?.displayName ?? backend.metadata.id,
    registeredAt: backend.metadata.createdAt,
    lastDiscoveryAt: list.inventories?.find((inventory) => inventory.backendId === backend.metadata.id)?.reportedAt,
    ...heartbeatFacts(list, backend.metadata.id),
    kind: backend.spec?.capabilities?.driver?.kind,
  }));
}

function heartbeatFacts(list: BackendList, backendId: string) {
  const heartbeat = list.heartbeats?.find((item) => item.backendId === backendId);
  return {
    lastHeartbeatAt: heartbeat?.lastHeartbeatAt,
    governorVersion: heartbeat?.governorVersion,
    profile: heartbeat?.profile,
  };
}

export interface AgentRow {
  id: string;
  name: string;
  kind: string | undefined;
  backend: AgentReadItem["backend"];
  assurance: string;
  identityNote: string | undefined;
  status: string | undefined;
  instances: AgentReadItem["instances"];
  governanceState: string | undefined;
  governance: string;
  findingCount: number;
  lastSeenAt: string | undefined;
}

export function governanceText(state: string | undefined): string {
  if (state === "governed") return "Governed";
  if (state === "ungoverned") return "Not governed";
  if (state === "enforced") return "Enforced";
  if (state === "auditOnly") return "Audit only";
  if (state === "failsOpen") return "Fails open";
  if (state === "notChecked") return "Not checked";
  if (state === "notApplicable") return "Not applicable";
  if (state === "bypass") return "Bypass";
  return state ?? "Unknown";
}

export function assuranceText(assurance: string): string {
  if (assurance === "attested") return "Attested";
  if (assurance === "vouched") return "Vouched";
  if (assurance === "notReported") return "Not reported";
  return assurance;
}

export function agentRows(agents: AgentReadItem[]): AgentRow[] {
  return agents.map((agent) => ({
    id: agent.agentId,
    name: agent.displayName,
    kind: agent.kind,
    backend: agent.backend,
    assurance: assuranceText(agent.assurance),
    identityNote: agent.identityNote,
    status: agent.status,
    instances: agent.instances,
    governanceState: agent.governanceState,
    governance: governanceText(agent.governanceState),
    findingCount: agent.findingCount,
    lastSeenAt: agent.lastSeenAt,
  }));
}
