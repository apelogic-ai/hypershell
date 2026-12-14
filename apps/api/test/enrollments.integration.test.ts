import assert from "node:assert/strict";
import { constants, generateKeyPairSync, privateDecrypt, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { createLocalJWKSet, decodeJwt, exportJWK, SignJWT } from "jose";

import {
  createApiApplication,
  hashSecret,
  migrateDatabase,
  type ApiApplication,
  type RegistrationRequest,
  type RegistrationResponse,
} from "../src/api.ts";
import type { IdentityProvider } from "../src/identity.ts";
import {
  integrationApiDatabase,
  integrationDatabase as sql,
  integrationDatabaseConfiguration,
} from "./integration-database.ts";

const keyDirectory = mkdtempSync(join(tmpdir(), "hypershell-enrollments-"));
const authorityKeyFile = join(keyDirectory, "authority.pem");
const tokenKeyFile = join(keyDirectory, "token.pem");
writeFileSync(
  authorityKeyFile,
  generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }),
  { mode: 0o600 },
);
writeFileSync(
  tokenKeyFile,
  generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "pem", type: "pkcs8" }),
  { mode: 0o600 },
);
const providerKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const backendKey = generateKeyPairSync("rsa", { modulusLength: 2048 });

// Fresh tenants per run, so "first sign-in" is deterministic on a reused database.
const run = randomUUID().slice(0, 8);
const tenants = {
  one: `enrollment-one-${run}`,
  two: `enrollment-two-${run}`,
  race: `enrollment-race-${run}`,
};
const clients = Object.values(tenants).map((tenantId) => ({
  tenantId,
  clientId: `${tenantId}-client`,
  secret: `${tenantId}-secret`,
}));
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

before(async () => {
  const jwks = createLocalJWKSet({
    keys: [{ ...await exportJWK(providerKey.publicKey), kid: "provider-key" }],
  });
  application = createApiApplication({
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
    portalClients: clients.map(({ tenantId, clientId, secret }) => ({
      tenantId,
      clientId,
      secretDigest: hashSecret(secret),
    })),
    portalTokenAudience: "portal-audience",
    portalTokenValidForSeconds: 300,
    publicOrigin: "https://api.example.test",
    trustedIdentityProviders: providers,
    userTokenValidForSeconds: 300,
    identityProviderKeys: () => jwks,
    enrollmentTokenValidForSeconds: 900,
  });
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

function clientFor(tenantId: string) {
  return clients.find((client) => client.tenantId === tenantId)!;
}

async function idToken(tenantId: string, subject: string): Promise<string> {
  const { issuer, audiences } = providers.find((provider) => provider.tenantId === tenantId)!;
  return new SignJWT({ email: `${subject}@example.test`, email_verified: true })
    .setProtectedHeader({ alg: "RS256", kid: "provider-key" })
    .setIssuer(issuer)
    .setAudience(audiences[0]!)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(providerKey.privateKey);
}

async function signIn(tenantId: string, subject: string = randomUUID()): Promise<{ token: string; userId: string }> {
  const client = clientFor(tenantId);
  const response = await fetch(`${baseUrl}/api/v1/auth/token`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${client.clientId}:${client.secret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: await idToken(tenantId, subject),
      subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
    }).toString(),
  });
  assert.equal(response.status, 200);
  const { access_token: token } = await response.json() as { access_token: string };
  return { token, userId: String(decodeJwt(token).user_id) };
}

async function serviceToken(tenantId: string): Promise<string> {
  const client = clientFor(tenantId);
  const response = await fetch(`${baseUrl}/api/v1/auth/token`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${client.clientId}:${client.secret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  assert.equal(response.status, 200);
  return (await response.json() as { access_token: string }).access_token;
}

// A user token names its own user in X-Acting-User unless a test overrides it.
function actingUserFor(token: string, actingUser?: string): string {
  return actingUser ?? String(decodeJwt(token).user_id);
}

function createEnrollment(token: string, actingUser?: string): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/enrollments`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "x-acting-user": actingUserFor(token, actingUser) },
  });
}

function readEnrollment(token: string, enrollmentId: string): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/enrollments/${encodeURIComponent(enrollmentId)}`, {
    headers: { authorization: `Bearer ${token}`, "x-acting-user": actingUserFor(token) },
  });
}

async function listBackends(token: string): Promise<{
  items: unknown[];
  heartbeats?: Array<{ backendId: string; lastHeartbeatAt: string; governorVersion?: string; profile?: string }>;
}> {
  const response = await fetch(`${baseUrl}/api/v1/backends`, {
    headers: { authorization: `Bearer ${token}`, "x-acting-user": actingUserFor(token) },
  });
  assert.equal(response.status, 200);
  return response.json() as Promise<{
    items: unknown[];
    heartbeats?: Array<{ backendId: string; lastHeartbeatAt: string; governorVersion?: string; profile?: string }>;
  }>;
}

async function owners(tenantId: string): Promise<string[]> {
  const rows = await sql<Array<{ user_id: string }>>`
    SELECT user_id FROM tenant_owners WHERE tenant_id = ${tenantId}
  `;
  return rows.map((row) => row.user_id);
}

function registrationRequest(): RegistrationRequest {
  return {
    instanceId: randomUUID(),
    leaseGeneration: "1",
    governorVersion: "1.0.0",
    supportedProtocolVersions: ["1"],
    supportedResourceApiVersions: ["v0"],
    capabilities: {
      supportedFeatures: ["registration"],
      driver: { interfaceVersion: "v0", kind: "test-driver", version: "1.0.0" },
      runtimeAdapters: [],
      connectionKinds: [],
      webhookSources: [],
      toolEnforcement: { kind: "runtime" },
      runtimeContainment: {
        description: "Runs in an isolated runtime.",
        controls: [{ kind: "isolation", description: "Separates each run." }],
      },
      modelGateway: { kind: "runtime-gateway", spendLevel: "observed" },
    },
    backendEncryptionKeys: [{
      keyId: "registration-key",
      algorithm: "RSA-OAEP-256",
      publicKeyJwk: backendKey.publicKey.export({ format: "jwk" }) as Record<string, never>,
    }],
  };
}

function register(code: string, request: RegistrationRequest): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/governor/registration`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${code}`,
      "content-type": "application/json",
      "x-request-id": randomUUID(),
    },
    body: JSON.stringify(request),
  });
}

function governorHeaders(response: RegistrationResponse): Record<string, string> {
  const credential = privateDecrypt(
    { key: backendKey.privateKey, oaepHash: "sha256", padding: constants.RSA_PKCS1_OAEP_PADDING },
    Buffer.from(response.backendCredential!.material!.ciphertext!, "base64url"),
  ).toString("utf8");
  return {
    authorization: `Bearer ${credential}`,
    "x-governor-session": response.sessionId ?? "",
    "x-governor-lease-generation": response.leaseGeneration ?? "",
    "x-request-id": randomUUID(),
  };
}

test("the first verified user to sign in owns the tenant and later users do not", async () => {
  const first = await signIn(tenants.one);
  const second = await signIn(tenants.one);

  assert.deepEqual(await owners(tenants.one), [first.userId]);
  assert.notEqual(second.userId, first.userId);

  const again = await signIn(tenants.one);
  assert.deepEqual(await owners(tenants.one), [first.userId], "later sign-ins never move ownership");
  assert.notEqual(again.userId, first.userId);
});

test("migration makes the earliest existing user the owner of a tenant that has none", async () => {
  const existing = `enrollment-existing-${run}`;
  const owned = `enrollment-owned-${run}`;
  const [earliest, later, ownedFirst, ownedOwner] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  await sql`
    INSERT INTO end_users (user_id, tenant_id, link_email, created_at) VALUES
      (${sql.uuid(later)}, ${existing}, NULL, ${new Date("2026-01-02T00:00:00Z")}),
      (${sql.uuid(earliest)}, ${existing}, NULL, ${new Date("2026-01-01T00:00:00Z")}),
      (${sql.uuid(ownedFirst)}, ${owned}, NULL, ${new Date("2026-01-01T00:00:00Z")}),
      (${sql.uuid(ownedOwner)}, ${owned}, NULL, ${new Date("2026-01-03T00:00:00Z")})
  `;
  await sql`
    INSERT INTO tenant_owners (tenant_id, user_id, created_at)
    VALUES (${owned}, ${sql.uuid(ownedOwner)}, ${new Date()})
  `;

  await migrateDatabase(integrationDatabaseConfiguration);
  assert.deepEqual(await owners(existing), [earliest]);
  assert.deepEqual(await owners(owned), [ownedOwner], "an existing owner is never replaced");

  await migrateDatabase(integrationDatabaseConfiguration);
  assert.deepEqual(await owners(existing), [earliest], "re-running the migration changes nothing");
});

test("concurrent first sign-ins to a new tenant yield exactly one owner", async () => {
  const users = await Promise.all(Array.from({ length: 6 }, () => signIn(tenants.race)));
  const owner = await owners(tenants.race);

  assert.equal(owner.length, 1);
  assert.ok(users.some((user) => user.userId === owner[0]));
});

test("only the tenant owner can start an enrollment", async () => {
  const [owner] = await owners(tenants.one);
  assert.ok(owner, "the first test made an owner");
  const other = await signIn(tenants.one);

  const refused = await createEnrollment(other.token);
  assert.equal(refused.status, 403);
  assert.equal((await refused.json() as { code: string }).code, "PERMISSION_DENIED");

  const namingOwner = await createEnrollment(other.token, owner);
  assert.equal(namingOwner.status, 403, "X-Acting-User never grants ownership");

  const service = await createEnrollment(await serviceToken(tenants.one), owner);
  assert.equal(service.status, 403, "a service token without a signed-in user is not an owner");

  const unauthenticated = await fetch(`${baseUrl}/api/v1/enrollments`, { method: "POST" });
  assert.equal(unauthenticated.status, 401);
});

test("an owner's enrollment code registers a Governor and its status follows the backend", async () => {
  const owner = await signIn(tenants.two);
  assert.deepEqual(await owners(tenants.two), [owner.userId]);

  const created = await createEnrollment(owner.token);
  assert.equal(created.status, 201);
  assert.equal(created.headers.get("cache-control"), "no-store");
  const enrollment = await created.json() as { enrollmentId: string; code: string; expiresAt: string };
  assert.match(enrollment.code, /^[^.]+\.[^.]+$/);
  assert.equal(enrollment.code.split(".")[0], enrollment.enrollmentId);
  const lifetime = Date.parse(enrollment.expiresAt) - Date.now();
  assert.ok(lifetime > 800_000 && lifetime <= 900_000, "the configured lifetime applies");

  const pending = await readEnrollment(owner.token, enrollment.enrollmentId);
  assert.equal(pending.status, 200);
  const pendingBody = await pending.json() as Record<string, unknown>;
  assert.equal(pendingBody.state, "pending");
  assert.equal(pendingBody.backend, undefined);
  assert.ok(!JSON.stringify(pendingBody).includes(enrollment.code.split(".")[1]!), "the code is shown once");

  const request = registrationRequest();
  const registered = await register(enrollment.code, request);
  assert.equal(registered.status, 200);
  const registration = await registered.json() as RegistrationResponse;

  const afterRegistration = await (await readEnrollment(owner.token, enrollment.enrollmentId)).json() as {
    state: string;
    backend: { id: string; registeredAt: string; lastHeartbeatAt?: string; inventoryReportedAt?: string };
  };
  assert.equal(afterRegistration.state, "registered");
  assert.equal(afterRegistration.backend.id, registration.backendId);
  assert.equal(afterRegistration.backend.lastHeartbeatAt, undefined);
  const listBeforeHeartbeat = await listBackends(owner.token);
  assert.equal(
    listBeforeHeartbeat.heartbeats?.find((item) => item.backendId === registration.backendId),
    undefined,
    "no heartbeat is listed before the first one",
  );

  await new Promise((resolve) => setTimeout(resolve, 5));
  const heartbeat = await fetch(`${baseUrl}/api/v1/governor/heartbeat`, {
    method: "PUT",
    headers: governorHeaders(registration),
  });
  assert.equal(heartbeat.status, 200);
  const online = await (await readEnrollment(owner.token, enrollment.enrollmentId)).json() as {
    state: string;
    backend: { lastHeartbeatAt?: string };
  };
  assert.equal(online.state, "online");
  assert.ok(online.backend.lastHeartbeatAt);
  const listAfterHeartbeat = await listBackends(owner.token);
  assert.deepEqual(
    listAfterHeartbeat.heartbeats?.find((item) => item.backendId === registration.backendId),
    { backendId: registration.backendId, lastHeartbeatAt: online.backend.lastHeartbeatAt },
    "the backend list reports the same last heartbeat",
  );

  const reporting = await fetch(`${baseUrl}/api/v1/governor/heartbeat`, {
    method: "PUT",
    headers: { ...governorHeaders(registration), "content-type": "application/json" },
    body: JSON.stringify({ governorVersion: "0.1.4", profile: "discovery" }),
  });
  assert.equal(reporting.status, 200);
  const reported = (await listBackends(owner.token)).heartbeats?.find((item) => item.backendId === registration.backendId);
  assert.equal(reported?.governorVersion, "0.1.4", "the backend list reports the Governor version");
  assert.equal(reported?.profile, "discovery", "the backend list reports the install profile");

  const inventory = await fetch(`${baseUrl}/api/v1/governor/inventory`, {
    method: "PUT",
    headers: { ...governorHeaders(registration), "content-type": "application/json" },
    body: JSON.stringify({
      inventory: { runtimes: [], gateways: [], policyEngines: [], workloadIdentities: [], findings: [] },
    }),
  });
  assert.equal(inventory.status, 204);
  const discovered = await (await readEnrollment(owner.token, enrollment.enrollmentId)).json() as {
    state: string;
    backend: { inventoryReportedAt?: string };
  };
  assert.equal(discovered.state, "discovered");
  assert.ok(discovered.backend.inventoryReportedAt);

  const reused = await register(enrollment.code, registrationRequest());
  assert.equal(reused.status, 409, "a used code is refused for different registration data");
});

test("an expired code is refused at registration and reported as expired", async () => {
  const ownerSession = await ownerSessionFor(tenants.two);
  const created = await createEnrollment(ownerSession);
  assert.equal(created.status, 201);
  const enrollment = await created.json() as { enrollmentId: string; code: string };
  await sql`
    UPDATE enrollment_tokens SET expires_at = ${new Date(Date.now() - 1000)}
    WHERE token_id = ${enrollment.enrollmentId}
  `;

  const status = await (await readEnrollment(ownerSession, enrollment.enrollmentId)).json() as { state: string };
  assert.equal(status.state, "expired");
  const refused = await register(enrollment.code, registrationRequest());
  assert.equal(refused.status, 401);
});

test("another tenant cannot read an enrollment, and unknown enrollments are not found", async () => {
  const ownerSession = await ownerSessionFor(tenants.two);
  const created = await createEnrollment(ownerSession);
  const { enrollmentId } = await created.json() as { enrollmentId: string };

  const foreignOwner = await ownerSessionFor(tenants.one);
  const foreign = await readEnrollment(foreignOwner, enrollmentId);
  assert.equal(foreign.status, 404);
  const unknown = await readEnrollment(ownerSession, `enr_${randomUUID()}`);
  assert.equal(unknown.status, 404);
  const service = await fetch(`${baseUrl}/api/v1/enrollments/${encodeURIComponent(enrollmentId)}`, {
    headers: {
      authorization: `Bearer ${await serviceToken(tenants.two)}`,
      "x-acting-user": "any-user",
    },
  });
  assert.equal(service.status, 403, "status reads need a signed-in user");
});

const ownerSubjects = new Map<string, string>();

async function ownerSessionFor(tenantId: string): Promise<string> {
  const [ownerId] = await owners(tenantId);
  assert.ok(ownerId, `${tenantId} has an owner`);
  const rows = await sql<Array<{ subject: string }>>`
    SELECT subject FROM end_user_identities WHERE tenant_id = ${tenantId} AND user_id::text = ${ownerId}
  `;
  const subject = ownerSubjects.get(tenantId) ?? rows[0]!.subject;
  ownerSubjects.set(tenantId, subject);
  const session = await signIn(tenantId, subject);
  assert.equal(session.userId, ownerId);
  return session.token;
}
