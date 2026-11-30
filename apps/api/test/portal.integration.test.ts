import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { SignJWT } from "jose";
import postgres from "postgres";

import {
  createApiApplication,
  type ApiApplication,
  type BackendResource,
  hashSecret,
} from "../src/api.ts";

const databaseUrl = process.env.TEST_DATABASE_URL ??
  "postgres://postgres:postgres@127.0.0.1:5432/hypershell";
const sql = postgres(databaseUrl, { max: 1 });
const keyDirectory = mkdtempSync(join(tmpdir(), "hypershell-portal-"));
const authorityKeyFile = join(keyDirectory, "authority.pem");
const tokenKeyFile = join(keyDirectory, "token.pem");
const authorityKey = generateKeyPairSync("ed25519").privateKey;
const tokenKey = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
writeFileSync(authorityKeyFile, authorityKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
writeFileSync(tokenKeyFile, tokenKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });

const clients = [
  { tenantId: "tenant-one", clientId: "client-one", secret: "secret-one" },
  { tenantId: "tenant-two", clientId: "client-two", secret: "secret-two" },
];

let application: ApiApplication;
let baseUrl: string;

function backendResource(backendId: string): BackendResource {
  return {
    apiVersion: "v0",
    kind: "Backend",
    metadata: {
      id: backendId,
      generation: 1,
      resourceVersion: randomUUID(),
      createdAt: "2026-11-30T00:00:00.000Z",
      updatedAt: "2026-11-30T00:00:00.000Z",
    },
    spec: {
      displayName: backendId,
      capabilities: {
        supportedFeatures: ["discovery"],
        runtimeContainment: { description: "Test containment.", controls: [] },
        modelGateway: { kind: "test", spendLevel: "observed" },
      },
    },
    status: { observedGeneration: 1, conditions: [] },
  };
}

async function insertBackend(tenantId: string): Promise<{
  backendId: string;
  credential: string;
  sessionId: string;
}> {
  const backendId = randomUUID();
  const credentialId = randomUUID();
  const secret = randomUUID();
  const sessionId = randomUUID();
  const resource = backendResource(backendId);
  await sql`
    INSERT INTO backend_registrations (
      backend_id, tenant_id, instance_id, lease_generation, active_session_id,
      resource_version, backend_resource, created_at, updated_at
    ) VALUES (
      ${backendId}, ${tenantId}, ${randomUUID()}, 1, ${sessionId},
      ${resource.metadata.resourceVersion}, ${sql.json(resource)}, now(), now()
    )
  `;
  await sql`
    INSERT INTO governor_credentials (credential_id, secret_digest, backend_id)
    VALUES (${credentialId}, ${hashSecret(secret)}, ${backendId})
  `;
  return { backendId, credential: `${credentialId}.${secret}`, sessionId };
}

async function accessToken(clientId: string, secret: string): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/auth/token`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
}

async function tokenFor(index: number): Promise<string> {
  const client = clients[index]!;
  const response = await accessToken(client.clientId, client.secret);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json() as { access_token: string; token_type: string; expires_in: number };
  assert.equal(body.token_type, "Bearer");
  assert.equal(body.expires_in, 300);
  return body.access_token;
}

function portalHeaders(token: string, actingUser = "user-one"): Record<string, string> {
  return { authorization: `Bearer ${token}`, "x-acting-user": actingUser };
}

function governorHeaders(backend: { credential: string; sessionId: string }): Record<string, string> {
  return {
    authorization: `Bearer ${backend.credential}`,
    "x-governor-session": backend.sessionId,
    "x-governor-lease-generation": "1",
    "x-request-id": randomUUID(),
  };
}

const inventory = {
  runtimes: [{
    agentRuntimeArn: "arn:example:runtime/agent-one",
    agentRuntimeId: "agent-one",
    agentRuntimeName: "Agent One",
    agentRuntimeVersion: "1",
    status: "READY",
    endpoints: [],
    resourcePolicy: { present: true, callerRestricted: false },
  }],
  gateways: [],
  policyEngines: [],
  workloadIdentities: [],
  findings: [{
    code: "runtime.resource-policy.unrestricted",
    resourceRef: "arn:example:runtime/agent-one",
    evidence: { present: true, callerRestricted: false },
  }],
};

before(async () => {
  application = createApiApplication({
    databaseUrl,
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
    TRUNCATE portal_read_audit, backend_inventories, discovery_status_updates,
             discovery_requests, run_event_batches, run_events, run_admission_attempts,
             runs, authority_status_updates, authority_admission_attempts,
             authority_resources, governor_registration_attempts, governor_credentials,
             backend_registrations, enrollment_tokens
  `;
});

after(async () => {
  await application.close();
  await sql.end();
  rmSync(keyDirectory, { recursive: true });
});

test("refuses an unknown client and a wrong client secret", async () => {
  for (const response of [
    await accessToken("unknown-client", "secret-one"),
    await accessToken("client-one", "wrong-secret"),
  ]) {
    assert.equal(response.status, 401);
    assert.equal((await response.json() as { code: string }).code, "AUTHENTICATION_FAILED");
  }
});

test("refuses expired access tokens and portal reads without an acting user", async () => {
  const expired = await new SignJWT({ tenant_id: "tenant-one", client_id: "client-one" })
    .setProtectedHeader({ alg: "ES256", kid: "token-key-one", typ: "JWT" })
    .setIssuer(baseUrl)
    .setAudience("portal-audience")
    .setIssuedAt(1)
    .setExpirationTime(2)
    .sign(tokenKey);
  const expiredResponse = await fetch(`${baseUrl}/api/v1/backends`, {
    headers: portalHeaders(expired),
  });
  assert.equal(expiredResponse.status, 401);

  const missingUser = await fetch(`${baseUrl}/api/v1/backends`, {
    headers: { authorization: `Bearer ${await tokenFor(0)}` },
  });
  assert.equal(missingUser.status, 400);
  assert.equal((await missingUser.json() as { code: string }).code, "INVALID_REQUEST");
});

test("refuses a valid run token on a portal route", async () => {
  const now = Math.floor(Date.now() / 1000);
  const runToken = await new SignJWT({ run: randomUUID(), envelope: randomUUID() })
    .setProtectedHeader({ alg: "ES256", kid: "token-key-one", typ: "JWT" })
    .setIssuer(baseUrl)
    .setAudience("gateway-audience")
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(tokenKey);
  const response = await fetch(`${baseUrl}/api/v1/backends`, {
    headers: portalHeaders(runToken),
  });
  assert.equal(response.status, 401);
  assert.equal((await response.json() as { code: string }).code, "AUTHENTICATION_FAILED");
});

test("keeps backend inventory and agent reads inside the credential tenant", async () => {
  const first = await insertBackend("tenant-one");
  const second = await insertBackend("tenant-two");
  const firstToken = await tokenFor(0);
  const secondToken = await tokenFor(1);

  const report = await fetch(`${baseUrl}/api/v1/governor/inventory`, {
    method: "PUT",
    headers: { ...governorHeaders(first), "content-type": "application/json" },
    body: JSON.stringify({ inventory }),
  });
  assert.equal(report.status, 204);

  const agents = await fetch(`${baseUrl}/api/v1/agents`, { headers: portalHeaders(firstToken) });
  assert.equal(agents.status, 200);
  assert.deepEqual((await agents.json() as { items: unknown[] }).items, inventory.runtimes);

  const detail = await fetch(`${baseUrl}/api/v1/agents/agent-one`, {
    headers: portalHeaders(firstToken),
  });
  assert.equal(detail.status, 200);
  assert.deepEqual(await detail.json(), inventory);

  const hiddenAgent = await fetch(`${baseUrl}/api/v1/agents/agent-one`, {
    headers: portalHeaders(secondToken),
  });
  assert.equal(hiddenAgent.status, 404);

  const backends = await fetch(`${baseUrl}/api/v1/backends`, {
    headers: portalHeaders(firstToken),
  });
  assert.equal(backends.status, 200);
  const backendList = await backends.json() as { items: BackendResource[]; inventories: unknown[] };
  assert.deepEqual(backendList.items.map((item) => item.metadata.id), [first.backendId]);
  assert.equal(backendList.inventories.length, 1);

  const foreignRequest = await fetch(
    `${baseUrl}/api/v1/backends/${second.backendId}/discovery-requests`,
    { method: "POST", headers: portalHeaders(firstToken) },
  );
  assert.equal(foreignRequest.status, 404);

  const audits = await sql<{ acting_user: string; operation: string }[]>`
    SELECT acting_user, operation FROM portal_read_audit ORDER BY created_at
  `;
  assert.ok(audits.some((row) => row.acting_user === "user-one" && row.operation === "agents.list"));
});

test("runs a tenant-scoped discovery request through Governor inventory and status operations", async () => {
  const backend = await insertBackend("tenant-one");
  const otherBackend = await insertBackend("tenant-two");
  const token = await tokenFor(0);

  const accepted = await fetch(
    `${baseUrl}/api/v1/backends/${backend.backendId}/discovery-requests`,
    { method: "POST", headers: portalHeaders(token) },
  );
  assert.equal(accepted.status, 202);
  const acceptedBody = await accepted.json() as { requestId: string; status: string };
  assert.equal(acceptedBody.status, "pending");

  const listed = await fetch(`${baseUrl}/api/v1/governor/resources?limit=100`, {
    headers: governorHeaders(backend),
  });
  assert.equal(listed.status, 200);
  const list = await listed.json() as { apiVersion: string; items: Array<{ kind: string; metadata: { id: string } }> };
  assert.equal(list.apiVersion, "v0");
  assert.deepEqual(list.items.map((item) => [item.kind, item.metadata.id]), [
    ["DiscoveryRequest", acceptedBody.requestId],
  ]);

  const read = await fetch(
    `${baseUrl}/api/v1/governor/resources/DiscoveryRequest/${acceptedBody.requestId}`,
    { headers: governorHeaders(backend) },
  );
  assert.equal(read.status, 200);

  const foreignReport = await fetch(`${baseUrl}/api/v1/governor/inventory`, {
    method: "PUT",
    headers: { ...governorHeaders(otherBackend), "content-type": "application/json" },
    body: JSON.stringify({ requestId: acceptedBody.requestId, inventory }),
  });
  assert.equal(foreignReport.status, 404);

  const report = await fetch(`${baseUrl}/api/v1/governor/inventory`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify({ requestId: acceptedBody.requestId, inventory }),
  });
  assert.equal(report.status, 204);

  const requestRows = await sql<{ resource_version: string }[]>`
    SELECT resource_version FROM discovery_requests WHERE request_id = ${acceptedBody.requestId}
  `;
  const completed = await fetch(
    `${baseUrl}/api/v1/governor/resources/DiscoveryRequest/${acceptedBody.requestId}/status`,
    {
      method: "PUT",
      headers: { ...governorHeaders(backend), "content-type": "application/json" },
      body: JSON.stringify({
        updateId: randomUUID(),
        resourceVersion: requestRows[0]?.resource_version,
        status: {
          observedGeneration: 1,
          phase: "done",
          inventoryReportedAt: "2026-11-30T00:00:00.000Z",
        },
      }),
    },
  );
  assert.equal(completed.status, 200);

  const view = await fetch(
    `${baseUrl}/api/v1/backends/${backend.backendId}/discovery-requests/${acceptedBody.requestId}`,
    { headers: portalHeaders(token) },
  );
  assert.equal(view.status, 200);
  assert.equal((await view.json() as { status: string }).status, "done");

  const hiddenView = await fetch(
    `${baseUrl}/api/v1/backends/${backend.backendId}/discovery-requests/${acceptedBody.requestId}`,
    { headers: portalHeaders(await tokenFor(1)) },
  );
  assert.equal(hiddenView.status, 404);

  const repeatedReport = await fetch(`${baseUrl}/api/v1/governor/inventory`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify({ requestId: acceptedBody.requestId, inventory }),
  });
  assert.equal(repeatedReport.status, 409);

  const unknownReport = await fetch(`${baseUrl}/api/v1/governor/inventory`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify({ requestId: randomUUID(), inventory }),
  });
  assert.equal(unknownReport.status, 404);
});
