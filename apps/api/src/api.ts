import {
  constants,
  createHash,
  createPublicKey,
  publicEncrypt,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";

import postgres, { type Sql, type TransactionSql } from "postgres";

import type { components } from "./generated/governor.ts";

export type RegistrationRequest = components["schemas"]["RegistrationRequest"];
export type RegistrationResponse = Omit<
  components["schemas"]["RegistrationResponse"],
  "backend"
> & {
  backend: BackendResource;
};
export type BackendResource = components["schemas"]["Backend"];

export interface ApiConfig {
  databaseUrl: string;
  leaseDurationSeconds?: number;
  supportedProtocolVersions?: readonly string[];
  supportedResourceApiVersions?: readonly string[];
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
  instance_id: string;
  lease_generation: string;
  active_session_id: string;
  resource_version: string;
  backend_resource: BackendResource;
  created_at: Date;
}

interface AttemptRow {
  backend_id: string;
  request_digest: Buffer;
  registration_response: RegistrationResponse;
}

interface RegistrationResult {
  status: number;
  response: RegistrationResponse;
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

function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.length === 0)) {
    throw new ApiError(400, "INVALID_REQUEST", `The ${field} field must contain strings.`);
  }
  return value;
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
    spec: {
      displayName: input.backendId,
      capabilities: backendCapabilities(request),
    },
    status: {
      observedGeneration: input.generation,
      conditions: [],
    },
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
    SELECT token_id, secret_digest, expires_at, consumed_at, request_digest,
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
    SELECT backend_id, instance_id, lease_generation::text, active_session_id,
           resource_version, backend_resource, created_at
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
  config: Required<Pick<ApiConfig, "leaseDurationSeconds">> & ApiConfig,
): Promise<RegistrationResult> {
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
      backend_id, instance_id, lease_generation, active_session_id,
      resource_version, backend_resource, created_at, updated_at
    ) VALUES (
      ${backendId}, ${instanceId}, ${leaseGeneration}, ${sessionId},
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
  config: Required<Pick<ApiConfig, "leaseDurationSeconds">> & ApiConfig,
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
  const capabilities = backendCapabilities(request);
  const generation =
    canonicalJson(current.backend_resource.spec.capabilities) === canonicalJson(capabilities)
      ? current.backend_resource.metadata.generation
      : current.backend_resource.metadata.generation + 1;
  const sessionId = randomUUID();
  const resourceVersion = randomUUID();
  const now = new Date();
  const backend = buildBackendResource(request, {
    backendId: current.backend_id,
    resourceVersion,
    generation,
    now,
    createdAt: current.backend_resource.metadata.createdAt,
  });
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
    SET instance_id = ${instanceId}, lease_generation = ${leaseGeneration},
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
  private readonly config: Required<Pick<ApiConfig, "leaseDurationSeconds">> & ApiConfig;

  constructor(
    sql: Sql,
    config: Required<Pick<ApiConfig, "leaseDurationSeconds">> & ApiConfig,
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

export function createApiApplication(config: ApiConfig): ApiApplication {
  const sql = postgres(config.databaseUrl, { max: 10 });
  const resolvedConfig = {
    ...config,
    leaseDurationSeconds: config.leaseDurationSeconds ?? 90,
  };
  const store = new RegistrationStore(sql, resolvedConfig);
  const server = createServer(async (request, response) => {
    const requestId = header(request, "x-request-id");
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (request.method === "PUT" && url.pathname === "/api/v1/governor/registration") {
        requiredHeader(request, "x-request-id", "X-Request-Id");
        const token = bearerToken(header(request, "authorization"));
        const body = await readJson(request);
        const result = await store.register(token, body);
        sendJson(response, result.status, result.response, { "cache-control": "no-store" });
        return;
      }

      const match = url.pathname.match(/^\/api\/v1\/governor\/resources\/([^/]+)\/([^/]+)$/);
      if (request.method === "GET" && match !== null) {
        requiredHeader(request, "x-request-id", "X-Request-Id");
        if (decodeURIComponent(match[1]!) !== "Backend") {
          throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
        }
        const token = bearerToken(header(request, "authorization"));
        const sessionId = requiredHeader(request, "x-governor-session", "X-Governor-Session");
        const leaseGeneration = requiredHeader(
          request,
          "x-governor-lease-generation",
          "X-Governor-Lease-Generation",
        );
        const backend = await store.readBackend(
          token,
          decodeURIComponent(match[2]!),
          sessionId,
          leaseGeneration,
        );
        sendJson(response, 200, backend);
        return;
      }

      throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
    } catch (error) {
      const apiError = error instanceof ApiError
        ? error
        : new ApiError(500, "INTERNAL_ERROR", "The operation could not be completed.");
      sendJson(response, apiError.status, errorBody(apiError, requestId));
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

export async function migrateDatabase(databaseUrl: string): Promise<void> {
  const sql = postgres(databaseUrl, { max: 1, onnotice: () => undefined });
  try {
    await sql.file(fileURLToPath(new URL("../migrations/001_registration.sql", import.meta.url)));
  } finally {
    await sql.end();
  }
}

export async function issueEnrollmentToken(
  databaseUrl: string,
  ttlSeconds: number,
): Promise<string> {
  if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
    throw new Error("ENROLLMENT_TOKEN_TTL_SECONDS must be a positive integer.");
  }
  const token = createOpaqueToken("enr");
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    await sql`
      INSERT INTO enrollment_tokens (token_id, secret_digest, expires_at)
      VALUES (
        ${token.id},
        ${hashSecret(token.secret)},
        ${new Date(Date.now() + ttlSeconds * 1000)}
      )
    `;
    return token.value;
  } finally {
    await sql.end();
  }
}
