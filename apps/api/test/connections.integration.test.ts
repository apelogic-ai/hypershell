import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { createLocalJWKSet, decodeJwt, exportJWK, SignJWT } from "jose";

import { createApiApplication, hashSecret, type ApiApplication } from "../src/api.ts";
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

const run = randomUUID().slice(0, 8);
const tenants = { one: `connections-one-${run}`, two: `connections-two-${run}` };
const clients = Object.values(tenants).map((tenantId) => ({ tenantId, clientId: `${tenantId}-client`, secret: `${tenantId}-secret` }));
const providers: IdentityProvider[] = Object.values(tenants).map((tenantId) => ({
  tenantId,
  providerId: `${tenantId}-idp`,
  issuer: `https://${tenantId}.example.test`,
  audiences: [`${tenantId}-portal`],
  algorithms: ["RS256"],
  claims: { subject: "sub", email: "email", emailVerified: "email_verified" },
  requiredClaims: {},
  emailVerification: "required",
  linkByEmail: true,
}));

let application: ApiApplication;
let baseUrl: string;

before(async () => {
  const jwks = createLocalJWKSet({ keys: [{ ...await exportJWK(providerKey.publicKey), kid: "provider-key" }] });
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
    portalClients: clients.map(({ tenantId, clientId, secret }) => ({ tenantId, clientId, secretDigest: hashSecret(secret) })),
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
  metadata: { id: string };
  spec: { name: string; connectionKind: string; backendRef: { id: string }; authorization: { mode: string; subjectRef?: string }; credentialRef?: string };
  status: { phase?: string };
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

  const triage = await create(owner.token, { backendId, connectionKind: "jira", name: "triage", authorization: { mode: "service" } });
  assert.equal(triage.spec.name, "triage");
  assert.equal(triage.spec.connectionKind, "jira");
  assert.deepEqual(triage.spec.backendRef, { id: backendId });
  assert.deepEqual(triage.spec.authorization, { mode: "service" });
  assert.equal(triage.status.phase, "Unverified");
  assert.equal(triage.spec.credentialRef, undefined, "no credential yet; the backend sets it");

  await create(owner.token, { backendId, connectionKind: "jira", name: "release", authorization: { mode: "service" } });
  await create(owner.token, { backendId, connectionKind: "slack", name: "triage", authorization: { mode: "service" } });
  const duplicate = await call(owner.token, "POST", "/api/v1/connections",
    { backendId, connectionKind: "jira", name: "triage", authorization: { mode: "service" } });
  assert.equal(duplicate.status, 409, "a name is unique per tenant and system");

  const delegated = await create(owner.token, {
    backendId, connectionKind: "github", name: "mine", authorization: { mode: "delegated", subjectRef: owner.userId },
  });
  assert.equal(delegated.spec.authorization.subjectRef, owner.userId);

  const read = await call(owner.token, "GET", `/api/v1/connections/${triage.metadata.id}`);
  assert.equal(read.status, 200);
  assert.deepEqual(await read.json(), triage);
  const list = await call(owner.token, "GET", "/api/v1/connections");
  const names = ((await list.json()) as { items: Connection[] }).items.map((item) => `${item.spec.connectionKind}/${item.spec.name}`).sort();
  assert.deepEqual(names, ["github/mine", "jira/release", "jira/triage", "slack/triage"]);
});

test("creating a connection refuses a credential value, wrong authorization, bad slugs and a foreign backend, storing nothing", async () => {
  const { owner, member } = await tenantPeople(tenants.two);
  const { owner: otherOwner } = await tenantPeople(tenants.one);
  const backendId = await insertBackend(tenants.two, []);
  const foreignBackend = await insertBackend(tenants.one, []);
  const body = { backendId, connectionKind: "jira", name: "triage", authorization: { mode: "service" } };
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
    [{ ...body, connectionKind: "Jira" }, 400],
    [{ ...body, connectionKind: "jira cloud" }, 400],
    [{ ...body, connectionKind: "jira-" }, 400],
    [{ ...body, connectionKind: "" }, 400],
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

test("an agent uses exactly the connections bound to it: no default, never another agent's", async () => {
  const { owner, member } = await tenantPeople(tenants.one);
  const backendId = await insertBackend(tenants.one, [`triage-agent-${run}`, `release-agent-${run}`, `idle-agent-${run}`]);
  const otherBackend = await insertBackend(tenants.one, [`elsewhere-agent-${run}`]);
  const service = (name: string) => ({ backendId, connectionKind: "jira", name, authorization: { mode: "service" } });
  const a = await create(owner.token, service(`a-${run}`));
  const b = await create(owner.token, service(`b-${run}`));

  assert.deepEqual(await agentConnections(owner.token, `idle-agent-${run}`), [], "an unbound agent has no connection");

  const bind = (agent: string, id: string, token = owner.token) => call(token, "PUT", `/api/v1/agents/${agent}/connections/${id}`);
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
  const connection = await create(owner.token, { backendId, connectionKind: "jira", name: `revoked-${run}`, authorization: { mode: "service" } });
  const bound = await create(owner.token, { backendId, connectionKind: "jira", name: `revoked-bound-${run}`, authorization: { mode: "service" } });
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

test("another tenant's connections and agents are not found", async () => {
  const { owner } = await tenantPeople(tenants.one);
  const { owner: otherOwner } = await tenantPeople(tenants.two);
  const backendId = await insertBackend(tenants.one, [`own-agent-${run}`]);
  const otherBackend = await insertBackend(tenants.two, [`their-agent-${run}`]);
  const mine = await create(owner.token, { backendId, connectionKind: "jira", name: `mine-${run}`, authorization: { mode: "service" } });
  const theirs = await create(otherOwner.token, {
    backendId: otherBackend, connectionKind: "jira", name: `theirs-${run}`, authorization: { mode: "service" },
  });

  assert.equal((await call(owner.token, "GET", `/api/v1/connections/${theirs.metadata.id}`)).status, 404);
  assert.equal((await call(owner.token, "PUT", `/api/v1/agents/own-agent-${run}/connections/${theirs.metadata.id}`)).status, 404);
  assert.equal((await call(owner.token, "PUT", `/api/v1/agents/their-agent-${run}/connections/${mine.metadata.id}`)).status, 404);
  assert.equal((await call(owner.token, "GET", `/api/v1/agents/their-agent-${run}/connections`)).status, 404);
  const listed = ((await (await call(owner.token, "GET", "/api/v1/connections")).json()) as { items: Connection[] }).items;
  assert.equal(listed.some((item) => item.metadata.id === theirs.metadata.id), false);
});
