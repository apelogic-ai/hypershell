import assert from "node:assert/strict";
import { constants, createDecipheriv, createHash, createPrivateKey, generateKeyPairSync, privateDecrypt, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { createLocalJWKSet, decodeJwt, exportJWK, SignJWT } from "jose";
import canonicalize from "canonicalize";

import { createApiApplication, hashSecret, type ApiApplication, type BackendResource } from "../src/api.ts";
import type { IdentityProvider } from "../src/identity.ts";
import { integrationApiDatabase, integrationDatabase as sql } from "./integration-database.ts";

// Connections are named instances of a system's credential, bound to agents by ID. Only the tenant owner creates
// and binds them; an agent's connections are exactly its bindings, with no shared or default one.

const keyDirectory = mkdtempSync(join(tmpdir(), "hypershell-connections-"));
const authorityKeyFile = join(keyDirectory, "authority.pem");
const tokenKeyFile = join(keyDirectory, "token.pem");
writeFileSync(authorityKeyFile, generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
writeFileSync(
  tokenKeyFile,
  generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "pem", type: "pkcs8" }),
  { mode: 0o600 },
);
const providerKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const provisioningKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const provisioningPublicJwk = await exportJWK(provisioningKey.publicKey);
const delegatedAuthorizationHmacKey = randomBytes(32);
const rotatedProvisioningPublicJwk = await exportJWK(
  generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey,
);

// An encrypted connection value as a browser would submit it: version 2 of the envelope, with sizes that fit the
// 2048-bit test keys. Its bytes are random: the control plane stores it without being able to read it.
const SUITE = "RSA-OAEP-256+A256GCM";
const valueLimits = JSON.parse(readFileSync(
  new URL("../../../contract/governor/v0/connection-value.json", import.meta.url), "utf8",
)) as { maxPlaintextBytes: number; freshnessSeconds: number; clockToleranceSeconds: number };
const nowSeconds = () => Math.floor(Date.now() / 1_000);
const randomText = (bytes: number) => randomBytes(bytes).toString("base64url");
function envelope(keyId: string, plaintextBytes = 64) {
  return {
    format: "encrypted",
    version: 2,
    suite: SUITE,
    issuedAt: nowSeconds(),
    recipients: [{ keyId, algorithm: "RSA-OAEP-256", encapsulation: randomText(256) }],
    nonce: randomText(12),
    ciphertext: randomText(plaintextBytes + 16),
  };
}

const run = randomUUID().slice(0, 8);
const tenants = { one: `connections-one-${run}`, two: `connections-two-${run}` };
const clients = Object.values(tenants).map((tenantId) => ({ tenantId, clientId: `${tenantId}-client`, secret: `${tenantId}-secret` }));
const providers: IdentityProvider[] = Object.values(tenants).map((tenantId) => ({
  tenantId,
  providerId: `${tenantId}-idp`,
  issuer: `https://${tenantId}.example.test`,
  audiences: [`${tenantId}-portal`],
  algorithms: ["RS256"],
  claims: { subject: "sub", email: "email", emailVerified: "email_verified", name: "name" },
  requiredClaims: {},
  emailVerification: "required",
  linkByEmail: true,
}));

let application: ApiApplication;
let baseUrl: string;
let apiConfig: Parameters<typeof createApiApplication>[0];

before(async () => {
  const jwks = createLocalJWKSet({ keys: [{ ...await exportJWK(providerKey.publicKey), kid: "provider-key" }] });
  apiConfig = {
    ...integrationApiDatabase,
    leaseDurationSeconds: 90,
    authoritySigningPrivateKeyFile: authorityKeyFile,
    authoritySigningKeyId: "authority-key-one",
    authorityFreshnessValidForSeconds: 60,
    authorityAdmissionBearerDigest: hashSecret("admission-token"),
    ciIdentityVerifier: { async verify() { throw new Error("not used"); } },
    runTokenSigningPrivateKeyFile: tokenKeyFile,
    runTokenSigningKeyId: "token-key-one",
    runTokenAudience: "gateway-audience",
    runTokenValidForSeconds: 300,
    portalClients: clients.map(({ tenantId, clientId, secret }) => ({ tenantId, clientId, secretDigest: hashSecret(secret) })),
    portalTokenAudience: "portal-audience",
    portalTokenValidForSeconds: 300,
    publicOrigin: "https://api.example.test",
    delegatedAuthorizationHmacKey,
    trustedIdentityProviders: providers,
    userTokenValidForSeconds: 300,
    identityProviderKeys: () => jwks,
    enrollmentTokenValidForSeconds: 900,
  };
  application = createApiApplication(apiConfig);
  await new Promise<void>((resolve, reject) => {
    application.server.once("error", reject);
    application.server.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${(application.server.address() as AddressInfo).port}`;
});

after(async () => {
  await application.close();
  await sql.end();
  rmSync(keyDirectory, { recursive: true, force: true });
});

async function signIn(tenantId: string, subject: string = randomUUID()): Promise<{ token: string; userId: string }> {
  const client = clients.find((item) => item.tenantId === tenantId)!;
  const { issuer, audiences } = providers.find((provider) => provider.tenantId === tenantId)!;
  const idToken = await new SignJWT({ email: `${subject}@example.test`, email_verified: true })
    .setProtectedHeader({ alg: "RS256", kid: "provider-key" })
    .setIssuer(issuer)
    .setAudience(audiences[0]!)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(providerKey.privateKey);
  const response = await fetch(`${baseUrl}/api/v1/auth/token`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${client.clientId}:${client.secret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: idToken,
      subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
    }).toString(),
  });
  assert.equal(response.status, 200);
  const { access_token: token } = await response.json() as { access_token: string };
  return { token, userId: String(decodeJwt(token).user_id) };
}

// The first user to sign in owns the tenant; the next is a member.
const people = new Map<string, { owner: { token: string; userId: string }; member: { token: string; userId: string } }>();
async function tenantPeople(tenantId: string) {
  if (!people.has(tenantId)) {
    const owner = await signIn(tenantId);
    const member = await signIn(tenantId);
    people.set(tenantId, { owner, member });
  }
  return people.get(tenantId)!;
}

// A backend of the tenant whose latest inventory lists these agents.
async function insertBackend(tenantId: string, agentIds: string[]): Promise<string> {
  const backendId = randomUUID();
  const now = new Date();
  await sql`
    INSERT INTO backend_registrations (
      backend_id, tenant_id, instance_id, lease_generation, active_session_id,
      resource_version, backend_resource, created_at, updated_at
    ) VALUES (
      ${backendId}, ${tenantId}, ${randomUUID()}, 1, ${randomUUID()}, '1', ${sql.json({})}, ${now}, ${now}
    )
  `;
  const inventory = {
    runtimes: agentIds.map((id) => ({
      agentRuntimeArn: `arn:example:runtime/${id}`, agentRuntimeId: id, agentRuntimeVersion: "1", status: "READY", endpoints: [],
    })),
    gateways: [],
    findings: [],
  };
  await sql`
    INSERT INTO backend_inventories (backend_id, tenant_id, inventory, reported_at)
    VALUES (${backendId}, ${tenantId}, ${sql.json(inventory)}, ${now})
  `;
  return backendId;
}

async function insertProvisioningBackend(
  tenantId: string,
  connectionKinds: unknown[] = [{ kind: "tracker", modes: ["service"], secretFields: ["client_id", "client_secret"] }],
): Promise<{
  backendId: string;
  credential: string;
  headers: Record<string, string>;
}> {
  const backendId = randomUUID();
  const sessionId = randomUUID();
  const credentialId = `gov_${randomUUID()}`;
  const credentialSecret = randomUUID();
  const now = new Date();
  const resource = {
    apiVersion: "v0",
    kind: "Backend",
    metadata: {
      id: backendId, generation: 1, resourceVersion: "1", createdAt: now.toISOString(), updatedAt: now.toISOString(),
    },
    spec: {
      displayName: backendId,
      encryptionKeys: [{
        keyId: "provisioning-key", algorithm: "RSA-OAEP-256", suites: [SUITE], publicKeyJwk: provisioningPublicJwk,
      }],
      capabilities: {
        supportedFeatures: ["connections"],
        connectionKinds,
        runtimeContainment: { description: "Test isolation.", controls: [] },
        modelGateway: { kind: "test", spendLevel: "none" },
      },
    },
    status: { observedGeneration: 1, conditions: [] },
  };
  await sql`
    INSERT INTO backend_registrations (
      backend_id, tenant_id, instance_id, lease_generation, active_session_id,
      resource_version, backend_resource, created_at, updated_at
    ) VALUES (
      ${backendId}, ${tenantId}, ${randomUUID()}, 1, ${sessionId}, '1', ${sql.json(resource)}, ${now}, ${now}
    )
  `;
  await sql`
    INSERT INTO governor_credentials (credential_id, secret_digest, backend_id, expires_at)
    VALUES (${credentialId}, ${hashSecret(credentialSecret)}, ${backendId}, null)
  `;
  return {
    backendId,
    credential: `${credentialId}.${credentialSecret}`,
    headers: {
      "x-request-id": randomUUID(),
      "x-governor-session": sessionId,
      "x-governor-lease-generation": "1",
    },
  };
}

function call(token: string, method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "x-acting-user": String(decodeJwt(token).user_id),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

interface Connection {
  metadata: { id: string; generation?: number; resourceVersion?: string };
  spec: {
    name: string;
    connectionKind: string;
    backendRef: { id: string };
    authorization: { mode: string; subjectRef?: string; requestedScopes?: string[]; identityChecks?: Record<string, boolean> };
    credentialRef?: string;
    parameters?: Record<string, string>;
  };
  status: { phase?: string };
}

function openAuthorizationMaterial(
  encrypted: ReturnType<typeof envelope>,
  connection: Connection,
): Record<string, string> {
  const recipient = encrypted.recipients[0]!;
  const dataKey = privateDecrypt({
    key: provisioningKey.privateKey,
    padding: constants.RSA_PKCS1_OAEP_PADDING,
    oaepHash: "sha256",
  }, Buffer.from(recipient.encapsulation, "base64url"));
  const binding = canonicalize({
    version: 2,
    suite: encrypted.suite,
    keyIds: encrypted.recipients.map((item) => item.keyId),
    backendId: connection.spec.backendRef.id,
    connectionKind: connection.spec.connectionKind,
    name: connection.spec.name,
    mode: connection.spec.authorization.mode,
    issuedAt: encrypted.issuedAt,
    subjectRef: connection.spec.authorization.subjectRef,
    ...(connection.spec.parameters === undefined ? {} : { parameters: connection.spec.parameters }),
  });
  assert.ok(binding);
  const ciphertext = Buffer.from(encrypted.ciphertext, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", dataKey, Buffer.from(encrypted.nonce, "base64url"));
  decipher.setAAD(Buffer.from(binding));
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  return JSON.parse(Buffer.concat([
    decipher.update(ciphertext.subarray(0, ciphertext.length - 16)),
    decipher.final(),
  ]).toString("utf8")) as Record<string, string>;
}

async function create(token: string, body: Record<string, unknown>): Promise<Connection> {
  const response = await call(token, "POST", "/api/v1/connections", body);
  assert.equal(response.status, 201, await response.clone().text());
  return response.json() as Promise<Connection>;
}

const agentConnections = async (token: string, agentId: string) => {
  const response = await call(token, "GET", `/api/v1/agents/${agentId}/connections`);
  assert.equal(response.status, 200);
  return ((await response.json()) as { items: Connection[] }).items.map((item) => item.spec.name).sort();
};

const storedConnections = async (tenantId: string) =>
  (await sql<{ count: string }[]>`SELECT count(*)::text AS count FROM connections WHERE tenant_id = ${tenantId}`)[0]!.count;

test("the tenant owner creates named connections, several per system, each unverified and without a credential", async () => {
  const { owner } = await tenantPeople(tenants.one);
  const backendId = await insertBackend(tenants.one, []);

  const triage = await create(owner.token, { backendId, connectionKind: "tracker", name: "triage", authorization: { mode: "service" } });
  assert.equal(triage.spec.name, "triage");
  assert.equal(triage.spec.connectionKind, "tracker");
  assert.deepEqual(triage.spec.backendRef, { id: backendId });
  assert.deepEqual(triage.spec.authorization, { mode: "service" });
  assert.equal(triage.status.phase, "Unverified");
  assert.equal(triage.spec.credentialRef, undefined, "no credential yet; the backend sets it");

  await create(owner.token, { backendId, connectionKind: "tracker", name: "release", authorization: { mode: "service" } });
  await create(owner.token, { backendId, connectionKind: "chat", name: "triage", authorization: { mode: "service" } });
  const duplicate = await call(owner.token, "POST", "/api/v1/connections",
    { backendId, connectionKind: "tracker", name: "triage", authorization: { mode: "service" } });
  assert.equal(duplicate.status, 409, "a name is unique per tenant and system");

  const delegated = await create(owner.token, {
    backendId, connectionKind: "forge", name: "mine", authorization: { mode: "delegated", subjectRef: owner.userId },
  });
  assert.equal(delegated.spec.authorization.subjectRef, owner.userId);

  const read = await call(owner.token, "GET", `/api/v1/connections/${triage.metadata.id}`);
  assert.equal(read.status, 200);
  assert.deepEqual(await read.json(), triage);
  const list = await call(owner.token, "GET", "/api/v1/connections");
  const names = ((await list.json()) as { items: Connection[] }).items.map((item) => `${item.spec.connectionKind}/${item.spec.name}`).sort();
  assert.deepEqual(names, ["chat/triage", "forge/mine", "tracker/release", "tracker/triage"]);
});

test("creating a connection refuses a credential value, wrong authorization, bad slugs and a foreign backend, storing nothing", async () => {
  const { owner, member } = await tenantPeople(tenants.two);
  const { owner: otherOwner } = await tenantPeople(tenants.one);
  const backendId = await insertBackend(tenants.two, []);
  const foreignBackend = await insertBackend(tenants.one, []);
  const body = { backendId, connectionKind: "tracker", name: "triage", authorization: { mode: "service" } };
  const before = await storedConnections(tenants.two);

  for (const field of ["secret", "apiToken", "value", "credentialRef"]) {
    const response = await call(owner.token, "POST", "/api/v1/connections", { ...body, [field]: "x" });
    assert.equal(response.status, 400, field);
    assert.equal((await response.text()).includes("\"x\""), false, "the refused value is never echoed");
  }
  const refusals: Array<[unknown, number]> = [
    [{ ...body, authorization: { mode: "service", subjectRef: owner.userId } }, 400],
    [{ ...body, authorization: { mode: "delegated" } }, 400],
    [{ ...body, authorization: { mode: "delegated", subjectRef: otherOwner.userId } }, 400],
    [{ ...body, authorization: { mode: "service", token: "x" } }, 400],
    [{ ...body, name: "Not A Slug" }, 400],
    [{ ...body, name: "" }, 400],
    [{ ...body, connectionKind: "Tracker" }, 400],
    [{ ...body, connectionKind: "tracker cloud" }, 400],
    [{ ...body, connectionKind: "tracker-" }, 400],
    [{ ...body, connectionKind: "" }, 400],
    [{ ...body, encryptedValue: envelope("unknown-key") }, 400],
    [{ ...body, encryptedValue: { ...envelope("key"), plaintext: "x" } }, 400],
    [{ ...body, backendId: foreignBackend }, 404],
    [{ ...body, backendId: "missing-backend" }, 404],
    ["not an object", 400],
  ];
  for (const [refused, status] of refusals) {
    const response = await call(owner.token, "POST", "/api/v1/connections", refused);
    assert.equal(response.status, status, JSON.stringify(refused));
  }
  const notOwner = await call(member.token, "POST", "/api/v1/connections", body);
  assert.equal(notOwner.status, 403, "only the tenant owner creates connections");
  const malformedNotOwner = await call(member.token, "POST", "/api/v1/connections", "not an object");
  assert.equal(malformedNotOwner.status, 403, "ownership is checked before the request body");
  assert.equal(await storedConnections(tenants.two), before, "a refused request stores nothing");
});

test("encrypted connection material is private to its backend and cleared after an idempotent terminal result", async () => {
  const { owner } = await tenantPeople(tenants.one);
  const backend = await insertProvisioningBackend(tenants.one);
  const otherBackend = await insertProvisioningBackend(tenants.two);
  const encryptedValue = envelope("provisioning-key");
  const connection = await create(owner.token, {
    backendId: backend.backendId,
    connectionKind: "tracker",
    name: `provision-${run}`,
    authorization: { mode: "service" },
    encryptedValue,
  });
  assert.equal(JSON.stringify(connection).includes(encryptedValue.ciphertext), false);

  const unsupported = await call(owner.token, "POST", "/api/v1/connections", {
    backendId: backend.backendId,
    connectionKind: "unsupported",
    name: `unsupported-${run}`,
    authorization: { mode: "service" },
    encryptedValue,
  });
  assert.equal(unsupported.status, 400, "the backend must advertise the selected system");

  const stored = await sql<{ encrypted_value: typeof encryptedValue }[]>`
    SELECT encrypted_value FROM connections WHERE connection_id = ${connection.metadata.id}
  `;
  assert.deepEqual(stored[0]?.encrypted_value, encryptedValue);
  const portalRead = await call(owner.token, "GET", `/api/v1/connections/${connection.metadata.id}`);
  assert.equal((await portalRead.text()).includes(encryptedValue.ciphertext), false);

  const governorCall = (backendIdentity: typeof backend, method: string, path: string, body?: unknown) => fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${backendIdentity.credential}`,
      ...backendIdentity.headers,
      "x-request-id": randomUUID(),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const listed = await governorCall(backend, "GET", "/api/v1/governor/resources?limit=100");
  assert.equal(listed.status, 200);
  const listedText = await listed.text();
  assert.equal(listedText.includes(connection.metadata.id), true);
  assert.equal(listedText.includes(encryptedValue.ciphertext), false, "resource snapshots never carry encrypted material");

  const encryptedPath = `/api/v1/governor/resources/Connection/${connection.metadata.id}/encrypted-value`;
  const fetched = await governorCall(backend, "GET", encryptedPath);
  assert.equal(fetched.status, 200);
  assert.equal(fetched.headers.get("cache-control"), "no-store");
  assert.deepEqual(await fetched.json(), { connectionId: connection.metadata.id, encryptedValue });
  assert.equal((await governorCall(otherBackend, "GET", encryptedPath)).status, 404, "another backend cannot read it");

  const running = {
    updateId: randomUUID(),
    resourceVersion: "1",
    status: { observedGeneration: 1, conditions: [], phase: "Provisioning" },
  };
  const statusPath = `/api/v1/governor/resources/Connection/${connection.metadata.id}/status`;
  assert.equal((await governorCall({ ...backend, credential: `gov_${randomUUID()}.unknown` }, "PUT", statusPath,
    "not an object")).status, 401, "Governor authentication precedes body validation");
  assert.equal((await governorCall(otherBackend, "PUT", statusPath, running)).status, 404,
    "another backend cannot report its result");
  assert.equal((await governorCall(backend, "PUT", statusPath, {
    ...running, updateId: randomUUID(), resourceVersion: "stale",
  })).status, 409);
  assert.equal((await governorCall(backend, "PUT", statusPath, {
    ...running, updateId: randomUUID(), status: { ...running.status, phase: "Active" },
  })).status, 400, "an active result names both provisioned resources");

  const runningResult = await governorCall(backend, "PUT", statusPath, running);
  assert.equal(runningResult.status, 200, await runningResult.clone().text());
  const runningConnection = await runningResult.json() as Connection & { metadata: { id: string; resourceVersion: string } };
  assert.notEqual(runningConnection.metadata.resourceVersion, "1");
  assert.equal((await governorCall(backend, "GET", encryptedPath)).status, 200, "non-terminal updates keep the ciphertext");

  const terminal = {
    updateId: randomUUID(),
    resourceVersion: runningConnection.metadata.resourceVersion,
    status: {
      observedGeneration: 1,
      conditions: [],
      phase: "Active",
      credentialProviderRef: "provider/opaque",
      targetRef: "target/opaque",
    },
  };
  const terminalResult = await governorCall(backend, "PUT", statusPath, terminal);
  assert.equal(terminalResult.status, 200, await terminalResult.clone().text());
  const terminalBody = await terminalResult.json();
  const replay = await governorCall(backend, "PUT", statusPath, terminal);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), terminalBody, "the same terminal result is replayed after ciphertext clearing");
  const conflict = await governorCall(backend, "PUT", statusPath, {
      ...terminal, status: { ...terminal.status, phase: "Failed" },
    });
  assert.equal(conflict.status, 409);
  assert.equal((await governorCall(backend, "GET", encryptedPath)).status, 404, "terminal status clears the ciphertext");
  const cleared = await sql<{ encrypted_value: unknown }[]>`
    SELECT encrypted_value FROM connections WHERE connection_id = ${connection.metadata.id}
  `;
  assert.equal(cleared[0]?.encrypted_value, null);
});

test("a submitted value is stored only as a well-formed version 2 envelope for a key and suite the backend publishes", async () => {
  const { owner } = await tenantPeople(tenants.one);
  const backend = await insertProvisioningBackend(tenants.one);
  let sequence = 0;
  const submit = (encryptedValue: unknown) => call(owner.token, "POST", "/api/v1/connections", {
    backendId: backend.backendId,
    connectionKind: "tracker",
    name: `envelope-${run}-${sequence += 1}`,
    authorization: { mode: "service" },
    encryptedValue,
  });
  const stored = async () => (await sql<{ count: number }[]>`
    SELECT count(*)::int AS count FROM connections WHERE backend_id = ${backend.backendId}
  `)[0]!.count;
  const good = () => envelope("provisioning-key");
  const before = await stored();

  const refusals: Array<[string, unknown]> = [
    ["the first format", { format: "encrypted", keyId: "provisioning-key", algorithm: "RSA-OAEP-256", ciphertext: randomText(64) }],
    ["another version", { ...good(), version: 3 }],
    ["an unknown suite", { ...good(), suite: "A-LATER-SUITE" }],
    ["no recipient", { ...good(), recipients: [] }],
    ["two recipients for a one-recipient suite", { ...good(), recipients: [...good().recipients, ...good().recipients] }],
    ["a recipient algorithm the suite does not name", { ...good(), recipients: [{ ...good().recipients[0], algorithm: "A-LATER-ALGORITHM" }] }],
    ["a key that is not the backend's", envelope("another-key")],
    ["an encapsulation of the wrong size for the key", { ...good(), recipients: [{ ...good().recipients[0], encapsulation: randomText(128) }] }],
    ["an extra recipient member", { ...good(), recipients: [{ ...good().recipients[0], dataKey: "x" }] }],
    ["a nonce of the wrong size", { ...good(), nonce: randomText(16) }],
    ["padded base64", { ...good(), nonce: `${randomText(12)}=` }],
    ["a ciphertext with no value", { ...good(), ciphertext: randomText(16) }],
    ["a value over the size limit", envelope("provisioning-key", valueLimits.maxPlaintextBytes + 1)],
    ["a plaintext field beside the envelope", { ...good(), value: "secret" }],
    ["no time of encryption", { ...good(), issuedAt: undefined }],
    ["a time that is not whole seconds", { ...good(), issuedAt: nowSeconds() + 0.5 }],
    ["a time given as text", { ...good(), issuedAt: String(nowSeconds()) }],
    ["a value older than the freshness window", { ...good(), issuedAt: nowSeconds() - valueLimits.freshnessSeconds - valueLimits.clockToleranceSeconds - 30 }],
    ["a value dated in the future", { ...good(), issuedAt: nowSeconds() + valueLimits.clockToleranceSeconds + 30 }],
    ["not an object", "ciphertext"],
  ];
  for (const [what, encryptedValue] of refusals) {
    const response = await submit(encryptedValue);
    const text = await response.text();
    assert.equal(response.status, 400, what);
    // A refusal never echoes submitted material.
    const submitted = JSON.stringify(encryptedValue);
    for (const part of submitted.match(/[A-Za-z0-9_-]{40,}/gu) ?? []) assert.equal(text.includes(part), false, what);
  }
  assert.equal(await stored(), before, "a refused value stores nothing");

  // A key the backend publishes, but not for this suite, cannot be used with it.
  const rows = await sql<{ backend_resource: BackendResource }[]>`
    SELECT backend_resource FROM backend_registrations WHERE backend_id = ${backend.backendId}
  `;
  const otherSuite = structuredClone(rows[0]!.backend_resource);
  otherSuite.spec.encryptionKeys![0]!.suites = ["A-LATER-SUITE"];
  await sql`UPDATE backend_registrations SET backend_resource = ${sql.json(otherSuite)} WHERE backend_id = ${backend.backendId}`;
  assert.equal((await submit(good())).status, 400, "the backend's key does not list the suite");
  const noSuites = structuredClone(rows[0]!.backend_resource);
  delete noSuites.spec.encryptionKeys![0]!.suites;
  await sql`UPDATE backend_registrations SET backend_resource = ${sql.json(noSuites)} WHERE backend_id = ${backend.backendId}`;
  assert.equal((await submit(good())).status, 400, "a key published without suites cannot be used");
  await sql`UPDATE backend_registrations SET backend_resource = ${sql.json(rows[0]!.backend_resource)} WHERE backend_id = ${backend.backendId}`;
  assert.equal(await stored(), before);

  // A device clock a little slow or fast is tolerated; the backend's own check decides later.
  assert.equal((await submit({ ...good(), issuedAt: nowSeconds() - valueLimits.freshnessSeconds + 30 })).status, 201);
  assert.equal((await submit({ ...good(), issuedAt: nowSeconds() + valueLimits.clockToleranceSeconds - 30 })).status, 201);
  assert.equal(await stored(), before + 2);
  const expired = await submit({ ...good(), issuedAt: nowSeconds() - 86_400 });
  assert.match(((await expired.json()) as { reason: string }).reason, /expired\. Enter it again/u);

  // A value is accepted only against the exact declaration for its system and mode. Two modes of one system
  // may deliberately have different fields and parameters.
  const { owner: subject } = await tenantPeople(tenants.one);
  const withMode = (authorization: unknown, connectionKind = "tracker", parameters?: Record<string, string>) => call(owner.token, "POST", "/api/v1/connections", {
    backendId: backend.backendId,
    connectionKind,
    name: `mode-${run}-${sequence += 1}`,
    authorization,
    ...(parameters === undefined ? {} : { parameters }),
    encryptedValue: good(),
  });
  const declaresDelegated = structuredClone(rows[0]!.backend_resource);
  declaresDelegated.spec.capabilities.connectionKinds = [
    { kind: "tracker", modes: ["service"], secretFields: ["clientId", "clientSecret"] },
    {
      kind: "tracker",
      modes: ["delegated"],
      secretFields: ["clientSecret"],
      parameters: [{ name: "clientId", format: "text" }],
      delegatedAuthorization: {
        authorizationEndpoint: "https://provider.example.test/oauth/authorize",
        clientIdParameter: "clientId",
        scopes: ["work:read"],
      },
    },
  ];
  await sql`UPDATE backend_registrations SET backend_resource = ${sql.json(declaresDelegated)} WHERE backend_id = ${backend.backendId}`;
  assert.equal((await withMode({ mode: "delegated", subjectRef: subject.userId }, "tracker", { clientId: "client-1" })).status, 201,
    "a delegated value uses the delegated declaration rather than the first declaration of its system");
  assert.equal((await withMode({ mode: "delegated", subjectRef: subject.userId })).status, 400,
    "delegated parameters are checked against the delegated declaration");
  assert.equal((await withMode({ mode: "service" }, "tracker", { clientId: "client-1" })).status, 400,
    "service parameters are checked against the service declaration");
  const declaresOtherMode = structuredClone(rows[0]!.backend_resource);
  declaresOtherMode.spec.capabilities.connectionKinds = [{ kind: "tracker", modes: ["service"] }];
  await sql`UPDATE backend_registrations SET backend_resource = ${sql.json(declaresOtherMode)} WHERE backend_id = ${backend.backendId}`;
  assert.equal((await withMode({ mode: "delegated", subjectRef: subject.userId })).status, 400,
    "a service declaration for the system does not accept a delegated value");
  declaresOtherMode.spec.capabilities.connectionKinds = [{ kind: "tracker", modes: ["delegated"] }];
  await sql`UPDATE backend_registrations SET backend_resource = ${sql.json(declaresOtherMode)} WHERE backend_id = ${backend.backendId}`;
  assert.equal((await withMode({ mode: "service" })).status, 400, "the backend does not declare the service mode for this system");
  await sql`UPDATE backend_registrations SET backend_resource = ${sql.json(rows[0]!.backend_resource)} WHERE backend_id = ${backend.backendId}`;
  assert.equal((await withMode({ mode: "service" }, "undeclared")).status, 400, "the backend does not declare the system");
  assert.equal(await stored(), before + 3);

  // The largest value the contract allows is accepted, and so is an ordinary one.
  assert.equal((await submit(envelope("provisioning-key", valueLimits.maxPlaintextBytes))).status, 201);
  assert.equal((await submit(good())).status, 201);
  assert.equal(await stored(), before + 5);
});

test("a connection carries exactly the parameters its backend declares for the system, each in its format", async () => {
  const { owner } = await tenantPeople(tenants.one);
  const backend = await insertProvisioningBackend(tenants.one);
  const rows = await sql<{ backend_resource: BackendResource }[]>`
    SELECT backend_resource FROM backend_registrations WHERE backend_id = ${backend.backendId}
  `;
  const declares = structuredClone(rows[0]!.backend_resource);
  declares.spec.capabilities.connectionKinds = [{
    kind: "tracker",
    modes: ["service"],
    secretFields: ["clientId", "clientSecret"],
    parameters: [{ name: "siteId", description: "The system's site.", format: "uuid" }, { name: "label", format: "a-later-format" }],
  }];
  await sql`UPDATE backend_registrations SET backend_resource = ${sql.json(declares)} WHERE backend_id = ${backend.backendId}`;
  let sequence = 0;
  const submit = (parameters: unknown, extra: Record<string, unknown> = {}) => call(owner.token, "POST", "/api/v1/connections", {
    backendId: backend.backendId,
    connectionKind: "tracker",
    name: `parameters-${run}-${sequence += 1}`,
    authorization: { mode: "service" },
    ...(parameters === undefined ? {} : { parameters }),
    ...extra,
  });
  const stored = async () => (await sql<{ count: number }[]>`
    SELECT count(*)::int AS count FROM connections WHERE backend_id = ${backend.backendId}
  `)[0]!.count;
  const siteId = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";

  const refusals: Array<[string, unknown]> = [
    ["none at all", undefined],
    ["an empty object", {}],
    ["one missing", { siteId }],
    ["one extra", { siteId, label: "main", region: "eu" }],
    ["another name", { siteId, labels: "main" }],
    ["a site that is not a UUID", { siteId: "my-site", label: "main" }],
    ["a value that is not text", { siteId, label: 7 }],
    ["an empty value", { siteId, label: "" }],
    ["a line break in a value", { siteId, label: "main\nsecond" }],
    ["a value over 256 characters", { siteId, label: "x".repeat(257) }],
    ["a name with punctuation", { siteId, "la-bel": "main" }],
    ["not an object", "siteId"],
  ];
  for (const [what, parameters] of refusals) {
    const response = await submit(parameters);
    assert.equal(response.status, 400, what);
    assert.equal((await response.text()).includes("my-site"), false, "a refusal does not repeat what was sent");
  }
  assert.equal(await stored(), 0);

  // Accepted with or without a value; stored and returned with the connection, where the backend reads them.
  const accepted = await submit({ label: "main", siteId });
  assert.equal(accepted.status, 201);
  const connection = await accepted.json() as { metadata: { id: string }; spec: { parameters?: Record<string, string> } };
  assert.deepEqual(connection.spec.parameters, { label: "main", siteId });
  const withValue = await submit({ siteId, label: "main" }, { encryptedValue: envelope("provisioning-key") });
  assert.equal(withValue.status, 201);
  const read = await call(owner.token, "GET", `/api/v1/connections/${connection.metadata.id}`);
  assert.deepEqual((await read.json() as { spec: { parameters?: unknown } }).spec.parameters, { label: "main", siteId });

  // A declared name that every object carries without being given it (constructor, toString, ...) is still a
  // name the request must send itself: it is not "found" on an object that does not have it.
  for (const inherited of ["constructor", "toString", "valueOf", "hasOwnProperty"]) {
    const inheritedName = structuredClone(rows[0]!.backend_resource);
    inheritedName.spec.capabilities.connectionKinds = [{ kind: "tracker", modes: ["service"], parameters: [{ name: inherited }] }];
    await sql`UPDATE backend_registrations SET backend_resource = ${sql.json(inheritedName)} WHERE backend_id = ${backend.backendId}`;
    const before = await stored();
    assert.equal((await submit({ other: "x" })).status, 400, `${inherited} was not sent`);
    assert.equal(await stored(), before);
    assert.equal((await submit({ [inherited]: "x" })).status, 201, `${inherited} sent as its own parameter`);
  }

  // A system that declares no parameters takes none, and one the backend does not declare takes none either.
  await sql`UPDATE backend_registrations SET backend_resource = ${sql.json(rows[0]!.backend_resource)} WHERE backend_id = ${backend.backendId}`;
  assert.equal((await submit({ siteId })).status, 400);
  assert.equal((await submit(undefined)).status, 201);
  assert.equal((await call(owner.token, "POST", "/api/v1/connections", {
    backendId: backend.backendId,
    connectionKind: "undeclared",
    name: `parameters-${run}-undeclared`,
    authorization: { mode: "service" },
    parameters: { siteId },
  })).status, 400);
});

test("new connection submissions refuse an encryption key removed by backend rotation", async () => {
  const { owner } = await tenantPeople(tenants.one);
  const backend = await insertProvisioningBackend(tenants.one);
  const request = (name: string, keyId: string) => ({
    backendId: backend.backendId,
    connectionKind: "tracker",
    name,
    authorization: { mode: "service" },
    encryptedValue: envelope(keyId),
  });
  assert.equal((await call(owner.token, "POST", "/api/v1/connections", request(`before-rotation-${run}`, "provisioning-key"))).status, 201);

  const rows = await sql<{ backend_resource: BackendResource }[]>`
    SELECT backend_resource FROM backend_registrations WHERE backend_id = ${backend.backendId}
  `;
  const rotated = structuredClone(rows[0]!.backend_resource);
  rotated.metadata.generation += 1;
  rotated.status.observedGeneration = rotated.metadata.generation;
  rotated.spec.encryptionKeys = [{
    keyId: "rotated-key",
    algorithm: "RSA-OAEP-256",
    suites: [SUITE],
    publicKeyJwk: rotatedProvisioningPublicJwk as { kty: "RSA"; n: string; e: string },
  }];
  await sql`
    UPDATE backend_registrations SET backend_resource = ${sql.json(rotated)} WHERE backend_id = ${backend.backendId}
  `;

  const removed = await call(
    owner.token,
    "POST",
    "/api/v1/connections",
    request(`removed-key-${run}`, "provisioning-key"),
  );
  assert.equal(removed.status, 400, "the removed key cannot encrypt a new submission");
  assert.equal((await call(
    owner.token,
    "POST",
    "/api/v1/connections",
    request(`rotated-key-${run}`, "rotated-key"),
  )).status, 201, "the current key is accepted");
});

test("an agent uses exactly the connections bound to it: no default, never another agent's", async () => {
  const { owner, member } = await tenantPeople(tenants.one);
  const backendId = await insertBackend(tenants.one, [`triage-agent-${run}`, `release-agent-${run}`, `idle-agent-${run}`]);
  const otherBackend = await insertBackend(tenants.one, [`elsewhere-agent-${run}`]);
  const service = (name: string) => ({ backendId, connectionKind: "tracker", name, authorization: { mode: "service" } });
  const a = await create(owner.token, service(`a-${run}`));
  const b = await create(owner.token, service(`b-${run}`));

  assert.deepEqual(await agentConnections(owner.token, `idle-agent-${run}`), [], "an unbound agent has no connection");

  const bind = (agent: string, id: string, token = owner.token) => call(token, "PUT", `/api/v1/agents/${agent}/connections/${id}`);
  assert.equal((await bind(`triage-agent-${run}`, a.metadata.id)).status, 409,
    "a connection cannot be bound before its backend reports it active");
  for (const connection of [a, b]) {
    await sql`
      UPDATE connections SET document = jsonb_set(document, '{status,phase}', '"Active"')
      WHERE connection_id = ${connection.metadata.id}
    `;
  }
  assert.equal((await bind(`triage-agent-${run}`, a.metadata.id)).status, 204);
  assert.equal((await bind(`triage-agent-${run}`, a.metadata.id)).status, 204, "binding again changes nothing");
  assert.equal((await bind(`release-agent-${run}`, b.metadata.id)).status, 204);
  assert.deepEqual(await agentConnections(owner.token, `triage-agent-${run}`), [`a-${run}`]);
  assert.deepEqual(await agentConnections(owner.token, `release-agent-${run}`), [`b-${run}`], "never another agent's connection");
  assert.deepEqual(await agentConnections(owner.token, `idle-agent-${run}`), []);

  assert.equal((await bind(`triage-agent-${run}`, b.metadata.id, member.token)).status, 403, "only the owner binds");
  assert.equal((await bind(`missing-agent-${run}`, a.metadata.id)).status, 404, "an unknown agent");
  assert.equal((await bind(`elsewhere-agent-${run}`, a.metadata.id)).status, 409,
    "an agent on another backend can't use a credential its backend doesn't hold");
  assert.equal((await call(owner.token, "GET", `/api/v1/agents/missing-agent-${run}/connections`)).status, 404);

  const unbind = await call(owner.token, "DELETE", `/api/v1/agents/triage-agent-${run}/connections/${a.metadata.id}`);
  assert.equal(unbind.status, 204);
  assert.deepEqual(await agentConnections(owner.token, `triage-agent-${run}`), []);
  const again = await call(owner.token, "DELETE", `/api/v1/agents/triage-agent-${run}/connections/${a.metadata.id}`);
  assert.equal(again.status, 204, "unbinding what isn't bound changes nothing");
  const notOwner = await call(member.token, "DELETE", `/api/v1/agents/release-agent-${run}/connections/${b.metadata.id}`);
  assert.equal(notOwner.status, 403);
  assert.deepEqual(await agentConnections(owner.token, `release-agent-${run}`), [`b-${run}`]);
  void otherBackend;
});

test("a revoked connection is never used, and can't be bound", async () => {
  const { owner } = await tenantPeople(tenants.one);
  const backendId = await insertBackend(tenants.one, [`revoked-agent-${run}`]);
  const connection = await create(owner.token, { backendId, connectionKind: "tracker", name: `revoked-${run}`, authorization: { mode: "service" } });
  const bound = await create(owner.token, { backendId, connectionKind: "tracker", name: `revoked-bound-${run}`, authorization: { mode: "service" } });
  await sql`
    UPDATE connections SET document = jsonb_set(document, '{status,phase}', '"Active"')
    WHERE connection_id = ${bound.metadata.id}
  `;
  assert.equal((await call(owner.token, "PUT", `/api/v1/agents/revoked-agent-${run}/connections/${bound.metadata.id}`)).status, 204);

  for (const id of [connection.metadata.id, bound.metadata.id]) {
    await sql`
      UPDATE connections SET document = jsonb_set(document, '{status,phase}', '"Revoked"') WHERE connection_id = ${id}
    `;
  }
  assert.deepEqual(await agentConnections(owner.token, `revoked-agent-${run}`), [], "a revoked binding is not used");
  const refused = await call(owner.token, "PUT", `/api/v1/agents/revoked-agent-${run}/connections/${connection.metadata.id}`);
  assert.equal(refused.status, 409);
});

test("the owner requests idempotent deletion only for an unbound connection of their tenant", async () => {
  const { owner, member } = await tenantPeople(tenants.one);
  const { owner: otherOwner } = await tenantPeople(tenants.two);
  const backendId = await insertBackend(tenants.one, [`delete-agent-${run}`]);
  const bound = await create(owner.token, {
    backendId,
    connectionKind: "tracker",
    name: `delete-bound-${run}`,
    authorization: { mode: "service" },
  });
  await sql`
    UPDATE connections SET document = jsonb_set(document, '{status,phase}', '"Active"')
    WHERE connection_id = ${bound.metadata.id}
  `;
  assert.equal((await call(
    owner.token,
    "PUT",
    `/api/v1/agents/delete-agent-${run}/connections/${bound.metadata.id}`,
  )).status, 204);

  const listedBeforeDelete = await (await call(owner.token, "GET", "/api/v1/connections")).json() as {
    items: Connection[];
    inUseConnectionIds: string[];
  };
  assert.equal(listedBeforeDelete.inUseConnectionIds.includes(bound.metadata.id), true);

  const boundDelete = await call(owner.token, "DELETE", `/api/v1/connections/${bound.metadata.id}`);
  assert.equal(boundDelete.status, 409);
  assert.match((await boundDelete.json() as { reason: string }).reason, /agents are using it/u);
  assert.equal((await call(member.token, "DELETE", `/api/v1/connections/${bound.metadata.id}`)).status, 403);

  const foreignBackendId = await insertBackend(tenants.two, []);
  const foreign = await create(otherOwner.token, {
    backendId: foreignBackendId,
    connectionKind: "tracker",
    name: `delete-foreign-${run}`,
    authorization: { mode: "service" },
  });
  assert.equal((await call(owner.token, "DELETE", `/api/v1/connections/${foreign.metadata.id}`)).status, 404);

  const backend = await insertProvisioningBackend(tenants.one);
  const encrypted = envelope("provisioning-key");
  const connection = await create(owner.token, {
    backendId: backend.backendId,
    connectionKind: "tracker",
    name: `delete-${run}`,
    authorization: { mode: "service" },
    encryptedValue: encrypted,
  });
  const first = await call(owner.token, "DELETE", `/api/v1/connections/${connection.metadata.id}`);
  assert.equal(first.status, 202, await first.clone().text());
  const deleting = await first.json() as Connection;
  assert.equal(deleting.status.phase, "Revoking");
  assert.equal(deleting.metadata.generation, 2);
  assert.notEqual(deleting.metadata.resourceVersion, connection.metadata.resourceVersion);

  const second = await call(owner.token, "DELETE", `/api/v1/connections/${connection.metadata.id}`);
  assert.equal(second.status, 202);
  assert.deepEqual(await second.json(), deleting, "a retry does not start a second generation");
  assert.equal((await call(
    owner.token,
    "PUT",
    `/api/v1/agents/delete-agent-${run}/connections/${connection.metadata.id}`,
  )).status, 409, "a connection being removed cannot be bound");
  const stored = await sql<{ encrypted_value: unknown }[]>`
    SELECT encrypted_value FROM connections WHERE connection_id = ${connection.metadata.id}
  `;
  assert.equal(stored[0]?.encrypted_value, null, "a value waiting to be provisioned is discarded at once");
});

test("a delegated subject disconnects their own account while only the owner disconnects someone else's", async () => {
  const { owner, member } = await tenantPeople(tenants.one);
  const otherMember = await signIn(tenants.one);
  const backend = await insertProvisioningBackend(tenants.one, [{
    kind: "tracker",
    modes: ["delegated"],
    secretFields: ["clientId", "clientSecret"],
    delegatedAuthorization: { owner: "backend", scopes: ["read:work", "read:user", "offline_access"] },
  }]);
  const make = (name: string, subjectRef: string) => create(owner.token, {
    backendId: backend.backendId,
    connectionKind: "tracker",
    name,
    authorization: {
      mode: "delegated",
      subjectRef,
      requestedScopes: ["read:work", "read:user", "offline_access"],
    },
    encryptedValue: envelope("provisioning-key"),
  });
  const own = await make(`disconnect-own-${run}`, member.userId);
  await sql`
    INSERT INTO agent_connections (tenant_id, agent_id, connection_id, created_at)
    VALUES (${tenants.one}, ${`agent-${run}`}, ${own.metadata.id}, ${new Date()})
  `;
  assert.equal((await call(otherMember.token, "DELETE", `/api/v1/connections/${own.metadata.id}`)).status, 403);
  const ownDelete = await call(member.token, "DELETE", `/api/v1/connections/${own.metadata.id}`);
  assert.equal(ownDelete.status, 202, await ownDelete.clone().text());
  assert.equal((await ownDelete.json() as Connection).status.phase, "Revoking");
  const remainingBindings = await sql<Array<{ count: string }>>`
    SELECT count(*)::text AS count FROM agent_connections WHERE connection_id = ${own.metadata.id}
  `;
  assert.equal(remainingBindings[0]?.count, "0", "disconnect removes only this delegated account's agent bindings");

  const managed = await make(`disconnect-managed-${run}`, otherMember.userId);
  const memberList = await (await call(member.token, "GET", "/api/v1/connections")).json() as {
    items: Connection[];
  };
  assert.equal(memberList.items.some((item) => item.metadata.id === own.metadata.id), true);
  assert.equal(memberList.items.some((item) => item.metadata.id === managed.metadata.id), false,
    "a member does not receive another person's delegated row");
  assert.equal((await call(member.token, "GET", `/api/v1/connections/${managed.metadata.id}`)).status, 404,
    "a member cannot read another person's delegated row by ID");
  const ownerList = await (await call(owner.token, "GET", "/api/v1/connections")).json() as {
    items: Connection[];
  };
  assert.equal(ownerList.items.some((item) => item.metadata.id === own.metadata.id), true);
  assert.equal(ownerList.items.some((item) => item.metadata.id === managed.metadata.id), true,
    "the tenant owner receives every delegated row");
  const managedDelete = await call(owner.token, "DELETE", `/api/v1/connections/${managed.metadata.id}`);
  assert.equal(managedDelete.status, 202, await managedDelete.clone().text());
});

test("fresh encrypted app credentials recover only the same failed delegated slot", async () => {
  const { owner, member } = await tenantPeople(tenants.one);
  const backend = await insertProvisioningBackend(tenants.one, [{
    kind: "tracker",
    modes: ["delegated"],
    secretFields: ["clientId", "clientSecret"],
    parameters: [{ name: "cloudId", format: "uuid" }],
    delegatedAuthorization: { owner: "backend", scopes: ["read:work", "read:user", "offline_access"] },
  }]);
  const otherBackend = await insertProvisioningBackend(tenants.one, [{
    kind: "tracker",
    modes: ["delegated"],
    secretFields: ["clientId", "clientSecret"],
    parameters: [{ name: "cloudId", format: "uuid" }],
    delegatedAuthorization: { owner: "backend", scopes: ["read:work", "read:user", "offline_access"] },
  }]);
  const body = {
    backendId: backend.backendId,
    connectionKind: "tracker",
    name: `recover-delegated-${run}`,
    displayName: "Tracker OAuth",
    parameters: { cloudId: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b" },
    authorization: {
      mode: "delegated",
      subjectRef: owner.userId,
      requestedScopes: ["read:work", "read:user", "offline_access"],
    },
    encryptedValue: envelope("provisioning-key"),
  };
  const original = await create(owner.token, body);
  await sql`
    UPDATE connections SET document = jsonb_set(document, '{status,phase}', '"Active"')
    WHERE connection_id = ${original.metadata.id}
  `;
  assert.equal((await call(owner.token, "POST", "/api/v1/connections", body)).status, 409,
    "a connection that is not Failed cannot be recovered");
  await sql`
    UPDATE connections
    SET document = jsonb_set(document, '{status}', ${sql.json({
      observedGeneration: 1, conditions: [{ type: "Authorized", status: "False", reason: "Different account" }], phase: "Failed",
    })}), encrypted_value = NULL
    WHERE connection_id = ${original.metadata.id}
  `;
  assert.equal((await call(owner.token, "POST", "/api/v1/connections", {
    ...body,
    encryptedValue: undefined,
  })).status, 409, "recovery requires a fresh encrypted value");
  assert.equal((await call(owner.token, "POST", "/api/v1/connections", {
    ...body,
    backendId: otherBackend.backendId,
    encryptedValue: envelope("provisioning-key"),
  })).status, 409, "recovery cannot move the slot to another backend");
  assert.equal((await call(owner.token, "POST", "/api/v1/connections", {
    ...body,
    parameters: { cloudId: "4f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b" },
    encryptedValue: envelope("provisioning-key"),
  })).status, 409, "recovery cannot change the slot parameters");
  const differentSubject = await call(owner.token, "POST", "/api/v1/connections", {
    ...body,
    authorization: { ...body.authorization, subjectRef: member.userId },
    encryptedValue: envelope("provisioning-key"),
  });
  assert.equal(differentSubject.status, 409, "recovery cannot change the assigned person");
  const recoveredResponse = await call(owner.token, "POST", "/api/v1/connections", {
    ...body,
    encryptedValue: envelope("provisioning-key"),
  });
  assert.equal(recoveredResponse.status, 201, await recoveredResponse.clone().text());
  const recovered = await recoveredResponse.json() as Connection;
  assert.equal(recovered.metadata.id, original.metadata.id);
  assert.equal(recovered.metadata.generation, (original.metadata.generation ?? 1) + 1);
  assert.equal(recovered.status.phase, "Unverified");
  const stored = await sql<Array<{ encrypted_value: unknown }>>`
    SELECT encrypted_value FROM connections WHERE connection_id = ${original.metadata.id}
  `;
  assert.notEqual(stored[0]?.encrypted_value, null);
});

test("an admin chooses a connection's scopes, and only their syntax is checked", async () => {
  const { owner, member } = await tenantPeople(tenants.one);
  const backend = await insertProvisioningBackend(tenants.one, [{
    kind: "tracker",
    modes: ["service", "delegated"],
    secretFields: ["client_secret"],
    parameters: [{ name: "clientId", format: "text" }],
    defaultScopes: { service: ["work:read"], delegated: ["work:read"] },
    delegatedAuthorization: {
      authorizationEndpoint: "https://provider.example.test/oauth/authorize",
      clientIdParameter: "clientId",
      scopes: ["work:read"],
    },
  }]);
  const body = (name: string, authorization: Record<string, unknown>) => ({
    backendId: backend.backendId,
    connectionKind: "tracker",
    name: `${name}-${run}`,
    parameters: { clientId: "customer-client" },
    authorization,
  });

  // Refused: a scope with a space, a tab or a non-ASCII letter, an empty scope, and a scope listed twice.
  for (const requestedScopes of [["work:read work:write"], ["work:read\t"], ["wörk:read"], [""], ["work:read", "work:read"]]) {
    const refused = await call(owner.token, "POST", "/api/v1/connections",
      body("bad-scopes", { mode: "service", requestedScopes }));
    assert.equal(refused.status, 400, JSON.stringify(requestedScopes));
  }

  // Accepted and kept as given: scopes the backend never suggested, in the admin's order, for either mode, and none.
  const service = await create(owner.token,
    body("service-scopes", { mode: "service", requestedScopes: ["work:write", "admin:everything"] }));
  assert.deepEqual(service.spec.authorization.requestedScopes, ["work:write", "admin:everything"]);
  const none = await create(owner.token, body("no-scopes", { mode: "service", requestedScopes: [] }));
  assert.deepEqual(none.spec.authorization.requestedScopes, []);

  // A delegated connection's consent asks for its own scopes, not the backend's suggestion.
  const delegated = await create(owner.token, body("delegated-scopes", {
    mode: "delegated",
    subjectRef: member.userId,
    requestedScopes: ["work:read", "work:write", "offline_access"],
  }));
  const started = await fetch(`${baseUrl}/api/v1/connections/${delegated.metadata.id}/authorization-requests`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${member.token}`,
      "x-acting-user": String(decodeJwt(member.token).user_id),
      "idempotency-key": `scopes-${run}`,
    },
  });
  assert.equal(started.status, 201, await started.clone().text());
  const { authorizationUrl } = await started.json() as { authorizationUrl: string };
  assert.equal(new URL(authorizationUrl).searchParams.get("scope"), "work:read work:write offline_access");
});

test("the named user starts one PKCE authorization and its backend resolves only encrypted code material", async () => {
  const { owner, member } = await tenantPeople(tenants.one);
  const backend = await insertProvisioningBackend(tenants.one, [{
    kind: "tracker",
    modes: ["delegated"],
    secretFields: ["client_secret"],
    parameters: [{ name: "clientId", format: "text" }],
    delegatedAuthorization: {
      authorizationEndpoint: "https://provider.example.test/oauth/authorize",
      clientIdParameter: "clientId",
      scopes: ["work:read"],
      queryParameters: { audience: "https://api.provider.example.test" },
    },
  }]);
  const connection = await create(owner.token, {
    backendId: backend.backendId,
    connectionKind: "tracker",
    name: `delegated-${run}`,
    parameters: { clientId: "customer-client" },
    authorization: {
      mode: "delegated",
      subjectRef: member.userId,
      requestedScopes: ["work:read"],
    },
  });
  const start = (token: string, idempotencyKey?: string) => fetch(
    `${baseUrl}/api/v1/connections/${connection.metadata.id}/authorization-requests`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "x-acting-user": String(decodeJwt(token).user_id),
        ...(idempotencyKey === undefined ? {} : { "idempotency-key": idempotencyKey }),
      },
    },
  );

  assert.equal((await start(owner.token, `not-subject-${run}`)).status, 403, "the owner is not the delegated subject");
  assert.equal((await start(member.token)).status, 400, "the idempotency key is required");
  const configuredOrigin = apiConfig.publicOrigin;
  delete apiConfig.publicOrigin;
  try {
    assert.equal((await start(member.token, `missing-origin-${run}`)).status, 503,
      "delegated authorization never builds a callback from the request Host header");
  } finally {
    apiConfig.publicOrigin = configuredOrigin;
  }
  const configuredHmacKey = apiConfig.delegatedAuthorizationHmacKey;
  delete apiConfig.delegatedAuthorizationHmacKey;
  try {
    assert.equal((await start(member.token, `missing-hmac-key-${run}`)).status, 503,
      "delegated authorization requires its own HMAC key");
  } finally {
    apiConfig.delegatedAuthorizationHmacKey = configuredHmacKey;
  }
  const first = await start(member.token, `authorize-${run}`);
  assert.equal(first.status, 201, await first.clone().text());
  const accepted = await first.json() as {
    authorizationRequestId: string;
    resourceVersion: string;
    authorizationUrl: string;
    expiresAt: string;
  };
  const replay = await start(member.token, `authorize-${run}`);
  assert.equal(replay.status, 201);
  assert.deepEqual(await replay.json(), accepted, "the same start is replayed byte for byte");

  const authorizationUrl = new URL(accepted.authorizationUrl);
  assert.equal(authorizationUrl.origin + authorizationUrl.pathname, "https://provider.example.test/oauth/authorize");
  assert.equal(authorizationUrl.searchParams.get("response_type"), "code");
  assert.equal(authorizationUrl.searchParams.get("client_id"), "customer-client");
  assert.equal(authorizationUrl.searchParams.get("redirect_uri"), "https://api.example.test/api/v1/oauth/callback");
  assert.equal(authorizationUrl.searchParams.get("scope"), "work:read");
  assert.equal(authorizationUrl.searchParams.get("audience"), "https://api.provider.example.test");
  assert.equal(authorizationUrl.searchParams.get("code_challenge_method"), "S256");
  const challenge = authorizationUrl.searchParams.get("code_challenge");
  const state = authorizationUrl.searchParams.get("state");
  assert.match(challenge ?? "", /^[A-Za-z0-9_-]{43}$/u);
  assert.match(state ?? "", /^[A-Za-z0-9_-]{43,}$/u);
  assert.equal(accepted.authorizationUrl.includes("verifier"), false);
  const storedStart = await sql<Array<{ authorization_url: string; state_digest: Buffer }>>`
    SELECT authorization_url, state_digest FROM connection_authorization_requests
    WHERE authorization_request_id = ${sql.uuid(accepted.authorizationRequestId)}
  `;
  assert.equal(storedStart[0]?.authorization_url.includes(state!), false, "readable callback state is not stored");
  assert.deepEqual(storedStart[0]?.state_digest, createHash("sha256").update(state!).digest());

  assert.equal((await fetch(`${baseUrl}/api/v1/oauth/callback?state=wrong&code=provider-code`, {
    redirect: "manual",
  })).status, 400);
  await sql`
    UPDATE backend_registrations
    SET backend_resource = jsonb_set(
      backend_resource,
      '{spec,encryptionKeys}',
      ${sql.json([{
        keyId: "rotated-key", algorithm: "RSA-OAEP-256", suites: [SUITE], publicKeyJwk: rotatedProvisioningPublicJwk,
      }])}
    )
    WHERE backend_id = ${backend.backendId}
  `;
  const callback = await fetch(`${baseUrl}/api/v1/oauth/callback?${new URLSearchParams({
    state: state!, code: "provider-code",
  })}`, { redirect: "manual" });
  assert.equal(callback.status, 303, await callback.clone().text());
  assert.equal(callback.headers.get("referrer-policy"), "no-referrer");
  await sql`
    UPDATE backend_registrations
    SET backend_resource = jsonb_set(
      backend_resource,
      '{spec,encryptionKeys}',
      ${sql.json([{
        keyId: "provisioning-key", algorithm: "RSA-OAEP-256", suites: [SUITE], publicKeyJwk: provisioningPublicJwk,
      }])}
    )
    WHERE backend_id = ${backend.backendId}
  `;
  const location = new URL(callback.headers.get("location")!, baseUrl);
  assert.equal(location.pathname, "/api/v1/oauth/result");
  assert.equal(location.searchParams.has("code"), false);
  const confirmation = new URLSearchParams(location.hash.slice(1));
  assert.equal(confirmation.get("authorizationRequestId"), accepted.authorizationRequestId);
  assert.match(confirmation.get("confirmationToken") ?? "", /^[A-Za-z0-9_-]{43}$/u);
  const sameCallback = await fetch(`${baseUrl}/api/v1/oauth/callback?${new URLSearchParams({
    state: state!, code: "provider-code",
  })}`, { redirect: "manual" });
  assert.equal(sameCallback.status, 303);
  assert.equal(sameCallback.headers.get("location"), callback.headers.get("location"),
    "an identical provider callback replays the same browser confirmation");
  assert.equal((await fetch(`${baseUrl}/api/v1/oauth/callback?${new URLSearchParams({
    state: state!, code: "changed-code",
  })}`, { redirect: "manual" })).status, 409, "callback replay cannot replace the code");

  const listReady = () => fetch(`${baseUrl}/api/v1/governor/resources?limit=100`, {
    headers: { authorization: `Bearer ${backend.credential}`, ...backend.headers },
  });
  const parked = await listReady();
  assert.equal(parked.status, 200, await parked.clone().text());
  assert.equal((await parked.json() as { items: Array<{ metadata: { id: string } }> }).items.some(
    (item) => item.metadata.id === accepted.authorizationRequestId
  ), false, "a parked provider code is invisible to the Governor before subject confirmation");

  const confirm = (token: string, requestId: string, confirmationToken: string) => fetch(
    `${baseUrl}/api/v1/connections/${connection.metadata.id}/authorization-requests/${requestId}:confirm`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "x-acting-user": String(decodeJwt(token).user_id),
        "content-type": "application/json",
      },
      body: JSON.stringify({ confirmationToken }),
    },
  );
  assert.equal((await confirm(member.token, accepted.authorizationRequestId, "A".repeat(43))).status, 409,
    "a wrong browser confirmation value cannot release the code");
  assert.equal((await confirm(
    member.token,
    accepted.authorizationRequestId,
    confirmation.get("confirmationToken")!,
  )).status, 204);

  const listed = await listReady();
  assert.equal(listed.status, 200, await listed.clone().text());
  const ready = (await listed.json() as { items: Array<{
    kind: string;
    metadata: { id: string; resourceVersion: string };
    spec: { connectionRef?: { id: string }; subjectRef?: string };
    status: { phase?: string };
  }> }).items.find((item) => item.kind === "AuthorizationRequest" && item.metadata.id === accepted.authorizationRequestId);
  assert.ok(ready, "the normal Governor resource list says the authorization code is ready");
  assert.equal(ready.status.phase, "CodeReceived");
  assert.equal(ready.spec.connectionRef?.id, connection.metadata.id);
  assert.equal(ready.spec.subjectRef, member.userId);
  assert.notEqual(ready.metadata.resourceVersion, accepted.resourceVersion);

  const resolve = (credentials: typeof backend, body: unknown) => fetch(
    `${baseUrl}/api/v1/governor/connections/${connection.metadata.id}/authorization-code:resolve`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${credentials.credential}`,
        ...credentials.headers,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    },
  );
  const resolved = await resolve(backend, {
    authorizationRequestId: accepted.authorizationRequestId,
    resourceVersion: ready.metadata.resourceVersion,
  });
  assert.equal(resolved.status, 200, await resolved.clone().text());
  assert.equal(resolved.headers.get("cache-control"), "no-store");
  const materials = await resolved.json() as {
    authorizationRequestId: string;
    connectionId: string;
    subjectRef: string;
    authorizationCode: ReturnType<typeof envelope>;
    pkceVerifier: ReturnType<typeof envelope>;
  };
  assert.equal(materials.authorizationRequestId, accepted.authorizationRequestId);
  assert.equal(materials.connectionId, connection.metadata.id);
  assert.equal(materials.subjectRef, member.userId);
  assert.equal(materials.authorizationCode.recipients[0]?.keyId, "provisioning-key",
    "a key rotation between start and callback cannot split the encrypted verifier and code");
  assert.equal(materials.pkceVerifier.recipients[0]?.keyId, "provisioning-key");
  assert.deepEqual(openAuthorizationMaterial(materials.authorizationCode, connection), { authorizationCode: "provider-code" });
  const { pkceVerifier } = openAuthorizationMaterial(materials.pkceVerifier, connection);
  assert.match(pkceVerifier ?? "", /^[A-Za-z0-9_-]{43,128}$/u);
  assert.equal(createHash("sha256").update(pkceVerifier!).digest("base64url"), challenge);
  assert.notEqual(createHash("sha256").update(`${pkceVerifier}wrong`).digest("base64url"), challenge,
    "a wrong verifier does not match the fixed S256 challenge");
  assert.deepEqual(await (await resolve(backend, {
    authorizationRequestId: accepted.authorizationRequestId,
    resourceVersion: ready.metadata.resourceVersion,
  })).json(), materials, "an identical backend retry gets the same encrypted material");
  assert.equal((await resolve(backend, {
    authorizationRequestId: accepted.authorizationRequestId,
    resourceVersion: accepted.resourceVersion,
  })).status, 409);

  const otherBackend = await insertProvisioningBackend(tenants.one);
  assert.equal((await resolve(otherBackend, {
    authorizationRequestId: accepted.authorizationRequestId,
    resourceVersion: ready.metadata.resourceVersion,
  })).status, 404, "another backend cannot resolve the request");

  const wrongBrowserStart = await start(member.token, `authorize-wrong-browser-${run}`);
  assert.equal(wrongBrowserStart.status, 201);
  const wrongBrowser = await wrongBrowserStart.json() as typeof accepted;
  const wrongBrowserCallback = await fetch(`${baseUrl}/api/v1/oauth/callback?${new URLSearchParams({
    state: new URL(wrongBrowser.authorizationUrl).searchParams.get("state")!, code: "other-user-code",
  })}`, { redirect: "manual" });
  assert.equal(wrongBrowserCallback.status, 303);
  const wrongBrowserConfirmation = new URLSearchParams(
    new URL(wrongBrowserCallback.headers.get("location")!, baseUrl).hash.slice(1),
  );
  assert.equal((await confirm(
    owner.token,
    wrongBrowser.authorizationRequestId,
    wrongBrowserConfirmation.get("confirmationToken")!,
  )).status, 403, "a callback completed in another signed-in user's browser is refused");
  const refusedBrowser = await sql<Array<{
    phase: string;
    confirmation_digest: Buffer | null;
    pkce_verifier: unknown;
    authorization_code: unknown;
  }>>`
    SELECT phase, confirmation_digest, pkce_verifier, authorization_code
    FROM connection_authorization_requests
    WHERE authorization_request_id = ${sql.uuid(wrongBrowser.authorizationRequestId)}
  `;
  assert.deepEqual(refusedBrowser[0], {
    phase: "cancelled", confirmation_digest: null, pkce_verifier: null, authorization_code: null,
  }, "the wrong browser clears the parked code and verifier");

  const declinedStart = await start(member.token, `authorize-declined-${run}`);
  assert.equal(declinedStart.status, 201);
  const declined = await declinedStart.json() as typeof accepted;
  const declinedCallback = await fetch(`${baseUrl}/api/v1/oauth/callback?${new URLSearchParams({
    state: new URL(declined.authorizationUrl).searchParams.get("state")!, error: "access_denied",
  })}`, { redirect: "manual" });
  assert.equal(declinedCallback.status, 303, await declinedCallback.clone().text());
  const declinedStored = await sql<Array<{ phase: string; pkce_verifier: unknown; authorization_code: unknown }>>`
    SELECT phase, pkce_verifier, authorization_code FROM connection_authorization_requests
    WHERE authorization_request_id = ${sql.uuid(declined.authorizationRequestId)}
  `;
  assert.deepEqual(declinedStored[0], { phase: "cancelled", pkce_verifier: null, authorization_code: null },
    "a provider refusal cancels the request instead of leaving it pending");

  const expiringStart = await start(member.token, `authorize-expiring-${run}`);
  assert.equal(expiringStart.status, 201);
  const expiring = await expiringStart.json() as typeof accepted;
  const expiringState = new URL(expiring.authorizationUrl).searchParams.get("state")!;
  const expiringCallback = await fetch(`${baseUrl}/api/v1/oauth/callback?${new URLSearchParams({
    state: expiringState, code: "expiring-code",
  })}`, { redirect: "manual" });
  assert.equal(expiringCallback.status, 303);
  const expiringConfirmation = new URLSearchParams(
    new URL(expiringCallback.headers.get("location")!, baseUrl).hash.slice(1),
  );
  assert.equal((await confirm(
    member.token,
    expiring.authorizationRequestId,
    expiringConfirmation.get("confirmationToken")!,
  )).status, 204);
  const expiringRows = await sql<Array<{ resource_version: string }>>`
    UPDATE connection_authorization_requests
    SET expires_at = ${new Date(Date.now() - 1_000)}
    WHERE authorization_request_id = ${sql.uuid(expiring.authorizationRequestId)}
    RETURNING resource_version
  `;
  assert.equal((await resolve(backend, {
    authorizationRequestId: expiring.authorizationRequestId,
    resourceVersion: expiringRows[0]!.resource_version,
  })).status, 409, "expired material cannot be resolved");
  const expired = await sql<Array<{ phase: string; pkce_verifier: unknown; authorization_code: unknown }>>`
    SELECT phase, pkce_verifier, authorization_code FROM connection_authorization_requests
    WHERE authorization_request_id = ${sql.uuid(expiring.authorizationRequestId)}
  `;
  assert.deepEqual(expired[0], { phase: "cancelled", pkce_verifier: null, authorization_code: null },
    "expiry clears both protected values");

  const active = await fetch(
    `${baseUrl}/api/v1/governor/resources/Connection/${connection.metadata.id}/status`,
    {
      method: "PUT",
      headers: {
        authorization: `Bearer ${backend.credential}`,
        ...backend.headers,
        "x-request-id": randomUUID(),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        updateId: randomUUID(),
        resourceVersion: connection.metadata.resourceVersion,
        status: {
          observedGeneration: 1,
          conditions: [],
          phase: "Active",
          credentialProviderRef: "provider/opaque",
          targetRef: "target/opaque",
        },
      }),
    },
  );
  assert.equal(active.status, 200, await active.clone().text());
  const cleared = await sql<Array<{
    phase: string;
    pkce_verifier: unknown;
    authorization_code: unknown;
    authorization_code_digest: Buffer | null;
  }>>`
    SELECT phase, pkce_verifier, authorization_code, authorization_code_digest
    FROM connection_authorization_requests
    WHERE authorization_request_id = ${sql.uuid(accepted.authorizationRequestId)}
  `;
  assert.deepEqual(cleared[0], {
    phase: "completed",
    pkce_verifier: null,
    authorization_code: null,
    authorization_code_digest: null,
  }, "an active connection keeps no authorization code or PKCE verifier");
  assert.equal((await resolve(backend, {
    authorizationRequestId: accepted.authorizationRequestId,
    resourceVersion: ready.metadata.resourceVersion,
  })).status, 409, "cleared authorization material cannot be resolved again");
});

test("an admin's identity checks decide what backend-owned consent requires, each on by default", async () => {
  const { owner, member } = await tenantPeople(tenants.one);
  const backend = await insertProvisioningBackend(tenants.one, [{
    kind: "vault-system",
    modes: ["service", "delegated"],
    secretFields: ["client_secret"],
    delegatedAuthorization: { owner: "backend", scopes: ["work:read"] },
  }]);
  const body = (name: string, authorization: Record<string, unknown>) => ({
    backendId: backend.backendId,
    connectionKind: "vault-system",
    name: `${name}-${run}`,
    authorization,
  });
  const delegated = (identityChecks?: unknown) => ({
    mode: "delegated",
    subjectRef: member.userId,
    requestedScopes: ["work:read"],
    ...(identityChecks === undefined ? {} : { identityChecks }),
  });

  // Refused: checks on a service connection, a check that isn't true or false, an unknown member, and comparing
  // with the sign-in email while one of the two checks it needs is off.
  for (const [label, authorization] of [
    ["service", { mode: "service", identityChecks: { sameAsSignIn: false } }],
    ["not boolean", delegated({ sameAsSignIn: "no" })],
    ["unknown", delegated({ skipEverything: true })],
    ["no account email", delegated({ accountEmail: false })],
    ["unverified sign-in", delegated({ verifiedSignInEmail: false, sameAsSignIn: true })],
  ] as const) {
    const refused = await call(owner.token, "POST", "/api/v1/connections", body(`bad-checks-${label.replaceAll(" ", "-")}`, authorization));
    assert.equal(refused.status, 400, label);
  }

  const memberClaims = decodeJwt(member.token);
  const unverified = await new SignJWT({
    tenant_id: memberClaims.tenant_id,
    client_id: memberClaims.client_id,
    user_id: member.userId,
    role: memberClaims.role,
    email: String(memberClaims.email),
    email_verified: false,
  })
    .setProtectedHeader({ alg: "ES256", kid: "token-key-one" })
    .setIssuer("https://api.example.test")
    .setAudience("portal-audience")
    .setSubject(member.userId)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(createPrivateKey(readFileSync(tokenKeyFile)));
  const start = async (connectionId: string, token: string, key: string) => fetch(
    `${baseUrl}/api/v1/connections/${connectionId}/authorization-requests`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "x-acting-user": member.userId, "idempotency-key": key },
    },
  );
  const pendingRequest = async (requestId: string) => (await (await fetch(`${baseUrl}/api/v1/governor/resources?limit=100`, {
    headers: { authorization: `Bearer ${backend.credential}`, ...backend.headers },
  })).json() as { items: Array<{ metadata: { id: string }; spec: { subjectEmail?: string; identityChecks?: unknown } }> })
    .items.find((item) => item.metadata.id === requestId);

  // By default every check is on: an unverified sign-in email cannot start consent.
  const checked = await create(owner.token, body("checks-default", delegated()));
  assert.equal(checked.spec.authorization.identityChecks, undefined);
  assert.equal((await start(checked.metadata.id, unverified, `checks-default-${run}`)).status, 403);

  // With the comparison and the verified sign-in check off, it starts, and the backend receives no email.
  const relaxed = await create(owner.token, body("checks-relaxed", delegated({ sameAsSignIn: false, verifiedSignInEmail: false })));
  assert.deepEqual(relaxed.spec.authorization.identityChecks, { sameAsSignIn: false, verifiedSignInEmail: false });
  const started = await start(relaxed.metadata.id, unverified, `checks-relaxed-${run}`);
  assert.equal(started.status, 201, await started.clone().text());
  const { authorizationRequestId } = await started.json() as { authorizationRequestId: string };
  const pending = await pendingRequest(authorizationRequestId);
  assert.equal(pending?.spec.subjectEmail, undefined,
    "nothing compares accounts, so the sign-in email is not handed to the backend");
  assert.deepEqual(pending?.spec.identityChecks, { accountEmail: true, sameAsSignIn: false, verifiedSignInEmail: false },
    "the backend receives exactly the checks applied, to hold consent to them");
});

test("a vault backend owns consent while HyperShell binds confirmation to the same user", async (t) => {
  const logLines: string[] = [];
  t.mock.method(console, "log", (...values: unknown[]) => {
    logLines.push(values.map(String).join(" "));
  });
  t.mock.method(console, "error", (...values: unknown[]) => {
    logLines.push(values.map(String).join(" "));
  });
  const { owner, member } = await tenantPeople(tenants.one);
  const backend = await insertProvisioningBackend(tenants.one, [{
    kind: "vault-system",
    modes: ["delegated"],
    delegatedAuthorization: { owner: "backend", scopes: ["work:read"] },
  }]);
  const connection = await create(owner.token, {
    backendId: backend.backendId,
    connectionKind: "vault-system",
    name: `vault-delegated-${run}`,
    authorization: {
      mode: "delegated",
      subjectRef: member.userId,
      requestedScopes: ["work:read"],
    },
  });
  const start = (token: string, key: string) => fetch(
    `${baseUrl}/api/v1/connections/${connection.metadata.id}/authorization-requests`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "x-acting-user": String(decodeJwt(token).user_id),
        "idempotency-key": key,
      },
    },
  );
  const memberClaims = decodeJwt(member.token);
  const tokenWithoutVerifiedEmail = async (email: string | undefined, verified: boolean | undefined) => new SignJWT({
    tenant_id: memberClaims.tenant_id,
    client_id: memberClaims.client_id,
    user_id: member.userId,
    role: memberClaims.role,
    ...(email === undefined ? {} : { email }),
    ...(verified === undefined ? {} : { email_verified: verified }),
  })
    .setProtectedHeader({ alg: "ES256", kid: "token-key-one" })
    .setIssuer("https://api.example.test")
    .setAudience("portal-audience")
    .setSubject(member.userId)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(createPrivateKey(readFileSync(tokenKeyFile)));
  assert.equal((await start(owner.token, `vault-wrong-user-${run}`)).status, 403,
    "a user other than the named subject cannot start consent");
  assert.equal((await start(
    await tokenWithoutVerifiedEmail(String(memberClaims.email), false),
    `vault-unverified-email-${run}`,
  )).status, 403, "an unverified HyperShell email cannot start backend-owned consent");
  assert.equal((await start(
    await tokenWithoutVerifiedEmail(undefined, undefined),
    `vault-missing-email-${run}`,
  )).status, 403, "a missing HyperShell email cannot start backend-owned consent");
  const started = await start(member.token, `vault-${run}`);
  assert.equal(started.status, 201, await started.clone().text());
  const accepted = await started.json() as {
    authorizationRequestId: string;
    resourceVersion: string;
    authorizationUrl?: string;
    expiresAt: string;
  };
  assert.equal(accepted.authorizationUrl, undefined, "the API does not invent or proxy a provider URL");
  assert.deepEqual(await (await start(member.token, `vault-${run}`)).json(), accepted,
    "a start retry returns the same pending request");

  const list = () => fetch(`${baseUrl}/api/v1/governor/resources?limit=100`, {
    headers: { authorization: `Bearer ${backend.credential}`, ...backend.headers },
  });
  const pending = (await (await list()).json() as { items: Array<{
    kind: string;
    metadata: { id: string; resourceVersion: string };
    spec: { consentOwner?: string; subjectRef?: string; subjectEmail?: string; identityChecks?: unknown };
    status: { phase?: string };
  }> }).items.find((item) => item.metadata.id === accepted.authorizationRequestId);
  assert.equal(pending?.kind, "AuthorizationRequest");
  assert.equal(pending?.spec.consentOwner, "backend");
  assert.equal(pending?.spec.subjectRef, member.userId);
  assert.equal(pending?.spec.subjectEmail, decodeJwt(member.token).email,
    "the assigned backend receives only the subject's provider-verified normalized email");
  assert.deepEqual(pending?.spec.identityChecks, { accountEmail: true, sameAsSignIn: true, verifiedSignInEmail: true },
    "by default every check is on, and the backend holds consent to all of them");
  assert.equal(pending?.status.phase, "Pending");

  const report = (body: unknown, actor = backend, requestId = accepted.authorizationRequestId) => fetch(
    `${baseUrl}/api/v1/governor/resources/AuthorizationRequest/${requestId}/status`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${actor.credential}`,
      ...actor.headers,
      "x-request-id": randomUUID(),
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    },
  );
  const sensitive = "must-never-enter-hypershell";
  const consentSessionA = "urn:example:consent-session-a";
  const consentSessionB = "urn:example:consent-session-b";
  const authorizationUrl = "https://vault.example.test/authorize";
  assert.equal((await report({
    updateId: randomUUID(),
    resourceVersion: pending!.metadata.resourceVersion,
    status: {
      observedGeneration: 1,
      conditions: [],
      phase: "AwaitingConfirmation",
      authorizationUrl,
      sessionUri: consentSessionA,
      accessToken: sensitive,
    },
  })).status, 400, "the neutral bridge refuses token-shaped status fields");
  const statusUpdateId = randomUUID();
  const statusUpdate = {
    updateId: statusUpdateId,
    resourceVersion: pending!.metadata.resourceVersion,
    status: {
      observedGeneration: 1,
      conditions: [],
      phase: "AwaitingConfirmation",
      authorizationUrl,
      sessionUri: consentSessionA,
    },
  };
  const otherBackend = await insertProvisioningBackend(tenants.one, [{
    kind: "vault-system",
    modes: ["delegated"],
    delegatedAuthorization: { owner: "backend", scopes: ["work:read"] },
  }]);
  assert.equal((await report(statusUpdate, otherBackend)).status, 404,
    "another backend cannot update the consent session");
  assert.equal((await report({ ...statusUpdate, resourceVersion: randomUUID() })).status, 409,
    "a stale authorization-request version is refused");
  const reported = await report(statusUpdate);
  assert.equal(reported.status, 200, await reported.clone().text());
  const waiting = await reported.json() as {
    metadata: { resourceVersion: string };
    status: { authorizationUrl?: string; sessionUri?: string; phase?: string };
  };
  assert.equal(waiting.status.phase, "AwaitingConfirmation");
  const replayed = await report(statusUpdate);
  assert.equal(replayed.status, 200, await replayed.clone().text());
  assert.deepEqual(await replayed.json(), waiting, "the identical backend update is idempotent");
  assert.equal((await report({
    ...statusUpdate,
    status: { ...statusUpdate.status, sessionUri: "urn:example:different-session" },
  })).status, 409, "an update identity cannot be replayed with another session");

  const read = (token: string) => call(token, "GET",
    `/api/v1/connections/${connection.metadata.id}/authorization-requests/${accepted.authorizationRequestId}`);
  assert.equal((await read(owner.token)).status, 403, "another signed-in user cannot inspect the consent session");
  const subjectRead = await read(member.token);
  assert.equal(subjectRead.status, 200, await subjectRead.clone().text());
  const visibleStatus = (await subjectRead.json() as {
    status: { authorizationUrl?: string; phase?: string; sessionUri?: string };
  }).status;
  assert.equal(visibleStatus.phase, "AwaitingConfirmation");
  assert.equal(visibleStatus.authorizationUrl, authorizationUrl);
  assert.equal(visibleStatus.sessionUri, undefined, "the subject cannot read the consent-session value before return");

  const confirm = (token: string, requestId: string, body: unknown) => call(token, "POST",
    `/api/v1/connections/${connection.metadata.id}/authorization-requests/${requestId}:confirm`, body);
  const secondStarted = await start(member.token, `vault-browser-b-${run}`);
  assert.equal(secondStarted.status, 201, await secondStarted.clone().text());
  const secondAccepted = await secondStarted.json() as typeof accepted;
  const secondPending = (await (await list()).json() as { items: Array<{
    metadata: { id: string; resourceVersion: string };
  }> }).items.find((item) => item.metadata.id === secondAccepted.authorizationRequestId);
  assert.ok(secondPending);
  const secondReported = await report({
    updateId: randomUUID(),
    resourceVersion: secondPending.metadata.resourceVersion,
    status: {
      observedGeneration: 1,
      conditions: [],
      phase: "AwaitingConfirmation",
      authorizationUrl,
      sessionUri: consentSessionB,
    },
  }, backend, secondAccepted.authorizationRequestId);
  assert.equal(secondReported.status, 200, await secondReported.clone().text());
  const otherConnection = await create(owner.token, {
    backendId: backend.backendId,
    connectionKind: "vault-system",
    name: `another-vault-delegated-${run}`,
    authorization: {
      mode: "delegated",
      subjectRef: member.userId,
      requestedScopes: ["work:read"],
    },
  });
  assert.equal((await call(member.token, "GET",
    `/api/v1/connections/${otherConnection.metadata.id}/authorization-requests/${accepted.authorizationRequestId}`)).status,
  404, "another connection cannot inspect the consent session");
  assert.equal((await call(member.token, "POST",
    `/api/v1/connections/${otherConnection.metadata.id}/authorization-requests/${accepted.authorizationRequestId}:confirm`,
    { sessionUri: consentSessionA })).status,
  404, "another connection cannot complete the consent session");
  assert.equal((await confirm(member.token, accepted.authorizationRequestId, {})).status, 400,
    "the subject cannot confirm without the value returned to the consent browser");
  assert.equal((await confirm(member.token, accepted.authorizationRequestId,
    { sessionUri: "urn:example:wrong-session" })).status, 409,
  "a wrong returned consent-session value is refused");
  assert.equal((await confirm(member.token, secondAccepted.authorizationRequestId,
    { sessionUri: consentSessionA })).status, 409,
  "one consent browser cannot confirm another authorization request");
  assert.equal((await confirm(owner.token, accepted.authorizationRequestId, { sessionUri: consentSessionA })).status, 403,
    "only the request's user can confirm it");
  assert.equal((await confirm(member.token, accepted.authorizationRequestId, { sessionUri: consentSessionA })).status, 204);
  assert.equal((await confirm(member.token, accepted.authorizationRequestId, { sessionUri: consentSessionA })).status, 409,
    "confirmation is one-use");

  const confirmed = (await (await list()).json() as { items: Array<{
    metadata: { id: string };
    status: { phase?: string; sessionUri?: string };
  }> }).items.find((item) => item.metadata.id === accepted.authorizationRequestId);
  assert.equal(confirmed?.status.phase, "Confirmed");
  assert.equal(confirmed?.status.sessionUri, consentSessionA);

  const invalidCallback = await fetch(
    `${baseUrl}/api/v1/governor/resources/Connection/${connection.metadata.id}/status`,
    {
      method: "PUT",
      headers: {
        authorization: `Bearer ${backend.credential}`,
        ...backend.headers,
        "x-request-id": randomUUID(),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        updateId: randomUUID(),
        resourceVersion: "1",
        status: {
          observedGeneration: 1,
          conditions: [],
          phase: "Active",
          credentialProviderRef: "provider/opaque",
          authorizationCallbackUrl: "https://user:password@identity.example.test/callback",
          targetRef: "target/opaque",
        },
      }),
    },
  );
  assert.equal(invalidCallback.status, 400, "a credential-bearing callback URL is refused");

  const active = await fetch(
    `${baseUrl}/api/v1/governor/resources/Connection/${connection.metadata.id}/status`,
    {
      method: "PUT",
      headers: {
        authorization: `Bearer ${backend.credential}`,
        ...backend.headers,
        "x-request-id": randomUUID(),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        updateId: randomUUID(),
        resourceVersion: "1",
        status: {
          observedGeneration: 1,
          conditions: [],
          phase: "Active",
          credentialProviderRef: "provider/opaque",
          authorizationCallbackUrl: "https://identity.example.test/oauth/callback/provider-1",
          targetRef: "target/opaque",
        },
      }),
    },
  );
  assert.equal(active.status, 200, await active.clone().text());
  assert.equal((await (await list()).json() as { items: Array<{ metadata: { id: string } }> }).items
    .some((item) => item.metadata.id === accepted.authorizationRequestId), false,
  "the terminal connection transaction removes the completed request from backend work");
  assert.equal((await confirm(member.token, accepted.authorizationRequestId, { sessionUri: consentSessionA })).status, 409,
    "the terminal connection result refuses a replay");

  const stored = await sql<Array<{
    state_digest: Buffer | null;
    confirmation_digest: Buffer | null;
    encryption_key: unknown;
    pkce_verifier: unknown;
    authorization_code: unknown;
    resource: unknown;
  }>>`
    SELECT state_digest, confirmation_digest, encryption_key, pkce_verifier, authorization_code, resource
    FROM connection_authorization_requests
    WHERE authorization_request_id = ${sql.uuid(accepted.authorizationRequestId)}
  `;
  assert.deepEqual({
    state_digest: stored[0]?.state_digest,
    confirmation_digest: stored[0]?.confirmation_digest,
    encryption_key: stored[0]?.encryption_key,
    pkce_verifier: stored[0]?.pkce_verifier,
    authorization_code: stored[0]?.authorization_code,
  }, {
    state_digest: null,
    confirmation_digest: null,
    encryption_key: null,
    pkce_verifier: null,
    authorization_code: null,
  });
  assert.equal(JSON.stringify(stored[0]?.resource).includes(sensitive), false,
    "a refused token-shaped field is absent from storage");

  const expiring = await start(member.token, `vault-expired-${run}`);
  const expiredAccepted = await expiring.json() as typeof accepted;
  await sql`
    UPDATE connection_authorization_requests
    SET expires_at = ${new Date(Date.now() - 1_000)}
    WHERE authorization_request_id = ${sql.uuid(expiredAccepted.authorizationRequestId)}
  `;
  assert.equal((await report({
    ...statusUpdate,
    updateId: randomUUID(),
    resourceVersion: expiredAccepted.resourceVersion,
  }, backend, expiredAccepted.authorizationRequestId)).status, 409,
  "an expired vault session cannot accept a backend update");
  assert.equal((await call(member.token, "POST",
    `/api/v1/connections/${connection.metadata.id}/authorization-requests/${expiredAccepted.authorizationRequestId}:confirm`,
    { sessionUri: consentSessionA })).status,
  409, "an expired vault session cannot be confirmed");

  const logged = logLines.join("\n");
  for (const providerMaterial of [sensitive, authorizationUrl, consentSessionA, consentSessionB]) {
    assert.equal(logged.includes(providerMaterial), false, "provider authorization material reached the log");
  }
});

test("another tenant's connections and agents are not found", async () => {
  const { owner } = await tenantPeople(tenants.one);
  const { owner: otherOwner } = await tenantPeople(tenants.two);
  const backendId = await insertBackend(tenants.one, [`own-agent-${run}`]);
  const otherBackend = await insertBackend(tenants.two, [`their-agent-${run}`]);
  const mine = await create(owner.token, { backendId, connectionKind: "tracker", name: `mine-${run}`, authorization: { mode: "service" } });
  const theirs = await create(otherOwner.token, {
    backendId: otherBackend, connectionKind: "tracker", name: `theirs-${run}`, authorization: { mode: "service" },
  });

  assert.equal((await call(owner.token, "GET", `/api/v1/connections/${theirs.metadata.id}`)).status, 404);
  assert.equal((await call(owner.token, "PUT", `/api/v1/agents/own-agent-${run}/connections/${theirs.metadata.id}`)).status, 404);
  assert.equal((await call(owner.token, "PUT", `/api/v1/agents/their-agent-${run}/connections/${mine.metadata.id}`)).status, 404);
  assert.equal((await call(owner.token, "GET", `/api/v1/agents/their-agent-${run}/connections`)).status, 404);
  const listed = ((await (await call(owner.token, "GET", "/api/v1/connections")).json()) as { items: Connection[] }).items;
  assert.equal(listed.some((item) => item.metadata.id === theirs.metadata.id), false);
});
