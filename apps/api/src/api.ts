import {
  constants,
  createHash,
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
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";

import canonicalize from "canonicalize";
import Ajv2020Module from "ajv/dist/2020.js";
import { createRemoteJWKSet, jwtVerify, SignJWT } from "jose";
import postgres, { type Sql, type TransactionSql } from "postgres";

import type { components } from "./generated/governor.ts";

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
  leaseDurationSeconds: number;
  authoritySigningPrivateKeyFile: string;
  authoritySigningKeyId: string;
  authorityFreshnessValidForSeconds: number;
  authorityAdmissionBearerDigest: Buffer;
  githubOidcIssuer?: string;
  githubOidcAudience?: string;
  ciIdentityVerifier?: CiIdentityVerifier;
  runTokenSigningPrivateKeyFile: string;
  runTokenSigningKeyId: string;
  runTokenAudience: string;
  runTokenValidForSeconds: number;
  supportedProtocolVersions?: readonly string[];
  supportedResourceApiVersions?: readonly string[];
}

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

type AuthorityKind = "FlowGrant" | "BudgetLease" | "ApprovalRecord";
type WithoutSchemaDefinitions<T> = Omit<T, "$defs">;
type AuthorityResource =
  | WithoutSchemaDefinitions<components["schemas"]["FlowGrant"]>
  | WithoutSchemaDefinitions<components["schemas"]["BudgetLease"]>
  | WithoutSchemaDefinitions<components["schemas"]["ApprovalRecord"]>;

interface AuthorityRuntime {
  privateKey: KeyObject;
  publicKeyPem: string;
}

interface RunTokenRuntime {
  privateKey: KeyObject;
  publicJwk: JsonWebKey & { alg: "ES256"; kid: string; use: "sig" };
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
      "loopBounds", "spendCap", "policySequence", "notAfter",
    ], "FlowGrant request");
    requiredString(input.grantId, "grantId");
    objectReference(input.backendRef, "backendRef");
    requiredString(input.workflowDigest, "workflowDigest");
    if (record(input.principal) === undefined || record(input.toolsByStep) === undefined) {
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
  return {
    privateKey,
    publicKeyPem: publicKey.export({ format: "pem", type: "spki" }).toString(),
  };
}

export function createGithubCiIdentityVerifier(
  issuer: string,
  audience: string,
): CiIdentityVerifier {
  const normalizedIssuer = issuer.replace(/\/$/, "");
  const keys = createRemoteJWKSet(new URL(`${normalizedIssuer}/.well-known/jwks`));
  return {
    async verify(token: string): Promise<CiIdentity> {
      const { payload } = await jwtVerify(token, keys, {
        issuer: normalizedIssuer,
        audience,
        algorithms: ["RS256"],
      });
      return {
        repositoryId: requiredString(payload.repository_id, "repository_id claim"),
        workflowRef: requiredString(payload.job_workflow_ref, "job_workflow_ref claim"),
      };
    },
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
  config: ApiConfig,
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

function validateStoredAuthority(row: AuthorityRow): void {
  const publicKey = createPublicKey(row.signing_public_key);
  verifyAuthorityResource(row.document, publicKey, row.signing_key_id);
  if (authorityDigest(row.document.spec.signed) !== row.signed_digest) {
    throw new ApiError(409, "INVALID_AUTHORITY", "The stored authority digest is invalid.");
  }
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
  return backend;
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
      if ((await backendRow(transaction, backendId)) === undefined) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The referenced Backend was not found.");
      }
      const id = authorityId(kind, signed);
      if ((await authorityRow(transaction, kind, id)) !== undefined) {
        throw new ApiError(409, "RESOURCE_CONFLICT", "The authority resource already exists.");
      }
      const now = new Date();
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
            this.runtime.privateKey,
            this.config.authoritySigningKeyId,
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
          ${this.config.authoritySigningKeyId}, ${this.runtime.publicKeyPem},
          ${transaction.json(resource)}, ${now}, ${now}
        )
      `;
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
  role_ref: string;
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
  const issuedAt = Math.floor(Date.now() / 1000);
  return new SignJWT({ run: runId, envelope: roleRef })
    .setProtectedHeader({ alg: "ES256", kid: config.runTokenSigningKeyId, typ: "JWT" })
    .setIssuer(issuer)
    .setAudience(config.runTokenAudience)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + config.runTokenValidForSeconds)
    .setJti(randomUUID())
    .sign(runtime.privateKey);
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
          result.row.role_ref,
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

      const rows = await transaction<RunRow[]>`
        SELECT run_id, attempt_id, backend_id, role_ref, document
        FROM runs WHERE run_id = ${pathRunId} FOR UPDATE
      `;
      const run = rows[0];
      if (run === undefined || run.backend_id !== authenticated.backend_id) {
        throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested Run was not found.");
      }
      const batch = record(value);
      if (batch === undefined) {
        throw new ApiError(400, "INVALID_REQUEST", "The event batch must be a JSON object.");
      }
      exactProperties(batch, ["attemptId", "events"], "event batch");
      const attemptId = requiredString(batch.attemptId, "attemptId");
      if (attemptId !== run.attempt_id) {
        throw new ApiError(409, "RUN_IDENTITY_CONFLICT", "The event batch attempt does not match the Run.");
      }
      if (!Array.isArray(batch.events) || batch.events.length === 0) {
        throw new ApiError(400, "INVALID_REQUEST", "The events field must be a non-empty array.");
      }
      const maximum = await transaction<{ sequence: number }[]>`
        SELECT coalesce(max(sequence), 0)::integer AS sequence
        FROM run_events WHERE run_id = ${pathRunId}
      `;
      const firstSequence = maximum[0]!.sequence + 1;
      const acceptedEventIds: string[] = [];
      const seenIds = new Set<string>();
      for (const [index, value] of batch.events.entries()) {
        const event = record(value);
        if (event === undefined) {
          throw new ApiError(400, "INVALID_REQUEST", "Each Run event must be an object.");
        }
        if (!validateRunEvent(event)) {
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
        requiredString(event.eventType, "eventType");
        const occurredAt = new Date(requiredString(event.occurredAt, "occurredAt"));
        if (!Number.isFinite(occurredAt.getTime()) || record(event.payload) === undefined) {
          throw new ApiError(400, "INVALID_REQUEST", "The event time or payload is invalid.");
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
            ${pathRunId}, ${eventId}, ${event.sequence as number}, ${attemptId},
            ${hashSecret(canonicalJson(event))}, ${transaction.json(event)}, ${occurredAt}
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
    config.githubOidcIssuer !== undefined && config.githubOidcAudience !== undefined
      ? createGithubCiIdentityVerifier(config.githubOidcIssuer, config.githubOidcAudience)
      : undefined
  );
  if (ciIdentityVerifier === undefined) {
    throw new Error("GitHub OIDC issuer and audience are required.");
  }
  const sql = postgres(config.databaseUrl, { max: 10 });
  const store = new RegistrationStore(sql, config);
  const authorities = new AuthorityStore(sql, config, authorityRuntime);
  const runs = new RunStore(sql, config, runTokenRuntime);
  const server = createServer(async (request, response) => {
    const requestId = header(request, "x-request-id");
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (request.method === "GET" && url.pathname === "/.well-known/openid-configuration") {
        const issuer = requestOrigin(request);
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
      if (request.method === "POST" && url.pathname === "/api/v1/runs") {
        const idempotencyKey = requiredHeader(request, "idempotency-key", "Idempotency-Key");
        let identity: CiIdentity;
        try {
          identity = await ciIdentityVerifier.verify(jwtBearer(request));
        } catch {
          throw new ApiError(401, "AUTHENTICATION_FAILED", "The request could not be authenticated.");
        }
        const result = await runs.admit(
          identity,
          idempotencyKey,
          await readJson(request),
          requestOrigin(request),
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

      const statusMatch = url.pathname.match(
        /^\/api\/v1\/governor\/resources\/([^/]+)\/([^/]+)\/status$/,
      );
      if (request.method === "PUT" && statusMatch !== null) {
        requiredHeader(request, "x-request-id", "X-Request-Id");
        const kind = authorityKind(decodeURIComponent(statusMatch[1]!));
        if (kind === undefined) {
          throw new ApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.");
        }
        const identity = governorRequestIdentity(request);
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
    await sql.file(fileURLToPath(new URL("../migrations/002_authority.sql", import.meta.url)));
    await sql.file(fileURLToPath(new URL("../migrations/003_runs.sql", import.meta.url)));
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
