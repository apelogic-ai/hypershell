import assert from "node:assert/strict";
import { constants, generateKeyPairSync, privateDecrypt, randomBytes, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  createApiApplication,
  type ApiApplication,
  type BackendResource,
  type RegistrationRequest,
  type RegistrationResponse,
  hashSecret,
} from "../src/api.ts";
import { integrationApiDatabase, integrationDatabase as sql } from "./integration-database.ts";

const execFileAsync = promisify(execFile);
const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  "postgres://postgres:postgres@127.0.0.1:5432/hypershell";
const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const publicKeyJwk = publicKey.export({ format: "jwk" });
const rotatedPublicKeyJwk = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ format: "jwk" });
const authorityKeyDirectory = mkdtempSync(join(tmpdir(), "hypershell-registration-authority-"));
const authorityPrivateKeyFile = join(authorityKeyDirectory, "signing-key.pem");
const runTokenKeyFile = join(authorityKeyDirectory, "run-token-key.pem");
const authorityKey = generateKeyPairSync("ed25519").privateKey;
writeFileSync(
  authorityPrivateKeyFile,
  authorityKey.export({ format: "pem", type: "pkcs8" }),
  { mode: 0o600 },
);
writeFileSync(
  runTokenKeyFile,
  generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "pem", type: "pkcs8" }),
  { mode: 0o600 },
);

let application: ApiApplication;
let baseUrl: string;

function registrationRequest(overrides: Partial<RegistrationRequest> = {}): RegistrationRequest {
  return {
    instanceId: randomUUID(),
    leaseGeneration: "1",
    governorVersion: "1.0.0",
    supportedProtocolVersions: ["1"],
    supportedResourceApiVersions: ["v0"],
    capabilities: {
      supportedFeatures: ["registration"],
      driver: {
        interfaceVersion: "v0",
        kind: "test-driver",
        version: "1.0.0",
      },
      runtimeAdapters: [],
      connectionKinds: [],
      webhookSources: [],
      toolEnforcement: { kind: "runtime" },
      runtimeContainment: {
        description: "Runs in an isolated runtime.",
        controls: [
          {
            kind: "isolation",
            description: "Separates each run.",
          },
        ],
      },
      modelGateway: {
        kind: "runtime-gateway",
        spendLevel: "observed",
      },
    },
    backendEncryptionKeys: [
      {
        keyId: "registration-key",
        algorithm: "RSA-OAEP-256",
        publicKeyJwk: publicKeyJwk as Record<string, never>,
      },
    ],
    ...overrides,
  };
}

async function issueToken(): Promise<string> {
  const { stdout, stderr } = await execFileAsync(
    "bun",
    ["run", "--silent", "api:enroll"],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        ENROLLMENT_TENANT_ID: "tenant-one",
        ENROLLMENT_TOKEN_TTL_SECONDS: "600",
      },
    },
  );
  assert.equal(stderr, "");
  const token = stdout.trim();
  assert.match(token, /^[^.]+\.[^.]+$/);
  return token;
}

async function register(
  token: string,
  request: RegistrationRequest,
  requestId = randomUUID(),
): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/governor/registration`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "x-request-id": requestId,
    },
    body: JSON.stringify(request),
  });
}

function decryptGovernorCredential(response: RegistrationResponse): string {
  const ciphertext = response.backendCredential?.material?.ciphertext;
  assert.ok(ciphertext);
  return privateDecrypt(
    {
      key: privateKey,
      oaepHash: "sha256",
      padding: constants.RSA_PKCS1_OAEP_PADDING,
    },
    Buffer.from(ciphertext, "base64url"),
  ).toString("utf8");
}

async function registerBackend(): Promise<{
  credential: string;
  enrollmentToken: string;
  request: RegistrationRequest;
  response: RegistrationResponse;
}> {
  const token = await issueToken();
  const request = registrationRequest();
  const result = await register(token, request);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
  const response = (await result.json()) as RegistrationResponse;
  return {
    credential: decryptGovernorCredential(response),
    enrollmentToken: token,
    request,
    response,
  };
}

async function readBackend(
  credential: string,
  response: RegistrationResponse,
  overrides: Record<string, string> = {},
): Promise<Response> {
  return fetch(
    `${baseUrl}/api/v1/governor/resources/Backend/${response.backendId}`,
    {
      headers: {
        authorization: `Bearer ${credential}`,
        "x-request-id": randomUUID(),
        "x-governor-session": response.sessionId ?? "",
        "x-governor-lease-generation": response.leaseGeneration ?? "",
        ...overrides,
      },
    },
  );
}

async function heartbeat(
  credential: string,
  response: RegistrationResponse,
  overrides: Record<string, string> = {},
  body?: string,
): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/governor/heartbeat`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${credential}`,
      "x-request-id": randomUUID(),
      "x-governor-session": response.sessionId ?? "",
      "x-governor-lease-generation": response.leaseGeneration ?? "",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...overrides,
    },
    ...(body === undefined ? {} : { body }),
  });
}

before(async () => {
  application = createApiApplication({
    ...integrationApiDatabase,
    leaseDurationSeconds: 90,
    authoritySigningPrivateKeyFile: authorityPrivateKeyFile,
    authoritySigningKeyId: "registration-test-key",
    authorityFreshnessValidForSeconds: 60,
    authorityAdmissionBearerDigest: hashSecret("registration-admission-token"),
    ciIdentityVerifier: { async verify() { throw new Error("not used"); } },
    runTokenSigningPrivateKeyFile: runTokenKeyFile,
    runTokenSigningKeyId: "run-token-key-1",
    runTokenAudience: "test-gateway",
    runTokenValidForSeconds: 300,
  });
  await new Promise<void>((resolve, reject) => {
    application.server.once("error", reject);
    application.server.listen(0, "127.0.0.1", resolve);
  });
  const address = application.server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

beforeEach(async () => {
  await sql`
    TRUNCATE run_request_status_updates, run_requests, held_run_decisions, held_runs, portal_read_audit, inventory_reports, agent_connections, registered_agents, connection_status_updates, connection_authorization_requests, connections, backend_inventories, discovery_status_updates,
             discovery_requests, run_event_batches, run_events, run_admission_attempts, run_status_updates, runs,
             authority_status_updates, authority_admission_attempts,
             authority_resources, governor_registration_attempts, governor_credentials,
             backend_registrations, enrollment_tokens
  `;
});

after(async () => {
  await application.close();
  await sql.end();
  rmSync(authorityKeyDirectory, { recursive: true });
});

test("registers a backend and reads it as fully observed", async () => {
  const { credential, enrollmentToken, request, response } = await registerBackend();
  const result = await readBackend(credential, response);

  assert.equal(result.status, 200);
  const backend = (await result.json()) as BackendResource;
  assert.equal(backend.metadata.id, response.backendId);
  assert.equal(backend.metadata.generation, backend.status.observedGeneration);
  assert.deepEqual(backend, response.backend);
  assert.equal(backend.spec.encryptionKeys, undefined, "the registration key is never published for connection values");
  assert.deepEqual(backend.spec.capabilities.connectionKinds, request.capabilities?.connectionKinds);

  const enrollmentRows = await sql<{ document: string }[]>`
    SELECT row_to_json(record)::text AS document FROM enrollment_tokens AS record
  `;
  const backendRows = await sql<{ document: string }[]>`
    SELECT row_to_json(record)::text AS document FROM backend_registrations AS record
  `;
  const credentialRows = await sql<{ document: string }[]>`
    SELECT row_to_json(record)::text AS document FROM governor_credentials AS record
  `;
  const attemptRows = await sql<{ document: string }[]>`
    SELECT row_to_json(record)::text AS document
    FROM governor_registration_attempts AS record
  `;
  const storedDocuments = [
    ...enrollmentRows,
    ...backendRows,
    ...credentialRows,
    ...attemptRows,
  ].map((row) => row.document);
  const [, enrollmentSecret] = enrollmentToken.split(".", 2);
  const [, credentialSecret] = credential.split(".", 2);
  assert.ok(enrollmentSecret);
  assert.ok(credentialSecret);
  assert.equal(storedDocuments.some((document) => document.includes(enrollmentSecret)), false);
  assert.equal(storedDocuments.some((document) => document.includes(credentialSecret)), false);

  const enrollmentDigests = await sql<{ secret_digest: Buffer }[]>`
    SELECT secret_digest FROM enrollment_tokens
  `;
  const credentialDigests = await sql<{ secret_digest: Buffer }[]>`
    SELECT secret_digest FROM governor_credentials
  `;
  assert.deepEqual(enrollmentDigests[0]?.secret_digest, hashSecret(enrollmentSecret));
  assert.deepEqual(credentialDigests[0]?.secret_digest, hashSecret(credentialSecret));
  const registeredBackendId = response.backendId;
  assert.ok(registeredBackendId);
  const tenants = await sql<{ tenant_id: string }[]>`
    SELECT tenant_id FROM backend_registrations WHERE backend_id = ${registeredBackendId}
  `;
  assert.equal(tenants[0]?.tenant_id, "tenant-one");
});

test("renews a newly registered backend lease immediately", async () => {
  const { credential, response } = await registerBackend();
  const backendId = response.backendId;
  assert.ok(backendId);
  const previousUpdate = new Date("2000-01-01T00:00:00.000Z");
  await sql`
    UPDATE backend_registrations
    SET updated_at = ${previousUpdate}
    WHERE backend_id = ${backendId}
  `;

  const result = await heartbeat(credential, response);

  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
  const body = await result.json() as {
    renewedAt: string;
    expiresAt: string;
    serverTime: string;
    credentialRotation: null;
  };
  assert.equal(body.serverTime, body.renewedAt);
  assert.equal(Date.parse(body.expiresAt) - Date.parse(body.renewedAt), 90_000);
  assert.equal(body.credentialRotation, null);
  const rows = await sql<{ updated_at: Date }[]>`
    SELECT updated_at
    FROM backend_registrations
    WHERE backend_id = ${backendId}
  `;
  assert.equal(rows[0]?.updated_at.toISOString(), body.renewedAt);
  assert.ok(rows[0]!.updated_at > previousUpdate);
});

test("refuses heartbeat for a mismatched Governor session or lease generation", async () => {
  const { credential, response } = await registerBackend();

  const invalidSessions: Record<string, string>[] = [
    { "x-governor-session": "another-session" },
    { "x-governor-lease-generation": "999" },
  ];
  for (const overrides of invalidSessions) {
    const result = await heartbeat(credential, response, overrides);
    assert.equal(result.status, 409);
    assert.equal((await result.json()).code, "SESSION_FENCED");
  }
});

test("refuses heartbeat with an unknown Governor credential", async () => {
  const { response } = await registerBackend();

  const result = await heartbeat("gov_unknown.unknown-secret", response);

  assert.equal(result.status, 401);
  assert.equal((await result.json()).code, "AUTHENTICATION_FAILED");
});

test("logs one line per Governor request with its outcome and backend, never its credentials", async (t) => {
  const { credential, response } = await registerBackend();
  const lines: string[] = [];
  t.mock.method(console, "log", (...values: unknown[]) => {
    lines.push(values.map(String).join(" "));
  });

  const accepted = await heartbeat(credential, response);
  await accepted.arrayBuffer();
  const refused = await heartbeat("gov_unknown.unknown-secret", response);
  await refused.arrayBuffer();

  const events = lines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((event) => event.event === "governor_request");
  assert.equal(events.length, 2);
  const [ok, denied] = events;
  assert.equal(ok?.method, "PUT");
  assert.equal(ok?.route, "/api/v1/governor/heartbeat");
  assert.equal(ok?.status, 200);
  assert.equal(ok?.backendId, response.backendId);
  assert.equal(typeof ok?.durationMs, "number");
  assert.equal(denied?.route, "/api/v1/governor/heartbeat");
  assert.equal(denied?.status, 401);
  assert.equal("backendId" in (denied ?? {}), false);
  assert.deepEqual(
    Object.keys(ok ?? {}).sort(),
    ["backendId", "durationMs", "event", "method", "route", "status"],
  );
  const logged = lines.join("\n");
  for (const secret of [credential, "unknown-secret", response.sessionId ?? "", "Bearer"]) {
    assert.ok(secret.length > 0);
    assert.equal(logged.includes(secret), false, "a credential or header reached the log");
  }
});

test("replays an identical enrollment registration", async () => {
  const token = await issueToken();
  const request = registrationRequest();
  const first = await register(token, request);
  const second = await register(token, request);

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.deepEqual(await second.json(), await first.json());
});

test("refuses registration without an Authorization header", async () => {
  const result = await fetch(`${baseUrl}/api/v1/governor/registration`, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      "x-request-id": randomUUID(),
    },
    body: JSON.stringify(registrationRequest()),
  });
  assert.equal(result.status, 401);
  assert.equal((await result.json() as { code: string }).code, "AUTHENTICATION_FAILED");
});

test("refuses a malformed bearer credential", async () => {
  const result = await fetch(`${baseUrl}/api/v1/governor/registration`, {
    method: "PUT",
    headers: {
      authorization: "Bearer malformed",
      "content-type": "application/json",
      "x-request-id": randomUUID(),
    },
    body: JSON.stringify(registrationRequest()),
  });
  assert.equal(result.status, 401);
  assert.equal((await result.json() as { code: string }).code, "AUTHENTICATION_FAILED");
});

test("refuses an unknown enrollment token", async () => {
  const unknownToken = `enr_${randomUUID()}.${randomBytes(32).toString("base64url")}`;
  const result = await register(unknownToken, registrationRequest());
  assert.equal(result.status, 401);
  assert.equal((await result.json() as { code: string }).code, "AUTHENTICATION_FAILED");
});

test("authenticates an unknown token before validating its request", async () => {
  const unknownToken = `${randomUUID()}.${randomBytes(32).toString("base64url")}`;
  const result = await fetch(`${baseUrl}/api/v1/governor/registration`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${unknownToken}`,
      "content-type": "application/json",
      "x-request-id": randomUUID(),
    },
    body: "{}",
  });
  assert.equal(result.status, 401);
  assert.equal((await result.json() as { code: string }).code, "AUTHENTICATION_FAILED");
});

test("refuses an expired enrollment token", async () => {
  const token = await issueToken();
  const [tokenId] = token.split(".", 1);
  await sql`
    UPDATE enrollment_tokens
    SET expires_at = now() - interval '1 second'
    WHERE token_id = ${tokenId}
  `;

  const result = await register(token, registrationRequest());
  assert.equal(result.status, 401);
  assert.equal((await result.json() as { code: string }).code, "AUTHENTICATION_FAILED");
});

test("refuses registration without X-Request-Id", async () => {
  const token = await issueToken();
  const result = await fetch(`${baseUrl}/api/v1/governor/registration`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(registrationRequest()),
  });
  assert.equal(result.status, 400);
  assert.equal((await result.json() as { code: string }).code, "INVALID_REQUEST");
});

test("refuses registration without a common protocol version", async () => {
  const token = await issueToken();
  const result = await register(
    token,
    registrationRequest({ supportedProtocolVersions: ["unsupported"] }),
  );
  assert.equal(result.status, 426);
  assert.equal((await result.json() as { code: string }).code, "UNSUPPORTED_VERSION");
});

test("refuses changed content for a consumed enrollment token", async () => {
  const token = await issueToken();
  const request = registrationRequest();
  assert.equal((await register(token, request)).status, 200);

  const result = await register(token, { ...request, governorVersion: "2.0.0" });
  assert.equal(result.status, 409);
  assert.equal((await result.json() as { code: string }).code, "IDEMPOTENCY_CONFLICT");
});

test("refuses an unknown Governor credential", async () => {
  const { response } = await registerBackend();
  const unknownCredential = `${randomUUID()}.${randomBytes(32).toString("base64url")}`;
  const result = await readBackend(unknownCredential, response);
  assert.equal(result.status, 401);
  assert.equal((await result.json() as { code: string }).code, "AUTHENTICATION_FAILED");
});

test("refuses a fenced Governor session", async () => {
  const { credential, response } = await registerBackend();
  const result = await readBackend(credential, response, {
    "x-governor-session": randomUUID(),
  });
  assert.equal(result.status, 409);
  assert.equal((await result.json() as { code: string }).code, "SESSION_FENCED");
});

test("refuses the wrong lease generation", async () => {
  const { credential, response } = await registerBackend();
  const result = await readBackend(credential, response, {
    "x-governor-lease-generation": "999",
  });
  assert.equal(result.status, 409);
  assert.equal((await result.json() as { code: string }).code, "SESSION_FENCED");
});

test("refuses a credential scoped to another backend", async () => {
  const first = await registerBackend();
  const second = await registerBackend();
  const result = await readBackend(first.credential, second.response);
  assert.equal(result.status, 404);
  assert.equal((await result.json() as { code: string }).code, "RESOURCE_NOT_FOUND");
});

test("refuses one backend credential registering another backend's process", async () => {
  const first = await registerBackend();
  const second = await registerBackend();
  const result = await register(first.credential, second.request);

  assert.equal(result.status, 409);
  assert.equal((await result.json() as { code: string }).code, "IDEMPOTENCY_CONFLICT");
});

test("a later registration fences the prior session", async () => {
  const first = await registerBackend();
  const nextRequest = registrationRequest({ leaseGeneration: "2" });
  const nextResult = await register(first.credential, nextRequest);
  assert.equal(nextResult.status, 200);
  const nextResponse = (await nextResult.json()) as RegistrationResponse;
  assert.notEqual(nextResponse.sessionId, first.response.sessionId);

  const oldRead = await readBackend(first.credential, first.response);
  assert.equal(oldRead.status, 409);
  const currentRead = await readBackend(first.credential, nextResponse);
  assert.equal(currentRead.status, 200);
});

test("identical backend specs keep their generation, and a new registration key does not change the spec", async () => {
  const first = await registerBackend();
  const identical = registrationRequest({ leaseGeneration: "2" });
  const identicalResult = await register(first.credential, identical);
  assert.equal(identicalResult.status, 200);
  const identicalResponse = (await identicalResult.json()) as RegistrationResponse;
  assert.equal(identicalResponse.backend?.metadata.generation, first.response.backend?.metadata.generation);
  assert.equal(identicalResponse.backend?.status.observedGeneration, identicalResponse.backend?.metadata.generation);

  const rotated = registrationRequest({
    leaseGeneration: "3",
    backendEncryptionKeys: [{
      keyId: "rotated-key",
      algorithm: "RSA-OAEP-256",
      publicKeyJwk: rotatedPublicKeyJwk as Record<string, never>,
    }],
  });
  const rotatedResult = await register(first.credential, rotated);
  assert.equal(rotatedResult.status, 200);
  const rotatedResponse = (await rotatedResult.json()) as RegistrationResponse;
  assert.equal(rotatedResponse.backend?.metadata.generation, identicalResponse.backend?.metadata.generation);
  assert.equal(rotatedResponse.backend?.status.observedGeneration, rotatedResponse.backend?.metadata.generation);
  assert.equal(rotatedResponse.backend?.spec.encryptionKeys, undefined);
});

test("a later registration fences replay of the enrollment response", async () => {
  const first = await registerBackend();
  const nextRequest = registrationRequest({ leaseGeneration: "2" });
  assert.equal((await register(first.credential, nextRequest)).status, 200);

  const replay = await register(first.enrollmentToken, first.request);
  assert.equal(replay.status, 409);
  assert.equal((await replay.json() as { code: string }).code, "SESSION_FENCED");
});

test("a later registration fences replay of an older credential registration", async () => {
  const first = await registerBackend();
  const secondRequest = registrationRequest({ leaseGeneration: "2" });
  assert.equal((await register(first.credential, secondRequest)).status, 200);
  const thirdRequest = registrationRequest({ leaseGeneration: "3" });
  assert.equal((await register(first.credential, thirdRequest)).status, 200);

  const replay = await register(first.credential, secondRequest);
  assert.equal(replay.status, 409);
  assert.equal((await replay.json() as { code: string }).code, "SESSION_FENCED");
});

test("keeps the driver a Governor names when it registers", async () => {
  const { response, request } = await registerBackend();
  assert.deepEqual(response.backend?.spec.capabilities.driver, request.capabilities?.driver);
});

test("stores the version and profile a heartbeat reports, and clears them when a heartbeat omits them", async () => {
  const { credential, response } = await registerBackend();
  const stored = async () => (await sql<{ governor_version: string | null; governor_profile: string | null }[]>`
    SELECT governor_version, governor_profile FROM backend_registrations WHERE backend_id = ${response.backendId!}
  `)[0];

  const reported = await heartbeat(credential, response, {}, JSON.stringify({
    governorVersion: "0.1.4",
    profile: "discovery",
    futureField: "ignored",
  }));
  assert.equal(reported.status, 200);
  assert.deepEqual(await stored(), { governor_version: "0.1.4", governor_profile: "discovery" });

  const silent = await heartbeat(credential, response);
  assert.equal(silent.status, 200);
  assert.deepEqual(await stored(), { governor_version: null, governor_profile: null }, "what the last heartbeat said");
});

test("refuses a heartbeat whose report isn't short plain text", async () => {
  const { credential, response } = await registerBackend();
  for (const body of [
    "not json",
    "[]",
    JSON.stringify({ governorVersion: 1 }),
    JSON.stringify({ governorVersion: "" }),
    JSON.stringify({ governorVersion: "x".repeat(65) }),
    JSON.stringify({ profile: "dis\ncovery" }),
    JSON.stringify({ profile: null }),
  ]) {
    const result = await heartbeat(credential, response, {}, body);
    assert.equal(result.status, 400, body);
  }
  const rows = await sql<{ governor_version: string | null }[]>`
    SELECT governor_version FROM backend_registrations WHERE backend_id = ${response.backendId!}
  `;
  assert.equal(rows[0]?.governor_version, null, "a refused heartbeat stores nothing");
});

// A published connection key must be at least 3072 bits; the registration key above is a 2048-bit one.
const connectionKeyJwk = generateKeyPairSync("rsa", { modulusLength: 3072 }).publicKey.export({ format: "jwk" });
const publishedKey = (keyId: string, jwk: Record<string, unknown> = connectionKeyJwk as Record<string, unknown>) => ({
  keyId,
  algorithm: "RSA-OAEP-256",
  suites: ["RSA-OAEP-256+A256GCM"],
  publicKeyJwk: { kty: jwk.kty, n: jwk.n, e: jwk.e },
});
const trackerKind = { kind: "tracker", modes: ["service"], secretFields: ["clientId", "clientSecret"] };

test("a heartbeat publishes the backend's invoker, connection keys and kinds, and omission removes them", async () => {
  const { credential, response } = await registerBackend();
  const backend = async () => (await (await readBackend(credential, response)).json()) as BackendResource;
  const registered = await backend();
  const keyId = "0b9c1f6e-7a2d-4c35-9e8f-1a2b3c4d5e6f";

  const published = await heartbeat(credential, response, {}, JSON.stringify({
    invokerPrincipal: "invoker-one",
    encryptionKeys: [publishedKey(keyId)],
    connectionKinds: [trackerKind],
  }));
  assert.equal(published.status, 200);
  const first = await backend();
  assert.equal(first.spec.invokerPrincipal, "invoker-one");
  assert.deepEqual(first.spec.encryptionKeys, [publishedKey(keyId)]);
  assert.deepEqual(first.spec.capabilities.connectionKinds, [trackerKind]);
  assert.equal(first.metadata.generation, registered.metadata.generation + 1);
  assert.equal(first.status.observedGeneration, first.metadata.generation);
  assert.notEqual(first.metadata.resourceVersion, registered.metadata.resourceVersion);
  // No account identifier or provider resource path reaches the public document.
  assert.doesNotMatch(JSON.stringify(first), /arn:|[0-9]{12}/u);

  // The same report again changes nothing, so readers are not told the backend changed.
  assert.equal((await heartbeat(credential, response, {}, JSON.stringify({
    invokerPrincipal: "invoker-one",
    encryptionKeys: [publishedKey(keyId)],
    connectionKinds: [trackerKind],
  }))).status, 200);
  assert.deepEqual((await backend()).metadata, first.metadata);

  // A registration says nothing about heartbeat publications: what the heartbeat published stays.
  const again = await register(credential, registrationRequest({ leaseGeneration: "2" }));
  assert.equal(again.status, 200);
  const reRegistered = (await again.json()) as RegistrationResponse;
  assert.equal(reRegistered.backend?.spec.invokerPrincipal, "invoker-one");
  assert.deepEqual(reRegistered.backend?.spec.encryptionKeys, [publishedKey(keyId)]);
  assert.deepEqual(reRegistered.backend?.spec.capabilities.connectionKinds, [trackerKind]);

  // The report is what this heartbeat said: one that omits them leaves the backend with neither.
  assert.equal((await heartbeat(credential, reRegistered)).status, 200);
  const cleared = (await (await readBackend(credential, reRegistered)).json()) as BackendResource;
  assert.equal(cleared.spec.invokerPrincipal, undefined);
  assert.equal(cleared.spec.encryptionKeys, undefined);
  assert.equal(cleared.spec.capabilities.connectionKinds, undefined);
});

test("a heartbeat publishes how the connection provisioner reaches the network as an open capability", async () => {
  const { credential, response } = await registerBackend();
  const backend = async () => (await (await readBackend(credential, response)).json()) as BackendResource;

  assert.equal((await heartbeat(credential, response, {}, JSON.stringify({
    connectionProvisionerNetwork: "open",
  }))).status, 200);
  assert.equal((await backend()).spec.capabilities.connectionProvisionerNetwork, "open");

  assert.equal((await heartbeat(credential, response, {}, JSON.stringify({
    connectionProvisionerNetwork: "a-later-mode",
  }))).status, 200, "a later mode keeps an older control plane compatible");
  assert.equal((await backend()).spec.capabilities.connectionProvisionerNetwork, "a-later-mode");

  for (const connectionProvisionerNetwork of [1, "", "x".repeat(65), "no-route\nforged"]) {
    assert.equal((await heartbeat(credential, response, {}, JSON.stringify({
      connectionProvisionerNetwork,
    }))).status, 400);
  }
  assert.equal((await backend()).spec.capabilities.connectionProvisionerNetwork, "a-later-mode");

  assert.equal((await heartbeat(credential, response)).status, 200);
  assert.equal((await backend()).spec.capabilities.connectionProvisionerNetwork, undefined);
});

test("a heartbeat declares a system's non-secret parameters by name and format, and a malformed declaration is refused", async () => {
  const { credential, response } = await registerBackend();
  const keyId = "0b9c1f6e-7a2d-4c35-9e8f-1a2b3c4d5e6f";
  const publish = (parameters: unknown) => heartbeat(credential, response, {}, JSON.stringify({
    encryptionKeys: [publishedKey(keyId)],
    connectionKinds: [{ ...trackerKind, parameters }],
  }));
  const parameters = [{ name: "siteId", description: "The system's site.", format: "uuid" }, { name: "label" }];
  assert.equal((await publish(parameters)).status, 200);
  const backend = (await (await readBackend(credential, response)).json()) as BackendResource;
  assert.deepEqual(backend.spec.capabilities.connectionKinds, [{ ...trackerKind, parameters }]);

  for (const [what, bad] of [
    ["not a list", { siteId: "uuid" }],
    ["an entry that is not an object", ["siteId"]],
    ["no name", [{ format: "uuid" }]],
    ["a name with punctuation", [{ name: "site-id" }]],
    ["the same name twice", [{ name: "siteId" }, { name: "siteId" }]],
    ["a description over 256 characters", [{ name: "siteId", description: "x".repeat(257) }]],
    ["more than eight", Array.from({ length: 9 }, (_, index) => ({ name: `p${index}` }))],
  ] as const) {
    assert.equal((await publish(bad)).status, 400, what);
  }
  const unchanged = (await (await readBackend(credential, response)).json()) as BackendResource;
  assert.deepEqual(unchanged.spec.capabilities.connectionKinds, [{ ...trackerKind, parameters }]);
});

test("a heartbeat declares each recipe tool's effect and refuses ambiguous classifications", async () => {
  const { credential, response } = await registerBackend();
  const publish = (tools: unknown) => heartbeat(credential, response, {}, JSON.stringify({
    connectionKinds: [{ ...trackerKind, tools }],
  }));
  const tools = [
    { name: "searchIssues", action: "read" },
    { name: "createIssue", action: "write" },
    { name: "deleteIssue", action: "delete" },
  ];
  assert.equal((await publish(tools)).status, 200);
  const backend = (await (await readBackend(credential, response)).json()) as BackendResource;
  assert.deepEqual(backend.spec.capabilities.connectionKinds, [{ ...trackerKind, tools }]);

  for (const [what, malformed] of [
    ["not a list", { name: "searchIssues", action: "read" }],
    ["not an object", ["searchIssues"]],
    ["missing a name", [{ action: "read" }]],
    ["missing an action", [{ name: "searchIssues" }]],
    ["unknown action", [{ name: "searchIssues", action: "execute" }]],
    ["duplicate name", [{ name: "searchIssues", action: "read" }, { name: "searchIssues", action: "write" }]],
    ["extra field", [{ name: "searchIssues", action: "read", hint: true }]],
  ] as const) {
    assert.equal((await publish(malformed)).status, 400, what);
  }
});

test("a heartbeat from a Governor that never published keeps the kinds it registered with", async () => {
  const { credential, response, request } = await registerBackend();
  assert.equal((await heartbeat(credential, response, {}, JSON.stringify({ governorVersion: "0.1.5" }))).status, 200);
  const backend = (await (await readBackend(credential, response)).json()) as BackendResource;
  assert.deepEqual(backend.spec.capabilities.connectionKinds, request.capabilities?.connectionKinds);
  assert.deepEqual(backend.metadata, response.backend?.metadata);
});

test("refuses a heartbeat whose published keys are not opaque-named public keys of a known algorithm", async () => {
  const { credential, response } = await registerBackend();
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privateJwk = privateKey.export({ format: "jwk" }) as Record<string, unknown>;
  const ecJwk = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey.export({ format: "jwk" });
  const good = publishedKey("key-1");
  for (const encryptionKeys of [
    // The registration key's size, 2048 bits, is below the floor for a published connection key.
    [{ ...good, publicKeyJwk: { kty: "RSA", n: publicKeyJwk.n, e: publicKeyJwk.e } }],
    "key-1",
    [{ ...good, publicKeyJwk: privateJwk }],
    [{ ...good, publicKeyJwk: { ...good.publicKeyJwk, d: "private" } }],
    [{ ...good, publicKeyJwk: ecJwk }],
    [{ ...good, publicKeyJwk: { kty: "RSA", n: "", e: "AQAB" } }],
    [{ ...good, publicKeyJwk: { kty: "RSA", e: "AQAB" } }],
    [{ ...good, algorithm: "" }],
    [{ ...good, privateKey: "extra" }],
    [{ ...good, suites: undefined }],
    [{ ...good, suites: [] }],
    [{ ...good, suites: "RSA-OAEP-256+A256GCM" }],
    [{ ...good, suites: ["RSA-OAEP-256+A256GCM", "RSA-OAEP-256+A256GCM"] }],
    [good, good],
    [{ ...good, keyId: "arn:aws:kms:us-east-1:123456789012:key/0b9c1f6e-7a2d-4c35-9e8f-1a2b3c4d5e6f" }],
    [{ ...good, keyId: "123456789012/key" }],
    [{ ...good, keyId: "" }],
    [{ algorithm: good.algorithm, suites: good.suites, publicKeyJwk: good.publicKeyJwk }],
  ]) {
    const result = await heartbeat(credential, response, {}, JSON.stringify({ encryptionKeys }));
    assert.equal(result.status, 400, JSON.stringify(encryptionKeys).slice(0, 80));
    assert.doesNotMatch(await result.text(), /AQAB|"n"/u, "the refusal echoes no key material");
  }
  for (const connectionKinds of ["tracker", [{ modes: ["service"] }], [{ kind: "tracker", modes: ["service", "service"] }]]) {
    assert.equal((await heartbeat(credential, response, {}, JSON.stringify({ connectionKinds }))).status, 400);
  }
  // A key for an algorithm this control plane does not know is neither stored nor a reason to refuse the
  // heartbeat: a newer Governor keeps its lease, and only the keys that are understood are offered.
  const later = await heartbeat(credential, response, {}, JSON.stringify({
    encryptionKeys: [
      { keyId: "key-later", algorithm: "A-LATER-ALGORITHM", suites: ["A-LATER-SUITE"], publicKeyJwk: { kty: "LATER", pub: "value" } },
      // A known key published only for a suite this control plane does not know is not offered either.
      { ...good, keyId: "key-later-suite", suites: ["A-LATER-SUITE"] },
      // A key published for a known and an unknown suite is offered for the known one only.
      { ...good, keyId: "key-both", suites: ["A-LATER-SUITE", "RSA-OAEP-256+A256GCM"] },
    ],
  }));
  assert.equal(later.status, 200);
  const backend = (await (await readBackend(credential, response)).json()) as BackendResource;
  assert.deepEqual(backend.spec.encryptionKeys, [{ ...good, keyId: "key-both" }], "only understood keys and suites are offered");
});

test("one backend's heartbeat never changes another backend's published keys", async () => {
  const first = await registerBackend();
  const second = await registerBackend();
  assert.equal((await heartbeat(first.credential, first.response, {}, JSON.stringify({ encryptionKeys: [publishedKey("key-a")] }))).status, 200);
  // The second backend's credential with the first backend's session is refused and publishes nothing.
  const crossed = await heartbeat(second.credential, first.response, {}, JSON.stringify({ encryptionKeys: [publishedKey("key-b")] }));
  assert.notEqual(crossed.status, 200);
  assert.equal((await heartbeat(second.credential, second.response, {}, JSON.stringify({ encryptionKeys: [publishedKey("key-b")] }))).status, 200);
  const read = async (backend: typeof first) => ((await (await readBackend(backend.credential, backend.response)).json()) as BackendResource).spec.encryptionKeys;
  assert.deepEqual(await read(first), [publishedKey("key-a")]);
  assert.deepEqual(await read(second), [publishedKey("key-b")]);
});

test("the migration removes a stored registration key and never a key a heartbeat published", async () => {
  const stale = await registerBackend();
  const publishing = await registerBackend();
  assert.equal((await heartbeat(publishing.credential, publishing.response, {}, JSON.stringify({ encryptionKeys: [publishedKey("key-live")] }))).status, 200);
  // A row as it was stored before this change: the registration key inside the Backend document.
  await sql`
    UPDATE backend_registrations
    SET backend_resource = jsonb_set(backend_resource, '{spec,encryptionKeys}', ${sql.json([publishedKey("registration-key")])}::jsonb)
    WHERE backend_id = ${stale.response.backendId!}
  `;
  const keys = async (backendId: string) => (await sql<{ keys: unknown }[]>`
    SELECT backend_resource #> '{spec,encryptionKeys}' AS keys FROM backend_registrations WHERE backend_id = ${backendId}
  `)[0]?.keys;
  assert.deepEqual(await keys(stale.response.backendId!), [publishedKey("registration-key")]);

  const migration = fileURLToPath(new URL("../migrations/012_published_connection_keys.sql", import.meta.url));
  for (const _run of [1, 2]) {
    await sql.file(migration);
    assert.equal(await keys(stale.response.backendId!), null, "the undecryptable key is gone");
    assert.deepEqual(await keys(publishing.response.backendId!), [publishedKey("key-live")], "a published key stays");
  }
});
