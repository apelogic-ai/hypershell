import {
  constants,
  createCipheriv,
  createHash,
  createHmac,
  hkdfSync,
  createPrivateKey,
  createPublicKey,
  publicEncrypt,
  randomBytes,
  randomUUID,
  sign,
  timingSafeEqual,
  verify,
  type KeyObject,
} from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { withInferenceRoutes, type ModelGateway } from "./inference-route.ts";
import { type CiIdentityProfile, createCiIdentityVerifier } from "./ci-identity.ts";

import canonicalize from "canonicalize";
import Ajv2020Module from "ajv/dist/2020.js";
import { jwtVerify, SignJWT } from "jose";

import type { RDSDataClient } from "@aws-sdk/client-rds-data";

import {
  createDatabase,
  isDatabaseResuming,
  type Database as Sql,
  type DatabaseConfiguration,
  type DatabaseSession as TransactionSql,
} from "./database.ts";
import type { components } from "./generated/governor.ts";
import {
  IdentityRefused,
  ProviderKeysUnavailable,
  remoteProviderKeys,
  resolveUser,
  verifyProviderToken,
  type IdentityProvider,
  type ProviderKeys,
} from "./identity.ts";

const contractDirectory = new URL("../../../contract/governor/v0/", import.meta.url);
const runEventAjv = new Ajv2020Module.default({
  allErrors: true,
  strict: true,
  strictRequired: false,
  validateFormats: false,
});
runEventAjv.addSchema(JSON.parse(readFileSync(new URL("common.schema.json", contractDirectory), "utf8")));
const validateRunEvent = runEventAjv.compile(
  JSON.parse(readFileSync(new URL("run-event.schema.json", contractDirectory), "utf8")),
);
const validateAgentInventory = runEventAjv.compile(
  JSON.parse(readFileSync(new URL("agent-inventory.schema.json", contractDirectory), "utf8")),
);
const validateHeldRunReportSchema = runEventAjv.compile(
  JSON.parse(readFileSync(new URL("held-run-report.schema.json", contractDirectory), "utf8")),
);
const validateRunAdmissionReportSchema = runEventAjv.compile(
  JSON.parse(readFileSync(new URL("run-admission-report.schema.json", contractDirectory), "utf8")),
);

export type RegistrationRequest = components["schemas"]["RegistrationRequest"];
export type RegistrationResponse = Omit<
  components["schemas"]["RegistrationResponse"],
  "backend"
> & {
  backend: BackendResource;
};
export type BackendResource = components["schemas"]["Backend"];
export type ConnectionResource = components["schemas"]["Connection"];
type AuthorizationRequestResource = Omit<components["schemas"]["AuthorizationRequest"], "$defs">;
type RunRequestResource = Omit<components["schemas"]["RunRequest"], "$defs">;
type EncryptedAuthorizationMaterial = Exclude<components["schemas"]["EncryptedAuthorizationMaterial"], null>;
type HeartbeatResponse = components["schemas"]["HeartbeatResponse"];
type AgentInventory = Omit<components["schemas"]["AgentInventory"], "$defs">;
type DiscoveryRequest = Omit<components["schemas"]["DiscoveryRequest"], "$defs">;
type HeldRunReport = Omit<components["schemas"]["HeldRunReport"], "$defs">;

export interface PortalClient {
  tenantId: string;
  clientId: string;
  secretDigest: Buffer;
}

export interface ApiConfig {
  database: DatabaseConfiguration;
  leaseDurationSeconds: number;
  publicOrigin?: string;
  delegatedAuthorizationHmacKey?: Buffer;
  authoritySigningPrivateKeyFile: string;
  authoritySigningKeyId: string;
  authorityOverlapKeys?: Readonly<Record<string, unknown>>;
  authorityFreshnessValidForSeconds: number;
  // Lifetime of a test RunRequest. Defaults to fifteen minutes.
  testRunValidForSeconds?: number;
  authorityAdmissionBearerDigest: Buffer;
  // Without a CI identity profile the API runs as usual and refuses every CI run admission.
  ciIdentity?: CiIdentityProfile;
  ciIdentityVerifier?: CiIdentityVerifier;
  runTokenSigningPrivateKeyFile: string;
  runTokenSigningKeyId: string;
  runTokenAudience: string;
  runTokenValidForSeconds: number;
  portalClients?: readonly PortalClient[];
  portalTokenAudience?: string;
  portalTokenValidForSeconds?: number;
  supportedProtocolVersions?: readonly string[];
  supportedResourceApiVersions?: readonly string[];
  // Resolves once the database is ready (for example, after startup migration); requests that use
  // the database wait for it and receive a retryable 503 while it fails.
  databaseReady?: () => Promise<void>;
  trustedIdentityProviders?: readonly IdentityProvider[];
  userTokenValidForSeconds?: number;
  // Lifetime of a one-time enrollment code issued through the portal. Defaults to one hour.
  enrollmentTokenValidForSeconds?: number;
  // Model gateways known by name (MODEL_GATEWAYS_JSON); a runtime's inference route to one shows its label.
  modelGateways?: readonly ModelGateway[];
  identityProviderKeys?: ProviderKeys;
  dataApiClient?: RDSDataClient;
  databaseResumeRetryDelaysMs?: readonly number[];
}

// Runs the operation on first use, shares it while it runs, and runs it again on the next use after a failure.
export function createDatabaseGate(operation: () => Promise<void>): () => Promise<void> {
  let pending: Promise<void> | undefined;
  return () => {
    pending ??= operation().catch((error: unknown) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
}

const DATABASE_RETRY_AFTER_SECONDS = "5";
const TOKEN_EXCHANGE_GRANT = "urn:ietf:params:oauth:grant-type:token-exchange";
const ID_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:id_token";
const ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";

export interface CiIdentity {
  repositoryId: string;
  workflowRef: string;
}

export interface CiIdentityVerifier {
  verify(token: string): Promise<CiIdentity>;
}

export interface ApiApplication {
  server: Server;
  close(): Promise<void>;
}

export interface BackendResourceInput {
  backendId: string;
  resourceVersion: string;
  generation: number;
  now: Date;
  createdAt?: string;
}

interface OpaqueToken {
  id: string;
  secret: string;
}

interface EnrollmentRow {
  token_id: string;
  tenant_id: string | null;
  secret_digest: Buffer;
  expires_at: Date;
  consumed_at: Date | null;
  request_digest: Buffer | null;
  registration_response: RegistrationResponse | null;
}

interface CredentialRow {
  credential_id: string;
  secret_digest: Buffer;
  backend_id: string;
  expires_at: Date | null;
}

interface BackendRow {
  backend_id: string;
  tenant_id: string | null;
  instance_id: string;
  lease_generation: string;
  active_session_id: string;
  resource_version: string;
  backend_resource: BackendResource;
  created_at: Date;
  // When a heartbeat last published connection keys or kinds; null until one has.
  connection_publication_at: Date | null;
}

interface AttemptRow {
  backend_id: string;
  request_digest: Buffer;
  registration_response: RegistrationResponse;
}

interface AuthorizationRequestRow {
  authorization_request_id: string;
  tenant_id: string;
  connection_id: string;
  backend_id: string;
  subject_ref: string;
  idempotency_key: string;
  request_digest: Buffer;
  state_digest: Buffer | null;
  resource_version: string;
  resource: AuthorizationRequestResource;
  encryption_key: EncryptionKeys[number] | null;
  phase: "pending" | "awaiting-confirmation" | "confirmed" | "code-received" | "completed" | "cancelled";
  confirmation_digest: Buffer | null;
  pkce_verifier: EncryptedAuthorizationMaterial | null;
  authorization_code: EncryptedAuthorizationMaterial | null;
  authorization_code_digest: Buffer | null;
  authorization_url: string | null;
  status_update_id: string | null;
  status_update_digest: Buffer | null;
  status_update_response: AuthorizationRequestResource | null;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
}

interface RegistrationResult {
  status: number;
  response: RegistrationResponse;
}

type AuthorityKind = "FlowGrant" | "BudgetLease" | "ApprovalRecord";
type WithoutSchemaDefinitions<T> = Omit<T, "$defs">;
type FlowGrantResource = WithoutSchemaDefinitions<components["schemas"]["FlowGrant"]>;
type AuthorityResource =
  | FlowGrantResource
  | WithoutSchemaDefinitions<components["schemas"]["BudgetLease"]>
  | WithoutSchemaDefinitions<components["schemas"]["ApprovalRecord"]>;

interface AuthorityRuntime {
  privateKey: KeyObject;
  publicKeyPem: string;
  publicKeys: Record<string, { kty: "OKP"; crv: "Ed25519"; x: string }>;
}

interface RunTokenRuntime {
  privateKey: KeyObject;
  publicKey: KeyObject;
  publicJwk: JsonWebKey & { alg: "ES256"; kid: string; use: "sig" };
}

function mintEs256Token(
  runtime: RunTokenRuntime,
  keyId: string,
  issuer: string,
  audience: string,
  validForSeconds: number,
  claims: Record<string, unknown>,
  subject?: string,
): Promise<string> {
  const issuedAt = Math.floor(Date.now() / 1000);
  let token = new SignJWT(claims)
    .setProtectedHeader({ alg: "ES256", kid: keyId, typ: "JWT" })
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + validForSeconds)
    .setJti(randomUUID());
  if (subject !== undefined) token = token.setSubject(subject);
  return token.sign(runtime.privateKey);
}

interface PortalIdentity {
  tenantId: string;
  clientId: string;
  actingUser: string;
  // Present only when the access token was issued to a signed-in user.
  userId?: string;
  email?: string;
  emailVerified?: boolean;
}

interface RegisteredAgent {
  agentId: string;
  displayName: string;
  launcherArn: string;
  owner: string;
  tools: string[];
  definitionHash?: string;
}

interface AgentEnvelopeUpdate {
  tools: string[];
}

interface TestRunCreateInput {
  tools: string[];
  prompt: string;
  spendCap: { amount: string; currency: string };
}

interface RegisteredAgentRow {
  agent_id: string;
  display_name: string | null;
  launcher_arn: string;
  owner_ref: string;
  tools: string[];
  definition_hash: string | null;
}

interface RunRequestRow {
  request_id: string;
  tenant_id: string;
  backend_id: string;
  agent_id: string;
  resource_version: string;
  resource: RunRequestResource;
  created_at: Date;
  updated_at: Date;
}

interface RunRequestStatusAttemptRow {
  backend_id: string;
  request_digest: Buffer;
  response: RunRequestResource;
}

interface AgentReadItem {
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

type AgentRuntime = AgentInventory["runtimes"][number];
type GovernanceGraph = NonNullable<AgentInventory["graph"]>;
type GovernanceNode = GovernanceGraph["nodes"][number];
type AgentDetail = AgentInventory & { agent: AgentReadItem };

interface HeldRunRow {
  run_id: string;
  tenant_id: string;
  backend_id: string;
  agent_ref: HeldRunReport["agentRef"];
  caller: HeldRunReport["caller"];
  request_digest: string;
  differences: HeldRunReport["differences"];
  hold_expires_at: Date;
  expired: boolean;
  report_digest: Buffer;
  decision: "approved" | "denied" | null;
  decided_at: Date | null;
}

interface PortalRunRow {
  run_id: string;
  backend_id: string;
  role_ref: string | null;
  document: RunResource;
  created_at: Date;
  latest_step_phase: string | null;
  approval_state: string | null;
  // The starting person's name from this tenant's users, when one is recorded.
  starter_name?: string | null;
}

interface PortalRunApprovalRow {
  hold_expires_at: Date;
  decision: "approved" | "denied" | null;
  decided_at: Date | null;
}

interface RunStatusAttemptRow {
  backend_id: string;
  request_digest: Buffer;
  response: RunResource;
}

interface PortalRunFilters {
  agent?: string;
  backend?: string;
  status?: string;
  role?: string;
  cursor?: string;
  limit: number;
}

interface PortalRunSummary {
  runId: string;
  agentId: string;
  backendId: string;
  roleRef?: string;
  startedBy?: { kind: string; id: string; name?: string };
  status: string;
  result?: string;
  startedAt: string;
}

interface PortalRunCursor {
  createdAt: string;
  runId: string;
}

function encodePortalRunCursor(cursor: PortalRunCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodePortalRunCursor(cursor: string): PortalRunCursor {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Record<string, unknown>;
    if (
      Object.keys(parsed).sort().join(",") !== "createdAt,runId" ||
      typeof parsed.createdAt !== "string" || Number.isNaN(Date.parse(parsed.createdAt)) ||
      typeof parsed.runId !== "string" || parsed.runId.length === 0 ||
      encodePortalRunCursor({ createdAt: parsed.createdAt, runId: parsed.runId }) !== cursor
    ) throw new Error("invalid cursor");
    return { createdAt: parsed.createdAt, runId: parsed.runId };
  } catch {
    throw new ApiError(400, "INVALID_REQUEST", "The page cursor is invalid.");
  }
}

function portalRunResult(row: PortalRunRow): string | undefined {
  if (row.approval_state === "held") return "held";
  if (row.approval_state === "denied" || row.approval_state === "expired") return "refused";
  if (row.latest_step_phase === "completed" || row.document.status.phase === "Succeeded") return "done";
  if (row.latest_step_phase === "failed" || row.document.status.phase === "Failed" ||
      row.document.status.phase === "Lost") return "failed";
  return undefined;
}

// A Run created from a test-run request is recorded only after its call returned, so it is finished, whatever phase
// an older record still shows. Its ID is the request's, not the run ID the backend's authority holds.
// What the owner asked for when a Run came from a test run in this tenant: the request has the Run's ID.
async function testRunDetail(
  transaction: TransactionSql,
  tenantId: string,
  runId: string,
): Promise<{ prompt: string; tools: string[]; spendCap: { amount: string; currency: string }; expiresAt?: string } | undefined> {
  const rows = await transaction<Array<{ resource: RunRequestResource }>>`
    SELECT resource FROM run_requests WHERE request_id = ${runId} AND tenant_id = ${tenantId}
  `;
  const spec = rows[0]?.resource.spec;
  if (spec === undefined) return undefined;
  return {
    prompt: spec.prompt,
    tools: spec.tools,
    spendCap: spec.spendCap,
    ...(spec.notAfter === undefined ? {} : { expiresAt: spec.notAfter }),
  };
}

async function fromTestRunRequest(transaction: TransactionSql, runId: string): Promise<boolean> {
  const rows = await transaction<Array<{ found: boolean }>>`
    SELECT EXISTS (SELECT 1 FROM run_requests WHERE request_id = ${runId}) AS found
  `;
  return rows[0]?.found === true;
}

function portalRunSummary(row: PortalRunRow): PortalRunSummary {
  const result = portalRunResult(row);
  const principal = row.document.spec.principal;
  const startedBy = principal.userRef === undefined
    ? principal.roleRef === undefined ? undefined : { kind: "service", id: principal.roleRef.id }
    : {
      kind: "person",
      id: principal.userRef.id,
      ...(typeof row.starter_name === "string" ? { name: row.starter_name } : {}),
    };
  return {
    runId: row.run_id,
    agentId: row.document.spec.agentDefinitionRef.id,
    backendId: row.backend_id,
    ...(row.role_ref === null ? {} : { roleRef: row.role_ref }),
    ...(startedBy === undefined ? {} : { startedBy }),
    status: row.document.status.phase,
    ...(result === undefined ? {} : { result }),
    startedAt: row.document.status.startedAt ?? row.document.metadata.createdAt ?? row.created_at.toISOString(),
  };
}

// A test run before the backend starts it: its request, listed as a run of the same ID with the request's phase.
function testRunRequestSummary(request: {
  request_id: string; backend_id: string; resource: RunRequestResource; created_at: Date; starter_name: string | null;
}): PortalRunSummary {
  const userRef = request.resource.spec.principal.userRef;
  return {
    runId: request.request_id,
    agentId: request.resource.spec.agentRef.id,
    backendId: request.backend_id,
    startedBy: { kind: "person", id: userRef.id, ...(request.starter_name === null ? {} : { name: request.starter_name }) },
    status: shownTestRunStatus(request.resource).phase,
    startedAt: request.resource.metadata.createdAt ?? request.created_at.toISOString(),
  };
}

function portalRunApprovalState(row: PortalRunApprovalRow, now: Date): string {
  if (row.decision !== null) return row.decision;
  return row.hold_expires_at.getTime() <= now.getTime() ? "expired" : "held";
}

function portalRunOutputs(value: unknown): Array<{ name: string; mediaType: string }> {
  return Array.isArray(value) ? value.flatMap((item) => {
    const output = record(item);
    return output !== undefined && typeof output.name === "string" && typeof output.mediaType === "string"
      ? [{ name: output.name, mediaType: output.mediaType }]
      : [];
  }) : [];
}

// The event ID prefix of a toolCall this control plane built from the gateway's own verdict.
const GATEWAY_CALL_PREFIX = "gateway-call-";

function portalRunEvent(document: RunEvent): Record<string, unknown> {
  const projected: Record<string, unknown> = {
    eventId: document.eventId,
    sequence: document.sequence,
    eventType: document.eventType,
    occurredAt: document.occurredAt,
  };
  const payload = record(document.payload);
  if (payload === undefined) return projected;
  if (document.eventType === "step") {
    const { name, phase, reason } = payload;
    if (typeof name === "string" && typeof phase === "string") {
      projected.step = { name, phase, ...(typeof reason === "string" ? { reason } : {}) };
    }
  } else if (document.eventType === "toolCall") {
    const decision = record(payload.decision);
    const outcome = record(payload.outcome);
    if (
      typeof payload.toolName === "string" && decision !== undefined && outcome !== undefined &&
      typeof decision.effect === "string" && typeof decision.reason === "string" &&
      typeof outcome.status === "string"
    ) {
      projected.toolCall = {
        toolName: payload.toolName,
        source: document.eventId.startsWith(GATEWAY_CALL_PREFIX) ? "gateway" : "runtime",
        decision: { effect: decision.effect, reason: decision.reason },
        outcome: {
          status: outcome.status,
          ...(typeof outcome.reason === "string" ? { reason: outcome.reason } : {}),
        },
      };
    }
  } else if (document.eventType === "modelUsage" && typeof payload.model === "string") {
    const cost = record(payload.cost);
    projected.modelUsage = {
      model: payload.model,
      ...(typeof payload.inputTokens === "number" ? { inputTokens: payload.inputTokens } : {}),
      ...(typeof payload.outputTokens === "number" ? { outputTokens: payload.outputTokens } : {}),
      ...(typeof payload.cachedInputTokens === "number" ? { cachedInputTokens: payload.cachedInputTokens } : {}),
      ...(cost !== undefined && typeof cost.amount === "number" && typeof cost.currency === "string"
        ? { cost: { amount: cost.amount, currency: cost.currency } }
        : {}),
    };
  } else if (document.eventType === "logChunk" && typeof payload.stream === "string") {
    projected.log = {
      stream: payload.stream,
      ...(typeof payload.byteLength === "number" ? { byteLength: payload.byteLength } : {}),
    };
  } else if (document.eventType === "output" && Array.isArray(payload.outputs)) {
    projected.outputs = portalRunOutputs(payload.outputs);
  } else if (
    document.eventType === "answer" && typeof payload.text === "string" &&
    typeof payload.part === "number" && typeof payload.parts === "number"
  ) {
    projected.answer = { text: payload.text, part: payload.part, parts: payload.parts };
  }
  return projected;
}

function portalRunStopReason(value: unknown): string {
  const input = record(value);
  if (input === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The stop request must be a JSON object.");
  }
  exactProperties(input, ["reason"], "stop request");
  const reason = requiredString(input.reason, "reason").trim();
  if (reason.length === 0) {
    throw new ApiError(400, "INVALID_REQUEST", "The stop reason is required.");
  }
  return reason;
}

interface EnrollmentStatusRow {
  token_id: string;
  expires_at: Date;
  consumed_at: Date | null;
  backend_id: string | null;
  registered_at: Date | null;
  last_heartbeat_at: Date | null;
  inventory_reported_at: Date | null;
}

interface DiscoveryRow {
  created_at?: Date;
  request_id: string;
  tenant_id: string;
  backend_id: string;
  resource_version: string;
  resource: DiscoveryRequest;
  phase: string;
  failure_reason: string | null;
  inventory_reported_at: Date | null;
}

interface ConnectionStatusAttemptRow {
  backend_id: string;
  request_digest: Buffer;
  response: ConnectionResource;
}

// How many recent inventory reports a backend's scan history keeps.
const INVENTORY_REPORTS_KEPT = 20;

interface InventoryReportRow {
  request_id: string | null;
  reported_at: Date;
  runtime_count: number | null;
  gateway_count: number | null;
  finding_count: number | null;
}

interface InventoryReportEntry {
  reportedAt: string;
  source: string;
  requestId?: string;
  runtimeCount?: number;
  gatewayCount?: number;
  findingCount?: number;
}

interface InventoryRow {
  backend_id: string;
  request_id: string | null;
  inventory: AgentInventory;
  reported_at: Date;
}

interface AgentGraphContext {
  backendId: string;
  graph: GovernanceGraph;
  node: GovernanceNode;
}

function registeredAgentReadItem(
  row: RegisteredAgentRow,
  findings: AgentInventory["findings"] = [],
  context?: AgentGraphContext,
  lastSeenAt?: Date,
): AgentReadItem {
  const governanceState = context === undefined
    ? undefined
    : graphGovernanceState(context.graph, context.node.id);
  return {
    agentId: row.agent_id,
    displayName: row.display_name ?? row.agent_id,
    assurance: "vouched",
    kind: "Registered agent",
    ...(context === undefined ? {} : {
      backend: {
        id: context.backendId,
        type: context.graph.backend.type,
        name: context.graph.backend.name,
      },
      identityNote: `Shares the identity reported for ${context.node.displayName}.`,
      instances: graphAgentInstances(context.graph, context.node.id),
    }),
    ...(governanceState === undefined ? {} : { governanceState }),
    ...(lastSeenAt === undefined ? {} : { lastSeenAt: lastSeenAt.toISOString() }),
    launcherArn: row.launcher_arn,
    owner: row.owner_ref,
    tools: row.tools,
    ...(row.definition_hash === null ? {} : { definitionHash: row.definition_hash }),
    findingCount: findings.length,
  };
}

function registeredAgentResponse(row: RegisteredAgentRow): RegisteredAgent {
  return {
    agentId: row.agent_id,
    displayName: row.display_name ?? row.agent_id,
    launcherArn: row.launcher_arn,
    owner: row.owner_ref,
    tools: row.tools,
    ...(row.definition_hash === null ? {} : { definitionHash: row.definition_hash }),
  };
}

function reportedGraph(inventory: AgentInventory): GovernanceGraph | undefined {
  return inventory.graphStatus?.status === "reported" ? inventory.graph : undefined;
}

function registeredAgentGraphContext(
  launcherArn: string,
  rows: InventoryRow[],
  inventories: AgentInventory[],
): AgentGraphContext | undefined {
  for (const [index, inventory] of inventories.entries()) {
    const graph = reportedGraph(inventory);
    const node = graph?.nodes.find((candidate) =>
      candidate.role === "agent" &&
      (candidate.nativeRef === launcherArn || candidate.id === launcherArn)
    );
    if (graph !== undefined && node !== undefined) {
      return { backendId: rows[index]!.backend_id, graph, node };
    }
  }
  return undefined;
}

function graphGovernanceState(graph: GovernanceGraph, nodeId: string): string | undefined {
  const states = graph.edges
    .filter((edge) => edge.relation === "starts" && edge.targetNodeId === nodeId)
    .map((edge) => edge.governance.state);
  if (states.length === 0) return undefined;
  if (states.every((state) => state === "enforced")) return "enforced";
  for (const state of ["bypass", "notChecked", "failsOpen", "auditOnly"] as const) {
    if (states.includes(state)) return state;
  }
  return states.find((state) => state !== "enforced");
}

function graphAgentInstances(
  graph: GovernanceGraph,
  nodeId: string,
): NonNullable<AgentReadItem["instances"]> {
  const capability = graph.capabilities.find(({ name }) => name === "instanceInventory");
  if (capability?.status !== "supported") {
    return {
      status: capability?.status ?? "notReported",
      ...(capability?.note === undefined ? {} : { note: capability.note }),
    };
  }
  const instanceIds = new Set(graph.edges
    .filter((edge) => edge.relation === "instanceOf" && edge.targetNodeId === nodeId)
    .map((edge) => edge.sourceNodeId));
  const count = graph.nodes.filter((candidate) =>
    candidate.role === "instance" && instanceIds.has(candidate.id)
  ).length;
  return {
    status: capability.status,
    count,
    ...(capability.note === undefined ? {} : { note: capability.note }),
  };
}

function discoveredAgentReadItem(
  graph: GovernanceGraph,
  node: GovernanceNode,
  context?: { backendId: string; reportedAt: Date },
): AgentReadItem {
  const governanceState = graphGovernanceState(graph, node.id);
  return {
    agentId: node.nativeRef ?? node.id,
    displayName: node.displayName,
    assurance: node.identity?.mode ?? "notReported",
    ...(context === undefined ? {} : {
      backend: { id: context.backendId, type: graph.backend.type, name: graph.backend.name },
    }),
    kind: node.nativeKind,
    ...(node.identity?.note === undefined ? {} : { identityNote: node.identity.note }),
    ...(node.status === undefined ? {} : { status: node.status }),
    ...(governanceState === undefined ? {} : { governanceState }),
    instances: graphAgentInstances(graph, node.id),
    findingCount: findingsForAgent(graph, node.id).length,
    ...(context === undefined ? {} : { lastSeenAt: context.reportedAt.toISOString() }),
  };
}

function findingsForAgent(graph: GovernanceGraph, agentId: string): GovernanceGraph["findings"] {
  return graph.findings.filter((finding) => finding.nodeIds.includes(agentId));
}

function discoveredAgentItems(
  inventory: AgentInventory,
  context?: { backendId: string; reportedAt: Date },
): AgentReadItem[] {
  const graph = reportedGraph(inventory);
  return graph === undefined
    ? []
    : graph.nodes.filter((node) => node.role === "agent").map((node) =>
      discoveredAgentReadItem(graph, node, context)
    );
}

function relatedGraphNodeIds(graph: GovernanceGraph, agentId: string): Set<string> {
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
  const nodeIds = new Set([agentId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of graph.edges) {
      if (!nodeIds.has(edge.sourceNodeId) && !nodeIds.has(edge.targetNodeId)) continue;
      for (const relatedId of [edge.sourceNodeId, edge.targetNodeId, edge.governance.checkNodeId]) {
        if (relatedId === undefined) continue;
        if (relatedId !== agentId && nodesById.get(relatedId)?.role === "agent") continue;
        if (!nodeIds.has(relatedId)) {
          nodeIds.add(relatedId);
          changed = true;
        }
      }
    }
  }
  for (const finding of findingsForAgent(graph, agentId)) {
    for (const relatedId of finding.nodeIds) nodeIds.add(relatedId);
  }
  return nodeIds;
}

function relatedAgentInventory(graph: GovernanceGraph, agentId: string): AgentInventory {
  const nodeIds = relatedGraphNodeIds(graph, agentId);
  const findings = findingsForAgent(graph, agentId);
  return {
    graphStatus: { status: "reported" },
    graph: {
      backend: graph.backend,
      capabilities: graph.capabilities,
      nodes: graph.nodes.filter((node) => nodeIds.has(node.id)),
      edges: graph.edges.filter((edge) => nodeIds.has(edge.sourceNodeId) && nodeIds.has(edge.targetNodeId)),
      findings,
    },
    runtimes: [],
    gateways: [],
    policyEngines: [],
    workloadIdentities: [],
    findings: [],
  };
}

function inventoryReportCounts(inventory: AgentInventory): {
  runtimeCount: number | null;
  gatewayCount: number | null;
  findingCount: number | null;
} {
  const graph = reportedGraph(inventory);
  if (graph === undefined) return { runtimeCount: null, gatewayCount: null, findingCount: null };
  return {
    runtimeCount: graph.nodes.filter((node) => node.role === "agent").length,
    gatewayCount: graph.nodes.filter((node) => node.role === "entry" || node.role === "toolGateway").length,
    findingCount: graph.findings.length,
  };
}

interface AuthorityRow {
  kind: AuthorityKind;
  resource_id: string;
  backend_id: string;
  resource_version: string;
  signed_digest: string;
  signing_key_id: string;
  signing_public_key: string;
  document: AuthorityResource;
}

interface AuthorityAttemptRow {
  request_digest: Buffer;
  response: AuthorityResource;
}

interface StatusAttemptRow extends AuthorityAttemptRow {
  backend_id: string;
}

interface ErrorBody {
  code: string;
  reason: string;
  retryable: boolean;
  requestId?: string;
}

const defaultDigest = Buffer.alloc(32);

class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function selectVersion(
  serverVersions: readonly string[],
  clientVersions: readonly string[] | undefined,
): string {
  const selected = serverVersions.find((version) => clientVersions?.includes(version));
  if (selected === undefined) {
    throw new ApiError(
      426,
      "UNSUPPORTED_VERSION",
      "The client and server do not share a supported version.",
    );
  }
  return selected;
}

function canonicalValue(value: unknown): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new ApiError(400, "INVALID_REQUEST", "The request contains a non-finite number.");
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalValue);
  }
  if (typeof value === "object") {
    const input = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(input).sort()) {
      if (input[key] !== undefined) {
        result[key] = canonicalValue(input[key]);
      }
    }
    return result;
  }
  throw new ApiError(400, "INVALID_REQUEST", "The request contains an unsupported value.");
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

function canonicalAuthority(value: unknown): string {
  const result = canonicalize(value);
  if (result === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The authority payload cannot be canonicalized.");
  }
  return result;
}

export function authorityDigest(value: unknown): string {
  return `sha256:${createHash("sha256")
    .update(canonicalAuthority(value), "utf8")
    .digest("hex")}`;
}

export function signAuthorityPayload(
  signed: unknown,
  privateKey: KeyObject,
  keyId: string,
): { algorithm: "Ed25519"; keyId: string; value: string } {
  return {
    algorithm: "Ed25519",
    keyId,
    value: sign(null, Buffer.from(canonicalAuthority(signed), "utf8"), privateKey)
      .toString("base64url"),
  };
}

export function verifyAuthorityResource(
  resource: unknown,
  publicKey: KeyObject,
  expectedKeyId: string,
): void {
  const spec = record(record(resource)?.spec);
  const signature = spec?.signature;
  const signed = spec?.signed;
  const signatureRecord = record(signature);
  const value = signatureRecord?.value;
  if (
    signed === undefined ||
    signatureRecord?.algorithm !== "Ed25519" ||
    signatureRecord.keyId !== expectedKeyId ||
    typeof value !== "string" ||
    !/^[A-Za-z0-9_-]{85}[AQgw]$/.test(value)
  ) {
    throw new ApiError(409, "INVALID_AUTHORITY", "The stored authority signature is invalid.");
  }
  const bytes = Buffer.from(value, "base64url");
  if (
    bytes.length !== 64 ||
    bytes.toString("base64url") !== value ||
    !verify(null, Buffer.from(canonicalAuthority(signed), "utf8"), publicKey, bytes)
  ) {
    throw new ApiError(409, "INVALID_AUTHORITY", "The stored authority signature is invalid.");
  }
}

export function hashSecret(secret: string): Buffer {
  return createHash("sha256").update(secret, "utf8").digest();
}

export function verifySecret(secret: string, expectedDigest: Buffer): boolean {
  const digest = hashSecret(secret);
  const comparable = expectedDigest.length === digest.length ? expectedDigest : defaultDigest;
  const equal = timingSafeEqual(digest, comparable);
  return equal && expectedDigest.length === digest.length;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new ApiError(400, "INVALID_REQUEST", `The ${field} field must be a non-empty string.`);
  }
  return value;
}

function httpsUrl(value: unknown, field: string): string {
  const text = requiredString(value, field);
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    throw new ApiError(400, "INVALID_REQUEST", `The ${field} field must be an HTTPS URL without credentials.`);
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") {
    throw new ApiError(400, "INVALID_REQUEST", `The ${field} field must be an HTTPS URL without credentials.`);
  }
  return parsed.toString();
}

function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.length === 0)) {
    throw new ApiError(400, "INVALID_REQUEST", `The ${field} field must contain strings.`);
  }
  return value;
}

function exactProperties(
  input: Record<string, unknown>,
  fields: readonly string[],
  subject: string,
): void {
  const allowed = new Set(fields);
  if (Object.keys(input).some((key) => !allowed.has(key))) {
    throw new ApiError(400, "INVALID_REQUEST", `The ${subject} contains an unsupported field.`);
  }
}

function objectReference(value: unknown, field: string): { id: string } {
  const reference = record(value);
  if (reference === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", `The ${field} field must be an object reference.`);
  }
  exactProperties(reference, ["id", "generation", "resourceVersion"], field);
  if (
    reference.generation !== undefined &&
    (!Number.isInteger(reference.generation) || (reference.generation as number) < 1)
  ) {
    throw new ApiError(400, "INVALID_REQUEST", `The ${field}.generation field must be a positive integer.`);
  }
  if (reference.resourceVersion !== undefined) {
    requiredString(reference.resourceVersion, `${field}.resourceVersion`);
  }
  return { id: requiredString(reference.id, `${field}.id`) };
}

function money(value: unknown, field: string): { amount: string; currency: string } {
  const input = record(value);
  if (input === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", `The ${field} field must be money.`);
  }
  exactProperties(input, ["amount", "currency"], field);
  const amount = requiredString(input.amount, `${field}.amount`);
  const currency = requiredString(input.currency, `${field}.currency`);
  if (!/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(amount) || !/^[A-Z]{3}$/.test(currency)) {
    throw new ApiError(400, "INVALID_REQUEST", `The ${field} field is not valid money.`);
  }
  return { amount, currency };
}

function compareDecimal(first: string, second: string): number {
  const [firstInteger, firstFraction = ""] = first.split(".");
  const [secondInteger, secondFraction = ""] = second.split(".");
  if (firstInteger!.length !== secondInteger!.length) {
    return firstInteger!.length < secondInteger!.length ? -1 : 1;
  }
  if (firstInteger !== secondInteger) return firstInteger! < secondInteger! ? -1 : 1;
  const length = Math.max(firstFraction.length, secondFraction.length);
  const normalizedFirst = firstFraction.padEnd(length, "0");
  const normalizedSecond = secondFraction.padEnd(length, "0");
  return normalizedFirst === normalizedSecond ? 0 : normalizedFirst < normalizedSecond ? -1 : 1;
}

function validateNotAfter(value: unknown): void {
  const notAfter = new Date(requiredString(value, "notAfter"));
  if (!Number.isFinite(notAfter.getTime()) || notAfter.getTime() <= Date.now()) {
    throw new ApiError(400, "INVALID_REQUEST", "The authority has expired.");
  }
}

function validateAuthorityAdmission(
  kind: AuthorityKind,
  value: unknown,
  pathRunId?: string,
): Record<string, unknown> {
  const input = record(value);
  if (input === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The authority request must be a JSON object.");
  }
  if (kind === "FlowGrant") {
    exactProperties(input, [
      "grantId", "backendRef", "workflowDigest", "principal", "toolsByStep",
      "launcherToolsByStep", "loopBounds", "spendCap", "policySequence", "notAfter",
    ], "FlowGrant request");
    requiredString(input.grantId, "grantId");
    objectReference(input.backendRef, "backendRef");
    requiredString(input.workflowDigest, "workflowDigest");
    if (
      record(input.principal) === undefined || record(input.toolsByStep) === undefined ||
      (input.launcherToolsByStep !== undefined && record(input.launcherToolsByStep) === undefined)
    ) {
      throw new ApiError(400, "INVALID_REQUEST", "The principal and toolsByStep fields must be objects.");
    }
    const bounds = record(input.loopBounds);
    if (bounds === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "The loopBounds field must be an object.");
    }
    for (const bound of Object.values(bounds)) {
      const item = record(bound);
      if (
        item === undefined ||
        !Number.isInteger(item.maxTraversals) ||
        (item.maxTraversals as number) < 1
      ) {
        throw new ApiError(400, "INVALID_REQUEST", "Each loop bound must have a positive maxTraversals value.");
      }
      exactProperties(item, ["maxTraversals"], "loop bound");
    }
    money(input.spendCap, "spendCap");
    if (!Number.isInteger(input.policySequence) || (input.policySequence as number) < 1) {
      throw new ApiError(400, "INVALID_REQUEST", "The policySequence field must be a positive integer.");
    }
  } else if (kind === "BudgetLease") {
    exactProperties(input, ["leaseId", "backendRef", "amount", "cap", "notAfter"], "BudgetLease request");
    requiredString(input.leaseId, "leaseId");
    objectReference(input.backendRef, "backendRef");
    const amount = money(input.amount, "amount");
    const cap = money(input.cap, "cap");
    if (amount.currency !== cap.currency) {
      throw new ApiError(400, "INVALID_REQUEST", "The budget amount and cap must use the same currency.");
    }
    if (compareDecimal(amount.amount, cap.amount) > 0) {
      throw new ApiError(400, "INVALID_REQUEST", "The budget amount must not exceed its cap.");
    }
  } else {
    exactProperties(input, [
      "approvalId", "backendRef", "runRef", "decisionRequestId", "subjectRef",
      "decision", "notAfter",
    ], "ApprovalRecord request");
    requiredString(input.approvalId, "approvalId");
    objectReference(input.backendRef, "backendRef");
    const run = objectReference(input.runRef, "runRef");
    if (run.id !== pathRunId) {
      throw new ApiError(400, "INVALID_REQUEST", "The approval record must refer to the Run in the request path.");
    }
    requiredString(input.decisionRequestId, "decisionRequestId");
    requiredString(input.subjectRef, "subjectRef");
    if (input.decision !== "approved" && input.decision !== "denied") {
      throw new ApiError(400, "INVALID_REQUEST", "The decision field is not supported.");
    }
  }
  validateNotAfter(input.notAfter);
  return input;
}

function loadAuthorityRuntime(config: ApiConfig): AuthorityRuntime {
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey(readFileSync(config.authoritySigningPrivateKeyFile));
  } catch {
    throw new Error("AUTHORITY_SIGNING_PRIVATE_KEY_FILE must contain a readable private key.");
  }
  if (privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error("AUTHORITY_SIGNING_PRIVATE_KEY_FILE must contain an Ed25519 private key.");
  }
  const publicKey = createPublicKey(privateKey);
  const publicJwk = publicKey.export({ format: "jwk" });
  if (publicJwk.kty !== "OKP" || publicJwk.crv !== "Ed25519" || typeof publicJwk.x !== "string") {
    throw new Error("AUTHORITY_SIGNING_PRIVATE_KEY_FILE must contain an Ed25519 private key.");
  }
  const publicKeys: Record<string, { kty: "OKP"; crv: "Ed25519"; x: string }> = {
    [config.authoritySigningKeyId]: { kty: "OKP", crv: "Ed25519", x: publicJwk.x },
  };
  for (const [keyId, value] of Object.entries(config.authorityOverlapKeys ?? {})) {
    if (
      keyId === "" || keyId === config.authoritySigningKeyId || value === null ||
      typeof value !== "object" || Array.isArray(value)
    ) throw new Error("AUTHORITY_OVERLAP_KEYS_JSON must contain distinct Ed25519 public keys.");
    const jwk = value as Record<string, unknown>;
    const x = jwk.x;
    if (
      Object.keys(jwk).sort().join(",") !== "crv,kty,x" || jwk.kty !== "OKP" ||
      jwk.crv !== "Ed25519" || typeof x !== "string" ||
      Buffer.from(x, "base64url").length !== 32 || Buffer.from(x, "base64url").toString("base64url") !== x
    ) throw new Error("AUTHORITY_OVERLAP_KEYS_JSON must contain distinct Ed25519 public keys.");
    publicKeys[keyId] = { kty: "OKP", crv: "Ed25519", x };
  }
  return {
    privateKey,
    publicKeyPem: publicKey.export({ format: "pem", type: "spki" }).toString(),
    publicKeys,
  };
}

function loadRunTokenRuntime(config: ApiConfig): RunTokenRuntime {
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey(readFileSync(config.runTokenSigningPrivateKeyFile));
  } catch {
    throw new Error("RUN_TOKEN_SIGNING_PRIVATE_KEY_FILE must contain a readable private key.");
  }
  if (
    privateKey.asymmetricKeyType !== "ec" ||
    privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1"
  ) {
    throw new Error("RUN_TOKEN_SIGNING_PRIVATE_KEY_FILE must contain a P-256 private key.");
  }
  const publicJwk = createPublicKey(privateKey).export({ format: "jwk" });
  return {
    privateKey,
    publicKey: createPublicKey(privateKey),
    publicJwk: {
      ...publicJwk,
      alg: "ES256",
      kid: config.runTokenSigningKeyId,
      use: "sig",
    },
  };
}

function validateRegistrationRequest(value: unknown): RegistrationRequest {
  const input = record(value);
  if (input === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The registration request must be a JSON object.");
  }
  requiredString(input.instanceId, "instanceId");
  const leaseGeneration = requiredString(input.leaseGeneration, "leaseGeneration");
  if (!/^(0|[1-9][0-9]*)$/.test(leaseGeneration)) {
    throw new ApiError(
      400,
      "INVALID_REQUEST",
      "The leaseGeneration field must be an unsigned decimal string.",
    );
  }
  requiredString(input.governorVersion, "governorVersion");
  stringArray(input.supportedProtocolVersions, "supportedProtocolVersions");
  stringArray(input.supportedResourceApiVersions, "supportedResourceApiVersions");
  if (record(input.capabilities) === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The capabilities field must be an object.");
  }
  return input as RegistrationRequest;
}

function backendCapabilities(
  request: RegistrationRequest,
): BackendResource["spec"]["capabilities"] {
  const capabilities = record(request.capabilities);
  if (capabilities === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The capabilities field must be an object.");
  }
  const supportedFeatures = stringArray(capabilities.supportedFeatures, "supportedFeatures");
  if (new Set(supportedFeatures).size !== supportedFeatures.length) {
    throw new ApiError(400, "INVALID_REQUEST", "The supportedFeatures field must be unique.");
  }

  const containment = record(capabilities.runtimeContainment);
  if (containment === undefined || !Array.isArray(containment.controls)) {
    throw new ApiError(
      400,
      "INVALID_REQUEST",
      "The runtimeContainment field must include a description and controls.",
    );
  }
  const controls = containment.controls.map((value) => {
    const control = record(value);
    if (control === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "Each containment control must be an object.");
    }
    const parameters = record(control.parameters);
    return {
      kind: requiredString(control.kind, "containment control kind"),
      description: requiredString(control.description, "containment control description"),
      ...(parameters === undefined ? {} : { parameters }),
    };
  });

  const gateway = record(capabilities.modelGateway);
  if (gateway === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The modelGateway field must be an object.");
  }
  const spendLevel = requiredString(gateway.spendLevel, "modelGateway spendLevel");
  if (spendLevel !== "enforced" && spendLevel !== "observed" && spendLevel !== "none") {
    throw new ApiError(400, "INVALID_REQUEST", "The modelGateway spendLevel is not supported.");
  }

  // The driver the Governor runs, when it names one; Governors that predate it send none.
  const driver = capabilities.driver === undefined ? undefined : record(capabilities.driver);
  if (capabilities.driver !== undefined && driver === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The driver field must be an object.");
  }
  const optionalString = (value: unknown, field: string) =>
    value === undefined ? undefined : requiredString(value, field);
  const driverVersion = optionalString(driver?.version, "driver version");
  const driverInterfaceVersion = optionalString(driver?.interfaceVersion, "driver interfaceVersion");
  const connectionKinds = capabilities.connectionKinds === undefined
    ? undefined
    : connectionKindList(capabilities.connectionKinds);

  return {
    supportedFeatures,
    runtimeContainment: {
      description: requiredString(containment.description, "runtimeContainment description"),
      controls,
    },
    modelGateway: {
      kind: requiredString(gateway.kind, "modelGateway kind"),
      spendLevel,
    },
    ...(connectionKinds === undefined ? {} : { connectionKinds }),
    ...(driver === undefined ? {} : {
      driver: {
        kind: requiredString(driver.kind, "driver kind"),
        ...(driverVersion === undefined ? {} : { version: driverVersion }),
        ...(driverInterfaceVersion === undefined ? {} : { interfaceVersion: driverInterfaceVersion }),
      },
    }),
  };
}

type ConnectionKinds = NonNullable<BackendResource["spec"]["capabilities"]["connectionKinds"]>;
type EncryptionKeys = NonNullable<BackendResource["spec"]["encryptionKeys"]>;

function connectionKindList(value: unknown): ConnectionKinds {
  if (!Array.isArray(value)) {
    throw new ApiError(400, "INVALID_REQUEST", "The connectionKinds field must be an array.");
  }
  return value.map((item) => {
    if (typeof item === "string") return requiredString(item, "connection kind");
    const kind = record(item);
    if (kind === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "Each connection kind must be a name or an object.");
    }
    const modes = kind.modes === undefined ? undefined : stringArray(kind.modes, "connection kind modes");
    const secretFields = kind.secretFields === undefined
      ? undefined
      : stringArray(kind.secretFields, "connection kind secretFields");
    if (modes !== undefined && new Set(modes).size !== modes.length) {
      throw new ApiError(400, "INVALID_REQUEST", "Connection kind modes must be unique.");
    }
    if (secretFields !== undefined && new Set(secretFields).size !== secretFields.length) {
      throw new ApiError(400, "INVALID_REQUEST", "Connection kind secretFields must be unique.");
    }
    const parameters = kind.parameters === undefined ? undefined : connectionKindParameters(kind.parameters);
    const tools = kind.tools === undefined ? undefined : connectionKindTools(kind.tools);
    const defaultScopes = kind.defaultScopes === undefined ? undefined : connectionKindDefaultScopes(kind.defaultScopes);
    const delegatedAuthorization = kind.delegatedAuthorization === undefined
      ? undefined
      : delegatedAuthorizationDeclaration(kind.delegatedAuthorization);
    return {
      kind: requiredString(kind.kind, "connection kind"),
      ...(modes === undefined ? {} : { modes }),
      ...(secretFields === undefined ? {} : { secretFields }),
      ...(parameters === undefined ? {} : { parameters }),
      ...(defaultScopes === undefined ? {} : { defaultScopes }),
      ...(tools === undefined ? {} : { tools }),
      ...(delegatedAuthorization === undefined ? {} : { delegatedAuthorization }),
    };
  });
}

function connectionKindTools(value: unknown): Array<{ name: string; action: "read" | "write" | "delete" }> {
  if (!Array.isArray(value)) {
    throw new ApiError(400, "INVALID_REQUEST", "The connection kind tools field must be an array.");
  }
  const tools = value.map((value) => {
    const tool = record(value);
    if (tool === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "Each connection kind tool must be an object.");
    }
    exactProperties(tool, ["name", "action"], "connection kind tool");
    const name = requiredString(tool.name, "connection kind tool name");
    const action = requiredString(tool.action, "connection kind tool action");
    if (action !== "read" && action !== "write" && action !== "delete") {
      throw new ApiError(400, "INVALID_REQUEST", "The connection kind tool action is not supported.");
    }
    return { name, action: action as "read" | "write" | "delete" };
  });
  if (new Set(tools.map(({ name }) => name)).size !== tools.length) {
    throw new ApiError(400, "INVALID_REQUEST", "Connection kind tool names must be unique.");
  }
  return tools;
}

const RESERVED_AUTHORIZATION_PARAMETERS = new Set([
  "client_id", "code_challenge", "code_challenge_method", "redirect_uri", "response_type", "scope", "state",
]);

function delegatedAuthorizationDeclaration(value: unknown): NonNullable<
  Exclude<ConnectionKinds[number], string>["delegatedAuthorization"]
> {
  const input = record(value);
  if (input === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The delegatedAuthorization field must be an object.");
  }
  if (input.owner === "backend") {
    exactProperties(input, ["owner", "scopes"], "delegatedAuthorization");
    return { owner: "backend", scopes: delegatedAuthorizationScopes(input.scopes) };
  }
  exactProperties(input, ["authorizationEndpoint", "clientIdParameter", "scopes", "queryParameters"], "delegatedAuthorization");
  const endpointText = requiredString(input.authorizationEndpoint, "delegated authorization endpoint");
  let endpoint: URL;
  try {
    endpoint = new URL(endpointText);
  } catch {
    throw new ApiError(400, "INVALID_REQUEST", "The delegated authorization endpoint must be an HTTPS URL.");
  }
  if (endpoint.protocol !== "https:" || endpoint.username !== "" || endpoint.password !== "" ||
    endpoint.search !== "" || endpoint.hash !== "") {
    throw new ApiError(400, "INVALID_REQUEST", "The delegated authorization endpoint must be an HTTPS URL without credentials, query parameters or a fragment.");
  }
  const clientIdParameter = requiredString(input.clientIdParameter, "delegated authorization clientIdParameter");
  if (!CONNECTION_PARAMETER_NAME.test(clientIdParameter)) {
    throw new ApiError(400, "INVALID_REQUEST", "The delegated authorization clientIdParameter must name a connection parameter.");
  }
  const scopes = delegatedAuthorizationScopes(input.scopes);
  const query = input.queryParameters === undefined ? undefined : record(input.queryParameters);
  if (input.queryParameters !== undefined && query === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "Delegated authorization queryParameters must be an object.");
  }
  const queryParameters = query === undefined ? undefined : Object.fromEntries(Object.entries(query).map(([name, item]) => {
    if (name === "" || RESERVED_AUTHORIZATION_PARAMETERS.has(name) || typeof item !== "string") {
      throw new ApiError(400, "INVALID_REQUEST", "Delegated authorization fixed parameters cannot replace OAuth or PKCE parameters.");
    }
    return [name, item];
  }));
  return {
    authorizationEndpoint: endpoint.toString(),
    clientIdParameter,
    scopes,
    ...(queryParameters === undefined ? {} : { queryParameters }),
  };
}

// Scope text: printable ASCII without spaces (an OAuth scope token), each listed once. Only the syntax is checked;
// which scopes a system grants is the system's call.
const SCOPE_TEXT = /^[\x21-\x7E]+$/u;

function scopeList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((scope) => typeof scope !== "string" || !SCOPE_TEXT.test(scope)) ||
    new Set(value).size !== value.length) {
    throw new ApiError(400, "INVALID_REQUEST", `Each scope in ${field} must be text without spaces, listed once.`);
  }
  return value as string[];
}

// Each mode's suggested scopes, by mode: they only prefill the admin's choice.
function connectionKindDefaultScopes(value: unknown): Record<string, string[]> {
  const input = record(value);
  if (input === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "Each scope in defaultScopes must be listed by mode.");
  }
  return Object.fromEntries(Object.entries(input).map(([mode, scopes]) => [mode, scopeList(scopes, "defaultScopes")]));
}

function delegatedAuthorizationScopes(value: unknown): string[] {
  const scopes = stringArray(value, "delegated authorization scopes");
  if (scopes.length === 0 || scopes.some((scope) => scope.trim() !== scope || scope === "" || /\s/u.test(scope)) ||
    new Set(scopes).size !== scopes.length) {
    throw new ApiError(400, "INVALID_REQUEST", "Delegated authorization scopes must be unique non-empty values without spaces.");
  }
  return scopes;
}

const CONNECTION_PARAMETER_NAME = /^[A-Za-z][A-Za-z0-9]{0,31}$/u;
const CONNECTION_PARAMETER_TEXT = /^[\x20-\x7E]{1,256}$/u;
const MAX_CONNECTION_PARAMETERS = 8;

// The non-secret values a system's connections need, as its backend declares them. The shape of a value is a
// named format, never a pattern supplied by the backend, so a backend cannot hand the control plane an
// expression to evaluate.
function connectionKindParameters(value: unknown): Array<{ name: string; description?: string; format?: string }> {
  if (!Array.isArray(value) || value.length > MAX_CONNECTION_PARAMETERS) {
    throw new ApiError(400, "INVALID_REQUEST", "Connection kind parameters must be an array of at most 8 entries.");
  }
  const parameters = value.map((item) => {
    const parameter = record(item);
    if (parameter === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "Each connection kind parameter must be an object.");
    }
    const name = requiredString(parameter.name, "connection kind parameter name");
    if (!CONNECTION_PARAMETER_NAME.test(name)) {
      throw new ApiError(400, "INVALID_REQUEST", "A connection kind parameter name must be 1 to 32 letters and digits, starting with a letter.");
    }
    const description = parameter.description === undefined
      ? undefined
      : requiredString(parameter.description, "connection kind parameter description");
    if (description !== undefined && description.length > 256) {
      throw new ApiError(400, "INVALID_REQUEST", "A connection kind parameter description is longer than 256 characters.");
    }
    const format = parameter.format === undefined ? undefined : requiredString(parameter.format, "connection kind parameter format");
    return {
      name,
      ...(description === undefined ? {} : { description }),
      ...(format === undefined ? {} : { format }),
    };
  });
  if (new Set(parameters.map((parameter) => parameter.name)).size !== parameters.length) {
    throw new ApiError(400, "INVALID_REQUEST", "Connection kind parameter names must be unique.");
  }
  return parameters;
}

// A connection's parameters against what its backend declares for the system: exactly the declared names, each
// value in its declared format. A system that declares none takes none.
function parametersMatchDeclaration(
  parameters: Record<string, string> | undefined,
  declared: Array<{ name: string; format?: string }>,
): boolean {
  const given = parameters ?? {};
  const names = Object.keys(given);
  return names.length === declared.length && declared.every((parameter) => {
    // Own members only: a declared name such as "constructor" is not found on an object that lacks it.
    if (!Object.hasOwn(given, parameter.name)) return false;
    const value = given[parameter.name]!;
    return parameter.format !== "uuid" || UUID.test(value);
  });
}

// A backend may offer several authorization modes for one system with different fields and parameters. Legacy
// name-only declarations and object declarations without modes mean service mode only; delegated support is
// always explicit.
function connectionDeclarationFor(
  declarations: ConnectionKinds | undefined,
  kind: string,
  mode: string,
): ConnectionKinds[number] | undefined {
  return declarations?.find((candidate) => {
    if (typeof candidate === "string") return candidate === kind && mode === "service";
    if (candidate.kind !== kind) return false;
    return candidate.modes?.includes(mode) ?? mode === "service";
  });
}

// The algorithms a published connection key may name, and the suites a key may be used in. A later algorithm
// is added here with its key checks; a later suite is added to the contract's connection-value.json.
const CONNECTION_KEY_ALGORITHMS = new Set(["RSA-OAEP-256"]);
// The contract's limits and suite parameters for an encrypted connection value. The Governor reads the same file.
const CONNECTION_VALUE: {
  maxPlaintextBytes: number;
  freshnessSeconds: number;
  clockToleranceSeconds: number;
  suites: Record<string, { recipientAlgorithms: string[]; dataKeyBytes: number; nonceBytes: number; tagBytes: number }>;
} = JSON.parse(readFileSync(new URL("connection-value.json", contractDirectory), "utf8"));
const CONNECTION_VALUE_SUITES = new Set(Object.keys(CONNECTION_VALUE.suites));

type EncryptedConnectionValue = NonNullable<components["schemas"]["ConnectionCreateRequest"]["encryptedValue"]>;

// Unpadded base64url that decodes and re-encodes to itself, or undefined.
function base64urlBytes(value: unknown): Buffer | undefined {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/u.test(value)) return undefined;
  const bytes = Buffer.from(value, "base64url");
  return bytes.toString("base64url") === value ? bytes : undefined;
}

// The shape of a submitted value, before it is matched to a backend: version 2 of the envelope, a suite this
// control plane knows, one recipient entry per algorithm the suite names, and sizes within the contract's limits.
// The value cannot be read here; what is checked is that nothing but a well-formed envelope is stored.
function encryptedConnectionValue(encrypted: Record<string, unknown>, now: Date = new Date()): EncryptedConnectionValue {
  const refuse = (reason: string): never => { throw new ApiError(400, "INVALID_REQUEST", reason); };
  if (encrypted.version === undefined) {
    refuse("The encrypted value uses the first format, which is no longer accepted. Submit a version 2 value.");
  }
  exactProperties(encrypted, ["format", "version", "suite", "issuedAt", "recipients", "nonce", "ciphertext"], "encrypted value");
  if (encrypted.format !== "encrypted" || encrypted.version !== 2) {
    refuse("The encrypted value format or version is not supported.");
  }
  // The time is the submitting device's own. An obviously stale or future value is refused here so the user
  // hears at once; the backend's check on its own clock, before it uses the value, is the one that counts.
  const issuedAt = encrypted.issuedAt;
  if (typeof issuedAt !== "number" || !Number.isSafeInteger(issuedAt) || issuedAt < 0) {
    return refuse("The encrypted value must say when it was encrypted, in whole seconds.");
  }
  const age = Math.floor(now.getTime() / 1_000) - issuedAt;
  if (age > CONNECTION_VALUE.freshnessSeconds + CONNECTION_VALUE.clockToleranceSeconds) {
    return refuse("The submitted value has expired. Enter it again; if it keeps expiring, check this device's clock.");
  }
  if (age < -CONNECTION_VALUE.clockToleranceSeconds) {
    return refuse("The submitted value is dated in the future. Check this device's clock and enter it again.");
  }
  const suiteName = requiredString(encrypted.suite, "encrypted value suite");
  const suite = CONNECTION_VALUE.suites[suiteName];
  if (suite === undefined) return refuse("The encrypted value suite is not supported.");
  if (!Array.isArray(encrypted.recipients) || encrypted.recipients.length !== suite.recipientAlgorithms.length) {
    return refuse("The encrypted value does not have the recipients its suite requires.");
  }
  const recipients = encrypted.recipients.map((item, index) => {
    const recipient = record(item);
    if (recipient === undefined) return refuse("Each encrypted value recipient must be an object.");
    exactProperties(recipient, ["keyId", "algorithm", "encapsulation"], "encrypted value recipient");
    if (recipient.algorithm !== suite.recipientAlgorithms[index]) {
      return refuse("The encrypted value does not have the recipients its suite requires.");
    }
    if (base64urlBytes(recipient.encapsulation) === undefined) {
      return refuse("An encrypted value recipient's encapsulation must be unpadded base64url.");
    }
    return {
      keyId: requiredString(recipient.keyId, "encrypted value recipient keyId"),
      algorithm: recipient.algorithm as string,
      encapsulation: recipient.encapsulation as string,
    };
  });
  if (base64urlBytes(encrypted.nonce)?.length !== suite.nonceBytes) {
    return refuse("The encrypted value nonce is not the size its suite requires.");
  }
  const ciphertext = base64urlBytes(encrypted.ciphertext);
  if (ciphertext === undefined || ciphertext.length <= suite.tagBytes) {
    return refuse("The encrypted value ciphertext must be unpadded base64url with its authentication tag.");
  }
  if (ciphertext.length > CONNECTION_VALUE.maxPlaintextBytes + suite.tagBytes) {
    return refuse(`The encrypted value is larger than the ${CONNECTION_VALUE.maxPlaintextBytes} bytes a connection value may be.`);
  }
  return {
    format: "encrypted",
    version: 2,
    suite: suiteName,
    issuedAt,
    recipients,
    nonce: encrypted.nonce as string,
    ciphertext: encrypted.ciphertext as string,
  };
}

// Per key algorithm: whether an encapsulation has the size that key produces. An algorithm without an entry
// here fails closed, so a later algorithm is usable only once its own check is added.
const ENCAPSULATION_FITS: Record<string, (key: EncryptionKeys[number], encapsulation: Buffer) => boolean> = {
  // RSA-OAEP output is exactly as long as the key's modulus.
  "RSA-OAEP-256": (key, encapsulation) =>
    typeof key.publicKeyJwk.n === "string" && encapsulation.length === Buffer.from(key.publicKeyJwk.n, "base64url").length,
};

// Whether a submitted value fits the selected backend: every recipient names a current key of that backend,
// with that key's algorithm, published for the value's suite, and an encapsulation of that key's size.
function valueMatchesBackendKeys(value: EncryptedConnectionValue, keys: EncryptionKeys): boolean {
  return value.recipients.every((recipient) => {
    const key = keys.find((candidate) => candidate.keyId === recipient.keyId && candidate.algorithm === recipient.algorithm);
    return key !== undefined &&
      (key.suites ?? []).includes(value.suite) &&
      ENCAPSULATION_FITS[key.algorithm]?.(key, Buffer.from(recipient.encapsulation, "base64url")) === true;
  });
}

function authorizationEncryptionKey(backend: BackendResource): EncryptionKeys[number] {
  const suiteName = "RSA-OAEP-256+A256GCM";
  const key = (backend.spec.encryptionKeys ?? []).find((candidate) =>
    candidate.algorithm === "RSA-OAEP-256" &&
    (candidate.suites ?? []).includes(suiteName) &&
    candidate.publicKeyJwk !== undefined
  );
  if (key === undefined) {
    throw new ApiError(409, "RESOURCE_CONFLICT", "The selected backend has no current key for delegated authorization.");
  }
  return key;
}

// The API can create provider codes and PKCE verifiers, but it cannot keep readable copies. Both values are
// immediately sealed to the key selected at authorization start, so a heartbeat key rotation cannot split them.
function encryptAuthorizationMaterial(
  connection: ConnectionResource,
  key: EncryptionKeys[number],
  plaintext: Record<string, string>,
  now: Date = new Date(),
): EncryptedAuthorizationMaterial {
  const suiteName = "RSA-OAEP-256+A256GCM";
  const suite = CONNECTION_VALUE.suites[suiteName]!;
  const issuedAt = Math.floor(now.getTime() / 1_000);
  const dataKey = randomBytes(suite.dataKeyBytes);
  const nonce = randomBytes(suite.nonceBytes);
  let encapsulation: string;
  try {
    encapsulation = publicEncrypt({
      key: createPublicKey({ key: key.publicKeyJwk as JsonWebKey, format: "jwk" }),
      oaepHash: "sha256",
      padding: constants.RSA_PKCS1_OAEP_PADDING,
    }, dataKey).toString("base64url");
  } catch {
    throw new ApiError(409, "RESOURCE_CONFLICT", "The selected backend's delegated authorization key is not valid.");
  }
  const recipients = [{ keyId: key.keyId, algorithm: key.algorithm, encapsulation }];
  const authenticatedData = canonicalize({
    version: 2,
    suite: suiteName,
    keyIds: recipients.map((recipient) => recipient.keyId),
    backendId: connection.spec.backendRef.id,
    connectionKind: connection.spec.connectionKind,
    name: connection.spec.name,
    mode: connection.spec.authorization.mode,
    issuedAt,
    subjectRef: connection.spec.authorization.subjectRef,
    ...(connection.spec.parameters === undefined ? {} : { parameters: connection.spec.parameters }),
  });
  if (authenticatedData === undefined) {
    throw new ApiError(500, "INTERNAL_ERROR", "The authorization material could not be protected.");
  }
  const cipher = createCipheriv("aes-256-gcm", dataKey, nonce);
  cipher.setAAD(Buffer.from(authenticatedData, "utf8"));
  const ciphertext = Buffer.concat([
    cipher.update(canonicalJson(plaintext), "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return {
    format: "encrypted",
    version: 2,
    suite: suiteName,
    issuedAt,
    recipients,
    nonce: nonce.toString("base64url"),
    ciphertext: ciphertext.toString("base64url"),
  };
}

function authorizationHmacKey(key: Buffer, purpose: "state" | "confirmation"): Buffer {
  return Buffer.from(hkdfSync(
    "sha256",
    key,
    Buffer.from("hypershell-delegated-authorization-v1", "utf8"),
    Buffer.from(purpose, "utf8"),
    32,
  ));
}

// State is reproducible for an idempotent start response but never stored in readable form. A purpose-derived
// key keeps callback state separate from run-token signatures; the database keeps only the state's digest.
function authorizationState(key: Buffer, authorizationRequestId: string): string {
  return createHmac("sha256", authorizationHmacKey(key, "state"))
    .update(authorizationRequestId, "ascii")
    .digest("base64url");
}

// The callback-browser confirmation is reproducible only for the parked provider code. The starter knows the
// request and state but not this purpose-derived result, and the database stores only its digest.
function authorizationConfirmation(
  key: Buffer,
  authorizationRequestId: string,
  codeDigest: Buffer,
): string {
  return createHmac("sha256", authorizationHmacKey(key, "confirmation"))
    .update(authorizationRequestId, "ascii")
    .update(codeDigest)
    .digest("base64url");
}

function authorizationResult(
  origin: string,
  authorizationRequestId: string,
  confirmationToken?: string,
): string {
  const result = new URL("/api/v1/oauth/result", origin);
  result.hash = new URLSearchParams({
    authorizationRequestId,
    ...(confirmationToken === undefined ? { result: "cancelled" } : { confirmationToken }),
  }).toString();
  return result.toString();
}

function acceptedAuthorizationRequest(
  row: Pick<AuthorizationRequestRow, "authorization_request_id" | "resource_version" | "authorization_url" | "expires_at">,
  state?: string,
): components["schemas"]["AuthorizationRequestAccepted"] {
  return {
    authorizationRequestId: row.authorization_request_id,
    resourceVersion: row.resource_version,
    expiresAt: row.expires_at.toISOString(),
    ...(row.authorization_url === null || state === undefined ? {} : {
      authorizationUrl: withAuthorizationState(row.authorization_url, state),
    }),
  };
}

function withAuthorizationState(authorizationUrl: string, state: string): string {
  const url = new URL(authorizationUrl);
  url.searchParams.set("state", state);
  return url.toString();
}

// The keys a registration request offers. They are checked here, and used only to return the Governor's
// credential: a registration key lives in the registering process's memory, so it is never published as a key
// for connection values. An algorithm this control plane does not know is skipped, as before.
function backendEncryptionKeys(request: RegistrationRequest): EncryptionKeys | undefined {
  if (request.backendEncryptionKeys === undefined) return undefined;
  return encryptionKeyList(request.backendEncryptionKeys, "backendEncryptionKeys", false);
}

// Published keys must each be a public key under an opaque name. With strict set, a field beside the declared
// ones or a name that could carry an account or resource path is refused.
function encryptionKeyList(value: unknown, field: string, strict: boolean): EncryptionKeys {
  if (!Array.isArray(value)) {
    throw new ApiError(400, "INVALID_REQUEST", `The ${field} field must be an array.`);
  }
  const keys = value.flatMap((item) => {
    const key = record(item);
    if (key === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "Each backend encryption key must be an object.");
    }
    const algorithm = requiredString(key.algorithm, "backend encryption algorithm");
    // A key for an algorithm this control plane does not know is never stored or offered, and never refuses the
    // request: a Governor newer than the control plane must still be able to heartbeat.
    if (!CONNECTION_KEY_ALGORITHMS.has(algorithm)) return [];
    // The suites the key is published for. Only suites this control plane knows are kept, and a published key
    // left with none is not offered. A registration key names none: it is never offered at all.
    let suites: string[] | undefined;
    if (strict) {
      suites = stringArray(key.suites, "backend encryption key suites");
      if (suites.length === 0 || new Set(suites).size !== suites.length) {
        throw new ApiError(400, "INVALID_REQUEST", "A backend encryption key must name its suites once each.");
      }
      suites = suites.filter((suite) => CONNECTION_VALUE_SUITES.has(suite));
      if (suites.length === 0) return [];
      exactProperties(key, ["keyId", "algorithm", "suites", "publicKeyJwk"], "backend encryption key");
      if (typeof key.keyId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(key.keyId)) {
        throw new ApiError(400, "INVALID_REQUEST", "A backend encryption keyId must be an opaque name of letters, digits, hyphens and underscores.");
      }
    }
    const jwk = record(key.publicKeyJwk);
    if (jwk === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "The backend public key must be a JWK object.");
    }
    if (["d", "p", "q", "dp", "dq", "qi", "oth"].some((field) => jwk[field] !== undefined)) {
      throw new ApiError(400, "INVALID_REQUEST", "The backend public key must not contain private key material.");
    }
    if (jwk.kty !== "RSA") {
      throw new ApiError(400, "INVALID_REQUEST", "The backend public key must be RSA.");
    }
    const publicKeyJwk = {
      kty: "RSA" as const,
      n: requiredString(jwk.n, "backend public key modulus"),
      e: requiredString(jwk.e, "backend public key exponent"),
    };
    try {
      const publicKey = createPublicKey({ key: publicKeyJwk, format: "jwk" });
      if (publicKey.asymmetricKeyType !== "rsa") throw new Error("not RSA");
      // A key published for connection values must be at least 3072 bits. A registration key is not held to
      // this: it protects one credential in transit once and is never published.
      if (strict && (publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < 3072) throw new Error("too small");
    } catch {
      throw new ApiError(400, "INVALID_REQUEST", "The backend public key is not valid.");
    }
    return [{
      keyId: requiredString(key.keyId, "backend encryption keyId"),
      algorithm: "RSA-OAEP-256" as const,
      ...(suites === undefined ? {} : { suites }),
      publicKeyJwk,
    }];
  });
  if (new Set(keys.map((key) => key.keyId)).size !== keys.length) {
    throw new ApiError(400, "INVALID_REQUEST", "Backend encryption key identities must be unique.");
  }
  return keys;
}

// What a Governor reports about itself with a heartbeat: optional short plain-text values, and the connection
// keys and kinds it holds now. Fields added later are ignored.
export interface HeartbeatReport {
  governorVersion?: string;
  profile?: string;
  invokerPrincipal?: string;
  encryptionKeys?: EncryptionKeys;
  connectionKinds?: ConnectionKinds;
  connectionProvisionerNetwork?: string;
}

export function heartbeatReport(body: unknown): HeartbeatReport {
  const input = body === undefined ? {} : record(body);
  if (input === undefined) throw new ApiError(400, "INVALID_REQUEST", "The heartbeat body must be an object.");
  const field = (name: "governorVersion" | "profile" | "connectionProvisionerNetwork") => {
    const value = input[name];
    if (value === undefined) return {};
    if (typeof value !== "string" || value.length === 0 || value.length > 64 || /[\u0000-\u001f\u007f]/u.test(value)) {
      throw new ApiError(400, "INVALID_REQUEST", `The ${name} field must be plain text of 1 to 64 characters.`);
    }
    return { [name]: value };
  };
  const invokerPrincipal = input.invokerPrincipal;
  if (
    invokerPrincipal !== undefined &&
    (typeof invokerPrincipal !== "string" || invokerPrincipal.length === 0 || invokerPrincipal.length > 2048 ||
      /[\u0000-\u001f\u007f]/u.test(invokerPrincipal))
  ) {
    throw new ApiError(400, "INVALID_REQUEST", "The invokerPrincipal field must be plain text.");
  }
  return {
    ...field("governorVersion"),
    ...field("profile"),
    ...(invokerPrincipal === undefined ? {} : { invokerPrincipal }),
    ...(input.encryptionKeys === undefined ? {} : { encryptionKeys: encryptionKeyList(input.encryptionKeys, "encryptionKeys", true) }),
    ...(input.connectionKinds === undefined ? {} : { connectionKinds: connectionKindList(input.connectionKinds) }),
    ...field("connectionProvisionerNetwork"),
  };
}

// The Backend spec with what the latest heartbeat published. A heartbeat is the only source of connection keys,
// and of connection kinds and provisioner network once a Governor has sent one: what it omits is removed.
function specWithPublication(
  spec: BackendResource["spec"],
  report: Pick<HeartbeatReport, "invokerPrincipal" | "encryptionKeys" | "connectionKinds" | "connectionProvisionerNetwork">,
): BackendResource["spec"] {
  const { invokerPrincipal: _invoker, encryptionKeys: _keys, ...rest } = spec;
  const {
    connectionKinds: _kinds,
    connectionProvisionerNetwork: _network,
    ...capabilities
  } = spec.capabilities;
  return {
    ...rest,
    ...(report.invokerPrincipal === undefined ? {} : { invokerPrincipal: report.invokerPrincipal }),
    capabilities: {
      ...capabilities,
      ...(report.connectionKinds === undefined ? {} : { connectionKinds: report.connectionKinds }),
      ...(report.connectionProvisionerNetwork === undefined
        ? {}
        : { connectionProvisionerNetwork: report.connectionProvisionerNetwork }),
    },
    ...(report.encryptionKeys === undefined ? {} : { encryptionKeys: report.encryptionKeys }),
  };
}

export function buildBackendResource(
  request: RegistrationRequest,
  input: BackendResourceInput,
): BackendResource {
  const timestamp = input.now.toISOString();
  return {
    apiVersion: "v0",
    kind: "Backend",
    metadata: {
      id: input.backendId,
      generation: input.generation,
      resourceVersion: input.resourceVersion,
      createdAt: input.createdAt ?? timestamp,
      updatedAt: timestamp,
    },
    spec: backendSpec(request, input.backendId),
    status: {
      observedGeneration: input.generation,
      conditions: [],
    },
  };
}

function backendSpec(request: RegistrationRequest, backendId: string): BackendResource["spec"] {
  // Checked, never published: see backendEncryptionKeys.
  backendEncryptionKeys(request);
  return {
    displayName: backendId,
    capabilities: backendCapabilities(request),
  };
}

function parseOpaqueToken(value: string): OpaqueToken | undefined {
  const firstDot = value.indexOf(".");
  if (firstDot <= 0 || firstDot !== value.lastIndexOf(".") || firstDot === value.length - 1) {
    return undefined;
  }
  return { id: value.slice(0, firstDot), secret: value.slice(firstDot + 1) };
}

function createOpaqueToken(prefix: "enr" | "gov"): OpaqueToken & { value: string } {
  const id = `${prefix}_${randomUUID()}`;
  const secret = randomBytes(32).toString("base64url");
  return { id, secret, value: `${id}.${secret}` };
}

function bearerToken(header: string | undefined): OpaqueToken {
  const match = header?.match(/^Bearer ([^\s]+)$/i);
  const token = match?.[1] === undefined ? undefined : parseOpaqueToken(match[1]);
  if (token === undefined) {
    verifySecret("", defaultDigest);
    throw new ApiError(401, "AUTHENTICATION_FAILED", "The request could not be authenticated.");
  }
  return token;
}

function authenticateAdmissionBearer(
  header: string | undefined,
  expectedDigest: Buffer,
): void {
  const match = header?.match(/^Bearer ([^\s]+)$/i);
  // Interim boundary until a user identity service supplies principal authentication.
  // It authenticates admission only; roles and FlowGrant principal data do not come from it.
  if (match?.[1] === undefined || !verifySecret(match[1], expectedDigest)) {
    verifySecret("", defaultDigest);
    throw new ApiError(401, "AUTHENTICATION_FAILED", "The request could not be authenticated.");
  }
}

function requestDigest(request: RegistrationRequest): Buffer {
  return hashSecret(canonicalJson(request));
}

function equalDigest(first: Buffer, second: Buffer): boolean {
  return first.length === second.length && timingSafeEqual(first, second);
}

function encryptedCredential(
  request: RegistrationRequest,
): { encrypted: components["schemas"]["EncryptedCredential"]; token: OpaqueToken } | undefined {
  const key = request.backendEncryptionKeys?.find(
    (candidate) => candidate.algorithm === "RSA-OAEP-256" && candidate.publicKeyJwk !== undefined,
  );
  if (key === undefined) {
    return undefined;
  }
  const keyId = requiredString(key.keyId, "backend encryption keyId");
  const token = createOpaqueToken("gov");
  try {
    const publicKey = createPublicKey({
      key: key.publicKeyJwk as JsonWebKey,
      format: "jwk",
    });
    const ciphertext = publicEncrypt(
      {
        key: publicKey,
        oaepHash: "sha256",
        padding: constants.RSA_PKCS1_OAEP_PADDING,
      },
      Buffer.from(token.value, "utf8"),
    ).toString("base64url");
    return {
      token,
      encrypted: {
        credentialId: token.id,
        material: {
          format: "encrypted",
          keyId,
          algorithm: "RSA-OAEP-256",
          ciphertext,
        },
      },
    };
  } catch {
    throw new ApiError(400, "INVALID_REQUEST", "The backend encryption key is not valid.");
  }
}

async function enrollmentRow(
  sql: TransactionSql,
  tokenId: string,
): Promise<EnrollmentRow | undefined> {
  const rows = await sql<EnrollmentRow[]>`
    SELECT token_id, tenant_id, secret_digest, expires_at, consumed_at, request_digest,
           registration_response
    FROM enrollment_tokens
    WHERE token_id = ${tokenId}
    FOR UPDATE
  `;
  return rows[0];
}

async function credentialRow(
  sql: TransactionSql,
  credentialId: string,
): Promise<CredentialRow | undefined> {
  const rows = await sql<CredentialRow[]>`
    SELECT credential_id, secret_digest, backend_id, expires_at
    FROM governor_credentials
    WHERE credential_id = ${credentialId}
    FOR UPDATE
  `;
  return rows[0];
}

async function backendRow(
  sql: TransactionSql,
  backendId: string,
): Promise<BackendRow | undefined> {
  const rows = await sql<BackendRow[]>`
    SELECT backend_id, tenant_id, instance_id, lease_generation::text, active_session_id,
           resource_version, backend_resource, created_at, connection_publication_at
    FROM backend_registrations
    WHERE backend_id = ${backendId}
    FOR UPDATE
  `;
  return rows[0];
}

async function attemptRow(
  sql: TransactionSql,
  instanceId: string,
): Promise<AttemptRow | undefined> {
  const rows = await sql<AttemptRow[]>`
    SELECT backend_id, request_digest, registration_response
    FROM governor_registration_attempts
    WHERE instance_id = ${instanceId}
  `;
  return rows[0];
}

function authenticateDigest(
  token: OpaqueToken,
  row: { secret_digest: Buffer } | undefined,
  expiresAt?: Date | null,
): void {
  const valid = verifySecret(token.secret, row?.secret_digest ?? defaultDigest);
  const active = expiresAt === undefined || expiresAt === null || expiresAt.getTime() > Date.now();
  if (!valid || !active) {
    throw new ApiError(401, "AUTHENTICATION_FAILED", "The request could not be authenticated.");
  }
}

async function registerWithEnrollment(
  sql: TransactionSql,
  enrollment: EnrollmentRow,
  request: RegistrationRequest,
  digest: Buffer,
  config: ApiConfig,
): Promise<RegistrationResult> {
  if (enrollment.tenant_id === null) {
    throw new ApiError(401, "AUTHENTICATION_FAILED", "The request could not be authenticated.");
  }
  if (enrollment.consumed_at !== null) {
    if (
      enrollment.request_digest !== null &&
      enrollment.registration_response !== null &&
      equalDigest(enrollment.request_digest, digest)
    ) {
      const current = await backendRow(
        sql,
        requiredString(enrollment.registration_response.backendId, "backendId"),
      );
      if (
        current === undefined ||
        current.active_session_id !== enrollment.registration_response.sessionId
      ) {
        throw new ApiError(409, "SESSION_FENCED", "A newer Governor process is already registered.");
      }
      return { status: 200, response: enrollment.registration_response };
    }
    throw new ApiError(
      409,
      "IDEMPOTENCY_CONFLICT",
      "The enrollment token was already used for different registration data.",
    );
  }

  const instanceId = requiredString(request.instanceId, "instanceId");
  if ((await attemptRow(sql, instanceId)) !== undefined) {
    throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "The process instance was already registered.");
  }
  const selectedProtocolVersion = selectVersion(
    config.supportedProtocolVersions ?? ["1"],
    request.supportedProtocolVersions,
  );
  const selectedResourceApiVersion = selectVersion(
    config.supportedResourceApiVersions ?? ["v0"],
    request.supportedResourceApiVersions,
  );
  const backendId = randomUUID();
  const sessionId = randomUUID();
  const resourceVersion = randomUUID();
  const now = new Date();
  const leaseGeneration = requiredString(request.leaseGeneration, "leaseGeneration");
  const backend = buildBackendResource(request, {
    backendId,
    resourceVersion,
    generation: 1,
    now,
  });
  const credential = encryptedCredential(request);
  const response: RegistrationResponse = {
    backendId,
    selectedProtocolVersion,
    selectedResourceApiVersion,
    sessionId,
    leaseGeneration,
    registrationResourceVersion: resourceVersion,
    serverTime: now.toISOString(),
    leaseDurationSeconds: config.leaseDurationSeconds,
    ...(credential === undefined ? {} : { backendCredential: credential.encrypted }),
    backend,
  };

  await sql`
    INSERT INTO backend_registrations (
      backend_id, tenant_id, instance_id, lease_generation, active_session_id,
      resource_version, backend_resource, created_at, updated_at
    ) VALUES (
      ${backendId}, ${enrollment.tenant_id}, ${instanceId}, ${sql.numeric(leaseGeneration)}, ${sessionId},
      ${resourceVersion}, ${sql.json(backend)}, ${now}, ${now}
    )
  `;
  if (credential !== undefined) {
    await sql`
      INSERT INTO governor_credentials (credential_id, secret_digest, backend_id)
      VALUES (${credential.token.id}, ${hashSecret(credential.token.secret)}, ${backendId})
    `;
  }
  await sql`
    INSERT INTO governor_registration_attempts (
      instance_id, backend_id, request_digest, registration_response
    ) VALUES (${instanceId}, ${backendId}, ${digest}, ${sql.json(response)})
  `;
  await sql`
    UPDATE enrollment_tokens
    SET consumed_at = ${now}, request_digest = ${digest},
        registration_response = ${sql.json(response)}
    WHERE token_id = ${enrollment.token_id}
  `;
  return { status: 200, response };
}

async function registerWithCredential(
  sql: TransactionSql,
  credential: CredentialRow,
  request: RegistrationRequest,
  digest: Buffer,
  config: ApiConfig,
): Promise<RegistrationResult> {
  const instanceId = requiredString(request.instanceId, "instanceId");
  const current = await backendRow(sql, credential.backend_id);
  if (current === undefined) {
    throw new ApiError(401, "AUTHENTICATION_FAILED", "The request could not be authenticated.");
  }
  const existingAttempt = await attemptRow(sql, instanceId);
  if (existingAttempt !== undefined) {
    if (
      existingAttempt.backend_id === credential.backend_id &&
      equalDigest(existingAttempt.request_digest, digest)
    ) {
      if (current.active_session_id !== existingAttempt.registration_response.sessionId) {
        throw new ApiError(409, "SESSION_FENCED", "A newer Governor process is already registered.");
      }
      return { status: 200, response: existingAttempt.registration_response };
    }
    throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "The process instance was already registered.");
  }
  const leaseGeneration = requiredString(request.leaseGeneration, "leaseGeneration");
  if (BigInt(leaseGeneration) < BigInt(current.lease_generation)) {
    throw new ApiError(409, "SESSION_FENCED", "A newer Governor process is already registered.");
  }
  const selectedProtocolVersion = selectVersion(
    config.supportedProtocolVersions ?? ["1"],
    request.supportedProtocolVersions,
  );
  const selectedResourceApiVersion = selectVersion(
    config.supportedResourceApiVersions ?? ["v0"],
    request.supportedResourceApiVersions,
  );
  // A registration does not speak about heartbeat publications: what the last heartbeat published stays until the next one.
  const published = current.connection_publication_at === null ? undefined : {
    invokerPrincipal: current.backend_resource.spec.invokerPrincipal,
    encryptionKeys: current.backend_resource.spec.encryptionKeys,
    connectionKinds: current.backend_resource.spec.capabilities.connectionKinds,
    connectionProvisionerNetwork: current.backend_resource.spec.capabilities.connectionProvisionerNetwork,
  };
  const registeredSpec = backendSpec(request, current.backend_id);
  const spec = published === undefined ? registeredSpec : specWithPublication(registeredSpec, {
    ...(published.invokerPrincipal === undefined ? {} : { invokerPrincipal: published.invokerPrincipal }),
    ...(published.encryptionKeys === undefined ? {} : { encryptionKeys: published.encryptionKeys }),
    ...(published.connectionKinds === undefined ? {} : { connectionKinds: published.connectionKinds }),
    ...(published.connectionProvisionerNetwork === undefined
      ? {}
      : { connectionProvisionerNetwork: published.connectionProvisionerNetwork }),
  });
  const generation =
    canonicalJson(current.backend_resource.spec) === canonicalJson(spec)
      ? current.backend_resource.metadata.generation
      : current.backend_resource.metadata.generation + 1;
  const sessionId = randomUUID();
  const resourceVersion = randomUUID();
  const now = new Date();
  const backend = {
    ...buildBackendResource(request, {
      backendId: current.backend_id,
      resourceVersion,
      generation,
      now,
      createdAt: current.backend_resource.metadata.createdAt,
    }),
    spec,
  };
  const response: RegistrationResponse = {
    backendId: current.backend_id,
    selectedProtocolVersion,
    selectedResourceApiVersion,
    sessionId,
    leaseGeneration,
    registrationResourceVersion: resourceVersion,
    serverTime: now.toISOString(),
    leaseDurationSeconds: config.leaseDurationSeconds,
    backend,
  };

  await sql`
    UPDATE backend_registrations
    SET instance_id = ${instanceId}, lease_generation = ${sql.numeric(leaseGeneration)},
        active_session_id = ${sessionId}, resource_version = ${resourceVersion},
        backend_resource = ${sql.json(backend)}, updated_at = ${now}
    WHERE backend_id = ${current.backend_id}
  `;
  await sql`
    INSERT INTO governor_registration_attempts (
      instance_id, backend_id, request_digest, registration_response
    ) VALUES (${instanceId}, ${current.backend_id}, ${digest}, ${sql.json(response)})
  `;
  return { status: 200, response };
}

class RegistrationStore {
  private readonly sql: Sql;
  private readonly config: ApiConfig;

  constructor(
    sql: Sql,
    config: ApiConfig,
  ) {
    this.sql = sql;
    this.config = config;
  }

  async register(token: OpaqueToken, value: unknown): Promise<RegistrationResult> {
    return this.sql.begin(async (transaction) => {
      if (token.id.startsWith("enr_")) {
        const enrollment = await enrollmentRow(transaction, token.id);
        authenticateDigest(token, enrollment, enrollment?.expires_at);
        const request = validateRegistrationRequest(value);
        return registerWithEnrollment(
          transaction,
          enrollment!,
          request,
          requestDigest(request),
          this.config,
        );
      }
      if (token.id.startsWith("gov_")) {
        const credential = await credentialRow(transaction, token.id);
        authenticateDigest(token, credential, credential?.expires_at);
        const request = validateRegistrationRequest(value);
        return registerWithCredential(
          transaction,
          credential!,
          request,
          requestDigest(request),
          this.config,
        );
      }
      authenticateDigest(token, undefined);
      throw new ApiError(401, "AUTHENTICATION_FAILED", "The request could not be authenticated.");
    });
  }

  async readBackend(
    token: OpaqueToken,
    backendId: string,
    sessionId: string,
    leaseGeneration: string,
  ): Promise<BackendResource> {
    return this.sql.begin(async (transaction) => {
      const credential = await credentialRow(transaction, token.id);
      authenticateDigest(token, credential, credential?.expires_at);
      if (credential!.backend_id !== backendId) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      const backend = await backendRow(transaction, backendId);
      if (backend === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      if (
        backend.active_session_id !== sessionId ||
        backend.lease_generation !== leaseGeneration
      ) {
        throw new ApiError(409, "SESSION_FENCED", "A newer Governor process is already registered.");
      }
      return backend.backend_resource;
    });
  }

  async heartbeat(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    report: HeartbeatReport = {},
  ): Promise<HeartbeatResponse> {
    return this.sql.begin(async (transaction) => {
      const backend = await authenticateGovernor(
        transaction,
        token,
        sessionId,
        leaseGeneration,
      );
      const renewedAt = new Date();
      const expiresAt = new Date(
        renewedAt.getTime() + this.config.leaseDurationSeconds * 1_000,
      );
      // The report is what this heartbeat said: a value it omits is cleared, not kept from an earlier one.
      await transaction`
        UPDATE backend_registrations
        SET updated_at = ${renewedAt},
            governor_version = ${report.governorVersion ?? null},
            governor_profile = ${report.profile ?? null}
        WHERE backend_id = ${backend.backend_id}
      `;
      // The same holds for the invoker, connection keys, kinds, and provisioner network in the Backend document.
      // A registration's own kinds stay until a heartbeat publishes something; an unchanged document keeps its version.
      const publishes = report.invokerPrincipal !== undefined || report.encryptionKeys !== undefined ||
        report.connectionKinds !== undefined || report.connectionProvisionerNetwork !== undefined;
      if (publishes || backend.connection_publication_at !== null || backend.backend_resource.spec.invokerPrincipal !== undefined) {
        const current = backend.backend_resource;
        const spec = specWithPublication(current.spec, report);
        if (canonicalJson(spec) !== canonicalJson(current.spec)) {
          const resourceVersion = randomUUID();
          const generation = current.metadata.generation + 1;
          await transaction`
            UPDATE backend_registrations
            SET resource_version = ${resourceVersion},
                backend_resource = ${transaction.json({
                  ...current,
                  metadata: { ...current.metadata, generation, resourceVersion, updatedAt: renewedAt.toISOString() },
                  spec,
                  status: { ...current.status, observedGeneration: generation },
                })}
            WHERE backend_id = ${backend.backend_id}
          `;
        }
        if (publishes) {
          await transaction`
            UPDATE backend_registrations SET connection_publication_at = ${renewedAt}
            WHERE backend_id = ${backend.backend_id}
          `;
        }
      }
      const timestamp = renewedAt.toISOString();
      return {
        renewedAt: timestamp,
        expiresAt: expiresAt.toISOString(),
        serverTime: timestamp,
        credentialRotation: null,
      };
    });
  }
}

async function authenticateGovernor(
  transaction: TransactionSql,
  token: OpaqueToken,
  sessionId: string,
  leaseGeneration: string,
): Promise<BackendRow> {
  const credential = await credentialRow(transaction, token.id);
  const backend = credential === undefined
    ? undefined
    : await backendRow(transaction, credential.backend_id);
  return validateGovernorSession(credential, backend, token, sessionId, leaseGeneration);
}

function validateInventory(value: unknown): AgentInventory {
  if (!validateAgentInventory(value)) {
    throw new ApiError(400, "INVALID_REQUEST", "The inventory report is not valid.");
  }
  return value as AgentInventory;
}

interface RunAdmissionReport {
  grantDigest: string;
  agentRef: { id: string };
  harnessId?: string;
  caller: { principal: string } & Record<string, string>;
  state: string;
  startedAt: string;
  updatedAt: string;
}

function validateRunAdmissionReport(value: unknown): RunAdmissionReport {
  if (!validateRunAdmissionReportSchema(value)) {
    throw new ApiError(400, "INVALID_REQUEST", "The run admission report is not valid.");
  }
  const report = value as RunAdmissionReport;
  if (
    !Number.isFinite(new Date(report.startedAt).getTime()) ||
    !Number.isFinite(new Date(report.updatedAt).getTime())
  ) {
    throw new ApiError(400, "INVALID_REQUEST", "The run admission report is not valid.");
  }
  return report;
}

// The Run phase a backend's run state means. A state this control plane does not know keeps the Run's phase.
function admittedRunPhase(state: string): string | undefined {
  switch (state) {
    case "held":
      return "Pending";
    case "admitted":
    case "running":
      return "Running";
    case "responded":
    case "completed":
      return "Succeeded";
    case "failed":
    case "refused":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    default:
      return undefined;
  }
}

const runPhaseRank: Record<string, number> = { Pending: 0, Running: 1, Succeeded: 2, Failed: 2, Lost: 2, Cancelled: 2 };

function validateHeldRunReport(value: unknown): HeldRunReport {
  if (!validateHeldRunReportSchema(value)) {
    throw new ApiError(400, "INVALID_REQUEST", "The held-run report is not valid.");
  }
  if (!Number.isFinite(new Date((value as HeldRunReport).holdExpiresAt).getTime())) {
    throw new ApiError(400, "INVALID_REQUEST", "The held-run report is not valid.");
  }
  return value as HeldRunReport;
}

function discoveryView(row: DiscoveryRow): {
  requestId: string;
  status: string;
  failureReason?: string;
  inventoryReportedAt?: string;
  createdAt?: string;
} {
  return {
    requestId: row.request_id,
    status: row.phase,
    ...(row.created_at === undefined ? {} : { createdAt: row.created_at.toISOString() }),
    ...(row.failure_reason === null ? {} : { failureReason: row.failure_reason }),
    ...(row.inventory_reported_at === null
      ? {}
      : { inventoryReportedAt: row.inventory_reported_at.toISOString() }),
  };
}

type ResourceCursor = readonly [kind: string, id: string];

function resourceCursor(resource: { kind: string; metadata: { id: string } }): ResourceCursor {
  return [resource.kind, resource.metadata.id];
}

function compareResourceCursor(left: ResourceCursor, right: ResourceCursor): number {
  return left[0].localeCompare(right[0]) || left[1].localeCompare(right[1]);
}

function encodeResourceCursor(cursor: ResourceCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeResourceCursor(cursor: string): ResourceCursor {
  try {
    const decoded = Buffer.from(cursor, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(decoded);
    if (
      Array.isArray(parsed) && parsed.length === 2 &&
      parsed.every((value) => typeof value === "string") &&
      encodeResourceCursor(parsed as unknown as ResourceCursor) === cursor
    ) return parsed as unknown as ResourceCursor;
  } catch {
    // Cursors returned before the resource list included multiple kinds were plain request IDs.
  }
  return ["DiscoveryRequest", cursor];
}

const CONNECTION_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export interface ConnectionCreate {
  backendId: string;
  connectionKind: string;
  name: string;
  displayName?: string;
  encryptedValue?: components["schemas"]["ConnectionCreateRequest"]["encryptedValue"];
  authorization: { mode: string; subjectRef?: string; requestedScopes?: string[]; identityChecks?: IdentityChecks };
  parameters?: Record<string, string>;
}

// How a delegated connection checks the account a person consents with. Each check is on unless the admin set
// it to false; absent means on.
interface IdentityChecks {
  accountEmail?: boolean;
  sameAsSignIn?: boolean;
  verifiedSignInEmail?: boolean;
}

function identityChecks(value: unknown): IdentityChecks {
  const input = record(value);
  if (input === undefined) throw new ApiError(400, "INVALID_REQUEST", "The identityChecks field must be an object.");
  exactProperties(input, ["accountEmail", "sameAsSignIn", "verifiedSignInEmail"], "identityChecks");
  if (Object.values(input).some((check) => typeof check !== "boolean")) {
    throw new ApiError(400, "INVALID_REQUEST", "Each identity check must be true or false.");
  }
  const checks = input as IdentityChecks;
  if (effectiveIdentityChecks(checks).sameAsSignIn &&
    (checks.accountEmail === false || checks.verifiedSignInEmail === false)) {
    throw new ApiError(400, "INVALID_REQUEST",
      "Comparing with the sign-in email needs the account's email and a verified sign-in email.");
  }
  return checks;
}

function effectiveIdentityChecks(checks: IdentityChecks | undefined): Required<IdentityChecks> {
  return {
    accountEmail: checks?.accountEmail ?? true,
    sameAsSignIn: checks?.sameAsSignIn ?? true,
    verifiedSignInEmail: checks?.verifiedSignInEmail ?? true,
  };
}

function agentRegistrationRequest(value: unknown): RegisteredAgent {
  const input = record(value);
  if (input === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The agent registration must be a JSON object.");
  }
  exactProperties(input, ["agentId", "displayName", "launcherArn", "owner", "tools", "definitionHash"], "agent registration");
  const definitionHash = input.definitionHash === undefined
    ? undefined
    : requiredString(input.definitionHash, "definitionHash");
  if (definitionHash !== undefined && !/^sha256:[0-9a-f]{64}$/u.test(definitionHash)) {
    throw new ApiError(400, "INVALID_REQUEST", "The definitionHash field must be a SHA-256 digest.");
  }
  const agentId = requiredString(input.agentId, "agentId");
  return {
    agentId,
    displayName: input.displayName === undefined ? agentId : requiredString(input.displayName, "displayName"),
    launcherArn: requiredString(input.launcherArn, "launcherArn"),
    owner: requiredString(input.owner, "owner"),
    tools: input.tools === undefined ? [] : uniqueToolNames(input.tools),
    ...(definitionHash === undefined ? {} : { definitionHash }),
  };
}

function agentEnvelopeUpdate(value: unknown): AgentEnvelopeUpdate {
  const input = record(value);
  if (input === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The agent envelope update must be a JSON object.");
  }
  exactProperties(input, ["tools"], "agent envelope update");
  return { tools: uniqueToolNames(input.tools) };
}

// Runtime governance states whose start path goes through a governed entry (the contract's known states above
// "ungoverned"; an unknown state is not trusted).
const GOVERNED_ENTRY_STATES: ReadonlySet<string> = new Set(["closed", "governed-tools", "governed"]);

function testRunCreateRequest(value: unknown): TestRunCreateInput {
  const input = record(value);
  if (input === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The test run request must be a JSON object.");
  }
  exactProperties(input, ["tools", "prompt", "spendCap"], "test run request");
  // No tools is a prompt-only run: the grant allows no tool, so every tool call is refused.
  const tools = uniqueToolNames(input.tools);
  const prompt = requiredString(input.prompt, "prompt");
  if (prompt.trim().length === 0) {
    throw new ApiError(400, "INVALID_REQUEST", "Enter a prompt.");
  }
  return { tools, prompt, spendCap: money(input.spendCap, "spendCap") };
}

// A test run as the person sees it: one still waiting to start past its expiry has ended, whether or not a backend
// reported it, so it never reads as Pending forever.
function shownTestRunStatus(resource: RunRequestResource, now = Date.now()): { phase: string; failureReason?: string } {
  if (["Pending", "Prepared"].includes(resource.status.phase) && new Date(resource.spec.notAfter).getTime() <= now) {
    return { phase: "Failed", failureReason: "The test run expired before it started." };
  }
  return {
    phase: resource.status.phase,
    ...(resource.status.failureReason === undefined ? {} : { failureReason: resource.status.failureReason }),
  };
}

function testRunView(resource: RunRequestResource): components["schemas"]["TestRunView"] {
  const runRef = record(resource.status.runRef);
  return {
    requestId: resource.metadata.id,
    agentId: resource.spec.agentRef.id,
    ...shownTestRunStatus(resource),
    expiresAt: resource.spec.notAfter,
    ...(typeof runRef?.id === "string" ? { runId: runRef.id } : {}),
  };
}

function uniqueToolNames(value: unknown): string[] {
  const tools = stringArray(value, "tools");
  if (new Set(tools).size !== tools.length) {
    throw new ApiError(400, "INVALID_REQUEST", "The tools field must not repeat a tool name.");
  }
  return tools;
}

// A connection request names a system, a name, a backend and how it's authorized, and nothing else: a credential
// value or reference is refused, and refusals never echo what was sent. A service connection is the agent's own
// credential and never names a user; a delegated one names its contributing user.
export function connectionCreateRequest(value: unknown): ConnectionCreate {
  const input = record(value);
  if (input === undefined) throw new ApiError(400, "INVALID_REQUEST", "The connection request must be a JSON object.");
  exactProperties(input, ["backendId", "connectionKind", "name", "displayName", "authorization", "encryptedValue", "parameters"], "connection request");
  const parameters = input.parameters === undefined ? undefined : connectionParameters(input.parameters);
  const name = requiredString(input.name, "name");
  if (!CONNECTION_SLUG.test(name)) {
    throw new ApiError(400, "INVALID_REQUEST", "The name must be 1 to 32 lower-case letters, digits and dashes.");
  }
  const connectionKind = requiredString(input.connectionKind, "connectionKind");
  if (!CONNECTION_SLUG.test(connectionKind)) {
    throw new ApiError(400, "INVALID_REQUEST", "The system must be 1 to 32 lower-case letters, digits and dashes.");
  }
  const authorization = record(input.authorization);
  if (authorization === undefined) throw new ApiError(400, "INVALID_REQUEST", "The authorization field must be an object.");
  exactProperties(authorization, ["mode", "subjectRef", "requestedScopes", "identityChecks"], "connection authorization");
  const mode = requiredString(authorization.mode, "authorization mode");
  const subjectRef = authorization.subjectRef === undefined ? undefined : requiredString(authorization.subjectRef, "subjectRef");
  if (mode === "service" && subjectRef !== undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "A service connection never names a user.");
  }
  if (mode === "delegated" && subjectRef === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "A delegated connection names its contributing user in subjectRef.");
  }
  const checks = authorization.identityChecks === undefined ? undefined : identityChecks(authorization.identityChecks);
  if (checks !== undefined && mode !== "delegated") {
    throw new ApiError(400, "INVALID_REQUEST", "Only a delegated connection checks the account a person consents with.");
  }
  // The admin's own choice for either mode, kept as given; absent leaves the backend's default for the mode.
  const requestedScopes = authorization.requestedScopes === undefined
    ? undefined
    : scopeList(authorization.requestedScopes, "requestedScopes");
  const displayName = input.displayName === undefined ? undefined : requiredString(input.displayName, "displayName");
  if (displayName !== undefined && displayName.length > 128) {
    throw new ApiError(400, "INVALID_REQUEST", "The displayName field is longer than 128 characters.");
  }
  const encryptedValue = input.encryptedValue === undefined
    ? undefined
    : (() => {
      const encrypted = record(input.encryptedValue);
      if (encrypted === undefined) {
        throw new ApiError(400, "INVALID_REQUEST", "The encryptedValue field must be an object.");
      }
      return encryptedConnectionValue(encrypted);
    })();
  return {
    backendId: requiredString(input.backendId, "backendId"),
    connectionKind,
    name,
    ...(displayName === undefined ? {} : { displayName }),
    ...(encryptedValue === undefined ? {} : { encryptedValue }),
    ...(parameters === undefined ? {} : { parameters }),
    authorization: {
      mode,
      ...(subjectRef === undefined ? {} : { subjectRef }),
      ...(requestedScopes === undefined ? {} : { requestedScopes }),
      ...(checks === undefined ? {} : { identityChecks: checks }),
    },
  };
}

// Non-secret text by name. An empty object is the same as none.
function connectionParameters(value: unknown): Record<string, string> | undefined {
  const input = record(value);
  if (input === undefined) throw new ApiError(400, "INVALID_REQUEST", "The parameters field must be an object.");
  const entries = Object.entries(input);
  if (entries.length > MAX_CONNECTION_PARAMETERS) {
    throw new ApiError(400, "INVALID_REQUEST", "A connection has at most 8 parameters.");
  }
  for (const [name, text] of entries) {
    if (!CONNECTION_PARAMETER_NAME.test(name) || typeof text !== "string" || !CONNECTION_PARAMETER_TEXT.test(text)) {
      throw new ApiError(400, "INVALID_REQUEST", "Each parameter must be a name of letters and digits with 1 to 256 printable characters of text.");
    }
  }
  return entries.length === 0 ? undefined : Object.fromEntries(entries) as Record<string, string>;
}

class PortalStore {
  private readonly sql: Sql;
  private readonly config: ApiConfig;
  private readonly tokenRuntime: RunTokenRuntime;
  private readonly authorityRuntime: AuthorityRuntime;
  private readonly providerKeys: ProviderKeys;

  constructor(
    sql: Sql,
    config: ApiConfig,
    tokenRuntime: RunTokenRuntime,
    authorityRuntime: AuthorityRuntime,
  ) {
    this.sql = sql;
    this.config = config;
    this.tokenRuntime = tokenRuntime;
    this.authorityRuntime = authorityRuntime;
    this.providerKeys = config.identityProviderKeys ?? remoteProviderKeys();
  }

  private authorizationHmacKey(): Buffer {
    const key = this.config.delegatedAuthorizationHmacKey;
    if (key === undefined || key.length !== 32) {
      throw new ApiError(503, "SERVICE_UNAVAILABLE", "Delegated authorization is not configured.");
    }
    return key;
  }

  private authenticateClient(clientId: string, secret: string): PortalClient {
    const client = this.config.portalClients?.find((candidate) => candidate.clientId === clientId);
    const valid = verifySecret(secret, client?.secretDigest ?? defaultDigest);
    if (client === undefined || !valid || secret.length === 0) {
      throw new ApiError(401, "AUTHENTICATION_FAILED", "The request could not be authenticated.");
    }
    return client;
  }

  // RFC 8693 exchange: the portal client fixes the tenant, the user's ID token must
  // come from a provider that tenant trusts, and the result is a short-lived user token.
  async exchangeToken(clientId: string, secret: string, subjectToken: string, issuer: string): Promise<{
    access_token: string;
    token_type: "Bearer";
    expires_in: number;
    issued_token_type: string;
  }> {
    const client = this.authenticateClient(clientId, secret);
    let identity: Awaited<ReturnType<typeof verifyProviderToken>>;
    try {
      identity = await verifyProviderToken(
        subjectToken,
        client.tenantId,
        this.config.trustedIdentityProviders ?? [],
        this.providerKeys,
      );
    } catch (error) {
      if (error instanceof IdentityRefused) {
        console.error(JSON.stringify({ event: "identity_refused", ...error.details }));
        throw new ApiError(401, "AUTHENTICATION_FAILED", "The request could not be authenticated.");
      }
      if (error instanceof ProviderKeysUnavailable) {
        console.error(JSON.stringify({
          event: "identity_refused",
          reason: "keys_unavailable",
          providerId: error.providerId,
        }));
        throw new ApiError(
          503,
          "SERVICE_UNAVAILABLE",
          "The identity provider's signing keys are unavailable. Retry shortly.",
        );
      }
      throw error;
    }
    const userId = await resolveUser(this.sql, identity);
    const owners = await this.sql<Array<{ is_owner: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM tenant_owners
        WHERE tenant_id = ${client.tenantId} AND user_id = ${this.sql.uuid(userId)}
      ) AS is_owner
    `;
    const role = owners[0]?.is_owner === true ? "admin" : "member";
    const validForSeconds = this.config.userTokenValidForSeconds ?? 300;
    const token = await mintEs256Token(
      this.tokenRuntime,
      this.config.runTokenSigningKeyId,
      issuer,
      this.config.portalTokenAudience ?? "portal",
      validForSeconds,
      {
        tenant_id: client.tenantId,
        client_id: client.clientId,
        user_id: userId,
        role,
        ...(identity.email === undefined
          ? {}
          : { email: identity.email, email_verified: identity.emailVerified }),
      },
      userId,
    );
    return {
      access_token: token,
      token_type: "Bearer",
      expires_in: validForSeconds,
      issued_token_type: ACCESS_TOKEN_TYPE,
    };
  }

  async issueToken(clientId: string, secret: string, issuer: string): Promise<{
    access_token: string;
    token_type: "Bearer";
    expires_in: number;
  }> {
    const client = this.authenticateClient(clientId, secret);
    const validForSeconds = this.config.portalTokenValidForSeconds ?? 300;
    const token = await mintEs256Token(
      this.tokenRuntime,
      this.config.runTokenSigningKeyId,
      issuer,
      this.config.portalTokenAudience ?? "portal",
      validForSeconds,
      { tenant_id: client.tenantId, client_id: client.clientId },
      client.clientId,
    );
    return { access_token: token, token_type: "Bearer", expires_in: validForSeconds };
  }

  async authenticate(request: IncomingMessage, requireUser = false): Promise<PortalIdentity> {
    let payload: Awaited<ReturnType<typeof jwtVerify>>["payload"];
    try {
      ({ payload } = await jwtVerify(jwtBearer(request), this.tokenRuntime.publicKey, {
        issuer: this.config.publicOrigin ?? requestOrigin(request),
        audience: this.config.portalTokenAudience ?? "portal",
        algorithms: ["ES256"],
      }));
    } catch {
      throw new ApiError(401, "AUTHENTICATION_FAILED", "The request could not be authenticated.");
    }
    const tenantId = payload.tenant_id;
    const clientId = payload.client_id;
    if (
      typeof tenantId !== "string" || tenantId.length === 0 ||
      typeof clientId !== "string" || clientId.length === 0 ||
      !this.config.portalClients?.some(
      (client) => client.clientId === clientId && client.tenantId === tenantId,
      )
    ) {
      throw new ApiError(401, "AUTHENTICATION_FAILED", "The request could not be authenticated.");
    }
    if (payload.user_id !== undefined) {
      const userId = payload.user_id;
      if (typeof userId !== "string" || userId.length === 0 || payload.sub !== userId) {
        throw new ApiError(401, "AUTHENTICATION_FAILED", "The request could not be authenticated.");
      }
      const named = header(request, "x-acting-user");
      if (named !== undefined && named !== userId) {
        throw new ApiError(
          403,
          "PERMISSION_DENIED",
          "X-Acting-User must name the user the access token was issued for.",
        );
      }
      const email = typeof payload.email === "string" && payload.email.length > 0
        ? payload.email
        : undefined;
      const emailVerified = payload.email_verified === true;
      return {
        tenantId,
        clientId,
        actingUser: userId,
        userId,
        ...(email === undefined ? {} : { email, emailVerified }),
      };
    }
    if (requireUser) {
      throw new ApiError(403, "PERMISSION_DENIED", "A signed-in user is required.");
    }
    return {
      tenantId,
      clientId,
      actingUser: requiredHeader(request, "x-acting-user", "X-Acting-User"),
    };
  }

  async authenticateUser(request: IncomingMessage): Promise<PortalIdentity & { userId: string }> {
    const identity = await this.authenticate(request, true);
    requiredHeader(request, "x-acting-user", "X-Acting-User");
    if (identity.userId === undefined) {
      throw new ApiError(403, "PERMISSION_DENIED", "A signed-in user is required.");
    }
    return { ...identity, userId: identity.userId };
  }

  private async audit(
    transaction: TransactionSql,
    identity: PortalIdentity,
    operation: string,
    resourceId?: string,
  ): Promise<void> {
    await transaction`
      INSERT INTO portal_read_audit (
        audit_id, tenant_id, client_id, acting_user, operation, resource_id, created_at
      ) VALUES (
        ${transaction.uuid(randomUUID())}, ${identity.tenantId}, ${identity.clientId}, ${identity.actingUser},
        ${operation}, ${resourceId ?? null}, ${new Date()}
      )
    `;
  }

  async createEnrollment(identity: PortalIdentity & { userId: string }): Promise<{
    enrollmentId: string;
    code: string;
    expiresAt: string;
  }> {
    return this.sql.begin(async (transaction) => {
      const owner = await transaction<Array<{ user_id: string }>>`
        SELECT user_id FROM tenant_owners
        WHERE tenant_id = ${identity.tenantId} AND user_id = ${transaction.uuid(identity.userId)}
      `;
      if (owner.length === 0) {
        throw new ApiError(403, "PERMISSION_DENIED", "Only the tenant owner can connect an account.");
      }
      const issued = await insertEnrollmentToken(
        transaction,
        identity.tenantId,
        this.config.enrollmentTokenValidForSeconds ?? 3600,
      );
      await this.audit(transaction, identity, "enrollments.create", issued.id);
      return {
        enrollmentId: issued.id,
        code: issued.value,
        expiresAt: issued.expiresAt.toISOString(),
      };
    });
  }

  async readEnrollment(identity: PortalIdentity, enrollmentId: string): Promise<Record<string, unknown>> {
    return this.sql.begin(async (transaction) => {
      const rows = await transaction<EnrollmentStatusRow[]>`
        SELECT token.token_id, token.expires_at, token.consumed_at,
               backend.backend_id, backend.created_at AS registered_at,
               CASE WHEN backend.updated_at > backend.created_at THEN backend.updated_at END
                 AS last_heartbeat_at,
               inventory.reported_at AS inventory_reported_at
        FROM enrollment_tokens AS token
        LEFT JOIN backend_registrations AS backend
          ON backend.backend_id = token.registration_response->>'backendId'
         AND backend.tenant_id = token.tenant_id
        LEFT JOIN backend_inventories AS inventory
          ON inventory.backend_id = backend.backend_id
        WHERE token.token_id = ${enrollmentId} AND token.tenant_id = ${identity.tenantId}
      `;
      const row = rows[0];
      if (row === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      await this.audit(transaction, identity, "enrollments.read", enrollmentId);
      return enrollmentView(row, new Date());
    });
  }

  async listBackends(identity: PortalIdentity): Promise<{
    items: BackendResource[];
    heartbeats?: Array<{ backendId: string; lastHeartbeatAt: string; governorVersion?: string; profile?: string }>;
    identities: Array<{ backendId: string; backendIdentity: string }>;
    inventories?: Array<{
      backendId: string;
      reportedAt: string;
      source: string;
      requestId?: string;
    }>;
  }> {
    return this.sql.begin(async (transaction) => {
      const rows = await transaction<Array<BackendRow & {
        request_id: string | null;
        reported_at: Date | null;
        last_heartbeat_at: Date | null;
        governor_version: string | null;
        governor_profile: string | null;
      }>>`
        SELECT backend.backend_id, backend.tenant_id, backend.instance_id,
               backend.lease_generation::text, backend.active_session_id,
               backend.resource_version, backend.backend_resource, backend.created_at,
               CASE WHEN backend.updated_at > backend.created_at THEN backend.updated_at END
                 AS last_heartbeat_at,
               backend.governor_version, backend.governor_profile,
               inventory.request_id, inventory.reported_at
        FROM backend_registrations AS backend
        LEFT JOIN backend_inventories AS inventory USING (backend_id)
        WHERE backend.tenant_id = ${identity.tenantId}
        ORDER BY backend.backend_id
      `;
      await this.audit(transaction, identity, "backends.list");
      const inventories = rows.flatMap((row) => row.reported_at === null ? [] : [{
        backendId: row.backend_id,
        reportedAt: row.reported_at.toISOString(),
        source: row.request_id === null ? "scheduled" : "requested",
        ...(row.request_id === null ? {} : { requestId: row.request_id }),
      }]);
      // Heartbeat renewal is what moves updated_at past created_at.
      const heartbeats = rows.flatMap((row) => row.last_heartbeat_at === null ? [] : [{
        backendId: row.backend_id,
        lastHeartbeatAt: row.last_heartbeat_at.toISOString(),
        ...(row.governor_version === null ? {} : { governorVersion: row.governor_version }),
        ...(row.governor_profile === null ? {} : { profile: row.governor_profile }),
      }]);
      return {
        items: rows.map((row) => row.backend_resource),
        // The name each backend's Governor registered with (its backend identity); portals show it as the name.
        identities: rows.map((row) => ({ backendId: row.backend_id, backendIdentity: row.instance_id })),
        ...(heartbeats.length === 0 ? {} : { heartbeats }),
        ...(inventories.length === 0 ? {} : { inventories }),
      };
    });
  }

  private async requireTenantOwner(
    transaction: TransactionSql,
    identity: PortalIdentity & { userId: string },
    reason = "Only the tenant owner can manage connections.",
  ) {
    if (await this.isTenantOwner(transaction, identity)) return;
    throw new ApiError(403, "PERMISSION_DENIED", reason);
  }

  private async isTenantOwner(
    transaction: TransactionSql,
    identity: PortalIdentity & { userId: string },
  ): Promise<boolean> {
    const owner = await transaction<Array<{ user_id: string }>>`
      SELECT user_id FROM tenant_owners
      WHERE tenant_id = ${identity.tenantId} AND user_id = ${transaction.uuid(identity.userId)}
    `;
    return owner.length !== 0;
  }

  // The tenant's backends whose latest inventory lists this agent; none means the agent is unknown to the tenant.
  private async agentBackends(transaction: TransactionSql, tenantId: string, agentId: string): Promise<string[]> {
    const rows = await transaction<Array<{ backend_id: string }>>`
      SELECT backend_id FROM backend_inventories
      WHERE tenant_id = ${tenantId}
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(inventory -> 'runtimes') AS runtime
          WHERE runtime ->> 'agentRuntimeId' = ${agentId}
             OR runtime ->> 'agentRuntimeArn' = ${agentId}
        )
    `;
    return rows.map((row) => row.backend_id);
  }

  private async launcherToolCatalog(
    transaction: TransactionSql,
    tenantId: string,
    launcherArn: string,
  ): Promise<Set<string>> {
    const rows = await transaction<Array<{ backend_resource: BackendResource }>>`
      SELECT backend.backend_resource
      FROM backend_registrations AS backend
      JOIN backend_inventories AS inventory USING (backend_id)
      WHERE backend.tenant_id = ${tenantId}
        AND inventory.tenant_id = ${tenantId}
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(inventory.inventory -> 'runtimes') AS runtime
          WHERE runtime ->> 'agentRuntimeArn' = ${launcherArn}
        )
    `;
    if (rows.length === 0) {
      throw new ApiError(404, "RESOURCE_NOT_FOUND", "The selected launcher was not found.");
    }
    const catalog = new Set<string>();
    for (const row of rows) {
      for (const kind of row.backend_resource.spec.capabilities.connectionKinds ?? []) {
        if (typeof kind === "string") continue;
        for (const tool of kind.tools ?? []) catalog.add(tool.name);
      }
    }
    return catalog;
  }

  // A discovered agent's launcher, by the agent's kind: a runtime is its own launcher, a harness runs on its
  // environment's runtime. It can be test-run only when its backend reports that the launcher's starts go through a
  // governed entry; an agent the inventory doesn't hold is not found.
  private async governedDiscoveredLauncher(
    transaction: TransactionSql,
    tenantId: string,
    agentId: string,
  ): Promise<string> {
    const agents = await transaction<Array<{ launcher_arn: string | null }>>`
      SELECT runtime ->> 'agentRuntimeArn' AS launcher_arn
      FROM backend_registrations AS backend
      JOIN backend_inventories AS inventory USING (backend_id)
      CROSS JOIN LATERAL jsonb_array_elements(inventory.inventory -> 'runtimes') AS runtime
      WHERE backend.tenant_id = ${tenantId}
        AND inventory.tenant_id = ${tenantId}
        AND runtime ->> 'agentRuntimeArn' = ${agentId}
      UNION ALL
      SELECT harness -> 'environment' ->> 'runtimeArn' AS launcher_arn
      FROM backend_registrations AS backend
      JOIN backend_inventories AS inventory USING (backend_id)
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(inventory.inventory -> 'harnesses', '[]'::jsonb)) AS harness
      WHERE backend.tenant_id = ${tenantId}
        AND inventory.tenant_id = ${tenantId}
        AND harness ->> 'harnessArn' = ${agentId}
    `;
    if (agents.length === 0) {
      throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
    }
    const launchers = new Set(agents.map((agent) => agent.launcher_arn ?? ""));
    const launcherArn = [...launchers][0]!;
    const runtimes = launchers.size !== 1 || launcherArn === "" ? [] : await transaction<Array<{
      governance_state: string | null;
    }>>`
      SELECT runtime ->> 'governanceState' AS governance_state
      FROM backend_registrations AS backend
      JOIN backend_inventories AS inventory USING (backend_id)
      CROSS JOIN LATERAL jsonb_array_elements(inventory.inventory -> 'runtimes') AS runtime
      WHERE backend.tenant_id = ${tenantId}
        AND inventory.tenant_id = ${tenantId}
        AND runtime ->> 'agentRuntimeArn' = ${launcherArn}
    `;
    if (runtimes.length === 0 || !runtimes.every((row) => GOVERNED_ENTRY_STATES.has(row.governance_state ?? ""))) {
      throw new ApiError(
        409,
        "RESOURCE_CONFLICT",
        "This agent isn't behind a governed entry, so HyperShell can't start a test run for it.",
      );
    }
    return launcherArn;
  }

  private async validateAgentTools(
    transaction: TransactionSql,
    tenantId: string,
    launcherArn: string,
    tools: readonly string[],
  ): Promise<void> {
    const catalog = await this.launcherToolCatalog(transaction, tenantId, launcherArn);
    if (tools.some((tool) => !catalog.has(tool))) {
      throw new ApiError(400, "INVALID_REQUEST", "Choose tools from the selected backend's catalog.");
    }
  }

  private async tenantConnection(transaction: TransactionSql, tenantId: string, connectionId: string) {
    const rows = await transaction<Array<{ backend_id: string; document: ConnectionResource }>>`
      SELECT backend_id, document FROM connections
      WHERE connection_id = ${connectionId} AND tenant_id = ${tenantId}
    `;
    const row = rows[0];
    if (row === undefined) throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
    return row;
  }

  async createConnection(identity: PortalIdentity & { userId: string }, value: unknown): Promise<ConnectionResource> {
    return this.sql.begin(async (transaction) => {
      await this.requireTenantOwner(transaction, identity);
      const input = connectionCreateRequest(value);
      const backends = await transaction<Array<{ backend_id: string; backend_resource: BackendResource }>>`
        SELECT backend_id, backend_resource FROM backend_registrations
        WHERE backend_id = ${input.backendId} AND tenant_id = ${identity.tenantId}
      `;
      if (backends.length === 0) throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      const backend = backends[0]!;
      const declared = connectionDeclarationFor(
        backend.backend_resource.spec?.capabilities?.connectionKinds,
        input.connectionKind,
        input.authorization.mode,
      );
      if (input.encryptedValue !== undefined) {
        if (!valueMatchesBackendKeys(input.encryptedValue, backend.backend_resource.spec?.encryptionKeys ?? [])) {
          throw new ApiError(400, "INVALID_REQUEST", "The encrypted value does not use a current key of the selected backend for its suite.");
        }
        if (declared === undefined) {
          throw new ApiError(400, "INVALID_REQUEST", "The selected backend does not support this connection system and authorization mode.");
        }
      }
      // Parameters are checked against the backend's declaration whether or not a value comes with them: they
      // are what the backend will build the connection from.
      const declaredParameters = declared === undefined || typeof declared === "string" ? [] : declared.parameters ?? [];
      if ((declared !== undefined || input.parameters !== undefined) &&
        !parametersMatchDeclaration(input.parameters, declaredParameters)) {
        throw new ApiError(400, "INVALID_REQUEST", "The parameters must be exactly the ones the selected backend declares for this system, each in its declared format.");
      }
      const subjectRef = input.authorization.subjectRef;
      if (subjectRef !== undefined) {
        const users = UUID.test(subjectRef)
          ? await transaction<Array<{ user_id: string }>>`
              SELECT user_id FROM end_users
              WHERE tenant_id = ${identity.tenantId} AND user_id = ${transaction.uuid(subjectRef)}
            `
          : [];
        if (users.length === 0) {
          throw new ApiError(400, "INVALID_REQUEST", "The subjectRef field must name a user of the tenant.");
        }
      }
      const connectionId = randomUUID();
      const now = new Date();
      const timestamp = now.toISOString();
      const document: ConnectionResource = {
        apiVersion: "v0",
        kind: "Connection",
        metadata: { id: connectionId, generation: 1, resourceVersion: "1", createdAt: timestamp, updatedAt: timestamp },
        spec: {
          displayName: input.displayName ?? input.name,
          connectionKind: input.connectionKind,
          name: input.name,
          backendRef: { id: input.backendId },
          authorization: input.authorization,
          ...(input.parameters === undefined ? {} : { parameters: input.parameters }),
        },
        status: { observedGeneration: 0, conditions: [], phase: "Unverified" },
      };
      const inserted = await transaction<Array<{ connection_id: string }>>`
        INSERT INTO connections (
          connection_id, tenant_id, backend_id, connection_kind, name, document, encrypted_value, created_at, updated_at
        ) VALUES (
          ${connectionId}, ${identity.tenantId}, ${input.backendId}, ${input.connectionKind}, ${input.name},
          ${transaction.json(document)},
          ${input.encryptedValue === undefined ? null : transaction.json(input.encryptedValue)}::jsonb,
          ${now}, ${now}
        )
        ON CONFLICT (tenant_id, connection_kind, name) DO NOTHING
        RETURNING connection_id
      `;
      if (inserted.length === 0) {
        const existing = await transaction<Array<{ document: ConnectionResource }>>`
          SELECT document FROM connections
          WHERE tenant_id = ${identity.tenantId}
            AND connection_kind = ${input.connectionKind}
            AND name = ${input.name}
          FOR UPDATE
        `;
        const current = existing[0]?.document;
        const sameDelegatedSlot = current?.status.phase === "Failed" &&
          input.authorization.mode === "delegated" && input.encryptedValue !== undefined &&
          current.spec.backendRef.id === input.backendId &&
          canonicalJson(current.spec.authorization) === canonicalJson(input.authorization) &&
          canonicalJson(current.spec.parameters ?? {}) === canonicalJson(input.parameters ?? {});
        if (!sameDelegatedSlot || current === undefined) {
          throw new ApiError(409, "RESOURCE_CONFLICT", "The tenant already has a connection with this name for this system.");
        }
        const recovered: ConnectionResource = {
          ...current,
          metadata: {
            ...current.metadata,
            generation: current.metadata.generation + 1,
            resourceVersion: randomUUID(),
            updatedAt: timestamp,
          },
          status: { observedGeneration: current.status.observedGeneration, conditions: [], phase: "Unverified" },
        };
        await transaction`
          UPDATE connections
          SET document = ${transaction.json(recovered)}, encrypted_value = ${transaction.json(input.encryptedValue)}::jsonb,
              updated_at = ${now}
          WHERE connection_id = ${current.metadata.id}
        `;
        await this.audit(transaction, identity, "connections.reconnect", current.metadata.id);
        return recovered;
      }
      await this.audit(transaction, identity, "connections.create", connectionId);
      return document;
    });
  }

  async listConnections(identity: PortalIdentity): Promise<{
    items: ConnectionResource[];
    inUseConnectionIds: string[];
  }> {
    return this.sql.begin(async (transaction) => {
      const rows = await transaction<Array<{ document: ConnectionResource }>>`
        SELECT document FROM connections
        WHERE tenant_id = ${identity.tenantId}
        ORDER BY connection_kind, name
      `;
      const bindings = await transaction<Array<{ connection_id: string }>>`
        SELECT DISTINCT connection_id FROM agent_connections
        WHERE tenant_id = ${identity.tenantId}
        ORDER BY connection_id
      `;
      const signedIn = identity.userId === undefined ? undefined : { ...identity, userId: identity.userId };
      const owner = signedIn === undefined ? false : await this.isTenantOwner(transaction, signedIn);
      const visible = rows
        .map((row) => row.document)
        .filter((connection) => connection.spec.authorization.mode !== "delegated" || owner ||
          connection.spec.authorization.subjectRef === identity.userId);
      const visibleIds = new Set(visible.map((connection) => connection.metadata.id));
      await this.audit(transaction, identity, "connections.list");
      return {
        items: visible,
        inUseConnectionIds: bindings
          .map((binding) => binding.connection_id)
          .filter((connectionId) => visibleIds.has(connectionId)),
      };
    });
  }

  async readConnection(identity: PortalIdentity, connectionId: string): Promise<ConnectionResource> {
    return this.sql.begin(async (transaction) => {
      const { document } = await this.tenantConnection(transaction, identity.tenantId, connectionId);
      const signedIn = identity.userId === undefined ? undefined : { ...identity, userId: identity.userId };
      const readsDelegated = document.spec.authorization.mode === "delegated";
      const readsOwn = signedIn !== undefined && document.spec.authorization.subjectRef === signedIn.userId;
      if (readsDelegated && !readsOwn &&
        (signedIn === undefined || !(await this.isTenantOwner(transaction, signedIn)))) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      await this.audit(transaction, identity, "connections.read", connectionId);
      return document;
    });
  }

  async startAuthorization(
    identity: PortalIdentity & { userId: string },
    connectionId: string,
    idempotencyKey: string,
    origin?: string,
  ): Promise<components["schemas"]["AuthorizationRequestAccepted"]> {
    if (idempotencyKey.length > 256) {
      throw new ApiError(400, "INVALID_REQUEST", "The Idempotency-Key header is longer than 256 characters.");
    }
    return this.sql.begin(async (transaction) => {
      const rows = await transaction<Array<{ document: ConnectionResource; backend_resource: BackendResource }>>`
        SELECT connection.document, backend.backend_resource
        FROM connections AS connection
        JOIN backend_registrations AS backend USING (backend_id)
        WHERE connection.connection_id = ${connectionId}
          AND connection.tenant_id = ${identity.tenantId}
        FOR UPDATE OF connection
      `;
      const row = rows[0];
      if (row === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      const connection = row.document;
      if (connection.spec.authorization.mode !== "delegated") {
        throw new ApiError(409, "RESOURCE_CONFLICT", "This connection does not use delegated authorization.");
      }
      if (connection.spec.authorization.subjectRef !== identity.userId) {
        throw new ApiError(403, "PERMISSION_DENIED", "Only the user named by this connection can authorize it.");
      }
      if (["Revoking", "Revoked"].includes(connection.status.phase ?? "")) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "This connection is being removed.");
      }
      const declared = connectionDeclarationFor(
        row.backend_resource.spec.capabilities.connectionKinds,
        connection.spec.connectionKind,
        "delegated",
      );
      if (declared === undefined || typeof declared === "string" ||
        declared.modes?.includes("delegated") !== true || declared.delegatedAuthorization === undefined) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The selected backend does not offer delegated authorization for this system.");
      }
      const authorization = declared.delegatedAuthorization;
      // The admin chose the connection's scopes; the backend's list only applies to a connection made before that.
      const scopes = connection.spec.authorization.requestedScopes ?? authorization.scopes;
      const apiAuthorization = "owner" in authorization ? undefined : authorization;
      const backendOwned = apiAuthorization === undefined;
      const checks = effectiveIdentityChecks(connection.spec.authorization.identityChecks);
      // The sign-in email is handed to the backend only while it compares accounts.
      const subjectEmail = backendOwned && checks.sameAsSignIn ? identity.email : undefined;
      if (backendOwned && checks.verifiedSignInEmail && (identity.email === undefined || identity.emailVerified !== true)) {
        throw new ApiError(
          403,
          "PERMISSION_DENIED",
          "A provider-verified sign-in email is required for delegated authorization.",
        );
      }
      const clientId = apiAuthorization === undefined
        ? undefined
        : connection.spec.parameters?.[apiAuthorization.clientIdParameter];
      if (!backendOwned && clientId === undefined) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The connection does not name its OAuth application client ID.");
      }
      const digest = hashSecret(canonicalJson({
        connectionId,
        subjectRef: identity.userId,
        ...(subjectEmail === undefined ? {} : { subjectEmail }),
        authorization,
        scopes,
        identityChecks: checks,
        ...(clientId === undefined ? {} : { clientId }),
      }));
      await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${`${identity.tenantId}:${idempotencyKey}`}, 0))`;
      const previous = await transaction<AuthorizationRequestRow[]>`
        SELECT authorization_request_id, tenant_id, connection_id, backend_id, subject_ref,
               idempotency_key, request_digest, state_digest, resource_version, resource, encryption_key, phase,
               confirmation_digest, pkce_verifier, authorization_code, authorization_code_digest, authorization_url,
               expires_at, created_at, updated_at
        FROM connection_authorization_requests
        WHERE tenant_id = ${identity.tenantId} AND idempotency_key = ${idempotencyKey}
        FOR UPDATE
      `;
      if (previous[0] !== undefined) {
        if (previous[0].connection_id === connectionId && equalDigest(previous[0].request_digest, digest)) {
          if (backendOwned) return acceptedAuthorizationRequest(previous[0]);
          const state = authorizationState(this.authorizationHmacKey(), previous[0].authorization_request_id);
          if (previous[0].state_digest === null || !equalDigest(previous[0].state_digest, hashSecret(state))) {
            throw new ApiError(409, "RESOURCE_CONFLICT", "This authorization request cannot be replayed after an authorization-key change.");
          }
          return acceptedAuthorizationRequest(previous[0], state);
        }
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "The request identity was used for different authorization data.");
      }

      const now = new Date();
      const expiresAt = new Date(now.getTime() + 10 * 60 * 1_000);
      const authorizationRequestId = randomUUID();
      const resourceVersion = randomUUID();
      const timestamp = now.toISOString();
      const resource: AuthorizationRequestResource = {
        apiVersion: "v0",
        kind: "AuthorizationRequest",
        metadata: {
          id: authorizationRequestId,
          generation: 1,
          resourceVersion,
          createdAt: timestamp,
          updatedAt: timestamp,
        },
        spec: {
          connectionRef: {
            id: connectionId,
            generation: connection.metadata.generation,
            resourceVersion: connection.metadata.resourceVersion,
          },
          subjectRef: identity.userId,
          ...(backendOwned
            ? {
              consentOwner: "backend" as const,
              identityChecks: checks,
              ...(subjectEmail === undefined ? {} : { subjectEmail }),
            }
            : {}),
        },
        status: { observedGeneration: 1, conditions: [], phase: "Pending" },
      };
      if (backendOwned) {
        await transaction`
          INSERT INTO connection_authorization_requests (
            authorization_request_id, tenant_id, connection_id, backend_id, subject_ref,
            idempotency_key, request_digest, state_digest, resource_version, resource, encryption_key, phase,
            confirmation_digest, pkce_verifier, authorization_code, authorization_code_digest, authorization_url,
            expires_at, created_at, updated_at
          ) VALUES (
            ${transaction.uuid(authorizationRequestId)}, ${identity.tenantId}, ${connectionId},
            ${connection.spec.backendRef.id}, ${transaction.uuid(identity.userId)}, ${idempotencyKey},
            ${digest}, null, ${resourceVersion}, ${transaction.json(resource)}, null, 'pending',
            null, null, null, null, null, ${expiresAt}, ${now}, ${now}
          )
        `;
        await this.audit(transaction, identity, "connections.authorize", connectionId);
        return acceptedAuthorizationRequest({
          authorization_request_id: authorizationRequestId,
          resource_version: resourceVersion,
          authorization_url: null,
          expires_at: expiresAt,
        });
      }
      if (origin === undefined) {
        throw new ApiError(503, "SERVICE_UNAVAILABLE", "Delegated authorization requires a configured public origin.");
      }
      if (apiAuthorization === undefined) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The authorization owner changed while the request was being created.");
      }
      const state = authorizationState(this.authorizationHmacKey(), authorizationRequestId);
      const pkceVerifier = randomBytes(32).toString("base64url");
      const challenge = createHash("sha256").update(pkceVerifier, "ascii").digest("base64url");
      const redirectUri = `${origin}/api/v1/oauth/callback`;
      const authorizationUrl = new URL(apiAuthorization.authorizationEndpoint);
      for (const [name, value] of Object.entries(apiAuthorization.queryParameters ?? {})) {
        authorizationUrl.searchParams.set(name, value);
      }
      authorizationUrl.searchParams.set("response_type", "code");
      authorizationUrl.searchParams.set("client_id", clientId!);
      authorizationUrl.searchParams.set("redirect_uri", redirectUri);
      authorizationUrl.searchParams.set("scope", scopes.join(" "));
      authorizationUrl.searchParams.set("code_challenge", challenge);
      authorizationUrl.searchParams.set("code_challenge_method", "S256");
      const authorizationUrlWithoutState = authorizationUrl.toString();
      const response = acceptedAuthorizationRequest({
        authorization_request_id: authorizationRequestId,
        resource_version: resourceVersion,
        authorization_url: authorizationUrlWithoutState,
        expires_at: expiresAt,
      }, state);
      const encryptionKey = authorizationEncryptionKey(row.backend_resource);
      const protectedVerifier = encryptAuthorizationMaterial(
        connection,
        encryptionKey,
        { pkceVerifier },
        now,
      );
      await transaction`
        INSERT INTO connection_authorization_requests (
          authorization_request_id, tenant_id, connection_id, backend_id, subject_ref,
          idempotency_key, request_digest, state_digest, resource_version, resource, encryption_key, phase,
          confirmation_digest, pkce_verifier, authorization_code, authorization_code_digest, authorization_url,
          expires_at, created_at, updated_at
        ) VALUES (
          ${transaction.uuid(authorizationRequestId)}, ${identity.tenantId}, ${connectionId},
          ${connection.spec.backendRef.id}, ${transaction.uuid(identity.userId)}, ${idempotencyKey},
          ${digest}, ${hashSecret(state)}, ${resourceVersion}, ${transaction.json(resource)},
          ${transaction.json(encryptionKey)}, 'pending',
          null, ${transaction.json(protectedVerifier)}, null, null, ${authorizationUrlWithoutState},
          ${expiresAt}, ${now}, ${now}
        )
      `;
      await this.audit(transaction, identity, "connections.authorize", connectionId);
      return response;
    });
  }

  async receiveAuthorizationCallback(
    state: string,
    result: { code: string } | { error: true },
    resultOrigin: string,
  ): Promise<string> {
    const outcome = await this.sql.begin(async (transaction): Promise<
      { kind: "expired" } | { kind: "redirect"; location: string }
    > => {
      const rows = await transaction<Array<AuthorizationRequestRow & {
        document: ConnectionResource;
      }>>`
        SELECT request.authorization_request_id, request.tenant_id, request.connection_id,
               request.backend_id, request.subject_ref, request.idempotency_key,
               request.request_digest, request.state_digest, request.resource_version,
               request.resource, request.encryption_key, request.phase, request.confirmation_digest,
               request.pkce_verifier,
               request.authorization_code, request.authorization_code_digest, request.authorization_url,
               request.expires_at, request.created_at, request.updated_at,
               connection.document
        FROM connection_authorization_requests AS request
        JOIN connections AS connection USING (connection_id)
        WHERE request.state_digest = ${hashSecret(state)}
        FOR UPDATE OF request
      `;
      const row = rows[0];
      if (row === undefined) {
        throw new ApiError(400, "INVALID_REQUEST", "The authorization callback state is not valid.");
      }
      if (row.expires_at.getTime() <= Date.now()) {
        await transaction`
          UPDATE connection_authorization_requests
          SET phase = 'cancelled', confirmation_digest = null, pkce_verifier = null, authorization_code = null,
              authorization_code_digest = null, updated_at = ${new Date()}
          WHERE authorization_request_id = ${transaction.uuid(row.authorization_request_id)}
        `;
        return { kind: "expired" };
      }
      if ("error" in result) {
        if (row.phase === "cancelled") {
          return { kind: "redirect", location: authorizationResult(resultOrigin, row.authorization_request_id) };
        }
        if (row.phase !== "pending") {
          throw new ApiError(409, "RESOURCE_CONFLICT", "This authorization request is no longer active.");
        }
        const now = new Date();
        const resourceVersion = randomUUID();
        const resource: AuthorizationRequestResource = {
          ...row.resource,
          metadata: { ...row.resource.metadata, resourceVersion, updatedAt: now.toISOString() },
          status: { ...row.resource.status, phase: "Cancelled" },
        };
        await transaction`
          UPDATE connection_authorization_requests
          SET resource_version = ${resourceVersion}, resource = ${transaction.json(resource)},
              phase = 'cancelled', confirmation_digest = null, pkce_verifier = null,
              authorization_code = null, authorization_code_digest = null, updated_at = ${now}
          WHERE authorization_request_id = ${transaction.uuid(row.authorization_request_id)}
        `;
        return { kind: "redirect", location: authorizationResult(resultOrigin, row.authorization_request_id) };
      }
      const codeDigest = hashSecret(result.code);
      const confirmationToken = authorizationConfirmation(
        this.authorizationHmacKey(),
        row.authorization_request_id,
        codeDigest,
      );
      if (row.phase === "awaiting-confirmation" && row.authorization_code_digest !== null &&
        row.confirmation_digest !== null) {
        if (equalDigest(row.authorization_code_digest, codeDigest) &&
          equalDigest(row.confirmation_digest, hashSecret(confirmationToken))) {
          return {
            kind: "redirect",
            location: authorizationResult(resultOrigin, row.authorization_request_id, confirmationToken),
          };
        }
        throw new ApiError(409, "RESOURCE_CONFLICT", "The authorization callback was already completed with a different code.");
      }
      if (row.phase !== "pending" || row.pkce_verifier === null || row.encryption_key === null ||
        ["Revoking", "Revoked"].includes(row.document.status.phase ?? "")) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "This authorization request is no longer active.");
      }
      const now = new Date();
      const resourceVersion = randomUUID();
      const resource: AuthorizationRequestResource = {
        ...row.resource,
        metadata: { ...row.resource.metadata, resourceVersion, updatedAt: now.toISOString() },
        status: { ...row.resource.status, phase: "AwaitingConfirmation" },
      };
      const protectedCode = encryptAuthorizationMaterial(
        row.document,
        row.encryption_key,
        { authorizationCode: result.code },
        now,
      );
      await transaction`
        UPDATE connection_authorization_requests
        SET resource_version = ${resourceVersion}, resource = ${transaction.json(resource)},
            phase = 'awaiting-confirmation', confirmation_digest = ${hashSecret(confirmationToken)},
            authorization_code = ${transaction.json(protectedCode)},
            authorization_code_digest = ${codeDigest}, updated_at = ${now}
        WHERE authorization_request_id = ${transaction.uuid(row.authorization_request_id)}
      `;
      return {
        kind: "redirect",
        location: authorizationResult(resultOrigin, row.authorization_request_id, confirmationToken),
      };
    });
    if (outcome.kind === "expired") {
      throw new ApiError(400, "INVALID_REQUEST", "The authorization request has expired.");
    }
    return outcome.location;
  }

  async confirmAuthorization(
    identity: PortalIdentity & { userId: string },
    connectionId: string,
    authorizationRequestId: string,
    value: unknown,
  ): Promise<void> {
    if (!UUID.test(authorizationRequestId)) {
      throw new ApiError(400, "INVALID_REQUEST", "The authorization request ID must be a UUID.");
    }
    const input = record(value);
    if (input === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "The authorization confirmation must be an object.");
    }
    const outcome = await this.sql.begin(async (transaction): Promise<"confirmed" | "expired" | "wrong-subject"> => {
      const rows = await transaction<AuthorizationRequestRow[]>`
        SELECT authorization_request_id, tenant_id, connection_id, backend_id, subject_ref,
               idempotency_key, request_digest, state_digest, resource_version, resource, encryption_key, phase,
               confirmation_digest, pkce_verifier, authorization_code, authorization_code_digest, authorization_url,
               expires_at, created_at, updated_at
        FROM connection_authorization_requests
        WHERE authorization_request_id = ${transaction.uuid(authorizationRequestId)}
          AND connection_id = ${connectionId}
          AND tenant_id = ${identity.tenantId}
        FOR UPDATE
      `;
      const row = rows[0];
      if (row === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      const now = new Date();
      if (row.expires_at.getTime() <= now.getTime()) {
        await transaction`
          UPDATE connection_authorization_requests
          SET phase = 'cancelled', confirmation_digest = null, pkce_verifier = null,
              authorization_code = null, authorization_code_digest = null, updated_at = ${now}
          WHERE authorization_request_id = ${transaction.uuid(authorizationRequestId)}
        `;
        return "expired";
      }
      if (row.resource.spec.consentOwner === "backend") {
        exactProperties(input, ["sessionUri"], "authorization confirmation");
        const sessionUri = requiredString(input.sessionUri, "sessionUri");
        if (sessionUri.length > 2048) {
          throw new ApiError(400, "INVALID_REQUEST", "The consent-session value is longer than 2048 characters.");
        }
        if (row.subject_ref !== identity.userId) {
          await this.audit(transaction, identity, "connections.authorization.refuse", connectionId);
          return "wrong-subject";
        }
        if (row.phase !== "awaiting-confirmation" || row.resource.status.sessionUri === undefined) {
          throw new ApiError(409, "RESOURCE_CONFLICT", "This authorization request is not awaiting confirmation.");
        }
        if (!equalDigest(hashSecret(row.resource.status.sessionUri), hashSecret(sessionUri))) {
          throw new ApiError(409, "RESOURCE_CONFLICT", "The consent-session value is not valid.");
        }
        const resourceVersion = randomUUID();
        const resource: AuthorizationRequestResource = {
          ...row.resource,
          metadata: { ...row.resource.metadata, resourceVersion, updatedAt: now.toISOString() },
          status: { ...row.resource.status, phase: "Confirmed" },
        };
        await transaction`
          UPDATE connection_authorization_requests
          SET resource_version = ${resourceVersion}, resource = ${transaction.json(resource)},
              phase = 'confirmed', updated_at = ${now}
          WHERE authorization_request_id = ${transaction.uuid(authorizationRequestId)}
        `;
        await this.audit(transaction, identity, "connections.authorization.confirm", connectionId);
        return "confirmed";
      }
      exactProperties(input, ["confirmationToken"], "authorization confirmation");
      const confirmationToken = requiredString(input.confirmationToken, "confirmationToken");
      if (!/^[A-Za-z0-9_-]{43}$/u.test(confirmationToken)) {
        throw new ApiError(400, "INVALID_REQUEST", "The authorization confirmation value is not valid.");
      }
      if (row.phase !== "awaiting-confirmation" || row.confirmation_digest === null ||
        row.pkce_verifier === null || row.authorization_code === null) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "This authorization request is not awaiting confirmation.");
      }
      if (!equalDigest(row.confirmation_digest, hashSecret(confirmationToken))) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The authorization confirmation value is not valid.");
      }
      if (row.subject_ref !== identity.userId) {
        await transaction`
          UPDATE connection_authorization_requests
          SET phase = 'cancelled', confirmation_digest = null, pkce_verifier = null,
              authorization_code = null, authorization_code_digest = null, updated_at = ${now}
          WHERE authorization_request_id = ${transaction.uuid(authorizationRequestId)}
        `;
        await this.audit(transaction, identity, "connections.authorization.refuse", connectionId);
        return "wrong-subject";
      }
      const resourceVersion = randomUUID();
      const resource: AuthorizationRequestResource = {
        ...row.resource,
        metadata: { ...row.resource.metadata, resourceVersion, updatedAt: now.toISOString() },
        status: { ...row.resource.status, phase: "CodeReceived" },
      };
      await transaction`
        UPDATE connection_authorization_requests
        SET resource_version = ${resourceVersion}, resource = ${transaction.json(resource)},
            phase = 'code-received', confirmation_digest = null, updated_at = ${now}
        WHERE authorization_request_id = ${transaction.uuid(authorizationRequestId)}
      `;
      await this.audit(transaction, identity, "connections.authorization.confirm", connectionId);
      return "confirmed";
    });
    if (outcome === "expired") {
      throw new ApiError(409, "RESOURCE_CONFLICT", "The authorization request has expired.");
    }
    if (outcome === "wrong-subject") {
      throw new ApiError(403, "PERMISSION_DENIED", "Only the user named by this connection can confirm authorization.");
    }
  }

  async readAuthorizationRequest(
    identity: PortalIdentity & { userId: string },
    connectionId: string,
    authorizationRequestId: string,
  ): Promise<AuthorizationRequestResource> {
    if (!UUID.test(authorizationRequestId)) {
      throw new ApiError(400, "INVALID_REQUEST", "The authorization request ID must be a UUID.");
    }
    return this.sql.begin(async (transaction) => {
      const rows = await transaction<Array<{
        tenant_id: string;
        connection_id: string;
        subject_ref: string;
        resource: AuthorizationRequestResource;
      }>>`
        SELECT tenant_id, connection_id, subject_ref, resource
        FROM connection_authorization_requests
        WHERE authorization_request_id = ${transaction.uuid(authorizationRequestId)}
          AND connection_id = ${connectionId}
          AND tenant_id = ${identity.tenantId}
      `;
      const row = rows[0];
      if (row === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      if (row.subject_ref !== identity.userId) {
        throw new ApiError(403, "PERMISSION_DENIED", "Only the user named by this connection can read authorization.");
      }
      const { sessionUri: _sessionUri, ...status } = row.resource.status;
      return { ...row.resource, status };
    });
  }

  async resolveAuthorizationCode(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    connectionId: string,
    value: unknown,
  ): Promise<components["schemas"]["AuthorizationCodeResolveResponse"]> {
    const input = record(value);
    if (input === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "The authorization resolution request must be an object.");
    }
    exactProperties(input, ["authorizationRequestId", "resourceVersion"], "authorization resolution request");
    const authorizationRequestId = requiredString(input.authorizationRequestId, "authorizationRequestId");
    const resourceVersion = requiredString(input.resourceVersion, "resourceVersion");
    if (!UUID.test(authorizationRequestId)) {
      throw new ApiError(400, "INVALID_REQUEST", "The authorizationRequestId field must be a UUID.");
    }
    const result = await this.sql.begin(async (transaction): Promise<
      components["schemas"]["AuthorizationCodeResolveResponse"] | undefined
    > => {
      const backend = await authenticateGovernor(transaction, token, sessionId, leaseGeneration);
      const rows = await transaction<AuthorizationRequestRow[]>`
        SELECT authorization_request_id, tenant_id, connection_id, backend_id, subject_ref,
               idempotency_key, request_digest, state_digest, resource_version, resource, phase,
               encryption_key, confirmation_digest, pkce_verifier, authorization_code,
               authorization_code_digest, authorization_url,
               expires_at, created_at, updated_at
        FROM connection_authorization_requests
        WHERE authorization_request_id = ${transaction.uuid(authorizationRequestId)}
          AND connection_id = ${connectionId}
      `;
      const row = rows[0];
      if (row === undefined || row.backend_id !== backend.backend_id) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      if (row.expires_at.getTime() <= Date.now()) {
        await transaction`
          UPDATE connection_authorization_requests
          SET phase = 'cancelled', confirmation_digest = null, pkce_verifier = null, authorization_code = null,
              authorization_code_digest = null, updated_at = ${new Date()}
          WHERE authorization_request_id = ${transaction.uuid(authorizationRequestId)}
        `;
        return undefined;
      }
      if (row.resource_version !== resourceVersion || row.phase !== "code-received" ||
        row.authorization_code === null || row.pkce_verifier === null) {
        throw new ApiError(409, "RESOURCE_VERSION_CONFLICT", "The authorization request is not ready at this resource version.");
      }
      return {
        authorizationRequestId,
        connectionId,
        subjectRef: row.subject_ref,
        authorizationCode: row.authorization_code,
        pkceVerifier: row.pkce_verifier,
      };
    });
    if (result === undefined) {
      throw new ApiError(409, "RESOURCE_CONFLICT", "The authorization request has expired.");
    }
    return result;
  }

  async deleteConnection(
    identity: PortalIdentity & { userId: string },
    connectionId: string,
  ): Promise<ConnectionResource> {
    return this.sql.begin(async (transaction) => {
      const rows = await transaction<Array<{ document: ConnectionResource }>>`
        SELECT document FROM connections
        WHERE connection_id = ${connectionId} AND tenant_id = ${identity.tenantId}
        FOR UPDATE
      `;
      const current = rows[0]?.document;
      if (current === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      const deletesOwnDelegated = current.spec.authorization.mode === "delegated" &&
        current.spec.authorization.subjectRef === identity.userId;
      if (!deletesOwnDelegated && !(await this.isTenantOwner(transaction, identity))) {
        throw new ApiError(403, "PERMISSION_DENIED", "Only the assigned person or organization owner can disconnect this account.");
      }
      if (["Revoking", "Revoked"].includes(current.status.phase ?? "")) return current;
      const bindings = await transaction<Array<{ connection_id: string }>>`
        SELECT connection_id FROM agent_connections
        WHERE tenant_id = ${identity.tenantId} AND connection_id = ${connectionId}
        LIMIT 1
      `;
      if (bindings.length !== 0 && current.spec.authorization.mode !== "delegated") {
        throw new ApiError(409, "RESOURCE_CONFLICT", "This connection cannot be deleted because agents are using it.");
      }
      const now = new Date();
      if (current.spec.authorization.mode === "delegated") {
        await transaction`
          DELETE FROM agent_connections
          WHERE tenant_id = ${identity.tenantId} AND connection_id = ${connectionId}
        `;
      }
      const document: ConnectionResource = {
        ...current,
        metadata: {
          ...current.metadata,
          generation: current.metadata.generation + 1,
          resourceVersion: randomUUID(),
          updatedAt: now.toISOString(),
        },
        status: { ...current.status, phase: "Revoking" },
      };
      await transaction`
        UPDATE connections
        SET document = ${transaction.json(document)}, encrypted_value = null, updated_at = ${now}
        WHERE connection_id = ${connectionId}
      `;
      await transaction`
        UPDATE connection_authorization_requests
        SET phase = 'cancelled', confirmation_digest = null, pkce_verifier = null, authorization_code = null,
            authorization_code_digest = null, updated_at = ${now}
        WHERE connection_id = ${connectionId}
          AND phase IN ('pending', 'awaiting-confirmation', 'confirmed', 'code-received')
      `;
      await this.audit(transaction, identity, "connections.delete", connectionId);
      return document;
    });
  }

  async readConnectionForGovernor(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    connectionId: string,
  ): Promise<ConnectionResource> {
    return this.sql.begin(async (transaction) => {
      const backend = await authenticateGovernor(transaction, token, sessionId, leaseGeneration);
      const rows = await transaction<Array<{ backend_id: string; document: ConnectionResource }>>`
        SELECT backend_id, document FROM connections
        WHERE connection_id = ${connectionId}
      `;
      const row = rows[0];
      if (row === undefined || row.backend_id !== backend.backend_id) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      return row.document;
    });
  }

  async readEncryptedConnectionValue(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    connectionId: string,
  ): Promise<components["schemas"]["EncryptedConnectionValue"]> {
    return this.sql.begin(async (transaction) => {
      const backend = await authenticateGovernor(transaction, token, sessionId, leaseGeneration);
      const rows = await transaction<Array<{
        backend_id: string;
        encrypted_value: components["schemas"]["EncryptedConnectionValue"]["encryptedValue"] | null;
      }>>`
        SELECT backend_id, encrypted_value FROM connections
        WHERE connection_id = ${connectionId}
      `;
      const row = rows[0];
      if (row === undefined || row.backend_id !== backend.backend_id || row.encrypted_value === null) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      return { connectionId, encryptedValue: row.encrypted_value };
    });
  }

  async updateConnectionStatus(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    connectionId: string,
    value: unknown,
  ): Promise<ConnectionResource> {
    return this.sql.begin(async (transaction) => {
      const backend = await authenticateGovernor(transaction, token, sessionId, leaseGeneration);
      const update = validateConnectionStatusUpdate(value);
      const digest = hashSecret(canonicalJson({ connectionId, update }));
      await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${update.updateId}, 0))`;
      const attempts = await transaction<ConnectionStatusAttemptRow[]>`
        SELECT backend_id, request_digest, response
        FROM connection_status_updates
        WHERE update_id = ${update.updateId}
        FOR UPDATE
      `;
      const attempt = attempts[0];
      if (attempt !== undefined) {
        if (attempt.backend_id === backend.backend_id && equalDigest(attempt.request_digest, digest)) {
          return attempt.response;
        }
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "The update identity was used for different status data.");
      }
      const rows = await transaction<Array<{ backend_id: string; document: ConnectionResource }>>`
        SELECT backend_id, document FROM connections
        WHERE connection_id = ${connectionId}
        FOR UPDATE
      `;
      const row = rows[0];
      if (row === undefined || row.backend_id !== backend.backend_id) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      if (row.document.metadata.resourceVersion !== update.resourceVersion) {
        throw new ApiError(409, "RESOURCE_VERSION_CONFLICT", "The resource version is stale.");
      }
      const now = new Date();
      const document: ConnectionResource = {
        ...row.document,
        metadata: {
          ...row.document.metadata,
          resourceVersion: randomUUID(),
          updatedAt: now.toISOString(),
        },
        status: update.status,
      };
      await transaction`
        UPDATE connections
        SET document = ${transaction.json(document)},
            updated_at = ${now}
        WHERE connection_id = ${connectionId}
      `;
      if (["AwaitingAuthorization", "Active", "Failed", "Revoked"].includes(update.status.phase)) {
        await transaction`
          UPDATE connections SET encrypted_value = null WHERE connection_id = ${connectionId}
        `;
      }
      if (["Active", "Failed", "Revoked"].includes(update.status.phase)) {
        await transaction`
          UPDATE connection_authorization_requests
          SET phase = ${update.status.phase === "Active" ? "completed" : "cancelled"},
              confirmation_digest = null, pkce_verifier = null, authorization_code = null,
              authorization_code_digest = null, updated_at = ${now}
          WHERE connection_id = ${connectionId}
            AND phase IN ('pending', 'awaiting-confirmation', 'confirmed', 'code-received')
        `;
      }
      await transaction`
        INSERT INTO connection_status_updates (
          update_id, connection_id, backend_id, request_digest, response
        ) VALUES (
          ${update.updateId}, ${connectionId}, ${backend.backend_id}, ${digest}, ${transaction.json(document)}
        )
      `;
      return document;
    });
  }

  async updateAuthorizationRequestStatus(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    authorizationRequestId: string,
    value: unknown,
  ): Promise<AuthorizationRequestResource> {
    if (!UUID.test(authorizationRequestId)) {
      throw new ApiError(400, "INVALID_REQUEST", "The authorization request ID must be a UUID.");
    }
    const update = validateAuthorizationRequestStatusUpdate(value);
    const digest = hashSecret(canonicalJson({ authorizationRequestId, update }));
    return this.sql.begin(async (transaction) => {
      const backend = await authenticateGovernor(transaction, token, sessionId, leaseGeneration);
      const rows = await transaction<AuthorizationRequestRow[]>`
        SELECT authorization_request_id, tenant_id, connection_id, backend_id, subject_ref,
               idempotency_key, request_digest, state_digest, resource_version, resource, encryption_key, phase,
               confirmation_digest, pkce_verifier, authorization_code, authorization_code_digest, authorization_url,
               status_update_id, status_update_digest, status_update_response,
               expires_at, created_at, updated_at
        FROM connection_authorization_requests
        WHERE authorization_request_id = ${transaction.uuid(authorizationRequestId)}
        FOR UPDATE
      `;
      const row = rows[0];
      if (row === undefined || row.backend_id !== backend.backend_id || row.resource.spec.consentOwner !== "backend") {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      if (row.status_update_id !== null) {
        if (row.status_update_id === update.updateId && row.status_update_digest !== null &&
          row.status_update_response !== null && equalDigest(row.status_update_digest, digest)) {
          return row.status_update_response;
        }
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "The update identity was used for different status data.");
      }
      const now = new Date();
      if (row.expires_at.getTime() <= now.getTime()) {
        await transaction`
          UPDATE connection_authorization_requests
          SET phase = 'cancelled', updated_at = ${now}
          WHERE authorization_request_id = ${transaction.uuid(authorizationRequestId)}
        `;
        throw new ApiError(409, "RESOURCE_CONFLICT", "The authorization request has expired.");
      }
      if (row.phase !== "pending" || row.resource_version !== update.resourceVersion) {
        throw new ApiError(409, "RESOURCE_VERSION_CONFLICT", "The authorization request is not pending at this resource version.");
      }
      const resourceVersion = randomUUID();
      const resource: AuthorizationRequestResource = {
        ...row.resource,
        metadata: { ...row.resource.metadata, resourceVersion, updatedAt: now.toISOString() },
        status: update.status,
      };
      await transaction`
        UPDATE connection_authorization_requests
        SET resource_version = ${resourceVersion}, resource = ${transaction.json(resource)},
            phase = 'awaiting-confirmation', status_update_id = ${update.updateId},
            status_update_digest = ${digest}, status_update_response = ${transaction.json(resource)},
            updated_at = ${now}
        WHERE authorization_request_id = ${transaction.uuid(authorizationRequestId)}
      `;
      return resource;
    });
  }

  // Exactly the connections bound to the agent, never a shared or default one, and never a revoked one.
  async listAgentConnections(identity: PortalIdentity, agentId: string): Promise<{ items: ConnectionResource[] }> {
    return this.sql.begin(async (transaction) => {
      if ((await this.agentBackends(transaction, identity.tenantId, agentId)).length === 0) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      const rows = await transaction<Array<{ document: ConnectionResource }>>`
        SELECT connection.document
        FROM agent_connections AS binding
        JOIN connections AS connection USING (connection_id)
        WHERE binding.tenant_id = ${identity.tenantId}
          AND connection.tenant_id = ${identity.tenantId}
          AND binding.agent_id = ${agentId}
          AND COALESCE(connection.document -> 'status' ->> 'phase', '') NOT IN ('Revoking', 'Revoked')
        ORDER BY connection.connection_kind, connection.name
      `;
      await this.audit(transaction, identity, "agents.connections.list", agentId);
      return { items: rows.map((row) => row.document) };
    });
  }

  async bindConnection(identity: PortalIdentity & { userId: string }, agentId: string, connectionId: string): Promise<void> {
    await this.sql.begin(async (transaction) => {
      await this.requireTenantOwner(transaction, identity);
      const connection = await this.tenantConnection(transaction, identity.tenantId, connectionId);
      const backends = await this.agentBackends(transaction, identity.tenantId, agentId);
      if (backends.length === 0) throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      if (connection.document.status.phase !== "Active") {
        throw new ApiError(409, "RESOURCE_CONFLICT", "Only an active connection can be bound.");
      }
      // The credential lives in the connection's backend, so only an agent of that backend can use it.
      if (!backends.includes(connection.backend_id)) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The agent runs on a different backend from the connection.");
      }
      await transaction`
        INSERT INTO agent_connections (tenant_id, agent_id, connection_id, created_at)
        VALUES (${identity.tenantId}, ${agentId}, ${connectionId}, ${new Date()})
        ON CONFLICT (tenant_id, agent_id, connection_id) DO NOTHING
      `;
      await this.audit(transaction, identity, "agents.connections.bind", connectionId);
    });
  }

  async unbindConnection(identity: PortalIdentity & { userId: string }, agentId: string, connectionId: string): Promise<void> {
    await this.sql.begin(async (transaction) => {
      await this.requireTenantOwner(transaction, identity);
      await this.tenantConnection(transaction, identity.tenantId, connectionId);
      await transaction`
        DELETE FROM agent_connections
        WHERE tenant_id = ${identity.tenantId} AND agent_id = ${agentId} AND connection_id = ${connectionId}
      `;
      await this.audit(transaction, identity, "agents.connections.unbind", connectionId);
    });
  }

  async registerAgent(
    identity: PortalIdentity & { userId: string },
    value: unknown,
  ): Promise<{ status: 200 | 201; response: RegisteredAgent }> {
    return this.sql.begin(async (transaction) => {
      await this.requireTenantOwner(transaction, identity, "Only the tenant owner can register agents.");
      const registration = agentRegistrationRequest(value);
      await this.validateAgentTools(
        transaction,
        identity.tenantId,
        registration.launcherArn,
        registration.tools,
      );
      const now = new Date();
      const inserted = await transaction<Array<{ agent_id: string }>>`
        INSERT INTO registered_agents (
          tenant_id, agent_id, display_name, launcher_arn, owner_ref, tools,
          definition_hash, created_at, updated_at
        ) VALUES (
          ${identity.tenantId}, ${registration.agentId}, ${registration.displayName},
          ${registration.launcherArn}, ${registration.owner}, ${transaction.json(registration.tools)},
          ${registration.definitionHash ?? null}, ${now}, ${now}
        )
        ON CONFLICT (tenant_id, agent_id) DO NOTHING
        RETURNING agent_id
      `;
      if (inserted.length === 0) {
        const rows = await transaction<Array<{
          display_name: string | null;
          launcher_arn: string;
          owner_ref: string;
          tools: string[];
          definition_hash: string | null;
        }>>`
          SELECT display_name, launcher_arn, owner_ref, tools, definition_hash
          FROM registered_agents
          WHERE tenant_id = ${identity.tenantId} AND agent_id = ${registration.agentId}
        `;
        const existing = rows[0];
        if (
          existing === undefined || (existing.display_name ?? registration.agentId) !== registration.displayName ||
          existing.launcher_arn !== registration.launcherArn ||
          existing.owner_ref !== registration.owner ||
          JSON.stringify(existing.tools) !== JSON.stringify(registration.tools) ||
          existing.definition_hash !== (registration.definitionHash ?? null)
        ) {
          throw new ApiError(409, "RESOURCE_CONFLICT", "The agent is already registered with different identity data.");
        }
        await this.audit(transaction, identity, "agents.register", registration.agentId);
        return { status: 200, response: registration };
      }
      await this.audit(transaction, identity, "agents.register", registration.agentId);
      return { status: 201, response: registration };
    });
  }

  async updateAgentEnvelope(
    identity: PortalIdentity & { userId: string },
    agentId: string,
    value: unknown,
  ): Promise<RegisteredAgent> {
    return this.sql.begin(async (transaction) => {
      await this.requireTenantOwner(transaction, identity, "Only the tenant owner can edit agent envelopes.");
      const registrations = await transaction<RegisteredAgentRow[]>`
        SELECT agent_id, display_name, launcher_arn, owner_ref, tools, definition_hash
        FROM registered_agents
        WHERE tenant_id = ${identity.tenantId} AND agent_id = ${agentId}
      `;
      const registration = registrations[0];
      if (registration === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      const update = agentEnvelopeUpdate(value);
      await this.validateAgentTools(
        transaction,
        identity.tenantId,
        registration.launcher_arn,
        update.tools,
      );
      const [updated] = await transaction<RegisteredAgentRow[]>`
        UPDATE registered_agents
        SET tools = ${transaction.json(update.tools)}, updated_at = ${new Date()}
        WHERE tenant_id = ${identity.tenantId} AND agent_id = ${agentId}
        RETURNING agent_id, display_name, launcher_arn, owner_ref, tools, definition_hash
      `;
      const storedGrants = await transaction<Array<Pick<AuthorityRow, "resource_id" | "document">>>`
        SELECT authority.resource_id, authority.document
        FROM authority_resources AS authority
        JOIN backend_registrations AS backend ON backend.backend_id = authority.backend_id
        WHERE authority.kind = 'FlowGrant'
          AND backend.tenant_id = ${identity.tenantId}
          AND authority.document #>> '{spec,signed,principal,agentRef,id}' = ${agentId}
          AND authority.document #>> '{spec,signed,principal,launcherRef,id}' = ${registration.launcher_arn}
        FOR UPDATE OF authority
      `;
      const envelope = new Set(update.tools);
      for (const grant of storedGrants) {
        const signed = record(record(grant.document.spec)?.signed);
        if (signed !== undefined && flowGrantUsesOnlyTools(signed, envelope)) continue;
        await transaction`
          DELETE FROM authority_admission_attempts
          WHERE response ->> 'kind' = 'FlowGrant'
            AND response #>> '{metadata,id}' = ${grant.resource_id}
        `;
        await transaction`
          DELETE FROM authority_resources
          WHERE kind = 'FlowGrant' AND resource_id = ${grant.resource_id}
        `;
      }
      await this.audit(transaction, identity, "agents.envelope.update", agentId);
      return registeredAgentResponse(updated!);
    });
  }

  async unregisterAgent(
    identity: PortalIdentity & { userId: string },
    agentId: string,
  ): Promise<void> {
    await this.sql.begin(async (transaction) => {
      await this.requireTenantOwner(transaction, identity, "Only the tenant owner can unregister agents.");
      const removed = await transaction<Array<{ agent_id: string; launcher_arn: string }>>`
        DELETE FROM registered_agents
        WHERE tenant_id = ${identity.tenantId} AND agent_id = ${agentId}
        RETURNING agent_id, launcher_arn
      `;
      const registration = removed[0];
      if (registration === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      await transaction`
        DELETE FROM authority_admission_attempts AS attempt
        USING backend_registrations AS backend
        WHERE backend.tenant_id = ${identity.tenantId}
          AND attempt.response #>> '{spec,signed,backendRef,id}' = backend.backend_id
          AND attempt.response #>> '{spec,signed,principal,agentRef,id}' = ${agentId}
          AND attempt.response #>> '{spec,signed,principal,launcherRef,id}' = ${registration.launcher_arn}
      `;
      await transaction`
        DELETE FROM authority_resources AS authority
        USING backend_registrations AS backend
        WHERE authority.kind = 'FlowGrant'
          AND authority.backend_id = backend.backend_id
          AND backend.tenant_id = ${identity.tenantId}
          AND authority.document #>> '{spec,signed,principal,agentRef,id}' = ${agentId}
          AND authority.document #>> '{spec,signed,principal,launcherRef,id}' = ${registration.launcher_arn}
      `;
      await this.audit(transaction, identity, "agents.unregister", agentId);
    });
  }

  async createTestRun(
    identity: PortalIdentity & { userId: string },
    agentId: string,
    value: unknown,
  ): Promise<components["schemas"]["TestRunView"]> {
    const input = testRunCreateRequest(value);
    return this.sql.begin(async (transaction) => {
      await this.requireTenantOwner(transaction, identity, "Only the tenant owner can run agent tests.");
      const registrations = await transaction<RegisteredAgentRow[]>`
        SELECT agent_id, display_name, launcher_arn, owner_ref, tools, definition_hash
        FROM registered_agents
        WHERE tenant_id = ${identity.tenantId} AND agent_id = ${agentId}
      `;
      const registration = registrations[0];
      // A registered agent runs on its launcher within its envelope. A discovered agent that is not registered runs on
      // its own launcher, found by its kind (a runtime runs as itself; a harness runs on its environment's runtime),
      // within its backend's catalog, and only when its backend reports that the launcher's starts go through a
      // governed entry.
      const launcherArn = registration?.launcher_arn
        ?? await this.governedDiscoveredLauncher(transaction, identity.tenantId, agentId);
      if (registration !== undefined) {
        const envelope = new Set(registration.tools);
        if (input.tools.some((tool) => !envelope.has(tool))) {
          throw new ApiError(400, "INVALID_REQUEST", "Choose tools from this agent's envelope.");
        }
      }
      await this.validateAgentTools(
        transaction,
        identity.tenantId,
        launcherArn,
        input.tools,
      );
      const backends = await transaction<Array<{ backend_id: string; invoker_principal: string | null }>>`
        SELECT DISTINCT backend.backend_id, backend.backend_resource #>> '{spec,invokerPrincipal}' AS invoker_principal
        FROM backend_registrations AS backend
        JOIN backend_inventories AS inventory USING (backend_id)
        WHERE backend.tenant_id = ${identity.tenantId}
          AND inventory.tenant_id = ${identity.tenantId}
          AND EXISTS (
            SELECT 1 FROM jsonb_array_elements(inventory.inventory -> 'runtimes') AS runtime
            WHERE runtime ->> 'agentRuntimeArn' = ${launcherArn}
          )
        ORDER BY backend.backend_id
      `;
      if (backends.length === 0) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The selected launcher was not found.");
      }
      if (backends.length !== 1) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The selected launcher belongs to more than one backend.");
      }
      // The backend starts test runs only once its Governor reports the invoker it starts them as; without one a
      // request would wait forever, so it is refused instead.
      if (backends[0]!.invoker_principal === null) {
        throw new ApiError(409, "BACKEND_UNAVAILABLE", "This agent's backend doesn't start test runs.");
      }
      const requestId = randomUUID();
      const resourceVersion = randomUUID();
      const now = new Date();
      const notAfter = new Date(now.getTime() + (this.config.testRunValidForSeconds ?? 900) * 1_000);
      const resource: RunRequestResource = {
        apiVersion: "v0",
        kind: "RunRequest",
        metadata: {
          id: requestId,
          generation: 1,
          resourceVersion,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
        },
        spec: {
          backendRef: { id: backends[0]!.backend_id },
          agentRef: { id: registration?.agent_id ?? agentId },
          launcherRef: { id: launcherArn },
          principal: { userRef: { id: identity.userId } },
          tools: input.tools,
          prompt: input.prompt,
          spendCap: input.spendCap,
          notAfter: notAfter.toISOString(),
        },
        status: { observedGeneration: 0, conditions: [], phase: "Pending" },
      };
      await transaction`
        INSERT INTO run_requests (
          request_id, tenant_id, backend_id, agent_id, resource_version, resource, created_at, updated_at
        ) VALUES (
          ${requestId}, ${identity.tenantId}, ${backends[0]!.backend_id}, ${registration?.agent_id ?? agentId},
          ${resourceVersion}, ${transaction.json(resource)}, ${now}, ${now}
        )
      `;
      await this.audit(transaction, identity, "agents.test-runs.create", requestId);
      return testRunView(resource);
    });
  }

  async readTestRun(
    identity: PortalIdentity & { userId: string },
    requestId: string,
  ): Promise<components["schemas"]["TestRunView"]> {
    return this.sql.begin(async (transaction) => {
      await this.requireTenantOwner(transaction, identity, "Only the tenant owner can read agent tests.");
      const rows = await transaction<RunRequestRow[]>`
        SELECT request_id, tenant_id, backend_id, agent_id, resource_version, resource, created_at, updated_at
        FROM run_requests
        WHERE request_id = ${requestId} AND tenant_id = ${identity.tenantId}
      `;
      if (rows[0] === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      await this.audit(transaction, identity, "agents.test-runs.read", requestId);
      return testRunView(rows[0].resource);
    });
  }

  async updateRunRequestStatus(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    requestId: string,
    value: unknown,
  ): Promise<RunRequestResource> {
    const input = record(value);
    if (input === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "The status update must be a JSON object.");
    }
    exactProperties(input, ["updateId", "resourceVersion", "status"], "status update");
    const updateId = requiredString(input.updateId, "updateId");
    const resourceVersion = requiredString(input.resourceVersion, "resourceVersion");
    const status = record(input.status);
    if (status === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "The status field must be an object.");
    }
    const phase = status.phase;
    if (phase !== "Prepared" && phase !== "Running" && phase !== "Succeeded" && phase !== "Failed") {
      throw new ApiError(400, "INVALID_REQUEST", "The test run phase is not supported.");
    }
    // A Failed update claims no authority (no caller, no harness), so a request whose recorded caller is no longer the
    // backend's invoker can still end.
    exactProperties(status, phase === "Failed"
      ? ["observedGeneration", "conditions", "phase", "failureReason"]
      : [
        "observedGeneration", "conditions", "phase", "callerPrincipal", "harnessId",
        ...(phase === "Succeeded" ? ["runRef"] : []),
      ], "status");
    // A test run that can't run ends with a plain reason the person sees, never the prompt or a provider's text.
    const failureReason = phase === "Failed" ? requiredString(status.failureReason, "failureReason") : undefined;
    if (failureReason !== undefined && failureReason.length > 300) {
      throw new ApiError(400, "INVALID_REQUEST", "The failureReason field is too long.");
    }
    if (!Number.isInteger(status.observedGeneration) || (status.observedGeneration as number) < 0) {
      throw new ApiError(400, "INVALID_REQUEST", "The observedGeneration field must be non-negative.");
    }
    if (!Array.isArray(status.conditions) || status.conditions.length !== 0) {
      throw new ApiError(400, "INVALID_REQUEST", "Test run status conditions must be empty.");
    }
    const callerPrincipal = phase === "Failed" ? undefined : requiredString(status.callerPrincipal, "callerPrincipal");
    const harnessId = status.harnessId === undefined ? undefined : requiredString(status.harnessId, "harnessId");
    const runRef = phase === "Succeeded" ? record(status.runRef) : undefined;
    if (phase === "Succeeded") {
      if (runRef === undefined) {
        throw new ApiError(400, "INVALID_REQUEST", "The runRef field must be an object.");
      }
      exactProperties(runRef, ["id"], "runRef");
    }
    const completedRunId = phase === "Succeeded" ? requiredString(runRef!.id, "runRef.id") : undefined;
    const normalizedStatus: RunRequestResource["status"] = {
      observedGeneration: status.observedGeneration as number,
      conditions: [],
      phase,
      ...(callerPrincipal === undefined ? {} : { callerPrincipal }),
      ...(failureReason === undefined ? {} : { failureReason }),
      ...(harnessId === undefined ? {} : { harnessId }),
      ...(phase === "Succeeded"
        ? {
          runRef: { id: completedRunId! },
        }
        : {}),
    };
    const digest = hashSecret(canonicalJson({ requestId, resourceVersion, status: normalizedStatus }));
    return this.sql.begin(async (transaction) => {
      const backend = await authenticateGovernor(transaction, token, sessionId, leaseGeneration);
      await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${updateId}, 0))`;
      const attempts = await transaction<RunRequestStatusAttemptRow[]>`
        SELECT backend_id, request_digest, response
        FROM run_request_status_updates
        WHERE update_id = ${updateId}
      `;
      if (attempts[0] !== undefined) {
        if (
          attempts[0].backend_id === backend.backend_id &&
          equalDigest(attempts[0].request_digest, digest)
        ) return attempts[0].response;
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "The update identity was already used.");
      }
      const rows = await transaction<RunRequestRow[]>`
        SELECT request_id, tenant_id, backend_id, agent_id, resource_version, resource, created_at, updated_at
        FROM run_requests
        WHERE request_id = ${requestId}
        FOR UPDATE
      `;
      const row = rows[0];
      if (row === undefined || row.backend_id !== backend.backend_id) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      if (phase !== "Succeeded" && phase !== "Failed" && new Date(row.resource.spec.notAfter).getTime() <= Date.now()) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The test run request has expired.");
      }
      if (row.resource_version !== resourceVersion) {
        throw new ApiError(409, "RESOURCE_VERSION_CONFLICT", "The resource version is stale.");
      }
      if (status.observedGeneration !== row.resource.metadata.generation) {
        throw new ApiError(409, "RESOURCE_VERSION_CONFLICT", "The observed generation is stale.");
      }
      // A runtime run as itself names no harness; a registered agent's run names the harness on its launcher.
      const directRuntime = row.resource.spec.agentRef.id === row.resource.spec.launcherRef.id;
      if (directRuntime && harnessId !== undefined) {
        throw new ApiError(400, "INVALID_REQUEST", "A runtime run as itself names no harness.");
      }
      if (!directRuntime && harnessId === undefined && phase !== "Failed") {
        throw new ApiError(400, "INVALID_REQUEST", "The harnessId field is required.");
      }
      if (callerPrincipal !== undefined) {
        const invokerPrincipal = backend.backend_resource.spec.invokerPrincipal;
        if (invokerPrincipal === undefined) {
          throw new ApiError(409, "RESOURCE_CONFLICT", "The backend has not reported its invoker yet.");
        }
        if (callerPrincipal !== invokerPrincipal) {
          throw new ApiError(403, "PERMISSION_DENIED", "The caller principal is not the backend's reported invoker.");
        }
      }
      if (phase !== "Prepared") {
        if (phase === "Failed") {
          if (!["Pending", "Prepared", "Running"].includes(row.resource.status.phase)) {
            throw new ApiError(409, "RESOURCE_CONFLICT", "The test run request has already ended.");
          }
        } else {
          const expectedPhase = phase === "Running" ? "Prepared" : "Running";
          if (
            row.resource.spec.flowGrantRef === undefined || row.resource.status.phase !== expectedPhase ||
            row.resource.status.callerPrincipal !== callerPrincipal || row.resource.status.harnessId !== harnessId
          ) {
            throw new ApiError(409, "RESOURCE_CONFLICT", "The test run request is not ready for that update.");
          }
        }
        if (phase === "Succeeded") {
          if (completedRunId !== requestId) {
            throw new ApiError(409, "RUN_IDENTITY_CONFLICT", "The completed Run does not match the test run request.");
          }
          const completedRuns = await transaction<Array<{ backend_id: string; document: RunResource }>>`
            SELECT backend_id, document FROM runs WHERE run_id = ${requestId} FOR UPDATE
          `;
          const completedRun = completedRuns[0];
          if (completedRun?.backend_id !== backend.backend_id) {
            throw new ApiError(409, "RESOURCE_CONFLICT", "The completed Run has not been materialized.");
          }
          // A test run's call has returned by the time its request completes, so its Run is finished too.
          if (completedRun.document.status.phase === "Running") {
            const finishedAt = new Date().toISOString();
            const finished: RunResource = {
              ...completedRun.document,
              metadata: { ...completedRun.document.metadata, resourceVersion: randomUUID(), updatedAt: finishedAt },
              status: { ...completedRun.document.status, phase: "Succeeded", finishedAt },
            };
            await transaction`UPDATE runs SET document = ${transaction.json(finished)} WHERE run_id = ${requestId}`;
          }
        }
        const nextVersion = randomUUID();
        const now = new Date();
        // A Failed request keeps the caller and harness it had; the update itself named none.
        const previous = row.resource.status;
        const resource: RunRequestResource = {
          ...row.resource,
          metadata: { ...row.resource.metadata, resourceVersion: nextVersion, updatedAt: now.toISOString() },
          status: phase === "Failed"
            ? {
              ...normalizedStatus,
              ...(previous.callerPrincipal === undefined ? {} : { callerPrincipal: previous.callerPrincipal }),
              ...(previous.harnessId === undefined ? {} : { harnessId: previous.harnessId }),
            }
            : normalizedStatus,
        };
        await transaction`
          UPDATE run_requests
          SET resource_version = ${nextVersion}, resource = ${transaction.json(resource)}, updated_at = ${now}
          WHERE request_id = ${requestId}
        `;
        await transaction`
          INSERT INTO run_request_status_updates (
            update_id, request_id, backend_id, request_digest, response, created_at
          ) VALUES (
            ${updateId}, ${requestId}, ${backend.backend_id}, ${digest}, ${transaction.json(resource)}, ${now}
          )
        `;
        return resource;
      }
      if (row.resource.status.phase !== "Pending") {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The test run request is already prepared.");
      }
      if (row.resource.spec.flowGrantRef !== undefined) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The test run request is already prepared.");
      }
      const grantId = requestId;
      const signed = {
        grantId,
        backendRef: { id: backend.backend_id },
        workflowDigest: authorityDigest({ requestId }),
        // The direct-runtime shape admission checks for a runtime started as itself: no launcher, no harness, and
        // no launcher tool ceiling; the launcher shape otherwise, exactly as before.
        principal: directRuntime
          ? {
            userRef: row.resource.spec.principal.userRef,
            agentRef: row.resource.spec.agentRef,
            callerPrincipals: [callerPrincipal],
          }
          : {
            userRef: row.resource.spec.principal.userRef,
            agentRef: row.resource.spec.agentRef,
            launcherRef: row.resource.spec.launcherRef,
            allowedHarnesses: [harnessId!],
            callerPrincipals: [callerPrincipal],
          },
        toolsByStep: { [requestId]: row.resource.spec.tools },
        launcherToolsByStep: directRuntime ? {} : { [requestId]: row.resource.spec.tools },
        loopBounds: {},
        spendCap: row.resource.spec.spendCap,
        policySequence: row.resource.metadata.generation,
        notAfter: row.resource.spec.notAfter,
      };
      const grant = await insertAuthorityResource(
        transaction,
        "FlowGrant",
        grantId,
        backend.backend_id,
        signed,
        new Date(),
        this.config,
        this.authorityRuntime,
      ) as FlowGrantResource;
      const nextVersion = randomUUID();
      const now = new Date();
      const resource: RunRequestResource = {
        ...row.resource,
        metadata: {
          ...row.resource.metadata,
          generation: row.resource.metadata.generation + 1,
          resourceVersion: nextVersion,
          updatedAt: now.toISOString(),
        },
        spec: {
          ...row.resource.spec,
          flowGrantRef: {
            id: grant.metadata.id,
            resourceVersion: grant.metadata.resourceVersion,
            digest: authorityDigest(signed),
          },
        },
        status: normalizedStatus,
      };
      await transaction`
        UPDATE run_requests
        SET resource_version = ${nextVersion}, resource = ${transaction.json(resource)}, updated_at = ${now}
        WHERE request_id = ${requestId}
      `;
      await transaction`
        INSERT INTO run_request_status_updates (
          update_id, request_id, backend_id, request_digest, response, created_at
        ) VALUES (
          ${updateId}, ${requestId}, ${backend.backend_id}, ${digest}, ${transaction.json(resource)}, ${now}
        )
      `;
      return resource;
    });
  }

  async listAgents(identity: PortalIdentity): Promise<{
    items: AgentRuntime[];
    agentItems: AgentReadItem[];
  }> {
    return this.sql.begin(async (transaction) => {
      const rows = await transaction<InventoryRow[]>`
        SELECT backend_id, request_id, inventory, reported_at
        FROM backend_inventories
        WHERE tenant_id = ${identity.tenantId}
        ORDER BY backend_id
      `;
      const registrations = await transaction<RegisteredAgentRow[]>`
        SELECT agent_id, display_name, launcher_arn, owner_ref, tools, definition_hash
        FROM registered_agents
        WHERE tenant_id = ${identity.tenantId}
        ORDER BY agent_id
      `;
      await this.audit(transaction, identity, "agents.list");
      const inventories = rows.map((row) =>
        withInferenceRoutes(row.inventory, this.config.modelGateways ?? [])
      );
      const registeredFindings = await sharedRuntimeToolFindings(
        transaction,
        identity.tenantId,
        registrations,
        new Date(),
      );
      const latestRunRows = await transaction<Array<{ agent_id: string; last_seen_at: Date }>>`
        SELECT run.document #>> '{spec,agentDefinitionRef,id}' AS agent_id,
               MAX(run.created_at) AS last_seen_at
        FROM runs AS run
        JOIN backend_registrations AS backend USING (backend_id)
        WHERE backend.tenant_id = ${identity.tenantId}
          AND run.document #>> '{spec,agentDefinitionRef,id}' IS NOT NULL
        GROUP BY run.document #>> '{spec,agentDefinitionRef,id}'
      `;
      const latestRuns = new Map(latestRunRows.map((row) => [row.agent_id, row.last_seen_at]));
      return {
        items: inventories.flatMap((inventory) => inventory.runtimes),
        agentItems: [
          ...inventories.flatMap((inventory, index) => discoveredAgentItems(inventory, {
            backendId: rows[index]!.backend_id,
            reportedAt: rows[index]!.reported_at,
          })),
          ...registrations.map((registration) => registeredAgentReadItem(
            registration,
            registeredFindings.get(registration.agent_id),
            registeredAgentGraphContext(registration.launcher_arn, rows, inventories),
            latestRuns.get(registration.agent_id),
          )),
        ],
      };
    });
  }

  async listRuns(
    identity: PortalIdentity & { userId: string },
    filters: PortalRunFilters,
  ): Promise<{ items: PortalRunSummary[]; nextCursor?: string }> {
    return this.sql.begin(async (transaction) => {
      const agent = filters.agent ?? null;
      const backend = filters.backend ?? null;
      const status = filters.status ?? null;
      const role = filters.role ?? null;
      const cursor = filters.cursor === undefined ? undefined : decodePortalRunCursor(filters.cursor);
      const cursorCreatedAt = cursor === undefined ? null : new Date(cursor.createdAt);
      const cursorRunId = cursor?.runId ?? null;
      const rows = await transaction<PortalRunRow[]>`
        SELECT run.run_id, run.backend_id, run.role_ref, run.document, run.created_at,
               (
                 SELECT event.document #>> '{payload,phase}'
                 FROM run_events AS event
                 WHERE event.run_id = run.run_id AND event.document ->> 'eventType' = 'step'
                 ORDER BY event.sequence DESC LIMIT 1
               ) AS latest_step_phase,
               (
                 SELECT CASE
                   WHEN decision.decision IS NOT NULL THEN decision.decision
                   WHEN held.hold_expires_at <= CURRENT_TIMESTAMP THEN 'expired'
                   ELSE 'held'
                 END
                 FROM held_runs AS held
                 LEFT JOIN held_run_decisions AS decision USING (run_id)
                 WHERE held.run_id = run.run_id AND held.tenant_id = ${identity.tenantId}
               ) AS approval_state,
               (
                 SELECT person.display_name
                 FROM end_users AS person
                 WHERE person.user_id::text = run.document #>> '{spec,principal,userRef,id}'
                   AND person.tenant_id = ${identity.tenantId}
               ) AS starter_name
        FROM runs AS run
        JOIN backend_registrations AS backend_registration
          ON backend_registration.backend_id = run.backend_id
        WHERE backend_registration.tenant_id = ${identity.tenantId}
          AND (${agent}::text IS NULL OR run.document #>> '{spec,agentDefinitionRef,id}' = ${agent})
          AND (${backend}::text IS NULL OR run.backend_id = ${backend})
          AND (${status}::text IS NULL OR run.document #>> '{status,phase}' = ${status})
          AND (${role}::text IS NULL OR run.role_ref = ${role})
          AND (
            ${cursorCreatedAt}::timestamptz IS NULL OR
            run.created_at < ${cursorCreatedAt}::timestamptz OR
            (run.created_at = ${cursorCreatedAt}::timestamptz AND run.run_id > ${cursorRunId})
          )
        ORDER BY run.created_at DESC, run.run_id
        LIMIT ${filters.limit + 1}::integer
      `;
      // A test run is listed from its creation: its request, until the backend starts it as a run of the same ID.
      // Requests carry no role, so a role filter leaves them out.
      const requests = role !== null ? [] : await transaction<Array<{
        request_id: string; backend_id: string; resource: RunRequestResource; created_at: Date; starter_name: string | null;
      }>>`
        SELECT request.request_id, request.backend_id, request.resource, request.created_at,
               (
                 SELECT person.display_name FROM end_users AS person
                 WHERE person.user_id::text = request.resource #>> '{spec,principal,userRef,id}'
                   AND person.tenant_id = ${identity.tenantId}
               ) AS starter_name
        FROM run_requests AS request
        WHERE request.tenant_id = ${identity.tenantId}
          AND NOT EXISTS (SELECT 1 FROM runs WHERE runs.run_id = request.request_id)
          AND (${agent}::text IS NULL OR request.resource #>> '{spec,agentRef,id}' = ${agent})
          AND (${backend}::text IS NULL OR request.backend_id = ${backend})
          AND (${status}::text IS NULL OR request.resource #>> '{status,phase}' = ${status})
          AND (
            ${cursorCreatedAt}::timestamptz IS NULL OR
            request.created_at < ${cursorCreatedAt}::timestamptz OR
            (request.created_at = ${cursorCreatedAt}::timestamptz AND request.request_id > ${cursorRunId})
          )
        ORDER BY request.created_at DESC, request.request_id
        LIMIT ${filters.limit + 1}::integer
      `;
      await this.audit(transaction, identity, "runs.list");
      const merged = [
        ...rows.map((row) => ({ createdAt: row.created_at, id: row.run_id, summary: portalRunSummary(row) })),
        ...requests.map((request) => ({
          createdAt: request.created_at,
          id: request.request_id,
          summary: testRunRequestSummary(request),
        })),
      ].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || left.id.localeCompare(right.id));
      const page = merged.slice(0, filters.limit);
      const last = page.at(-1);
      return {
        items: page.map((item) => item.summary),
        ...(merged.length > filters.limit && last !== undefined
          ? { nextCursor: encodePortalRunCursor({ createdAt: last.createdAt.toISOString(), runId: last.id }) }
          : {}),
      };
    });
  }

  async readRun(
    identity: PortalIdentity & { userId: string },
    runId: string,
  ): Promise<PortalRunSummary & Record<string, unknown>> {
    return this.sql.begin(async (transaction) => {
      const rows = await transaction<PortalRunRow[]>`
        SELECT run.run_id, run.backend_id, run.role_ref, run.document, run.created_at,
               (
                 SELECT event.document #>> '{payload,phase}'
                 FROM run_events AS event
                 WHERE event.run_id = run.run_id AND event.document ->> 'eventType' = 'step'
                 ORDER BY event.sequence DESC LIMIT 1
               ) AS latest_step_phase,
               (
                 SELECT CASE
                   WHEN decision.decision IS NOT NULL THEN decision.decision
                   WHEN held.hold_expires_at <= CURRENT_TIMESTAMP THEN 'expired'
                   ELSE 'held'
                 END
                 FROM held_runs AS held
                 LEFT JOIN held_run_decisions AS decision USING (run_id)
                 WHERE held.run_id = run.run_id AND held.tenant_id = ${identity.tenantId}
               ) AS approval_state,
               (
                 SELECT person.display_name
                 FROM end_users AS person
                 WHERE person.user_id::text = run.document #>> '{spec,principal,userRef,id}'
                   AND person.tenant_id = ${identity.tenantId}
               ) AS starter_name
        FROM runs AS run
        JOIN backend_registrations AS backend_registration
          ON backend_registration.backend_id = run.backend_id
        WHERE run.run_id = ${runId}
          AND backend_registration.tenant_id = ${identity.tenantId}
      `;
      const row = rows[0];
      if (row === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      const approvals = await transaction<PortalRunApprovalRow[]>`
        SELECT held.hold_expires_at, decision.decision, decision.decided_at
        FROM held_runs AS held
        LEFT JOIN held_run_decisions AS decision USING (run_id)
        WHERE held.run_id = ${runId} AND held.tenant_id = ${identity.tenantId}
      `;
      const approval = approvals[0];
      const approvalState = approval === undefined
        ? undefined
        : portalRunApprovalState(approval, new Date());
      const admission = approvalState === "held"
        ? { decision: "held", reason: "This run is waiting for approval." }
        : approvalState === "denied"
          ? { decision: "refused", reason: "The approval was denied." }
          : approvalState === "expired"
            ? { decision: "refused", reason: "The approval expired." }
            : { decision: "allowed" };
      const eventRows = await transaction<Array<{ document: RunEvent }>>`
        SELECT document
        FROM run_events
        WHERE run_id = ${runId} AND document ->> 'eventType' = 'output'
        ORDER BY sequence
      `;
      const outputs = eventRows.flatMap(({ document }) => {
        const payload = record(document.payload);
        return portalRunOutputs(payload?.outputs);
      });
      const privileged = await this.isTenantOwner(transaction, identity);
      const terminal = ["Succeeded", "Failed", "Lost", "Cancelled"].includes(row.document.status.phase) ||
        await fromTestRunRequest(transaction, runId);
      const stopRequest = row.document.spec.stopRequest;
      const revoked = row.document.status.conditions.some((condition) =>
        condition.type === "Revoked" && condition.status === "True"
      );
      const testRun = await testRunDetail(transaction, identity.tenantId, runId);
      await this.audit(transaction, identity, "runs.read", runId);
      return {
        ...portalRunSummary(row),
        canStop: privileged && !terminal && row.document.spec.desiredState !== "Cancelled",
        ...(testRun === undefined ? {} : { testRun }),
        connections: row.document.spec.connectionRefs.map((connection) => ({ id: connection.id })),
        ...(stopRequest === undefined ? {} : {
          stop: {
            state: revoked ? "revoked" : "stopping",
            requestedBy: { id: stopRequest.requestedBy.id },
            reason: stopRequest.reason,
            requestedAt: stopRequest.requestedAt,
          },
        }),
        admission,
        runToken: {},
        approvals: approvalState === undefined
          ? []
          : [{ state: approvalState, runId }],
        outputs,
        artifactAccessRequests: [],
      };
    });
  }

  async listRunEvents(
    identity: PortalIdentity & { userId: string },
    runId: string,
  ): Promise<{ items: Array<Record<string, unknown>> }> {
    return this.sql.begin(async (transaction) => {
      const runs = await transaction<Array<{ run_id: string }>>`
        SELECT run.run_id
        FROM runs AS run
        JOIN backend_registrations AS backend_registration
          ON backend_registration.backend_id = run.backend_id
        WHERE run.run_id = ${runId}
          AND backend_registration.tenant_id = ${identity.tenantId}
      `;
      if (runs[0] === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      const rows = await transaction<Array<{ document: RunEvent }>>`
        SELECT document FROM run_events WHERE run_id = ${runId} ORDER BY sequence
      `;
      await this.audit(transaction, identity, "runs.events.list", runId);
      return { items: rows.map((row) => portalRunEvent(row.document)) };
    });
  }

  async stopRun(
    identity: PortalIdentity & { userId: string },
    runId: string,
    value: unknown,
  ): Promise<void> {
    const reason = portalRunStopReason(value);
    await this.sql.begin(async (transaction) => {
      await this.requireTenantOwner(
        transaction,
        identity,
        "Only a tenant owner or admin can stop runs.",
      );
      const rows = await transaction<PortalRunRow[]>`
        SELECT run.run_id, run.backend_id, run.role_ref, run.document, run.created_at,
               null::text AS latest_step_phase, null::text AS approval_state
        FROM runs AS run
        JOIN backend_registrations AS backend_registration
          ON backend_registration.backend_id = run.backend_id
        WHERE run.run_id = ${runId}
          AND backend_registration.tenant_id = ${identity.tenantId}
        FOR UPDATE OF run
      `;
      const row = rows[0];
      if (row === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      if (
        row.document.spec.desiredState === "Cancelled" ||
        ["Succeeded", "Failed", "Lost", "Cancelled"].includes(row.document.status.phase) ||
        await fromTestRunRequest(transaction, runId)
      ) {
        await this.audit(transaction, identity, "runs.stop", runId);
        return;
      }
      const now = new Date().toISOString();
      const document: RunResource = {
        ...row.document,
        metadata: {
          ...row.document.metadata,
          generation: row.document.metadata.generation + 1,
          resourceVersion: randomUUID(),
          updatedAt: now,
        },
        spec: {
          ...row.document.spec,
          desiredState: "Cancelled",
          stopRequest: {
            requestedBy: { id: identity.userId },
            reason,
            requestedAt: now,
          },
        },
      };
      await transaction`
        UPDATE runs SET document = ${transaction.json(document)}
        WHERE run_id = ${runId}
      `;
      await this.audit(transaction, identity, "runs.stop", runId);
    });
  }

  async readAgent(identity: PortalIdentity, agentId: string): Promise<AgentDetail> {
    return this.sql.begin(async (transaction) => {
      const rows = await transaction<InventoryRow[]>`
        SELECT backend_id, request_id, inventory, reported_at
        FROM backend_inventories
        WHERE tenant_id = ${identity.tenantId}
        ORDER BY reported_at DESC
      `;
      const inventories = rows.map((row) =>
        withInferenceRoutes(row.inventory, this.config.modelGateways ?? [])
      );
      for (const [index, row] of rows.entries()) {
        const inventory = inventories[index]!;
        const graph = reportedGraph(inventory);
        const node = graph?.nodes.find((item) =>
          item.role === "agent" && (item.id === agentId || item.nativeRef === agentId));
        if (graph === undefined || node === undefined) continue;
        await this.audit(transaction, identity, "agents.read", agentId);
        return {
          ...relatedAgentInventory(graph, node.id),
          agent: discoveredAgentReadItem(graph, node, {
            backendId: row.backend_id,
            reportedAt: row.reported_at,
          }),
        };
      }
      const registrations = await transaction<RegisteredAgentRow[]>`
        SELECT agent_id, display_name, launcher_arn, owner_ref, tools, definition_hash
        FROM registered_agents
        WHERE tenant_id = ${identity.tenantId} AND agent_id = ${agentId}
      `;
      const registration = registrations[0];
      if (registration !== undefined) {
        const context = registeredAgentGraphContext(registration.launcher_arn, rows, inventories);
        const findings = (await sharedRuntimeToolFindings(
          transaction,
          identity.tenantId,
          registrations,
          new Date(),
        )).get(registration.agent_id) ?? [];
        const latestRuns = await transaction<Array<{ last_seen_at: Date }>>`
          SELECT MAX(run.created_at) AS last_seen_at
          FROM runs AS run
          JOIN backend_registrations AS backend USING (backend_id)
          WHERE backend.tenant_id = ${identity.tenantId}
            AND run.document #>> '{spec,agentDefinitionRef,id}' = ${registration.agent_id}
          HAVING COUNT(*) > 0
        `;
        await this.audit(transaction, identity, "agents.read", agentId);
        return {
          ...(context === undefined ? {
            runtimes: [],
            gateways: [],
            policyEngines: [],
            workloadIdentities: [],
            findings: [],
          } : relatedAgentInventory(context.graph, context.node.id)),
          agent: registeredAgentReadItem(
            registration,
            findings,
            context,
            latestRuns[0]?.last_seen_at,
          ),
          findings,
        };
      }
      throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
    });
  }

  async readBackendInventory(identity: PortalIdentity, backendId: string): Promise<{
    backendId: string;
    reportedAt: string;
    source: string;
    requestId?: string;
    reports: InventoryReportEntry[];
    inventory: AgentInventory;
  }> {
    return this.sql.begin(async (transaction) => {
      const rows = await transaction<InventoryRow[]>`
        SELECT backend_id, request_id, inventory, reported_at
        FROM backend_inventories
        WHERE backend_id = ${backendId} AND tenant_id = ${identity.tenantId}
      `;
      const row = rows[0];
      if (row === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      const reports = await transaction<InventoryReportRow[]>`
        SELECT request_id, reported_at, runtime_count, gateway_count, finding_count
        FROM inventory_reports
        WHERE backend_id = ${backendId} AND tenant_id = ${identity.tenantId}
        ORDER BY reported_at DESC, report_id DESC
        LIMIT ${transaction.numeric(INVENTORY_REPORTS_KEPT)}
      `;
      await this.audit(transaction, identity, "backends.inventory.read", backendId);
      return {
        backendId: row.backend_id,
        reportedAt: row.reported_at.toISOString(),
        source: row.request_id === null ? "scheduled" : "requested",
        ...(row.request_id === null ? {} : { requestId: row.request_id }),
        reports: reports.map((report) => ({
          reportedAt: report.reported_at.toISOString(),
          source: report.request_id === null ? "scheduled" : "requested",
          ...(report.request_id === null ? {} : { requestId: report.request_id }),
          ...(report.runtime_count === null ? {} : { runtimeCount: report.runtime_count }),
          ...(report.gateway_count === null ? {} : { gatewayCount: report.gateway_count }),
          ...(report.finding_count === null ? {} : { findingCount: report.finding_count }),
        })),
        inventory: withInferenceRoutes(row.inventory, this.config.modelGateways ?? []),
      };
    });
  }

  async listDiscoveries(
    identity: PortalIdentity,
    backendId: string,
  ): Promise<{ items: Array<ReturnType<typeof discoveryView>> }> {
    return this.sql.begin(async (transaction) => {
      const backends = await transaction<{ backend_id: string }[]>`
        SELECT backend_id FROM backend_registrations
        WHERE backend_id = ${backendId} AND tenant_id = ${identity.tenantId}
      `;
      if (backends[0] === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      const rows = await transaction<DiscoveryRow[]>`
        SELECT request_id, tenant_id, backend_id, resource_version, resource, phase,
               failure_reason, inventory_reported_at, created_at
        FROM discovery_requests
        WHERE backend_id = ${backendId} AND tenant_id = ${identity.tenantId}
        ORDER BY created_at DESC, request_id
      `;
      await this.audit(transaction, identity, "discovery.list", backendId);
      return { items: rows.map(discoveryView) };
    });
  }

  async createDiscovery(identity: PortalIdentity, backendId: string): Promise<{
    requestId: string;
    status: string;
  }> {
    return this.sql.begin(async (transaction) => {
      const backends = await transaction<{ backend_id: string }[]>`
        SELECT backend_id FROM backend_registrations
        WHERE backend_id = ${backendId} AND tenant_id = ${identity.tenantId}
      `;
      if (backends[0] === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      const requestId = randomUUID();
      const resourceVersion = randomUUID();
      const now = new Date();
      const resource: DiscoveryRequest = {
        apiVersion: "v0",
        kind: "DiscoveryRequest",
        metadata: {
          id: requestId,
          generation: 1,
          resourceVersion,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
        },
        spec: { backendRef: { id: backendId } },
        status: { observedGeneration: 0, conditions: [], phase: "pending" },
      };
      await transaction`
        INSERT INTO discovery_requests (
          request_id, tenant_id, backend_id, resource_version, resource, phase,
          created_at, updated_at
        ) VALUES (
          ${requestId}, ${identity.tenantId}, ${backendId}, ${resourceVersion},
          ${transaction.json(resource)}, 'pending', ${now}, ${now}
        )
      `;
      await this.audit(transaction, identity, "discovery.create", requestId);
      return { requestId, status: "pending" };
    });
  }

  async readDiscovery(
    identity: PortalIdentity,
    backendId: string,
    requestId: string,
  ): Promise<ReturnType<typeof discoveryView>> {
    return this.sql.begin(async (transaction) => {
      const rows = await transaction<DiscoveryRow[]>`
        SELECT request_id, tenant_id, backend_id, resource_version, resource, phase,
               failure_reason, inventory_reported_at, created_at
        FROM discovery_requests
        WHERE request_id = ${requestId} AND backend_id = ${backendId}
          AND tenant_id = ${identity.tenantId}
      `;
      if (rows[0] === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      // Not audited: a page waiting on a scan reads this every few seconds, and the answer is only the scan's
      // progress. Who asked for the scan (discovery.create) and who listed a backend's scans (discovery.list,
      // read each time the page loads or refreshes) are audited.
      return discoveryView(rows[0]);
    });
  }

  async reportInventory(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    value: unknown,
  ): Promise<void> {
    const input = record(value);
    if (input === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "The inventory report must be a JSON object.");
    }
    exactProperties(input, ["requestId", "inventory"], "inventory report");
    const requestId = input.requestId === undefined
      ? undefined
      : requiredString(input.requestId, "requestId");
    const inventory = validateInventory(input.inventory);
    await this.sql.begin(async (transaction) => {
      const backend = await authenticateGovernor(
        transaction,
        token,
        sessionId,
        leaseGeneration,
      );
      if (backend.tenant_id === null) {
        throw new ApiError(403, "PERMISSION_DENIED", "The backend is not assigned to a tenant.");
      }
      if (requestId !== undefined) {
        const requests = await transaction<DiscoveryRow[]>`
          SELECT request_id, tenant_id, backend_id, resource_version, resource, phase,
                 failure_reason, inventory_reported_at
          FROM discovery_requests
          WHERE request_id = ${requestId}
          FOR UPDATE
        `;
        const request = requests[0];
        if (request === undefined || request.backend_id !== backend.backend_id) {
          throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
        }
        if (request.phase === "done" || request.phase === "failed") {
          throw new ApiError(409, "RESOURCE_CONFLICT", "The discovery request is already complete.");
        }
      }
      const reportedAt = new Date();
      const reportCounts = inventoryReportCounts(inventory);
      await transaction`
        INSERT INTO backend_inventories (
          backend_id, tenant_id, request_id, inventory, reported_at
        ) VALUES (
          ${backend.backend_id}, ${backend.tenant_id}, ${requestId ?? null},
          ${transaction.json(inventory)}, ${reportedAt}
        )
        ON CONFLICT (backend_id) DO UPDATE SET
          tenant_id = EXCLUDED.tenant_id,
          request_id = EXCLUDED.request_id,
          inventory = EXCLUDED.inventory,
          reported_at = EXCLUDED.reported_at
      `;
      // The scan history keeps what each report found, never the report itself, and only the newest ones.
      await transaction`
        INSERT INTO inventory_reports (
          report_id, backend_id, tenant_id, request_id, reported_at, runtime_count, gateway_count, finding_count
        ) VALUES (
          ${transaction.uuid(randomUUID())}, ${backend.backend_id}, ${backend.tenant_id}, ${requestId ?? null},
          ${reportedAt}, ${transaction.numeric(reportCounts.runtimeCount)},
          ${transaction.numeric(reportCounts.gatewayCount)}, ${transaction.numeric(reportCounts.findingCount)}
        )
      `;
      await transaction`
        DELETE FROM inventory_reports
        WHERE backend_id = ${backend.backend_id}
          AND report_id NOT IN (
            SELECT report_id FROM inventory_reports
            WHERE backend_id = ${backend.backend_id}
            ORDER BY reported_at DESC, report_id DESC
            LIMIT ${transaction.numeric(INVENTORY_REPORTS_KEPT)}
          )
      `;
    });
  }

  async listResources(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    limit: number,
    cursor?: string,
  ): Promise<Record<string, unknown>> {
    return this.sql.begin(async (transaction) => {
      const backend = await authenticateGovernor(
        transaction,
        token,
        sessionId,
        leaseGeneration,
      );
      const discovery = await transaction<DiscoveryRow[]>`
        SELECT request_id, tenant_id, backend_id, resource_version, resource, phase,
               failure_reason, inventory_reported_at
        FROM discovery_requests
        WHERE backend_id = ${backend.backend_id}
      `;
      const approvals = await transaction<AuthorityRow[]>`
        SELECT kind, resource_id, backend_id, resource_version, signed_digest,
               signing_key_id, signing_public_key, document
        FROM authority_resources
        WHERE kind = 'ApprovalRecord' AND backend_id = ${backend.backend_id}
      `;
      const connections = await transaction<Array<{ document: ConnectionResource }>>`
        SELECT document FROM connections
        WHERE backend_id = ${backend.backend_id}
      `;
      const now = new Date();
      await transaction`
        UPDATE connection_authorization_requests
        SET phase = 'cancelled', confirmation_digest = null, pkce_verifier = null, authorization_code = null,
            authorization_code_digest = null, updated_at = ${now}
        WHERE backend_id = ${backend.backend_id}
          AND phase IN ('pending', 'awaiting-confirmation', 'confirmed', 'code-received')
          AND expires_at <= ${now}
      `;
      const authorizationRequests = await transaction<Array<{ resource: AuthorizationRequestResource }>>`
        SELECT resource FROM connection_authorization_requests
        WHERE backend_id = ${backend.backend_id}
          AND (
            phase = 'code-received'
            OR (resource #>> '{spec,consentOwner}' = 'backend' AND phase IN ('pending', 'awaiting-confirmation', 'confirmed'))
          )
          AND expires_at > ${now}
      `;
      const runRequests = await transaction<Array<{ resource: RunRequestResource }>>`
        SELECT resource FROM run_requests
        WHERE backend_id = ${backend.backend_id}
      `;
      const backendRuns = await transaction<Array<{ document: RunResource }>>`
        SELECT document FROM runs
        WHERE backend_id = ${backend.backend_id}
      `;
      for (const approval of approvals) validateStoredAuthority(approval);
      const resources: Array<
        DiscoveryRequest | AuthorityResource | ConnectionResource | AuthorizationRequestResource |
        RunRequestResource | RunResource
      > = [
        ...discovery.map((row) => row.resource),
        ...approvals.map((row) => row.document),
        ...connections.map((row) => row.document),
        ...authorizationRequests.map((row) => row.resource),
        ...runRequests.map((row) => row.resource),
        ...backendRuns.map((row) => row.document),
      ];
      resources.sort((left, right) =>
        compareResourceCursor(resourceCursor(left), resourceCursor(right))
      );
      const after = cursor === undefined
        ? resources
        : resources.filter((resource) =>
          compareResourceCursor(resourceCursor(resource), decodeResourceCursor(cursor)) > 0
        );
      const page = after.slice(0, limit);
      return {
        apiVersion: "v0",
        resourceVersion: page.at(-1)?.metadata.resourceVersion ?? backend.resource_version,
        ...(after.length > limit
          ? { continue: encodeResourceCursor(resourceCursor(page.at(-1)!)) }
          : {}),
        items: page,
      };
    });
  }

  async readDiscoveryForGovernor(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    requestId: string,
  ): Promise<DiscoveryRequest> {
    return this.sql.begin(async (transaction) => {
      const backend = await authenticateGovernor(
        transaction,
        token,
        sessionId,
        leaseGeneration,
      );
      const rows = await transaction<DiscoveryRow[]>`
        SELECT request_id, tenant_id, backend_id, resource_version, resource, phase,
               failure_reason, inventory_reported_at
        FROM discovery_requests
        WHERE request_id = ${requestId} AND backend_id = ${backend.backend_id}
      `;
      if (rows[0] === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      return rows[0].resource;
    });
  }

  async readRunForGovernor(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    runId: string,
  ): Promise<RunResource> {
    return this.sql.begin(async (transaction) => {
      const backend = await authenticateGovernor(transaction, token, sessionId, leaseGeneration);
      const rows = await transaction<Array<{ document: RunResource }>>`
        SELECT document FROM runs
        WHERE run_id = ${runId} AND backend_id = ${backend.backend_id}
      `;
      if (rows[0] === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      return rows[0].document;
    });
  }

  async updateRunStatus(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    runId: string,
    value: unknown,
  ): Promise<RunResource> {
    const input = validateRunStatusUpdate(value);
    const digest = hashSecret(canonicalJson({
      runId,
      resourceVersion: input.resourceVersion,
      status: input.status,
    }));
    return this.sql.begin(async (transaction) => {
      const backend = await authenticateGovernor(transaction, token, sessionId, leaseGeneration);
      await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${input.updateId}, 0))`;
      const attempts = await transaction<RunStatusAttemptRow[]>`
        SELECT backend_id, request_digest, response
        FROM run_status_updates
        WHERE update_id = ${input.updateId}
      `;
      if (attempts[0] !== undefined) {
        if (
          attempts[0].backend_id === backend.backend_id &&
          equalDigest(attempts[0].request_digest, digest)
        ) return attempts[0].response;
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "The update identity was already used.");
      }
      const rows = await transaction<RunRow[]>`
        SELECT run_id, attempt_id, backend_id, role_ref, document
        FROM runs WHERE run_id = ${runId}
        FOR UPDATE
      `;
      const row = rows[0];
      if (row === undefined || row.backend_id !== backend.backend_id) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      if (row.document.metadata.resourceVersion !== input.resourceVersion) {
        throw new ApiError(409, "RESOURCE_VERSION_CONFLICT", "The resource version is stale.");
      }
      if (input.status.observedGeneration !== row.document.metadata.generation) {
        throw new ApiError(409, "RESOURCE_VERSION_CONFLICT", "The observed generation is stale.");
      }
      const revoked = input.status.conditions.some((condition) =>
        condition.type === "Revoked" && condition.status === "True");
      if (
        revoked &&
        (row.document.spec.desiredState !== "Cancelled" || input.status.phase !== "Cancelled")
      ) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "Revocation is not confirmed for this Run.");
      }
      const nextVersion = randomUUID();
      const now = new Date();
      const resource: RunResource = {
        ...row.document,
        metadata: {
          ...row.document.metadata,
          resourceVersion: nextVersion,
          updatedAt: now.toISOString(),
        },
        status: { ...row.document.status, ...input.status },
      };
      await transaction`
        UPDATE runs SET document = ${transaction.json(resource)}
        WHERE run_id = ${runId}
      `;
      await transaction`
        INSERT INTO run_status_updates (
          update_id, run_id, backend_id, request_digest, response, created_at
        ) VALUES (
          ${input.updateId}, ${runId}, ${backend.backend_id}, ${digest},
          ${transaction.json(resource)}, ${now}
        )
      `;
      return resource;
    });
  }

  async updateDiscoveryStatus(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    requestId: string,
    value: unknown,
  ): Promise<DiscoveryRequest> {
    const input = record(value);
    if (input === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "The status update must be a JSON object.");
    }
    exactProperties(input, ["updateId", "resourceVersion", "status"], "status update");
    const updateId = requiredString(input.updateId, "updateId");
    const resourceVersion = requiredString(input.resourceVersion, "resourceVersion");
    const status = record(input.status);
    if (status === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "The status field must be an object.");
    }
    exactProperties(
      status,
      ["observedGeneration", "conditions", "phase", "failureReason", "inventoryReportedAt"],
      "status",
    );
    if (!Number.isInteger(status.observedGeneration) || (status.observedGeneration as number) < 0) {
      throw new ApiError(400, "INVALID_REQUEST", "The observedGeneration field must be non-negative.");
    }
    const phase = requiredString(status.phase, "phase");
    if (!["pending", "running", "done", "failed"].includes(phase)) {
      throw new ApiError(400, "INVALID_REQUEST", "The discovery status phase is not supported.");
    }
    const conditions = status.conditions === undefined ? [] : status.conditions;
    if (!Array.isArray(conditions)) {
      throw new ApiError(400, "INVALID_REQUEST", "The conditions field must be an array.");
    }
    const failureReason = status.failureReason === undefined
      ? undefined
      : requiredString(status.failureReason, "failureReason");
    const reportedAtValue = status.inventoryReportedAt === undefined
      ? undefined
      : requiredString(status.inventoryReportedAt, "inventoryReportedAt");
    const reportedAt = reportedAtValue === undefined ? undefined : new Date(reportedAtValue);
    if (reportedAt !== undefined && !Number.isFinite(reportedAt.getTime())) {
      throw new ApiError(400, "INVALID_REQUEST", "The inventoryReportedAt field must be a date-time.");
    }
    if (phase === "failed" && failureReason === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "A failed discovery requires a reason.");
    }
    if (phase === "done" && reportedAt === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "A completed discovery requires an inventory time.");
    }
    const normalizedStatus = {
      observedGeneration: status.observedGeneration as number,
      conditions,
      phase,
      ...(failureReason === undefined ? {} : { failureReason }),
      ...(reportedAt === undefined ? {} : { inventoryReportedAt: reportedAt.toISOString() }),
    };
    const digest = hashSecret(canonicalJson({ requestId, resourceVersion, status: normalizedStatus }));
    return this.sql.begin(async (transaction) => {
      const backend = await authenticateGovernor(
        transaction,
        token,
        sessionId,
        leaseGeneration,
      );
      await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${updateId}, 0))`;
      const attempts = await transaction<Array<{
        backend_id: string;
        request_digest: Buffer;
        response: DiscoveryRequest;
      }>>`
        SELECT backend_id, request_digest, response
        FROM discovery_status_updates
        WHERE update_id = ${updateId}
      `;
      if (attempts[0] !== undefined) {
        if (
          attempts[0].backend_id === backend.backend_id &&
          equalDigest(attempts[0].request_digest, digest)
        ) return attempts[0].response;
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "The update identity was already used.");
      }
      const rows = await transaction<DiscoveryRow[]>`
        SELECT request_id, tenant_id, backend_id, resource_version, resource, phase,
               failure_reason, inventory_reported_at
        FROM discovery_requests
        WHERE request_id = ${requestId}
        FOR UPDATE
      `;
      const row = rows[0];
      if (row === undefined || row.backend_id !== backend.backend_id) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      if (row.phase === "done" || row.phase === "failed") {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The discovery request is already complete.");
      }
      if (row.resource_version !== resourceVersion) {
        throw new ApiError(409, "RESOURCE_VERSION_CONFLICT", "The resource version is stale.");
      }
      if (phase === "done") {
        const reports = await transaction<{ request_id: string | null }[]>`
          SELECT request_id FROM backend_inventories WHERE backend_id = ${backend.backend_id}
        `;
        if (reports[0]?.request_id !== requestId) {
          throw new ApiError(409, "RESOURCE_CONFLICT", "The discovery inventory has not been reported.");
        }
      }
      const nextVersion = randomUUID();
      const now = new Date();
      const resource: DiscoveryRequest = {
        ...row.resource,
        metadata: { ...row.resource.metadata, resourceVersion: nextVersion, updatedAt: now.toISOString() },
        status: normalizedStatus,
      };
      await transaction`
        UPDATE discovery_requests
        SET resource_version = ${nextVersion}, resource = ${transaction.json(resource)},
            phase = ${phase}, failure_reason = ${failureReason ?? null},
            inventory_reported_at = ${transaction.timestamptz(reportedAt ?? null)}, updated_at = ${now}
        WHERE request_id = ${requestId}
      `;
      await transaction`
        INSERT INTO discovery_status_updates (
          update_id, request_id, backend_id, request_digest, response
        ) VALUES (
          ${updateId}, ${requestId}, ${backend.backend_id}, ${digest}, ${transaction.json(resource)}
        )
      `;
      return resource;
    });
  }
}

function heldRunView(row: HeldRunRow): Record<string, unknown> {
  const state = row.decision ?? (row.expired ? "expired" : "held");
  return {
    runId: row.run_id,
    agentRef: row.agent_ref,
    caller: row.caller,
    requestDigest: row.request_digest,
    differences: row.differences,
    holdExpiresAt: row.hold_expires_at.toISOString(),
    state,
    ...(row.decision === null
      ? {}
      : { decision: row.decision, decidedAt: row.decided_at!.toISOString() }),
  };
}

class HeldRunStore {
  private readonly sql: Sql;
  private readonly config: ApiConfig;
  private readonly authorityRuntime: AuthorityRuntime;

  constructor(sql: Sql, config: ApiConfig, authorityRuntime: AuthorityRuntime) {
    this.sql = sql;
    this.config = config;
    this.authorityRuntime = authorityRuntime;
  }

  async report(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    runId: string,
    value: unknown,
  ): Promise<{ status: 200 | 201; response: Record<string, unknown> }> {
    const report = validateHeldRunReport(value);
    const digest = hashSecret(canonicalJson(report));
    return this.sql.begin(async (transaction) => {
      const backend = await authenticateGovernor(transaction, token, sessionId, leaseGeneration);
      if (backend.tenant_id === null) {
        throw new ApiError(403, "PERMISSION_DENIED", "The backend is not assigned to a tenant.");
      }
      await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${runId}, 0))`;
      const existing = await transaction<HeldRunRow[]>`
        SELECT held.run_id, held.tenant_id, held.backend_id, held.agent_ref, held.caller,
               held.request_digest, held.differences,
               held.hold_expires_at, held.hold_expires_at <= CURRENT_TIMESTAMP AS expired,
               held.report_digest,
               decision.decision, decision.decided_at
        FROM held_runs AS held
        LEFT JOIN held_run_decisions AS decision USING (run_id)
        WHERE held.run_id = ${runId}
        FOR UPDATE OF held
      `;
      if (existing[0] !== undefined) {
        if (
          existing[0].backend_id === backend.backend_id &&
          existing[0].tenant_id === backend.tenant_id &&
          equalDigest(existing[0].report_digest, digest)
        ) {
          return { status: 200, response: heldRunView(existing[0]) };
        }
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "The run identity was already reported.");
      }
      const approverRefs = new Set(
        report.differences.flatMap((difference) => difference.approvers),
      );
      for (const approverRef of approverRefs) {
        const approvers = await transaction<Array<{ user_id: string }>>`
          SELECT user_id::text FROM end_users
          WHERE user_id::text = ${approverRef} AND tenant_id = ${backend.tenant_id}
        `;
        if (approvers[0] === undefined) {
          throw new ApiError(400, "INVALID_REQUEST", "A named approver is not in this tenant.");
        }
      }
      const now = new Date();
      const holdExpiresAt = new Date(report.holdExpiresAt);
      await transaction`
        INSERT INTO held_runs (
          run_id, tenant_id, backend_id, agent_ref, caller, request_digest,
          differences, hold_expires_at, report_digest, created_at, updated_at
        ) VALUES (
          ${runId}, ${backend.tenant_id}, ${backend.backend_id}, ${transaction.json(report.agentRef)},
          ${transaction.json(report.caller)}, ${report.requestDigest},
          ${transaction.json(report.differences)}, ${holdExpiresAt}, ${digest}, ${now}, ${now}
        )
      `;
      return {
        status: 201,
        response: heldRunView({
          run_id: runId,
          tenant_id: backend.tenant_id,
          backend_id: backend.backend_id,
          agent_ref: report.agentRef,
          caller: report.caller,
          request_digest: report.requestDigest,
          differences: report.differences,
          hold_expires_at: holdExpiresAt,
          expired: holdExpiresAt.getTime() <= now.getTime(),
          report_digest: digest,
          decision: null,
          decided_at: null,
        }),
      };
    });
  }

  async list(identity: PortalIdentity & { userId: string }): Promise<{ items: Record<string, unknown>[] }> {
    const rows = await this.sql<HeldRunRow[]>`
      SELECT held.run_id, held.tenant_id, held.backend_id, held.agent_ref, held.caller,
             held.request_digest, held.differences,
             held.hold_expires_at, held.hold_expires_at <= CURRENT_TIMESTAMP AS expired,
             held.report_digest,
             decision.decision, decision.decided_at
      FROM held_runs AS held
      LEFT JOIN held_run_decisions AS decision USING (run_id)
      WHERE held.tenant_id = ${identity.tenantId}
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(held.differences) AS difference
          WHERE NOT ((difference -> 'approvers') ? ${identity.userId})
        )
        AND held.hold_expires_at > ${new Date()}
        AND decision.run_id IS NULL
      ORDER BY held.hold_expires_at, held.run_id
    `;
    return { items: rows.map(heldRunView) };
  }

  async read(identity: PortalIdentity & { userId: string }, runId: string): Promise<Record<string, unknown>> {
    const rows = await this.sql<HeldRunRow[]>`
      SELECT held.run_id, held.tenant_id, held.backend_id, held.agent_ref, held.caller,
             held.request_digest, held.differences,
             held.hold_expires_at, held.hold_expires_at <= CURRENT_TIMESTAMP AS expired,
             held.report_digest,
             decision.decision, decision.decided_at
      FROM held_runs AS held
      LEFT JOIN held_run_decisions AS decision USING (run_id)
      WHERE held.run_id = ${runId} AND held.tenant_id = ${identity.tenantId}
    `;
    const row = rows[0];
    if (row === undefined) {
      throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
    }
    if (!canDecideHeldRun(row.differences, identity.userId)) {
      throw new ApiError(403, "PERMISSION_DENIED", "Only the named approver may read this held run.");
    }
    return heldRunView(row);
  }

  async decide(
    identity: PortalIdentity & { userId: string },
    runId: string,
    value: unknown,
  ): Promise<{ runId: string; decision: "approved" | "denied"; approverRef: string }> {
    const input = record(value);
    if (input === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "The decision must be a JSON object.");
    }
    exactProperties(input, ["decision"], "decision");
    if (input.decision !== "approved" && input.decision !== "denied") {
      throw new ApiError(400, "INVALID_REQUEST", "The decision field is not supported.");
    }
    const decision = input.decision;
    return this.sql.begin(async (transaction) => {
      const rows = await transaction<HeldRunRow[]>`
        SELECT held.run_id, held.tenant_id, held.backend_id, held.agent_ref, held.caller,
               held.request_digest, held.differences,
               held.hold_expires_at, held.hold_expires_at <= CURRENT_TIMESTAMP AS expired,
               held.report_digest,
               stored.decision, stored.decided_at
        FROM held_runs AS held
        LEFT JOIN held_run_decisions AS stored USING (run_id)
        WHERE held.run_id = ${runId} AND held.tenant_id = ${identity.tenantId}
        FOR UPDATE OF held
      `;
      const row = rows[0];
      if (row === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      if (!canDecideHeldRun(row.differences, identity.userId)) {
        throw new ApiError(403, "PERMISSION_DENIED", "Only the named approver may decide this held run.");
      }
      if (row.expired) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The held run has expired.");
      }
      if (row.decision !== null) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The held run has already been decided.");
      }
      const decidedAt = new Date();
      const approvalId = randomUUID();
      await insertAuthorityResource(
        transaction,
        "ApprovalRecord",
        approvalId,
        row.backend_id,
        {
          approvalId,
          backendRef: { id: row.backend_id },
          runRef: { id: runId },
          decisionRequestId: runId,
          subjectRef: runId,
          decision,
          notAfter: row.hold_expires_at.toISOString(),
          heldRun: {
            requestDigest: row.request_digest,
            grantedDifferences: decision === "approved"
              ? row.differences.map(({ parameter, grant }) => ({ parameter, grant }))
              : [],
            approverRef: identity.userId,
            useBy: row.hold_expires_at.toISOString(),
            singleUse: true,
          },
        },
        decidedAt,
        this.config,
        this.authorityRuntime,
      );
      await transaction`
        INSERT INTO held_run_decisions (run_id, approver_ref, decision, decided_at)
        VALUES (${runId}, ${transaction.uuid(identity.userId)}, ${decision}, ${decidedAt})
      `;
      return { runId, decision, approverRef: identity.userId };
    });
  }
}

function canDecideHeldRun(differences: HeldRunReport["differences"], userId: string): boolean {
  return differences.every((difference) =>
    Array.isArray(difference.approvers) && difference.approvers.includes(userId));
}

function authorityId(kind: AuthorityKind, signed: Record<string, unknown>): string {
  return requiredString(
    kind === "FlowGrant" ? signed.grantId
      : kind === "BudgetLease" ? signed.leaseId
        : signed.approvalId,
    "authority id",
  );
}

async function authorityRow(
  sql: TransactionSql,
  kind: AuthorityKind,
  resourceId: string,
): Promise<AuthorityRow | undefined> {
  const rows = await sql<AuthorityRow[]>`
    SELECT kind, resource_id, backend_id, resource_version, signed_digest,
           signing_key_id, signing_public_key, document
    FROM authority_resources
    WHERE kind = ${kind} AND resource_id = ${resourceId}
    FOR UPDATE
  `;
  return rows[0];
}

async function insertAuthorityResource(
  transaction: TransactionSql,
  kind: AuthorityKind,
  id: string,
  backendId: string,
  signed: Record<string, unknown>,
  now: Date,
  config: ApiConfig,
  runtime: AuthorityRuntime,
): Promise<AuthorityResource> {
  if ((await authorityRow(transaction, kind, id)) !== undefined) {
    throw new ApiError(409, "RESOURCE_CONFLICT", "The authority resource already exists.");
  }
  const resourceVersion = randomUUID();
  const resource = {
    apiVersion: "v0",
    kind,
    metadata: {
      id,
      generation: 1,
      resourceVersion,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    },
    spec: {
      signed,
      signature: signAuthorityPayload(
        signed,
        runtime.privateKey,
        config.authoritySigningKeyId,
      ),
    },
    status: { observedGeneration: 0, conditions: [] },
  } as unknown as AuthorityResource;
  await transaction`
    INSERT INTO authority_resources (
      kind, resource_id, backend_id, resource_version, signed_digest,
      signing_key_id, signing_public_key, document, created_at, updated_at
    ) VALUES (
      ${kind}, ${id}, ${backendId}, ${resourceVersion}, ${authorityDigest(signed)},
      ${config.authoritySigningKeyId}, ${runtime.publicKeyPem},
      ${transaction.json(resource)}, ${now}, ${now}
    )
  `;
  return resource;
}

function validateStoredAuthority(row: AuthorityRow): void {
  const publicKey = createPublicKey(row.signing_public_key);
  verifyAuthorityResource(row.document, publicKey, row.signing_key_id);
  if (authorityDigest(row.document.spec.signed) !== row.signed_digest) {
    throw new ApiError(409, "INVALID_AUTHORITY", "The stored authority digest is invalid.");
  }
}

function flowGrantIsActive(row: AuthorityRow, now: Date): boolean {
  const notAfter = record(record(row.document.spec)?.signed)?.notAfter;
  if (typeof notAfter !== "string") {
    throw new ApiError(409, "INVALID_AUTHORITY", "The stored authority expiry is invalid.");
  }
  const expiresAt = new Date(notAfter);
  if (!Number.isFinite(expiresAt.getTime())) {
    throw new ApiError(409, "INVALID_AUTHORITY", "The stored authority expiry is invalid.");
  }
  return expiresAt.getTime() > now.getTime();
}

function flowGrantUsesOnlyTools(
  signed: Record<string, unknown>,
  envelope: ReadonlySet<string>,
): boolean {
  const toolsByStep = record(signed.toolsByStep);
  return toolsByStep !== undefined && Object.values(toolsByStep).every((tools) =>
    Array.isArray(tools) && tools.every((tool) => typeof tool === "string" && envelope.has(tool))
  );
}

type ToolAction = "read" | "write" | "delete";
type FindingToolAction = ToolAction | "unmarked";

interface AuthorityWithBackendRow extends AuthorityRow {
  backend_resource: BackendResource;
}

function backendToolActions(backend: BackendResource): Map<string, Set<ToolAction>> {
  const actions = new Map<string, Set<ToolAction>>();
  const kinds = backend.spec.capabilities.connectionKinds ?? [];
  for (const kind of kinds) {
    const declaration = record(kind);
    if (declaration === undefined || !Array.isArray(declaration.tools)) continue;
    for (const value of declaration.tools) {
      const tool = record(value);
      if (
        tool === undefined || typeof tool.name !== "string" ||
        (tool.action !== "read" && tool.action !== "write" && tool.action !== "delete")
      ) continue;
      const declared = actions.get(tool.name) ?? new Set<ToolAction>();
      declared.add(tool.action);
      actions.set(tool.name, declared);
    }
  }
  return actions;
}

function highPrivilegeAction(
  toolName: string,
  declarations: Map<string, Set<ToolAction>>,
): FindingToolAction | undefined {
  const actions = declarations.get(toolName);
  if (actions === undefined || actions.size === 0) return "unmarked";
  if (actions.has("delete")) return "delete";
  if (actions.has("write")) return "write";
  return undefined;
}

async function sharedRuntimeToolFindings(
  transaction: TransactionSql,
  tenantId: string,
  registrations: readonly RegisteredAgentRow[],
  now: Date,
): Promise<Map<string, AgentInventory["findings"]>> {
  if (registrations.length === 0) return new Map();
  const registered = new Map(
    registrations.map((registration) => [
      `${registration.agent_id}\u0000${registration.launcher_arn}`,
      registration.agent_id,
    ]),
  );
  const rows = await transaction<AuthorityWithBackendRow[]>`
    SELECT authority.kind, authority.resource_id, authority.backend_id,
           authority.resource_version, authority.signed_digest,
           authority.signing_key_id, authority.signing_public_key,
           authority.document, backend.backend_resource
    FROM authority_resources AS authority
    JOIN backend_registrations AS backend ON backend.backend_id = authority.backend_id
    WHERE authority.kind = 'FlowGrant' AND backend.tenant_id = ${tenantId}
  `;
  const riskyByAgent = new Map<string, Map<string, FindingToolAction>>();
  for (const row of rows) {
    validateStoredAuthority(row);
    if (!flowGrantIsActive(row, now)) continue;
    const signed = record(row.document.spec)?.signed;
    const principal = record(record(signed)?.principal);
    const agentRef = record(principal?.agentRef);
    const launcherRef = record(principal?.launcherRef);
    if (typeof agentRef?.id !== "string" || typeof launcherRef?.id !== "string") continue;
    const agentId = registered.get(`${agentRef.id}\u0000${launcherRef.id}`);
    if (agentId === undefined) continue;
    const toolsByStep = record(record(signed)?.toolsByStep);
    if (toolsByStep === undefined) continue;
    const declarations = backendToolActions(row.backend_resource);
    const riskyTools = riskyByAgent.get(agentId) ?? new Map<string, FindingToolAction>();
    for (const tools of Object.values(toolsByStep)) {
      if (!Array.isArray(tools)) continue;
      for (const toolName of tools) {
        if (typeof toolName !== "string" || toolName.length === 0) continue;
        const action = highPrivilegeAction(toolName, declarations);
        if (action === undefined) continue;
        const current = riskyTools.get(toolName);
        if (
          current === undefined || action === "delete" ||
          (action === "write" && current !== "delete")
        ) riskyTools.set(toolName, action);
      }
    }
    if (riskyTools.size > 0) riskyByAgent.set(agentId, riskyTools);
  }
  return new Map([...riskyByAgent].map(([agentId, tools]) => [agentId, [{
    topic: "tools",
    code: "agent.shared-runtime.high-privilege",
    resourceRef: agentId,
    evidence: {
      tools: [...tools]
        .sort(([first], [second]) => first.localeCompare(second))
        .map(([name, action]) => ({ name, action })),
    },
  }]]));
}

function validateGovernorSession(
  credential: CredentialRow | undefined,
  backend: BackendRow | undefined,
  token: OpaqueToken,
  sessionId: string,
  leaseGeneration: string,
): BackendRow {
  authenticateDigest(token, credential, credential?.expires_at);
  if (backend === undefined) {
    throw new ApiError(401, "AUTHENTICATION_FAILED", "The request could not be authenticated.");
  }
  if (
    backend.active_session_id !== sessionId ||
    backend.lease_generation !== leaseGeneration
  ) {
    throw new ApiError(409, "SESSION_FENCED", "A newer Governor process is already registered.");
  }
  const logContext = governorRequestContext.getStore();
  if (logContext !== undefined) logContext.backendId = backend.backend_id;
  return backend;
}

// Per-request context for the Governor request log: the backend once its credential is verified.
const governorRequestContext = new AsyncLocalStorage<{ backendId?: string }>();

const GOVERNOR_PREFIX = "/api/v1/governor";
const GOVERNOR_FIXED_ROUTES = new Set([
  "/registration",
  "/heartbeat",
  "/inventory",
  "/resources",
  "/authority:renew",
  "/authority/flow-grants",
]);
const GOVERNOR_RUN_ROUTE = /^\/runs\/[^/]+\/(hold|events)$/;
const GOVERNOR_AUTHORIZATION_ROUTE = /^\/connections\/[^/]+\/authorization-code:resolve$/;
const GOVERNOR_RESOURCE_ROUTE = /^\/resources\/([^/]+)\/[^/]+(\/(?:status|encrypted-value))?$/;
const RESOURCE_KIND = /^[A-Z][A-Za-z]{0,63}$/;

// The route as a template: identifiers become placeholders and nothing from an unrecognised path
// is copied, so the log never carries caller-supplied text.
export function governorRouteTemplate(pathname: string): string | undefined {
  if (pathname !== GOVERNOR_PREFIX && !pathname.startsWith(`${GOVERNOR_PREFIX}/`)) return undefined;
  const rest = pathname.slice(GOVERNOR_PREFIX.length);
  if (GOVERNOR_FIXED_ROUTES.has(rest)) return pathname;
  const run = rest.match(GOVERNOR_RUN_ROUTE);
  if (run !== null) return `${GOVERNOR_PREFIX}/runs/:id/${run[1]}`;
  if (GOVERNOR_AUTHORIZATION_ROUTE.test(rest)) {
    return `${GOVERNOR_PREFIX}/connections/:id/authorization-code:resolve`;
  }
  const resource = rest.match(GOVERNOR_RESOURCE_ROUTE);
  if (resource !== null) {
    const kind = RESOURCE_KIND.test(resource[1]!) ? resource[1] : ":kind";
    return `${GOVERNOR_PREFIX}/resources/${kind}/:id${resource[2] ?? ""}`;
  }
  return `${GOVERNOR_PREFIX}/(unmatched)`;
}

function logGovernorRequest(request: IncomingMessage, response: ServerResponse): void {
  // Every request starts a fresh context, so nothing carries over between requests on one connection.
  const context: { backendId?: string } = {};
  governorRequestContext.enterWith(context);
  let route: string | undefined;
  try {
    route = governorRouteTemplate(new URL(request.url ?? "/", "http://localhost").pathname);
  } catch {
    return;
  }
  if (route === undefined) return;
  const started = performance.now();
  response.once("finish", () => {
    console.log(JSON.stringify({
      event: "governor_request",
      method: request.method,
      route,
      status: response.statusCode,
      durationMs: Math.round(performance.now() - started),
      ...(context.backendId === undefined ? {} : { backendId: context.backendId }),
    }));
  });
}

function validateStatusUpdate(value: unknown): {
  updateId: string;
  resourceVersion: string;
  status: Record<string, unknown>;
} {
  const input = record(value);
  if (input === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The status update must be a JSON object.");
  }
  exactProperties(input, ["updateId", "resourceVersion", "status"], "status update");
  const status = record(input.status);
  if (status === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The status field must be an object.");
  }
  exactProperties(status, ["observedGeneration", "conditions"], "status");
  if (!Number.isInteger(status.observedGeneration) || (status.observedGeneration as number) < 0) {
    throw new ApiError(400, "INVALID_REQUEST", "The observedGeneration field must be a non-negative integer.");
  }
  if (!Array.isArray(status.conditions)) {
    throw new ApiError(400, "INVALID_REQUEST", "The conditions field must be an array.");
  }
  for (const value of status.conditions) {
    const condition = record(value);
    if (condition === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "Each condition must be an object.");
    }
    exactProperties(
      condition,
      ["type", "status", "reason", "lastTransitionTime", "details"],
      "condition",
    );
    requiredString(condition.type, "condition.type");
    requiredString(condition.reason, "condition.reason");
    const transitionTime = new Date(requiredString(
      condition.lastTransitionTime,
      "condition.lastTransitionTime",
    ));
    if (!Number.isFinite(transitionTime.getTime())) {
      throw new ApiError(400, "INVALID_REQUEST", "The condition transition time is invalid.");
    }
    if (
      condition.status !== "True" &&
      condition.status !== "False" &&
      condition.status !== "Unknown"
    ) {
      throw new ApiError(400, "INVALID_REQUEST", "The condition status is not supported.");
    }
    if (condition.details !== undefined && record(condition.details) === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "The condition details must be an object.");
    }
  }
  return {
    updateId: requiredString(input.updateId, "updateId"),
    resourceVersion: requiredString(input.resourceVersion, "resourceVersion"),
    status,
  };
}

function validateRunStatusUpdate(value: unknown): {
  updateId: string;
  resourceVersion: string;
  status: RunResource["status"];
} {
  const input = record(value);
  if (input === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The status update must be a JSON object.");
  }
  exactProperties(input, ["updateId", "resourceVersion", "status"], "status update");
  const status = record(input.status);
  if (status === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The status field must be an object.");
  }
  exactProperties(status, ["observedGeneration", "conditions", "phase", "finishedAt"], "Run status");
  const common = validateStatusUpdate({
    updateId: input.updateId,
    resourceVersion: input.resourceVersion,
    status: {
      observedGeneration: status.observedGeneration,
      conditions: status.conditions,
    },
  });
  const phase = requiredString(status.phase, "phase");
  const finishedAtValue = status.finishedAt === undefined
    ? undefined
    : requiredString(status.finishedAt, "finishedAt");
  const finishedAt = finishedAtValue === undefined ? undefined : new Date(finishedAtValue);
  if (finishedAt !== undefined && !Number.isFinite(finishedAt.getTime())) {
    throw new ApiError(400, "INVALID_REQUEST", "The finishedAt field must be a date-time.");
  }
  return {
    updateId: common.updateId,
    resourceVersion: common.resourceVersion,
    status: {
      observedGeneration: common.status.observedGeneration as number,
      conditions: common.status.conditions as RunResource["status"]["conditions"],
      phase,
      ...(finishedAt === undefined ? {} : { finishedAt: finishedAt.toISOString() }),
    },
  };
}

function validateConnectionStatusUpdate(value: unknown): {
  updateId: string;
  resourceVersion: string;
  status: ConnectionResource["status"] & { phase: string };
} {
  const input = record(value);
  if (input === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The status update must be a JSON object.");
  }
  exactProperties(input, ["updateId", "resourceVersion", "status"], "connection status update");
  const status = record(input.status);
  if (status === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The status field must be an object.");
  }
  exactProperties(
    status,
    ["observedGeneration", "conditions", "phase", "credentialProviderRef", "authorizationCallbackUrl", "targetRef"],
    "connection status",
  );
  const common = validateStatusUpdate({
    updateId: input.updateId,
    resourceVersion: input.resourceVersion,
    status: {
      observedGeneration: status.observedGeneration,
      conditions: status.conditions,
    },
  });
  const phase = requiredString(status.phase, "connection status phase");
  const credentialProviderRef = status.credentialProviderRef === undefined
    ? undefined
    : requiredString(status.credentialProviderRef, "credentialProviderRef");
  const authorizationCallbackUrl = status.authorizationCallbackUrl === undefined
    ? undefined
    : httpsUrl(status.authorizationCallbackUrl, "authorizationCallbackUrl");
  const targetRef = status.targetRef === undefined ? undefined : requiredString(status.targetRef, "targetRef");
  if (["Active", "AwaitingAuthorization"].includes(phase) &&
    (credentialProviderRef === undefined || targetRef === undefined)) {
    throw new ApiError(400, "INVALID_REQUEST", "A provisioned connection must name its provider and target.");
  }
  return {
    updateId: common.updateId,
    resourceVersion: common.resourceVersion,
    status: {
      observedGeneration: common.status.observedGeneration as number,
      conditions: common.status.conditions as ConnectionResource["status"]["conditions"],
      phase,
      ...(credentialProviderRef === undefined ? {} : { credentialProviderRef }),
      ...(authorizationCallbackUrl === undefined ? {} : { authorizationCallbackUrl }),
      ...(targetRef === undefined ? {} : { targetRef }),
    },
  };
}

function validateAuthorizationRequestStatusUpdate(value: unknown): {
  updateId: string;
  resourceVersion: string;
  status: AuthorizationRequestResource["status"] & {
    phase: "AwaitingConfirmation";
    authorizationUrl: string;
    sessionUri: string;
  };
} {
  const input = record(value);
  if (input === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The status update must be a JSON object.");
  }
  exactProperties(input, ["updateId", "resourceVersion", "status"], "authorization request status update");
  const status = record(input.status);
  if (status === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The status field must be an object.");
  }
  exactProperties(
    status,
    ["observedGeneration", "conditions", "phase", "authorizationUrl", "sessionUri"],
    "authorization request status",
  );
  const common = validateStatusUpdate({
    updateId: input.updateId,
    resourceVersion: input.resourceVersion,
    status: { observedGeneration: status.observedGeneration, conditions: status.conditions },
  });
  if (status.phase !== "AwaitingConfirmation") {
    throw new ApiError(400, "INVALID_REQUEST", "The authorization request status phase is not supported.");
  }
  const authorizationUrlText = requiredString(status.authorizationUrl, "authorizationUrl");
  let authorizationUrl: URL;
  try {
    authorizationUrl = new URL(authorizationUrlText);
  } catch {
    throw new ApiError(400, "INVALID_REQUEST", "The authorization URL must be an HTTPS URL.");
  }
  if (authorizationUrl.protocol !== "https:" || authorizationUrl.username !== "" || authorizationUrl.password !== "") {
    throw new ApiError(400, "INVALID_REQUEST", "The authorization URL must be an HTTPS URL without credentials.");
  }
  const sessionUri = requiredString(status.sessionUri, "sessionUri");
  if (sessionUri.length > 2048) {
    throw new ApiError(400, "INVALID_REQUEST", "The consent-session reference is longer than 2048 characters.");
  }
  return {
    updateId: common.updateId,
    resourceVersion: common.resourceVersion,
    status: {
      observedGeneration: common.status.observedGeneration as number,
      conditions: common.status.conditions as AuthorizationRequestResource["status"]["conditions"],
      phase: "AwaitingConfirmation",
      authorizationUrl: authorizationUrl.toString(),
      sessionUri,
    },
  };
}

class AuthorityStore {
  private readonly sql: Sql;
  private readonly config: ApiConfig;
  private readonly runtime: AuthorityRuntime;

  constructor(
    sql: Sql,
    config: ApiConfig,
    runtime: AuthorityRuntime,
  ) {
    this.sql = sql;
    this.config = config;
    this.runtime = runtime;
  }

  async admit(
    kind: AuthorityKind,
    idempotencyKey: string,
    value: unknown,
    pathRunId?: string,
  ): Promise<{ status: number; response: AuthorityResource }> {
    const digest = hashSecret(canonicalJson({ kind, pathRunId, value }));
    return this.sql.begin(async (transaction) => {
      await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${idempotencyKey}, 0))`;
      const attempts = await transaction<AuthorityAttemptRow[]>`
        SELECT request_digest, response
        FROM authority_admission_attempts
        WHERE idempotency_key = ${idempotencyKey}
        FOR UPDATE
      `;
      const attempt = attempts[0];
      if (attempt !== undefined) {
        if (equalDigest(attempt.request_digest, digest)) {
          return { status: 200, response: attempt.response };
        }
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "The idempotency key was used for different authority data.");
      }

      const signed = validateAuthorityAdmission(kind, value, pathRunId);
      const backendId = objectReference(signed.backendRef, "backendRef").id;
      const backend = await backendRow(transaction, backendId);
      if (backend === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The referenced Backend was not found.");
      }
      if (kind === "FlowGrant") {
        const principal = record(signed.principal)!;
        const launcherRef = record(principal.launcherRef);
        if (launcherRef !== undefined) {
          const agentRef = record(principal.agentRef);
          const agentId = agentRef === undefined ? undefined : requiredString(agentRef.id, "principal.agentRef.id");
          const launcherArn = requiredString(launcherRef.id, "principal.launcherRef.id");
          const registrations = backend.tenant_id === null || agentId === undefined
            ? []
            : await transaction<Array<{ agent_id: string; tools: string[] }>>`
                SELECT agent_id, tools FROM registered_agents
                WHERE tenant_id = ${backend.tenant_id}
                  AND agent_id = ${agentId}
                  AND launcher_arn = ${launcherArn}
                FOR SHARE
              `;
          const registration = registrations[0];
          if (registration === undefined) {
            throw new ApiError(400, "INVALID_REQUEST", "The agent is not registered to this launcher.");
          }
          if (!flowGrantUsesOnlyTools(signed, new Set(registration.tools))) {
            throw new ApiError(
              400,
              "INVALID_REQUEST",
              "The FlowGrant includes tools outside this agent's envelope.",
            );
          }
        }
      }
      const id = authorityId(kind, signed);
      const now = new Date();
      const resource = await insertAuthorityResource(
        transaction,
        kind,
        id,
        backendId,
        signed,
        now,
        this.config,
        this.runtime,
      );
      await transaction`
        INSERT INTO authority_admission_attempts (
          idempotency_key, request_digest, response
        ) VALUES (${idempotencyKey}, ${digest}, ${transaction.json(resource)})
      `;
      return { status: 201, response: resource };
    });
  }

  private async authenticateGovernor(
    transaction: TransactionSql,
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
  ): Promise<BackendRow> {
    const credential = await credentialRow(transaction, token.id);
    const backend = credential === undefined
      ? undefined
      : await backendRow(transaction, credential.backend_id);
    return validateGovernorSession(
      credential,
      backend,
      token,
      sessionId,
      leaseGeneration,
    );
  }

  async read(
    kind: AuthorityKind,
    resourceId: string,
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
  ): Promise<AuthorityResource> {
    return this.sql.begin(async (transaction) => {
      const backend = await this.authenticateGovernor(transaction, token, sessionId, leaseGeneration);
      const row = await authorityRow(transaction, kind, resourceId);
      if (row === undefined || row.backend_id !== backend.backend_id) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      validateStoredAuthority(row);
      return row.document;
    });
  }

  async listActiveFlowGrants(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
  ): Promise<{ items: FlowGrantResource[] }> {
    return this.sql.begin(async (transaction) => {
      const backend = await this.authenticateGovernor(transaction, token, sessionId, leaseGeneration);
      const rows = await transaction<AuthorityRow[]>`
        SELECT kind, resource_id, backend_id, resource_version, signed_digest,
               signing_key_id, signing_public_key, document
        FROM authority_resources
        WHERE kind = 'FlowGrant' AND backend_id = ${backend.backend_id}
        ORDER BY resource_id
      `;
      const now = new Date();
      const items: FlowGrantResource[] = [];
      for (const row of rows) {
        validateStoredAuthority(row);
        if (flowGrantIsActive(row, now)) {
          items.push(row.document as FlowGrantResource);
        }
      }
      return { items };
    });
  }

  async updateStatus(
    kind: AuthorityKind,
    resourceId: string,
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    value: unknown,
  ): Promise<AuthorityResource> {
    const update = validateStatusUpdate(value);
    const digest = hashSecret(canonicalJson({ kind, resourceId, update }));
    return this.sql.begin(async (transaction) => {
      const backend = await this.authenticateGovernor(transaction, token, sessionId, leaseGeneration);
      await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${update.updateId}, 0))`;
      const attempts = await transaction<StatusAttemptRow[]>`
        SELECT backend_id, request_digest, response
        FROM authority_status_updates
        WHERE update_id = ${update.updateId}
        FOR UPDATE
      `;
      const attempt = attempts[0];
      if (attempt !== undefined) {
        if (attempt.backend_id === backend.backend_id && equalDigest(attempt.request_digest, digest)) {
          return attempt.response;
        }
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "The update identity was used for different status data.");
      }
      const row = await authorityRow(transaction, kind, resourceId);
      if (row === undefined || row.backend_id !== backend.backend_id) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
      }
      validateStoredAuthority(row);
      if (row.resource_version !== update.resourceVersion) {
        throw new ApiError(409, "RESOURCE_VERSION_CONFLICT", "The resource version is stale.");
      }
      const now = new Date();
      const resourceVersion = randomUUID();
      const document = {
        ...row.document,
        metadata: {
          ...row.document.metadata,
          resourceVersion,
          updatedAt: now.toISOString(),
        },
        status: update.status,
      } as AuthorityResource;
      await transaction`
        UPDATE authority_resources
        SET resource_version = ${resourceVersion}, document = ${transaction.json(document)},
            updated_at = ${now}
        WHERE kind = ${kind} AND resource_id = ${resourceId}
      `;
      await transaction`
        INSERT INTO authority_status_updates (
          update_id, backend_id, request_digest, response
        ) VALUES (
          ${update.updateId}, ${backend.backend_id}, ${digest}, ${transaction.json(document)}
        )
      `;
      return document;
    });
  }

  async renew(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    value: unknown,
  ): Promise<Record<string, unknown>> {
    const request = record(value);
    if (request === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "The renewal request must be a JSON object.");
    }
    exactProperties(request, ["policySnapshot", "flowGrants", "budgetLease"], "renewal request");
    return this.sql.begin(async (transaction) => {
      const backend = await this.authenticateGovernor(transaction, token, sessionId, leaseGeneration);
      const matches: Record<string, unknown> = {};
      const match = async (kind: AuthorityKind, referenceValue: unknown) => {
        const reference = record(referenceValue);
        if (reference === undefined) return undefined;
        exactProperties(reference, ["id", "resourceVersion", "digest"], "authority reference");
        const id = requiredString(reference.id, "authority reference id");
        const resourceVersion = requiredString(reference.resourceVersion, "authority reference resourceVersion");
        const digest = requiredString(reference.digest, "authority reference digest");
        const row = await authorityRow(transaction, kind, id);
        if (
          row === undefined ||
          row.backend_id !== backend.backend_id ||
          row.resource_version !== resourceVersion ||
          row.signed_digest !== digest
        ) return undefined;
        try {
          validateStoredAuthority(row);
        } catch {
          return undefined;
        }
        return { id, digest };
      };
      if (request.flowGrants !== undefined) {
        if (!Array.isArray(request.flowGrants)) {
          throw new ApiError(400, "INVALID_REQUEST", "The flowGrants field must be an array.");
        }
        const flowGrants: { id: string; digest: string }[] = [];
        for (const reference of request.flowGrants) {
          const matched = await match("FlowGrant", reference);
          if (matched !== undefined) flowGrants.push(matched);
        }
        if (flowGrants.length > 0) matches.flowGrants = flowGrants;
      }
      if (request.budgetLease !== undefined) {
        const budgetLease = await match("BudgetLease", request.budgetLease);
        if (budgetLease !== undefined) matches.budgetLease = budgetLease;
      }
      const unsigned = {
        backendId: backend.backend_id,
        validForSeconds: this.config.authorityFreshnessValidForSeconds,
        ...matches,
        keyId: this.config.authoritySigningKeyId,
      };
      const signature = signAuthorityPayload(
        unsigned,
        this.runtime.privateKey,
        this.config.authoritySigningKeyId,
      ).value;
      return { freshness: { ...unsigned, signature } };
    });
  }
}

type RunResource = WithoutSchemaDefinitions<components["schemas"]["Run"]>;
type RunEvent = WithoutSchemaDefinitions<components["schemas"]["RunEvent"]>;

interface RunAdmissionInput {
  attemptId: string;
  flowGrantRef: { id: string; resourceVersion: string; digest: string };
  policySnapshotRef: { id: string; sequence: number };
  agentDefinitionRef: { id: string };
  inputs: Record<string, unknown>;
}

interface RunRow {
  run_id: string;
  attempt_id: string;
  backend_id: string;
  role_ref: string | null;
  document: RunResource;
}

interface RunAdmissionAttemptRow {
  request_digest: Buffer;
  run_id: string;
}

interface RunEventBatchAttemptRow {
  backend_id: string;
  run_id: string;
  request_digest: Buffer;
  accepted_event_ids: string[];
}

interface RunEventTargetRow extends RunRow {
  flow_grant_id: string;
  flow_grant_digest: string;
}

function validateRunAdmission(value: unknown): RunAdmissionInput {
  const input = record(value);
  if (input === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The Run admission request must be a JSON object.");
  }
  exactProperties(
    input,
    ["attemptId", "flowGrantRef", "policySnapshotRef", "agentDefinitionRef", "inputs"],
    "Run admission request",
  );
  const flowGrantRef = record(input.flowGrantRef);
  if (flowGrantRef === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The flowGrantRef field must be an object.");
  }
  exactProperties(flowGrantRef, ["id", "resourceVersion", "digest"], "flowGrantRef");
  const digest = requiredString(flowGrantRef.digest, "flowGrantRef.digest");
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) {
    throw new ApiError(400, "INVALID_REQUEST", "The flowGrantRef.digest field is invalid.");
  }
  const policySnapshotRef = record(input.policySnapshotRef);
  if (policySnapshotRef === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The policySnapshotRef field must be an object.");
  }
  exactProperties(policySnapshotRef, ["id", "sequence"], "policySnapshotRef");
  if (!Number.isInteger(policySnapshotRef.sequence) || (policySnapshotRef.sequence as number) < 1) {
    throw new ApiError(400, "INVALID_REQUEST", "The policySnapshotRef.sequence field must be positive.");
  }
  const agentDefinitionRef = objectReference(input.agentDefinitionRef, "agentDefinitionRef");
  const inputs = record(input.inputs);
  if (inputs === undefined) {
    throw new ApiError(400, "INVALID_REQUEST", "The inputs field must be an object.");
  }
  return {
    attemptId: requiredString(input.attemptId, "attemptId"),
    flowGrantRef: {
      id: requiredString(flowGrantRef.id, "flowGrantRef.id"),
      resourceVersion: requiredString(flowGrantRef.resourceVersion, "flowGrantRef.resourceVersion"),
      digest,
    },
    policySnapshotRef: {
      id: requiredString(policySnapshotRef.id, "policySnapshotRef.id"),
      sequence: policySnapshotRef.sequence as number,
    },
    agentDefinitionRef,
    inputs,
  };
}

function runRow(value: RunRow | undefined): RunRow {
  if (value === undefined) {
    throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested Run was not found.");
  }
  return value;
}

function runToken(
  runtime: RunTokenRuntime,
  config: ApiConfig,
  issuer: string,
  runId: string,
  roleRef: string,
): Promise<string> {
  return mintEs256Token(
    runtime,
    config.runTokenSigningKeyId,
    issuer,
    config.runTokenAudience,
    config.runTokenValidForSeconds,
    { run: runId, envelope: roleRef },
  );
}

class RunStore {
  private readonly sql: Sql;
  private readonly config: ApiConfig;
  private readonly tokenRuntime: RunTokenRuntime;

  constructor(
    sql: Sql,
    config: ApiConfig,
    tokenRuntime: RunTokenRuntime,
  ) {
    this.sql = sql;
    this.config = config;
    this.tokenRuntime = tokenRuntime;
  }

  // A run the backend's entry admitted, reported by the backend after admission (never on the run path). The first
  // report creates the Run from the backend's own FlowGrant its digest names, under the entry's run ID, so the Run
  // appears among the tenant's Runs and the existing Stop path can reach it. Later reports move the phase forward only.
  // A report never sets a stop request or the Revoked condition, and never touches a CI or test-run Run.
  async reportAdmission(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    runId: string,
    value: unknown,
  ): Promise<{ status: number; response: RunResource }> {
    const report = validateRunAdmissionReport(value);
    if (runId.length === 0 || runId.length > 256) {
      throw new ApiError(400, "INVALID_REQUEST", "The run ID is not valid.");
    }
    return this.sql.begin(async (transaction) => {
      const backend = await authenticateGovernor(transaction, token, sessionId, leaseGeneration);
      // One report per run ID at a time, so identical first deliveries replay instead of racing to insert.
      await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${`run-admission:${runId}`}, 0))`;
      const grants = await transaction<AuthorityRow[]>`
        SELECT kind, resource_id, backend_id, resource_version, signed_digest,
               signing_key_id, signing_public_key, document
        FROM authority_resources
        WHERE kind = 'FlowGrant' AND backend_id = ${backend.backend_id} AND signed_digest = ${report.grantDigest}
      `;
      const grant = grants[0];
      if (grant === undefined) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The report names no grant of this backend.");
      }
      validateStoredAuthority(grant);
      const signed = record(grant.document.spec.signed);
      const principal = record(signed?.principal);
      const policySequence = signed?.policySequence;
      const userId = record(principal?.userRef)?.id;
      const roleValue = principal?.roleRef;
      const roleId = typeof roleValue === "string" ? roleValue : record(roleValue)?.id;
      if (!Number.isInteger(policySequence) || (policySequence as number) < 1) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The report's grant is not usable for a Run.");
      }
      const runPrincipal = typeof userId === "string" && userId.length > 0
        ? { userRef: { id: userId } }
        : typeof roleId === "string" && roleId.length > 0
          ? { roleRef: { id: roleId } }
          : undefined;
      if (runPrincipal === undefined) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The report's grant is not usable for a Run.");
      }
      const reportedPhase = admittedRunPhase(report.state);
      // A test run or a CI run owns its ID whether or not its Run exists yet: an entry report never takes it.
      const otherOrigin = await transaction<Array<{ found: boolean }>>`
        SELECT EXISTS (SELECT 1 FROM run_requests WHERE request_id = ${runId})
            OR EXISTS (SELECT 1 FROM run_admission_attempts WHERE run_id = ${runId}) AS found
      `;
      if (otherOrigin[0]?.found === true) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The Run was not admitted by this backend's entry.");
      }
      // An expired grant admits nothing new. A run it admitted while active may still be reported finished, so the
      // Run can end; it can never be kept or put back in Pending or Running.
      const grantActive = flowGrantIsActive(grant, new Date());
      const existing = await transaction<Array<RunRow & { flow_grant_digest: string }>>`
        SELECT run_id, attempt_id, backend_id, role_ref, flow_grant_digest, document
        FROM runs WHERE run_id = ${runId} FOR UPDATE
      `;
      const current = existing[0];
      if (current === undefined && !grantActive) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The report's grant is no longer active.");
      }
      if (current !== undefined) {
        if (current.backend_id !== backend.backend_id) {
          throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested Run was not found.");
        }
        if (current.flow_grant_digest !== report.grantDigest) {
          throw new ApiError(409, "RESOURCE_CONFLICT", "The Run was not admitted by this backend's entry.");
        }
        if (!grantActive && reportedPhase !== undefined && (runPhaseRank[reportedPhase] ?? 0) < 2) {
          throw new ApiError(409, "RESOURCE_CONFLICT", "The report's grant is no longer active.");
        }
        const phase = current.document.status.phase;
        if (reportedPhase === undefined || reportedPhase === phase) {
          return { status: 200, response: current.document };
        }
        if ((runPhaseRank[phase] ?? 0) >= 2 || (runPhaseRank[reportedPhase] ?? 0) < (runPhaseRank[phase] ?? 0)) {
          throw new ApiError(409, "RESOURCE_CONFLICT", "The Run's phase cannot move back.");
        }
        const now = new Date().toISOString();
        const document: RunResource = {
          ...current.document,
          metadata: { ...current.document.metadata, resourceVersion: randomUUID(), updatedAt: now },
          status: {
            ...current.document.status,
            phase: reportedPhase,
            ...((runPhaseRank[reportedPhase] ?? 0) >= 2 ? { finishedAt: report.updatedAt } : {}),
          },
        };
        await transaction`UPDATE runs SET document = ${transaction.json(document)} WHERE run_id = ${runId}`;
        return { status: 200, response: document };
      }
      const phase = reportedPhase ?? "Running";
      const document: RunResource = {
        apiVersion: "v0",
        kind: "Run",
        metadata: {
          id: runId,
          generation: 1,
          resourceVersion: randomUUID(),
          createdAt: report.startedAt,
          updatedAt: report.updatedAt,
        },
        spec: {
          attemptId: runId,
          desiredState: "Active",
          principal: runPrincipal,
          policySnapshotRef: { id: grant.resource_id, sequence: policySequence as number },
          connectionRefs: [],
          agentDefinitionRef: { id: report.agentRef.id },
          backendRef: { id: backend.backend_id },
          inputs: {},
        },
        status: {
          observedGeneration: 1,
          conditions: [],
          phase,
          startedAt: report.startedAt,
          ...((runPhaseRank[phase] ?? 0) >= 2 ? { finishedAt: report.updatedAt } : {}),
        },
      };
      await transaction`
        INSERT INTO runs (
          run_id, attempt_id, backend_id, role_ref, flow_grant_id,
          flow_grant_digest, document, created_at
        ) VALUES (
          ${runId}, ${runId}, ${backend.backend_id}, ${null}, ${grant.resource_id},
          ${report.grantDigest}, ${transaction.json(document)}, ${new Date(report.startedAt)}
        )
      `;
      return { status: 201, response: document };
    });
  }

  async reportBackendCreated(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    runId: string,
    value: unknown,
  ): Promise<{ status: number; response: RunResource }> {
    const input = record(value);
    if (input === undefined) {
      throw new ApiError(400, "INVALID_REQUEST", "The Run report must be a JSON object.");
    }
    exactProperties(input, [], "Run report");
    return this.sql.begin(async (transaction) => {
      const backend = await authenticateGovernor(transaction, token, sessionId, leaseGeneration);
      const existing = await transaction<RunRow[]>`
        SELECT run_id, attempt_id, backend_id, role_ref, document
        FROM runs WHERE run_id = ${runId} FOR UPDATE
      `;
      if (existing[0] !== undefined) {
        if (existing[0].backend_id !== backend.backend_id) {
          throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested Run was not found.");
        }
        return { status: 200, response: existing[0].document };
      }
      const requests = await transaction<RunRequestRow[]>`
        SELECT request_id, tenant_id, backend_id, agent_id, resource_version, resource, created_at, updated_at
        FROM run_requests WHERE request_id = ${runId} FOR UPDATE
      `;
      const request = requests[0];
      if (request === undefined || request.backend_id !== backend.backend_id) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested RunRequest was not found.");
      }
      const grantRef = request.resource.spec.flowGrantRef;
      if (request.resource.status.phase !== "Running" || grantRef === undefined) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The RunRequest is not running with a grant.");
      }
      const grant = await authorityRow(transaction, "FlowGrant", grantRef.id);
      if (
        grant === undefined || grant.backend_id !== backend.backend_id ||
        grant.resource_version !== grantRef.resourceVersion || grant.signed_digest !== grantRef.digest
      ) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The RunRequest grant does not match.");
      }
      validateStoredAuthority(grant);
      const signed = record(grant.document.spec.signed);
      const principal = record(signed?.principal);
      const policySequence = signed?.policySequence;
      if (
        signed?.grantId !== grantRef.id || record(signed?.backendRef)?.id !== backend.backend_id ||
        record(principal?.userRef)?.id !== request.resource.spec.principal.userRef.id ||
        record(principal?.agentRef)?.id !== request.resource.spec.agentRef.id ||
        record(principal?.launcherRef)?.id !== request.resource.spec.launcherRef.id ||
        !Number.isInteger(policySequence) || (policySequence as number) < 1
      ) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The RunRequest grant does not match.");
      }
      const startedAt = request.resource.metadata.updatedAt ?? request.resource.metadata.createdAt ?? request.created_at.toISOString();
      const createdAt = new Date(startedAt);
      if (!Number.isFinite(createdAt.getTime())) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The RunRequest start time is invalid.");
      }
      const document: RunResource = {
        apiVersion: "v0",
        kind: "Run",
        metadata: {
          id: runId,
          generation: 1,
          resourceVersion: randomUUID(),
          createdAt: startedAt,
          updatedAt: startedAt,
        },
        spec: {
          attemptId: runId,
          desiredState: "Active",
          principal: { userRef: request.resource.spec.principal.userRef },
          policySnapshotRef: { id: grantRef.id, sequence: policySequence as number },
          connectionRefs: [],
          agentDefinitionRef: request.resource.spec.agentRef,
          backendRef: request.resource.spec.backendRef,
          inputs: {},
        },
        status: { observedGeneration: 1, conditions: [], phase: "Running", startedAt },
      };
      await transaction`
        INSERT INTO runs (
          run_id, attempt_id, backend_id, role_ref, flow_grant_id,
          flow_grant_digest, document, created_at
        ) VALUES (
          ${runId}, ${runId}, ${backend.backend_id}, ${null}, ${grantRef.id},
          ${grantRef.digest}, ${transaction.json(document)}, ${createdAt}
        )
      `;
      return { status: 201, response: document };
    });
  }

  async admit(
    identity: CiIdentity,
    idempotencyKey: string,
    value: unknown,
    issuer: string,
  ): Promise<{ status: number; response: { run: RunResource; runToken: string } }> {
    const input = validateRunAdmission(value);
    const digest = hashSecret(canonicalJson({ identity, input }));
    const result = await this.sql.begin(async (transaction) => {
      await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${idempotencyKey}, 0))`;
      const attempts = await transaction<RunAdmissionAttemptRow[]>`
        SELECT request_digest, run_id
        FROM run_admission_attempts
        WHERE idempotency_key = ${idempotencyKey}
        FOR UPDATE
      `;
      const attempt = attempts[0];
      if (attempt !== undefined) {
        if (!equalDigest(attempt.request_digest, digest)) {
          throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "The idempotency key was used for different Run data.");
        }
        const rows = await transaction<RunRow[]>`
          SELECT run_id, attempt_id, backend_id, role_ref, document
          FROM runs WHERE run_id = ${attempt.run_id}
        `;
        return { status: 200, row: runRow(rows[0]) };
      }

      const authority = await authorityRow(transaction, "FlowGrant", input.flowGrantRef.id);
      if (
        authority === undefined ||
        authority.resource_version !== input.flowGrantRef.resourceVersion ||
        authority.signed_digest !== input.flowGrantRef.digest
      ) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The referenced FlowGrant was not found.");
      }
      validateStoredAuthority(authority);
      const signed = record(authority.document.spec.signed)!;
      const principal = record(signed.principal);
      const repositoryId = requiredString(principal?.repositoryId, "FlowGrant principal repositoryId");
      const workflowRef = requiredString(principal?.workflowRef, "FlowGrant principal workflowRef");
      const roleRef = requiredString(principal?.roleRef, "FlowGrant principal roleRef");
      if (identity.repositoryId !== repositoryId || identity.workflowRef !== workflowRef) {
        throw new ApiError(403, "AUTHORIZATION_FAILED", "The CI identity does not match the FlowGrant principal.");
      }
      validateNotAfter(signed.notAfter);
      if ((await backendRow(transaction, authority.backend_id)) === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The referenced Backend was not found.");
      }

      const now = new Date();
      const runId = randomUUID();
      const resourceVersion = randomUUID();
      const document = {
        apiVersion: "v0",
        kind: "Run",
        metadata: {
          id: runId,
          generation: 1,
          resourceVersion,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
        },
        spec: {
          attemptId: input.attemptId,
          desiredState: "Active",
          principal: { roleRef: { id: roleRef } },
          policySnapshotRef: input.policySnapshotRef,
          connectionRefs: [],
          agentDefinitionRef: input.agentDefinitionRef,
          backendRef: { id: authority.backend_id },
          inputs: input.inputs,
        },
        status: { observedGeneration: 0, conditions: [], phase: "Pending" },
      } as RunResource;
      await transaction`
        INSERT INTO runs (
          run_id, attempt_id, backend_id, role_ref, flow_grant_id,
          flow_grant_digest, document, created_at
        ) VALUES (
          ${runId}, ${input.attemptId}, ${authority.backend_id}, ${roleRef},
          ${authority.resource_id}, ${authority.signed_digest}, ${transaction.json(document)}, ${now}
        )
      `;
      await transaction`
        INSERT INTO run_admission_attempts (idempotency_key, request_digest, run_id)
        VALUES (${idempotencyKey}, ${digest}, ${runId})
      `;
      return {
        status: 201,
        row: { run_id: runId, attempt_id: input.attemptId, backend_id: authority.backend_id, role_ref: roleRef, document },
      };
    });
    return {
      status: result.status,
      response: {
        run: result.row.document,
        runToken: await runToken(
          this.tokenRuntime,
          this.config,
          issuer,
          result.row.run_id,
          result.row.role_ref ?? (() => { throw new ApiError(409, "INVALID_AUTHORITY", "The admitted Run role is missing."); })(),
        ),
      },
    };
  }

  async appendEvents(
    token: OpaqueToken,
    sessionId: string,
    leaseGeneration: string,
    requestId: string,
    pathRunId: string,
    value: unknown,
    // "verdicts": the gateway's verdicts, which this control plane turns into toolCall events itself.
    mode: "events" | "verdicts" = "events",
  ): Promise<{ acceptedEventIds: string[] }> {
    const digest = hashSecret(canonicalJson(value));
    return this.sql.begin(async (transaction) => {
      const credential = await credentialRow(transaction, token.id);
      const backend = credential === undefined
        ? undefined
        : await backendRow(transaction, credential.backend_id);
      const authenticated = validateGovernorSession(
        credential,
        backend,
        token,
        sessionId,
        leaseGeneration,
      );
      await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${requestId}, 0))`;
      const attempts = await transaction<RunEventBatchAttemptRow[]>`
        SELECT backend_id, run_id, request_digest, accepted_event_ids
        FROM run_event_batches WHERE request_id = ${requestId} FOR UPDATE
      `;
      const attempt = attempts[0];
      if (attempt !== undefined) {
        if (
          attempt.backend_id === authenticated.backend_id &&
          attempt.run_id === pathRunId &&
          equalDigest(attempt.request_digest, digest)
        ) {
          return { acceptedEventIds: attempt.accepted_event_ids };
        }
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "The request identity was used for different event data.");
      }

      const rows = await transaction<RunEventTargetRow[]>`
        SELECT run_id, attempt_id, backend_id, role_ref, flow_grant_id, flow_grant_digest, document
        FROM runs WHERE run_id = ${pathRunId} FOR UPDATE
      `;
      const run = rows[0];
      if (run === undefined || run.backend_id !== authenticated.backend_id) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested Run was not found.");
      }
      const authority = await authorityRow(transaction, "FlowGrant", run.flow_grant_id);
      if (
        authority === undefined || authority.backend_id !== authenticated.backend_id ||
        authority.signed_digest !== run.flow_grant_digest
      ) {
        throw new ApiError(409, "INVALID_AUTHORITY", "The Run's FlowGrant does not match.");
      }
      validateStoredAuthority(authority);
      const signed = record(authority.document.spec.signed);
      const toolsByStep = record(signed?.toolsByStep);
      if (toolsByStep === undefined) {
        throw new ApiError(409, "INVALID_AUTHORITY", "The Run's FlowGrant tools are invalid.");
      }
      const grantedTools = new Set(Object.values(toolsByStep).flatMap((tools) =>
        Array.isArray(tools) ? tools.filter((tool): tool is string => typeof tool === "string") : []
      ));
      const policySnapshotId = requiredString(run.document.spec.policySnapshotRef.id, "Run policySnapshotRef.id");
      const batch = record(value);
      if (batch === undefined) {
        throw new ApiError(400, "INVALID_REQUEST", "The event batch must be a JSON object.");
      }
      const maximum = await transaction<{ sequence: number }[]>`
        SELECT coalesce(max(sequence), 0)::integer AS sequence
        FROM run_events WHERE run_id = ${pathRunId}
      `;
      const firstSequence = maximum[0]!.sequence + 1;
      const fromGateway = mode === "verdicts";
      let attemptId: string;
      let events: unknown[];
      if (fromGateway) {
        // The control plane assigns each verdict's sequence, the Run's attempt and its policy reference.
        attemptId = run.attempt_id;
        events = toolVerdictEvents(batch, pathRunId, attemptId, policySnapshotId, firstSequence);
      } else {
        exactProperties(batch, ["attemptId", "events"], "event batch");
        attemptId = requiredString(batch.attemptId, "attemptId");
        if (attemptId !== run.attempt_id) {
          throw new ApiError(409, "RUN_IDENTITY_CONFLICT", "The event batch attempt does not match the Run.");
        }
        if (!Array.isArray(batch.events) || batch.events.length === 0) {
          throw new ApiError(400, "INVALID_REQUEST", "The events field must be a non-empty array.");
        }
        events = batch.events;
      }
      const acceptedEventIds: string[] = [];
      const seenIds = new Set<string>();
      const answerParts: Array<{ part: number; parts: number }> = [];
      for (const [index, value] of events.entries()) {
        const event = record(value);
        if (event === undefined) {
          throw new ApiError(400, "INVALID_REQUEST", "Each Run event must be an object.");
        }
        // Events this control plane built from verdicts carry its own outcome (forwarded) and need no contract check.
        if (!fromGateway && !validateRunEvent(event)) {
          throw new ApiError(400, "INVALID_REQUEST", "The Run event does not match the contract.");
        }
        exactProperties(
          event,
          ["apiVersion", "kind", "eventId", "sequence", "eventType", "runRef", "attemptId", "occurredAt", "payload"],
          "Run event",
        );
        if (event.apiVersion !== "v0" || event.kind !== "RunEvent") {
          throw new ApiError(400, "INVALID_REQUEST", "The Run event version or kind is invalid.");
        }
        const eventId = requiredString(event.eventId, "eventId");
        // Only this control plane names a gateway verdict's event, so no other event can pose as one or take its ID.
        if (!fromGateway && eventId.startsWith(GATEWAY_CALL_PREFIX)) {
          throw new ApiError(400, "INVALID_REQUEST", "That event ID is reserved for the gateway's verdicts.");
        }
        if (seenIds.has(eventId)) {
          throw new ApiError(409, "EVENT_IDENTITY_CONFLICT", "The event identity is duplicated.");
        }
        seenIds.add(eventId);
        if (event.sequence !== firstSequence + index) {
          throw new ApiError(409, "EVENT_SEQUENCE_CONFLICT", "The event sequence is not contiguous.");
        }
        if (objectReference(event.runRef, "runRef").id !== pathRunId || event.attemptId !== attemptId) {
          throw new ApiError(409, "RUN_IDENTITY_CONFLICT", "The event identity does not match the Run.");
        }
        const eventType = requiredString(event.eventType, "eventType");
        const occurredAt = new Date(requiredString(event.occurredAt, "occurredAt"));
        if (!Number.isFinite(occurredAt.getTime()) || record(event.payload) === undefined) {
          throw new ApiError(400, "INVALID_REQUEST", "The event time or payload is invalid.");
        }
        let storedEvent = event;
        if (eventType === "answer") {
          // An answer's parts are each given once, numbered within one count, so the page can join them in order
          // or say the answer is incomplete.
          const { part, parts } = record(event.payload)! as { part: number; parts: number };
          const earlier = await transaction<Array<{ part: string; parts: string }>>`
            SELECT document -> 'payload' ->> 'part' AS part, document -> 'payload' ->> 'parts' AS parts
            FROM run_events
            WHERE run_id = ${pathRunId} AND document ->> 'eventType' = 'answer'
          `;
          const given = [...earlier.map((row) => ({ part: Number(row.part), parts: Number(row.parts) })), ...answerParts];
          if (part > parts || given.some((other) => other.part === part || other.parts !== parts)) {
            throw new ApiError(400, "INVALID_REQUEST", "Each answer part is given once, within one count of parts.");
          }
          answerParts.push({ part, parts });
        }
        if (eventType === "toolCall") {
          const payload = record(event.payload)!;
          const decision = record(payload.decision)!;
          if (objectReference(decision.policySnapshotRef, "policySnapshotRef").id !== policySnapshotId) {
            throw new ApiError(409, "POLICY_IDENTITY_CONFLICT", "The tool decision policy does not match the Run.");
          }
          const toolName = requiredString(payload.toolName, "toolName");
          // A gateway's refusal may name a tool outside the grant: it claims no authority. Nothing else may.
          if (!grantedTools.has(toolName) && !(fromGateway && decision.effect === "deny")) {
            throw new ApiError(403, "PERMISSION_DENIED", "The tool is not in the Run's FlowGrant.");
          }
          storedEvent = {
            ...event,
            payload: {
              ...payload,
              decision: { ...decision, policySnapshotRef: { id: policySnapshotId } },
            },
          };
        }
        const existingEvents = await transaction<{ event_id: string }[]>`
          SELECT event_id FROM run_events
          WHERE run_id = ${pathRunId} AND event_id = ${eventId}
        `;
        if (existingEvents.length > 0) {
          throw new ApiError(409, "EVENT_IDENTITY_CONFLICT", "The event identity was already used.");
        }
        acceptedEventIds.push(eventId);
        await transaction`
          INSERT INTO run_events (run_id, event_id, sequence, attempt_id, event_digest, document, occurred_at)
          VALUES (
            ${pathRunId}, ${eventId}, ${transaction.numeric(event.sequence as number)}, ${attemptId},
            ${hashSecret(canonicalJson(storedEvent))}, ${transaction.json(storedEvent)}, ${occurredAt}
          )
        `;
      }
      await transaction`
        INSERT INTO run_event_batches (
          request_id, backend_id, run_id, request_digest, accepted_event_ids
        ) VALUES (
          ${requestId}, ${authenticated.backend_id}, ${pathRunId}, ${digest},
          ${transaction.json(acceptedEventIds)}
        )
      `;
      return { acceptedEventIds };
    });
  }
}

const CALL_ID = /^[1-9][0-9]*$/u;

// The gateway's verdicts as toolCall events: the tool, allowed or refused, the reason and the time, never the call's
// arguments. An allowed call was forwarded to the tool and its result not observed; a refused one was not executed.
function toolVerdictEvents(
  batch: Record<string, unknown>,
  runId: string,
  attemptId: string,
  policySnapshotId: string,
  firstSequence: number,
): Array<Record<string, unknown>> {
  exactProperties(batch, ["verdicts"], "tool verdict batch");
  if (!Array.isArray(batch.verdicts) || batch.verdicts.length === 0) {
    throw new ApiError(400, "INVALID_REQUEST", "The verdicts field must be a non-empty array.");
  }
  return batch.verdicts.map((value, index) => {
    const verdict = record(value);
    if (verdict === undefined) throw new ApiError(400, "INVALID_REQUEST", "Each verdict must be an object.");
    exactProperties(verdict, ["callId", "toolName", "effect", "reason", "occurredAt"], "tool verdict");
    const callId = requiredString(verdict.callId, "callId");
    const occurredAt = requiredString(verdict.occurredAt, "occurredAt");
    if (!CALL_ID.test(callId) || !["allow", "deny"].includes(String(verdict.effect)) ||
      !Number.isFinite(new Date(occurredAt).getTime())) {
      throw new ApiError(400, "INVALID_REQUEST", "Each verdict needs a call number, allow or deny, and a time.");
    }
    return {
      apiVersion: "v0",
      kind: "RunEvent",
      eventId: `${GATEWAY_CALL_PREFIX}${callId}`,
      sequence: firstSequence + index,
      eventType: "toolCall",
      runRef: { id: runId },
      attemptId,
      occurredAt,
      payload: {
        callId,
        toolName: requiredString(verdict.toolName, "toolName"),
        decision: {
          effect: verdict.effect,
          reason: requiredString(verdict.reason, "reason"),
          policySnapshotRef: { id: policySnapshotId },
        },
        outcome: { status: verdict.effect === "allow" ? "forwarded" : "notExecuted" },
      },
    };
  });
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ApiError(400, "INVALID_REQUEST", "The request body is not valid JSON.");
  }
}

// A body that may be empty: older Governors send none.
async function readOptionalJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, "INVALID_REQUEST", "The request body is not valid JSON.");
  }
}

async function readForm(request: IncomingMessage): Promise<URLSearchParams> {
  const contentType = header(request, "content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/x-www-form-urlencoded") {
    throw new ApiError(400, "INVALID_REQUEST", "The request must use form encoding.");
  }
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

function clientCredentials(request: IncomingMessage): { clientId: string; secret: string } {
  const match = header(request, "authorization")?.match(/^Basic ([A-Za-z0-9+/]+={0,2})$/i);
  if (match?.[1] === undefined) {
    throw new ApiError(401, "AUTHENTICATION_FAILED", "The request could not be authenticated.");
  }
  let decoded: string;
  try {
    decoded = Buffer.from(match[1], "base64").toString("utf8");
  } catch {
    throw new ApiError(401, "AUTHENTICATION_FAILED", "The request could not be authenticated.");
  }
  const separator = decoded.indexOf(":");
  if (separator < 1) {
    throw new ApiError(401, "AUTHENTICATION_FAILED", "The request could not be authenticated.");
  }
  return { clientId: decoded.slice(0, separator), secret: decoded.slice(separator + 1) };
}

function header(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function requiredHeader(request: IncomingMessage, name: string, field: string): string {
  const value = header(request, name);
  if (value === undefined || value.length === 0) {
    throw new ApiError(400, "INVALID_REQUEST", `The ${field} header is required.`);
  }
  return value;
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    ...headers,
  });
  response.end(JSON.stringify(body));
}

function errorBody(error: ApiError, requestId: string | undefined): ErrorBody {
  return {
    code: error.code,
    reason: error.message,
    retryable: error.status >= 500,
    ...(requestId === undefined ? {} : { requestId }),
  };
}

function authorityKind(value: string): AuthorityKind | undefined {
  return value === "FlowGrant" || value === "BudgetLease" || value === "ApprovalRecord"
    ? value
    : undefined;
}

function governorRequestIdentity(request: IncomingMessage): {
  token: OpaqueToken;
  sessionId: string;
  leaseGeneration: string;
} {
  return {
    token: bearerToken(header(request, "authorization")),
    sessionId: requiredHeader(request, "x-governor-session", "X-Governor-Session"),
    leaseGeneration: requiredHeader(
      request,
      "x-governor-lease-generation",
      "X-Governor-Lease-Generation",
    ),
  };
}

function jwtBearer(request: IncomingMessage): string {
  const match = header(request, "authorization")?.match(/^Bearer ([^\s]+)$/i);
  if (match?.[1] === undefined) {
    throw new ApiError(401, "AUTHENTICATION_FAILED", "The request could not be authenticated.");
  }
  return match[1];
}

function requestOrigin(request: IncomingMessage): string {
  const forwardedProtocol = header(request, "x-forwarded-proto")?.split(",", 1)[0]?.trim();
  const protocol = forwardedProtocol ?? "http";
  if (protocol !== "http" && protocol !== "https") {
    throw new ApiError(400, "INVALID_REQUEST", "The request protocol is invalid.");
  }
  const host = requiredHeader(request, "host", "Host");
  try {
    return new URL(`${protocol}://${host}`).origin;
  } catch {
    throw new ApiError(400, "INVALID_REQUEST", "The request host is invalid.");
  }
}

export function createApiApplication(config: ApiConfig): ApiApplication {
  const authorityRuntime = loadAuthorityRuntime(config);
  const runTokenRuntime = loadRunTokenRuntime(config);
  const ciIdentityVerifier = config.ciIdentityVerifier ?? (
    config.ciIdentity === undefined ? undefined : createCiIdentityVerifier(config.ciIdentity)
  );
  const sql = createDatabase(config.database, config.dataApiClient, {
    ...(config.databaseResumeRetryDelaysMs === undefined
      ? {}
      : { resumeRetryDelaysMs: config.databaseResumeRetryDelaysMs }),
  });
  const store = new RegistrationStore(sql, config);
  const authorities = new AuthorityStore(sql, config, authorityRuntime);
  const runs = new RunStore(sql, config, runTokenRuntime);
  const portal = new PortalStore(sql, config, runTokenRuntime, authorityRuntime);
  const heldRuns = new HeldRunStore(sql, config, authorityRuntime);
  const server = createServer(async (request, response) => {
    logGovernorRequest(request, response);
    const requestId = header(request, "x-request-id");
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (request.method === "GET" && url.pathname === "/health") {
        response.writeHead(204).end();
        return;
      }
      if (request.method === "GET" && url.pathname === "/.well-known/openid-configuration") {
        const issuer = config.publicOrigin ?? requestOrigin(request);
        sendJson(response, 200, {
          issuer,
          jwks_uri: `${issuer}/jwks.json`,
          id_token_signing_alg_values_supported: ["ES256"],
        }, { "cache-control": "public, max-age=300" });
        return;
      }
      if (request.method === "GET" && url.pathname === "/jwks.json") {
        sendJson(response, 200, { keys: [runTokenRuntime.publicJwk] }, {
          "cache-control": "public, max-age=300",
        });
        return;
      }
      if (
        request.method === "GET" &&
        url.pathname === "/.well-known/hypershell-authority-keys.json"
      ) {
        sendJson(response, 200, authorityRuntime.publicKeys, {
          "cache-control": "public, max-age=300",
        });
        return;
      }
      if (config.databaseReady !== undefined) {
        try {
          await config.databaseReady();
        } catch {
          throw new ApiError(503, "SERVICE_UNAVAILABLE", "The database is not ready. Retry shortly.");
        }
      }
      if (request.method === "POST" && url.pathname === "/api/v1/auth/token") {
        const form = await readForm(request);
        const issuer = config.publicOrigin ?? requestOrigin(request);
        if (form.get("grant_type") === TOKEN_EXCHANGE_GRANT) {
          const fields = ["grant_type", "subject_token", "subject_token_type"];
          if (
            [...form.keys()].some((key) => !fields.includes(key)) ||
            fields.some((field) => form.getAll(field).length !== 1) ||
            form.get("subject_token_type") !== ID_TOKEN_TYPE
          ) {
            throw new ApiError(
              400,
              "INVALID_REQUEST",
              "Token exchange requires one subject_token of the ID token type.",
            );
          }
          const credentials = clientCredentials(request);
          const result = await portal.exchangeToken(
            credentials.clientId,
            credentials.secret,
            form.get("subject_token")!,
            issuer,
          );
          sendJson(response, 200, result, { "cache-control": "no-store" });
          return;
        }
        if (
          form.get("grant_type") !== "client_credentials" ||
          [...form.keys()].some((key) => key !== "grant_type") ||
          form.getAll("grant_type").length !== 1
        ) {
          throw new ApiError(
            400,
            "INVALID_REQUEST",
            "Only the client_credentials and token-exchange grants are supported.",
          );
        }
        const credentials = clientCredentials(request);
        const result = await portal.issueToken(credentials.clientId, credentials.secret, issuer);
        sendJson(response, 200, result, { "cache-control": "no-store" });
        return;
      }

      if (url.pathname === "/api/v1/connections" && request.method === "POST") {
        sendJson(response, 201, await portal.createConnection(await portal.authenticateUser(request), await readJson(request)));
        return;
      }
      if (url.pathname === "/api/v1/connections" && request.method === "GET") {
        sendJson(response, 200, await portal.listConnections(await portal.authenticate(request)));
        return;
      }
      const connectionMatch = url.pathname.match(/^\/api\/v1\/connections\/([^/]+)$/);
      if (connectionMatch !== null && request.method === "GET") {
        sendJson(response, 200, await portal.readConnection(
          await portal.authenticate(request),
          decodeURIComponent(connectionMatch[1]!),
        ));
        return;
      }
      if (connectionMatch !== null && request.method === "DELETE") {
        request.resume();
        sendJson(response, 202, await portal.deleteConnection(
          await portal.authenticateUser(request),
          decodeURIComponent(connectionMatch[1]!),
        ));
        return;
      }
      const authorizationStartMatch = url.pathname.match(
        /^\/api\/v1\/connections\/([^/]+)\/authorization-requests$/,
      );
      if (authorizationStartMatch !== null && request.method === "POST") {
        if (config.publicOrigin === undefined) {
          throw new ApiError(503, "SERVICE_UNAVAILABLE", "Delegated authorization requires a configured public origin.");
        }
        request.resume();
        sendJson(response, 201, await portal.startAuthorization(
          await portal.authenticateUser(request),
          decodeURIComponent(authorizationStartMatch[1]!),
          requiredHeader(request, "idempotency-key", "Idempotency-Key"),
          config.publicOrigin,
        ), { "cache-control": "no-store" });
        return;
      }
      const authorizationReadMatch = url.pathname.match(
        /^\/api\/v1\/connections\/([^/]+)\/authorization-requests\/([^/:]+)$/,
      );
      if (authorizationReadMatch !== null && request.method === "GET") {
        sendJson(response, 200, await portal.readAuthorizationRequest(
          await portal.authenticateUser(request),
          decodeURIComponent(authorizationReadMatch[1]!),
          decodeURIComponent(authorizationReadMatch[2]!),
        ), { "cache-control": "no-store" });
        return;
      }
      const authorizationConfirmMatch = url.pathname.match(
        /^\/api\/v1\/connections\/([^/]+)\/authorization-requests\/([^/]+):confirm$/,
      );
      if (authorizationConfirmMatch !== null && request.method === "POST") {
        await portal.confirmAuthorization(
          await portal.authenticateUser(request),
          decodeURIComponent(authorizationConfirmMatch[1]!),
          decodeURIComponent(authorizationConfirmMatch[2]!),
          await readJson(request),
        );
        response.writeHead(204, { "cache-control": "no-store" }).end();
        return;
      }
      if (url.pathname === "/api/v1/oauth/callback" && request.method === "GET") {
        if (config.publicOrigin === undefined) {
          throw new ApiError(503, "SERVICE_UNAVAILABLE", "Delegated authorization requires a configured public origin.");
        }
        const states = url.searchParams.getAll("state");
        const codes = url.searchParams.getAll("code");
        const errors = url.searchParams.getAll("error");
        const allowed = new Set(["state", "code", "error", "error_description", "error_uri"]);
        const codeResult = codes.length === 1 && errors.length === 0 &&
          codes[0]!.length > 0 && codes[0]!.length <= 4096;
        const errorResult = errors.length === 1 && codes.length === 0 &&
          errors[0]!.length > 0 && errors[0]!.length <= 256 &&
          url.searchParams.getAll("error_description").every((item) => item.length <= 1024) &&
          url.searchParams.getAll("error_uri").every((item) => item.length <= 2048);
        if (states.length !== 1 || !/^[A-Za-z0-9_-]{43,128}$/u.test(states[0]!) ||
          [...url.searchParams.keys()].some((name) => !allowed.has(name)) || (!codeResult && !errorResult)) {
          throw new ApiError(400, "INVALID_REQUEST", "The authorization callback is not valid.");
        }
        const location = await portal.receiveAuthorizationCallback(
          states[0]!,
          codeResult ? { code: codes[0]! } : { error: true },
          config.publicOrigin,
        );
        response.writeHead(303, {
          location,
          "cache-control": "no-store",
          pragma: "no-cache",
          "referrer-policy": "no-referrer",
        }).end();
        return;
      }
      if (url.pathname === "/api/v1/oauth/result" && request.method === "GET") {
        response.writeHead(204, { "cache-control": "no-store", "referrer-policy": "no-referrer" }).end();
        return;
      }
      const agentConnectionsMatch = url.pathname.match(/^\/api\/v1\/agents\/([^/]+)\/connections$/);
      if (agentConnectionsMatch !== null && request.method === "GET") {
        sendJson(response, 200, await portal.listAgentConnections(
          await portal.authenticate(request),
          decodeURIComponent(agentConnectionsMatch[1]!),
        ));
        return;
      }
      const agentConnectionMatch = url.pathname.match(/^\/api\/v1\/agents\/([^/]+)\/connections\/([^/]+)$/);
      if (agentConnectionMatch !== null && (request.method === "PUT" || request.method === "DELETE")) {
        request.resume();
        const identity = await portal.authenticateUser(request);
        const agentId = decodeURIComponent(agentConnectionMatch[1]!);
        const connectionId = decodeURIComponent(agentConnectionMatch[2]!);
        if (request.method === "PUT") await portal.bindConnection(identity, agentId, connectionId);
        else await portal.unbindConnection(identity, agentId, connectionId);
        response.writeHead(204).end();
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/v1/agents") {
        const result = await portal.registerAgent(
          await portal.authenticateUser(request),
          await readJson(request),
        );
        sendJson(response, result.status, result.response);
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/v1/agents") {
        sendJson(response, 200, await portal.listAgents(await portal.authenticate(request)));
        return;
      }
      const agentTestRunsMatch = url.pathname.match(/^\/api\/v1\/agents\/([^/]+)\/test-runs$/);
      if (request.method === "POST" && agentTestRunsMatch !== null) {
        sendJson(
          response,
          202,
          await portal.createTestRun(
            await portal.authenticateUser(request),
            decodeURIComponent(agentTestRunsMatch[1]!),
            await readJson(request),
          ),
          { "cache-control": "no-store" },
        );
        return;
      }
      const testRunMatch = url.pathname.match(/^\/api\/v1\/test-runs\/([^/]+)$/);
      if (request.method === "GET" && testRunMatch !== null) {
        sendJson(
          response,
          200,
          await portal.readTestRun(
            await portal.authenticateUser(request),
            decodeURIComponent(testRunMatch[1]!),
          ),
          { "cache-control": "no-store" },
        );
        return;
      }
      const agentMatch = url.pathname.match(/^\/api\/v1\/agents\/([^/]+)$/);
      if (request.method === "PATCH" && agentMatch !== null) {
        sendJson(
          response,
          200,
          await portal.updateAgentEnvelope(
            await portal.authenticateUser(request),
            decodeURIComponent(agentMatch[1]!),
            await readJson(request),
          ),
        );
        return;
      }
      if (request.method === "DELETE" && agentMatch !== null) {
        request.resume();
        await portal.unregisterAgent(
          await portal.authenticateUser(request),
          decodeURIComponent(agentMatch[1]!),
        );
        response.writeHead(204).end();
        return;
      }
      if (request.method === "GET" && agentMatch !== null) {
        sendJson(
          response,
          200,
          await portal.readAgent(
            await portal.authenticate(request),
            decodeURIComponent(agentMatch[1]!),
          ),
        );
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/v1/enrollments") {
        request.resume();
        sendJson(
          response,
          201,
          await portal.createEnrollment(await portal.authenticateUser(request)),
          { "cache-control": "no-store" },
        );
        return;
      }
      const enrollmentMatch = url.pathname.match(/^\/api\/v1\/enrollments\/([^/]+)$/);
      if (request.method === "GET" && enrollmentMatch !== null) {
        sendJson(
          response,
          200,
          await portal.readEnrollment(
            await portal.authenticateUser(request),
            decodeURIComponent(enrollmentMatch[1]!),
          ),
          { "cache-control": "no-store" },
        );
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/v1/backends") {
        sendJson(response, 200, await portal.listBackends(await portal.authenticate(request)));
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/v1/held-runs") {
        sendJson(response, 200, await heldRuns.list(await portal.authenticateUser(request)), {
          "cache-control": "no-store",
        });
        return;
      }
      const heldRunMatch = url.pathname.match(/^\/api\/v1\/held-runs\/([^/]+)$/);
      if (request.method === "GET" && heldRunMatch !== null) {
        sendJson(
          response,
          200,
          await heldRuns.read(
            await portal.authenticateUser(request),
            decodeURIComponent(heldRunMatch[1]!),
          ),
          { "cache-control": "no-store" },
        );
        return;
      }
      const heldRunDecisionMatch = url.pathname.match(
        /^\/api\/v1\/held-runs\/([^/]+)\/decision$/,
      );
      if (request.method === "POST" && heldRunDecisionMatch !== null) {
        sendJson(
          response,
          201,
          await heldRuns.decide(
            await portal.authenticateUser(request),
            decodeURIComponent(heldRunDecisionMatch[1]!),
            await readJson(request),
          ),
          { "cache-control": "no-store" },
        );
        return;
      }
      const backendInventoryMatch = url.pathname.match(/^\/api\/v1\/backends\/([^/]+)\/inventory$/);
      if (request.method === "GET" && backendInventoryMatch !== null) {
        sendJson(
          response,
          200,
          await portal.readBackendInventory(
            await portal.authenticate(request),
            decodeURIComponent(backendInventoryMatch[1]!),
          ),
        );
        return;
      }
      const discoveryCreateMatch = url.pathname.match(
        /^\/api\/v1\/backends\/([^/]+)\/discovery-requests$/,
      );
      if (request.method === "GET" && discoveryCreateMatch !== null) {
        sendJson(
          response,
          200,
          await portal.listDiscoveries(
            await portal.authenticate(request),
            decodeURIComponent(discoveryCreateMatch[1]!),
          ),
        );
        return;
      }
      if (request.method === "POST" && discoveryCreateMatch !== null) {
        sendJson(
          response,
          202,
          await portal.createDiscovery(
            await portal.authenticate(request),
            decodeURIComponent(discoveryCreateMatch[1]!),
          ),
        );
        return;
      }
      const discoveryReadMatch = url.pathname.match(
        /^\/api\/v1\/backends\/([^/]+)\/discovery-requests\/([^/]+)$/,
      );
      if (request.method === "GET" && discoveryReadMatch !== null) {
        sendJson(
          response,
          200,
          await portal.readDiscovery(
            await portal.authenticate(request),
            decodeURIComponent(discoveryReadMatch[1]!),
            decodeURIComponent(discoveryReadMatch[2]!),
          ),
        );
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/v1/runs") {
        const agent = url.searchParams.get("agent") || undefined;
        const backend = url.searchParams.get("backend") || undefined;
        const status = url.searchParams.get("status") || undefined;
        const role = url.searchParams.get("role") || undefined;
        const cursor = url.searchParams.get("cursor") || undefined;
        const limitValue = url.searchParams.get("limit") ?? "50";
        if (!/^[1-9][0-9]*$/.test(limitValue) || Number(limitValue) > 100) {
          throw new ApiError(400, "INVALID_REQUEST", "The page size must be between 1 and 100.");
        }
        sendJson(
          response,
          200,
          await portal.listRuns(await portal.authenticateUser(request), {
            ...(agent === undefined ? {} : { agent }),
            ...(backend === undefined ? {} : { backend }),
            ...(status === undefined ? {} : { status }),
            ...(role === undefined ? {} : { role }),
            ...(cursor === undefined ? {} : { cursor }),
            limit: Number(limitValue),
          }),
          { "cache-control": "no-store" },
        );
        return;
      }
      const runEventsReadMatch = url.pathname.match(/^\/api\/v1\/runs\/([^/]+)\/events$/);
      if (request.method === "GET" && runEventsReadMatch !== null) {
        sendJson(
          response,
          200,
          await portal.listRunEvents(
            await portal.authenticateUser(request),
            decodeURIComponent(runEventsReadMatch[1]!),
          ),
          { "cache-control": "no-store" },
        );
        return;
      }
      const runStopMatch = url.pathname.match(/^\/api\/v1\/runs\/([^/]+)\/stop$/);
      if (request.method === "POST" && runStopMatch !== null) {
        await portal.stopRun(
          await portal.authenticateUser(request),
          decodeURIComponent(runStopMatch[1]!),
          await readJson(request),
        );
        response.writeHead(204, { "cache-control": "no-store" });
        response.end();
        return;
      }
      const runReadMatch = url.pathname.match(/^\/api\/v1\/runs\/([^/]+)$/);
      if (request.method === "GET" && runReadMatch !== null) {
        sendJson(
          response,
          200,
          await portal.readRun(
            await portal.authenticateUser(request),
            decodeURIComponent(runReadMatch[1]!),
          ),
          { "cache-control": "no-store" },
        );
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/v1/runs") {
        const idempotencyKey = requiredHeader(request, "idempotency-key", "Idempotency-Key");
        let identity: CiIdentity;
        try {
          if (ciIdentityVerifier === undefined) throw new Error("No CI identity profile is configured.");
          identity = await ciIdentityVerifier.verify(jwtBearer(request));
        } catch {
          throw new ApiError(401, "AUTHENTICATION_FAILED", "The request could not be authenticated.");
        }
        const result = await runs.admit(
          identity,
          idempotencyKey,
          await readJson(request),
          config.publicOrigin ?? requestOrigin(request),
        );
        sendJson(response, result.status, result.response, { "cache-control": "no-store" });
        return;
      }
      if (request.method === "PUT" && url.pathname === "/api/v1/governor/registration") {
        requiredHeader(request, "x-request-id", "X-Request-Id");
        const token = bearerToken(header(request, "authorization"));
        const body = await readJson(request);
        const result = await store.register(token, body);
        sendJson(response, result.status, result.response, { "cache-control": "no-store" });
        return;
      }

      if (request.method === "PUT" && url.pathname === "/api/v1/governor/heartbeat") {
        requiredHeader(request, "x-request-id", "X-Request-Id");
        const identity = governorRequestIdentity(request);
        sendJson(
          response,
          200,
          await store.heartbeat(
            identity.token,
            identity.sessionId,
            identity.leaseGeneration,
            heartbeatReport(await readOptionalJson(request)),
          ),
          { "cache-control": "no-store" },
        );
        return;
      }

      const heldRunReportMatch = url.pathname.match(
        /^\/api\/v1\/governor\/runs\/([^/]+)\/hold$/,
      );
      if (request.method === "PUT" && heldRunReportMatch !== null) {
        requiredHeader(request, "x-request-id", "X-Request-Id");
        const identity = governorRequestIdentity(request);
        const result = await heldRuns.report(
          identity.token,
          identity.sessionId,
          identity.leaseGeneration,
          decodeURIComponent(heldRunReportMatch[1]!),
          await readJson(request),
        );
        sendJson(response, result.status, result.response, { "cache-control": "no-store" });
        return;
      }

      const approvalAdmission = url.pathname.match(/^\/api\/v1\/runs\/([^/]+)\/approval-records$/);
      const admissionKind = request.method === "POST" && url.pathname === "/api/v1/authority/flow-grants"
        ? "FlowGrant"
        : request.method === "POST" && url.pathname === "/api/v1/authority/budget-leases"
          ? "BudgetLease"
          : request.method === "POST" && approvalAdmission !== null
            ? "ApprovalRecord"
            : undefined;
      if (admissionKind !== undefined) {
        authenticateAdmissionBearer(
          header(request, "authorization"),
          config.authorityAdmissionBearerDigest,
        );
        const idempotencyKey = requiredHeader(request, "idempotency-key", "Idempotency-Key");
        const body = await readJson(request);
        const result = await authorities.admit(
          admissionKind,
          idempotencyKey,
          body,
          approvalAdmission === null ? undefined : decodeURIComponent(approvalAdmission[1]!),
        );
        sendJson(response, result.status, result.response, { "cache-control": "no-store" });
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/v1/governor/authority:renew") {
        requiredHeader(request, "x-request-id", "X-Request-Id");
        const identity = governorRequestIdentity(request);
        const result = await authorities.renew(
          identity.token,
          identity.sessionId,
          identity.leaseGeneration,
          await readJson(request),
        );
        sendJson(response, 200, result, { "cache-control": "no-store" });
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/v1/governor/authority/flow-grants") {
        requiredHeader(request, "x-request-id", "X-Request-Id");
        const identity = governorRequestIdentity(request);
        const result = await authorities.listActiveFlowGrants(
          identity.token,
          identity.sessionId,
          identity.leaseGeneration,
        );
        sendJson(response, 200, result, { "cache-control": "no-store" });
        return;
      }

      if (request.method === "PUT" && url.pathname === "/api/v1/governor/inventory") {
        requiredHeader(request, "x-request-id", "X-Request-Id");
        const identity = governorRequestIdentity(request);
        await portal.reportInventory(
          identity.token,
          identity.sessionId,
          identity.leaseGeneration,
          await readJson(request),
        );
        response.writeHead(204);
        response.end();
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/v1/governor/resources") {
        requiredHeader(request, "x-request-id", "X-Request-Id");
        const limitValue = url.searchParams.get("limit");
        if (limitValue === null || !/^[1-9][0-9]*$/.test(limitValue)) {
          throw new ApiError(400, "INVALID_REQUEST", "The limit parameter must be positive.");
        }
        const identity = governorRequestIdentity(request);
        sendJson(response, 200, await portal.listResources(
          identity.token,
          identity.sessionId,
          identity.leaseGeneration,
          Number(limitValue),
          url.searchParams.get("continue") ?? undefined,
        ));
        return;
      }

      const authorizationResolveMatch = url.pathname.match(
        /^\/api\/v1\/governor\/connections\/([^/]+)\/authorization-code:resolve$/,
      );
      if (request.method === "POST" && authorizationResolveMatch !== null) {
        requiredHeader(request, "x-request-id", "X-Request-Id");
        const identity = governorRequestIdentity(request);
        sendJson(response, 200, await portal.resolveAuthorizationCode(
          identity.token,
          identity.sessionId,
          identity.leaseGeneration,
          decodeURIComponent(authorizationResolveMatch[1]!),
          await readJson(request),
        ), { "cache-control": "no-store" });
        return;
      }

      const verdictsMatch = url.pathname.match(/^\/api\/v1\/governor\/runs\/([^/]+)\/tool-verdicts$/);
      if (request.method === "POST" && verdictsMatch !== null) {
        const requestId = requiredHeader(request, "x-request-id", "X-Request-Id");
        const identity = governorRequestIdentity(request);
        const result = await runs.appendEvents(
          identity.token,
          identity.sessionId,
          identity.leaseGeneration,
          requestId,
          decodeURIComponent(verdictsMatch[1]!),
          await readJson(request),
          "verdicts",
        );
        sendJson(response, 200, result);
        return;
      }

      const eventsMatch = url.pathname.match(/^\/api\/v1\/governor\/runs\/([^/]+)\/events$/);
      if (request.method === "POST" && eventsMatch !== null) {
        const requestId = requiredHeader(request, "x-request-id", "X-Request-Id");
        const identity = governorRequestIdentity(request);
        const result = await runs.appendEvents(
          identity.token,
          identity.sessionId,
          identity.leaseGeneration,
          requestId,
          decodeURIComponent(eventsMatch[1]!),
          await readJson(request),
        );
        sendJson(response, 200, result);
        return;
      }

      const admissionReportMatch = url.pathname.match(/^\/api\/v1\/governor\/runs\/([^/]+)\/admission$/);
      if (request.method === "PUT" && admissionReportMatch !== null) {
        requiredHeader(request, "x-request-id", "X-Request-Id");
        const identity = governorRequestIdentity(request);
        const result = await runs.reportAdmission(
          identity.token,
          identity.sessionId,
          identity.leaseGeneration,
          decodeURIComponent(admissionReportMatch[1]!),
          await readJson(request),
        );
        sendJson(response, result.status, result.response, { "cache-control": "no-store" });
        return;
      }
      const backendCreatedRunMatch = url.pathname.match(/^\/api\/v1\/governor\/runs\/([^/]+)$/);
      if (request.method === "PUT" && backendCreatedRunMatch !== null) {
        requiredHeader(request, "x-request-id", "X-Request-Id");
        const identity = governorRequestIdentity(request);
        const result = await runs.reportBackendCreated(
          identity.token,
          identity.sessionId,
          identity.leaseGeneration,
          decodeURIComponent(backendCreatedRunMatch[1]!),
          await readJson(request),
        );
        sendJson(response, result.status, result.response, { "cache-control": "no-store" });
        return;
      }

      const encryptedConnectionMatch = url.pathname.match(
        /^\/api\/v1\/governor\/resources\/([^/]+)\/([^/]+)\/encrypted-value$/,
      );
      if (request.method === "GET" && encryptedConnectionMatch !== null) {
        requiredHeader(request, "x-request-id", "X-Request-Id");
        if (decodeURIComponent(encryptedConnectionMatch[1]!) !== "Connection") {
          throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
        }
        const identity = governorRequestIdentity(request);
        const encrypted = await portal.readEncryptedConnectionValue(
          identity.token,
          identity.sessionId,
          identity.leaseGeneration,
          decodeURIComponent(encryptedConnectionMatch[2]!),
        );
        sendJson(response, 200, encrypted, { "cache-control": "no-store" });
        return;
      }

      const statusMatch = url.pathname.match(
        /^\/api\/v1\/governor\/resources\/([^/]+)\/([^/]+)\/status$/,
      );
      if (request.method === "PUT" && statusMatch !== null) {
        requiredHeader(request, "x-request-id", "X-Request-Id");
        const kindName = decodeURIComponent(statusMatch[1]!);
        const identity = governorRequestIdentity(request);
        if (kindName === "DiscoveryRequest") {
          const result = await portal.updateDiscoveryStatus(
            identity.token,
            identity.sessionId,
            identity.leaseGeneration,
            decodeURIComponent(statusMatch[2]!),
            await readJson(request),
          );
          sendJson(response, 200, result);
          return;
        }
        if (kindName === "Connection") {
          const result = await portal.updateConnectionStatus(
            identity.token,
            identity.sessionId,
            identity.leaseGeneration,
            decodeURIComponent(statusMatch[2]!),
            await readJson(request),
          );
          sendJson(response, 200, result, { "cache-control": "no-store" });
          return;
        }
        if (kindName === "AuthorizationRequest") {
          const result = await portal.updateAuthorizationRequestStatus(
            identity.token,
            identity.sessionId,
            identity.leaseGeneration,
            decodeURIComponent(statusMatch[2]!),
            await readJson(request),
          );
          sendJson(response, 200, result, { "cache-control": "no-store" });
          return;
        }
        if (kindName === "RunRequest") {
          const result = await portal.updateRunRequestStatus(
            identity.token,
            identity.sessionId,
            identity.leaseGeneration,
            decodeURIComponent(statusMatch[2]!),
            await readJson(request),
          );
          sendJson(response, 200, result, { "cache-control": "no-store" });
          return;
        }
        if (kindName === "Run") {
          const result = await portal.updateRunStatus(
            identity.token,
            identity.sessionId,
            identity.leaseGeneration,
            decodeURIComponent(statusMatch[2]!),
            await readJson(request),
          );
          sendJson(response, 200, result, { "cache-control": "no-store" });
          return;
        }
        const kind = authorityKind(kindName);
        if (kind === undefined) {
          throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
        }
        const result = await authorities.updateStatus(
          kind,
          decodeURIComponent(statusMatch[2]!),
          identity.token,
          identity.sessionId,
          identity.leaseGeneration,
          await readJson(request),
        );
        sendJson(response, 200, result);
        return;
      }

      const match = url.pathname.match(/^\/api\/v1\/governor\/resources\/([^/]+)\/([^/]+)$/);
      if (request.method === "GET" && match !== null) {
        requiredHeader(request, "x-request-id", "X-Request-Id");
        const kindName = decodeURIComponent(match[1]!);
        const identity = governorRequestIdentity(request);
        if (kindName === "Backend") {
          const backend = await store.readBackend(
            identity.token,
            decodeURIComponent(match[2]!),
            identity.sessionId,
            identity.leaseGeneration,
          );
          sendJson(response, 200, backend);
          return;
        }
        if (kindName === "DiscoveryRequest") {
          const resource = await portal.readDiscoveryForGovernor(
            identity.token,
            identity.sessionId,
            identity.leaseGeneration,
            decodeURIComponent(match[2]!),
          );
          sendJson(response, 200, resource);
          return;
        }
        if (kindName === "Connection") {
          const resource = await portal.readConnectionForGovernor(
            identity.token,
            identity.sessionId,
            identity.leaseGeneration,
            decodeURIComponent(match[2]!),
          );
          sendJson(response, 200, resource, { "cache-control": "no-store" });
          return;
        }
        if (kindName === "Run") {
          const resource = await portal.readRunForGovernor(
            identity.token,
            identity.sessionId,
            identity.leaseGeneration,
            decodeURIComponent(match[2]!),
          );
          sendJson(response, 200, resource, { "cache-control": "no-store" });
          return;
        }
        const kind = authorityKind(kindName);
        if (kind === undefined) {
          throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
        }
        const resource = await authorities.read(
          kind,
          decodeURIComponent(match[2]!),
          identity.token,
          identity.sessionId,
          identity.leaseGeneration,
        );
        sendJson(response, 200, resource, { "cache-control": "no-store" });
        return;
      }

      throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
    } catch (error) {
      const apiError = error instanceof ApiError
        ? error
        : isDatabaseResuming(error)
        ? new ApiError(503, "SERVICE_UNAVAILABLE", "The database is resuming. Retry shortly.")
        : new ApiError(500, "INTERNAL_ERROR", "The operation could not be completed.");
      sendJson(
        response,
        apiError.status,
        errorBody(apiError, requestId),
        apiError.status === 503 ? { "retry-after": DATABASE_RETRY_AFTER_SECONDS } : {},
      );
    }
  });

  return {
    server,
    async close(): Promise<void> {
      if (server.listening) {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => error === undefined ? resolve() : reject(error));
        });
      }
      await sql.end();
    },
  };
}

export async function migrateDatabase(
  database: DatabaseConfiguration,
): Promise<void> {
  const sql = createDatabase(database);
  try {
    await sql.file(fileURLToPath(new URL("../migrations/001_registration.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/002_authority.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/003_runs.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/004_portal_inventory.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/005_end_user_identity.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/006_held_runs.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/007_tenant_owners.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/008_governor_reports.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/009_inventory_reports.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/010_connections.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/011_connection_provisioning.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/012_published_connection_keys.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/013_delegated_authorization.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/014_backend_owned_authorization.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/015_registered_agents.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/016_registered_agent_envelopes.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/017_neutral_inventory_report_counts.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/018_run_requests.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/019_person_started_runs.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/020_run_status_updates.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/021_end_user_display_name.sql", import.meta.url)));
  } finally {
    await sql.end();
  }
}

export async function issueEnrollmentToken(
  database: DatabaseConfiguration,
  tenantId: string,
  ttlSeconds: number,
): Promise<string> {
  if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
    throw new Error("ENROLLMENT_TOKEN_TTL_SECONDS must be a positive integer.");
  }
  const sql = createDatabase(database);
  try {
    return (await insertEnrollmentToken(sql, tenantId, ttlSeconds)).value;
  } finally {
    await sql.end();
  }
}

// Issues a one-time enrollment code for a tenant. The Governor consumes it once through
// PUT /api/v1/governor/registration; only its digest is stored.
async function insertEnrollmentToken(
  sql: Sql | TransactionSql,
  tenantId: string,
  ttlSeconds: number,
): Promise<OpaqueToken & { value: string; expiresAt: Date }> {
  const token = createOpaqueToken("enr");
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  await sql`
    INSERT INTO enrollment_tokens (token_id, tenant_id, secret_digest, expires_at)
    VALUES (${token.id}, ${tenantId}, ${hashSecret(token.secret)}, ${expiresAt})
  `;
  return { ...token, expiresAt };
}

function enrollmentView(row: EnrollmentStatusRow, now: Date): Record<string, unknown> {
  const state = row.backend_id !== null
    ? row.inventory_reported_at !== null
      ? "discovered"
      : row.last_heartbeat_at !== null ? "online" : "registered"
    : row.consumed_at === null && row.expires_at.getTime() <= now.getTime()
      ? "expired"
      : "pending";
  return {
    enrollmentId: row.token_id,
    state,
    expiresAt: row.expires_at.toISOString(),
    ...(row.backend_id === null || row.registered_at === null ? {} : {
      backend: {
        id: row.backend_id,
        registeredAt: row.registered_at.toISOString(),
        ...(row.last_heartbeat_at === null ? {} : { lastHeartbeatAt: row.last_heartbeat_at.toISOString() }),
        ...(row.inventory_reported_at === null
          ? {}
          : { inventoryReportedAt: row.inventory_reported_at.toISOString() }),
      },
    }),
  };
}
