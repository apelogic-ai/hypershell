import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, randomUUID, verify } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { SignJWT } from "jose";
import canonicalize from "canonicalize";

import {
  createApiApplication,
  hashSecret,
  type ApiApplication,
  type BackendResource,
} from "../src/api.ts";
import { integrationApiDatabase, integrationDatabase as sql } from "./integration-database.ts";

const keyDirectory = mkdtempSync(join(tmpdir(), "hypershell-held-runs-"));
const authorityKeyFile = join(keyDirectory, "authority.pem");
const tokenKeyFile = join(keyDirectory, "token.pem");
const authorityKey = generateKeyPairSync("ed25519").privateKey;
const tokenKey = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
const publicOrigin = "https://api.example.test";

writeFileSync(authorityKeyFile, authorityKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
writeFileSync(tokenKeyFile, tokenKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });

const tenants = {
  first: { tenantId: "tenant-one", clientId: "client-one", secret: "secret-one" },
  second: { tenantId: "tenant-two", clientId: "client-two", secret: "secret-two" },
};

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
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    spec: {
      displayName: backendId,
      capabilities: {
        supportedFeatures: [],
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

async function insertUser(tenantId: string): Promise<string> {
  const userId = randomUUID();
  await sql`
    INSERT INTO end_users (user_id, tenant_id, created_at)
    VALUES (${sql.uuid(userId)}, ${tenantId}, now())
  `;
  return userId;
}

function governorHeaders(backend: { credential: string; sessionId: string }): Record<string, string> {
  return {
    authorization: `Bearer ${backend.credential}`,
    "content-type": "application/json",
    "x-governor-session": backend.sessionId,
    "x-governor-lease-generation": "1",
    "x-request-id": randomUUID(),
  };
}

async function userToken(tenant: typeof tenants.first, userId: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ tenant_id: tenant.tenantId, client_id: tenant.clientId, user_id: userId })
    .setProtectedHeader({ alg: "ES256", kid: "token-key-one", typ: "JWT" })
    .setIssuer(publicOrigin)
    .setAudience("portal-audience")
    .setSubject(userId)
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(tokenKey);
}

async function serviceToken(tenant: typeof tenants.first): Promise<string> {
  const response = await fetch(`${baseUrl}/api/v1/auth/token`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${tenant.clientId}:${tenant.secret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  assert.equal(response.status, 200);
  return (await response.json() as { access_token: string }).access_token;
}

function report(approvers: string[], overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    agentRef: { id: "agent-one" },
    caller: { kind: "user", id: "caller-one" },
    requestDigest: `sha256:${"1".repeat(64)}`,
    differences: [{
      parameter: "budget",
      requested: { kind: "quantity", value: "12.00", unit: "USD" },
      allowed: { kind: "quantity", value: "10.00", unit: "USD" },
      ceiling: { kind: "quantity", value: "20.00", unit: "USD" },
      classification: "approval-required",
      approvers,
      grant: { kind: "quantity", value: "12.00", unit: "USD" },
    }],
    holdExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  };
}

async function putHold(
  backend: { credential: string; sessionId: string },
  runId: string,
  body: unknown,
): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/governor/runs/${encodeURIComponent(runId)}/hold`, {
    method: "PUT",
    headers: governorHeaders(backend),
    body: JSON.stringify(body),
  });
}

function userHeaders(token: string, userId: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    "x-acting-user": userId,
  };
}

async function governorResources(
  backend: { credential: string; sessionId: string },
  limit = 100,
  cursor?: string,
): Promise<{
  apiVersion: string;
  resourceVersion: string;
  items: Array<Record<string, any>>;
  continue?: string;
}> {
  const url = new URL(`${baseUrl}/api/v1/governor/resources`);
  url.searchParams.set("limit", String(limit));
  if (cursor !== undefined) url.searchParams.set("continue", cursor);
  const response = await fetch(url, { headers: governorHeaders(backend) });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json() as Promise<{
    apiVersion: string;
    resourceVersion: string;
    items: Array<Record<string, any>>;
    continue?: string;
  }>;
}

function assertSignedApproval(record: Record<string, any>): void {
  const canonical = canonicalize(record.spec.signed);
  assert.notEqual(canonical, undefined);
  assert.equal(record.spec.signature.algorithm, "Ed25519");
  assert.equal(record.spec.signature.keyId, "authority-key-one");
  assert.equal(
    verify(
      null,
      Buffer.from(canonical!, "utf8"),
      createPublicKey(authorityKey),
      Buffer.from(record.spec.signature.value, "base64url"),
    ),
    true,
  );
}

before(async () => {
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
    portalClients: Object.values(tenants).map(({ tenantId, clientId, secret }) => ({
      tenantId,
      clientId,
      secretDigest: hashSecret(secret),
    })),
    portalTokenAudience: "portal-audience",
    portalTokenValidForSeconds: 300,
    publicOrigin,
  });
  await new Promise<void>((resolve, reject) => {
    application.server.once("error", reject);
    application.server.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${(application.server.address() as AddressInfo).port}`;
});

async function cleanDatabase(): Promise<void> {
  await sql`
    TRUNCATE run_request_status_updates, run_requests, held_run_decisions, held_runs, tenant_owners, end_user_identities, end_users,
             portal_read_audit, inventory_reports, agent_connections, registered_agents, connection_status_updates, connection_authorization_requests, connections, backend_inventories, discovery_status_updates,
             discovery_requests, run_event_batches, run_events, run_admission_attempts,
             run_status_updates, runs, authority_status_updates, authority_admission_attempts,
             authority_resources, governor_registration_attempts, governor_credentials,
             backend_registrations, enrollment_tokens
  `;
}

beforeEach(cleanDatabase);

after(async () => {
  await cleanDatabase();
  await application.close();
  await sql.end();
  rmSync(keyDirectory, { recursive: true });
});

test("stores a held-run report idempotently and refuses changed replay or task content", async () => {
  const approver = await insertUser(tenants.first.tenantId);
  const otherTenantApprover = await insertUser(tenants.second.tenantId);
  const backend = await insertBackend(tenants.first.tenantId);
  const runId = randomUUID();
  const body = report([approver]);

  const first = await putHold(backend, runId, body);
  assert.equal(first.status, 201);
  assert.deepEqual(await first.json(), {
    runId,
    agentRef: body.agentRef,
    caller: body.caller,
    requestDigest: body.requestDigest,
    differences: body.differences,
    holdExpiresAt: body.holdExpiresAt,
    state: "held",
  });
  assert.equal((await putHold(backend, runId, body)).status, 200);
  assert.equal((await putHold(backend, runId, report([approver], {
    requestDigest: `sha256:${"2".repeat(64)}`,
  }))).status, 409);
  assert.equal((await putHold(backend, randomUUID(), report([approver], {
    inputs: { task: "must stay in the account" },
  }))).status, 400);
  assert.equal((await putHold(backend, randomUUID(), report([otherTenantApprover]))).status, 400);
});

test("lists and reads pending holds only when the user is named on every difference", async () => {
  const approver = await insertUser(tenants.first.tenantId);
  const otherUser = await insertUser(tenants.first.tenantId);
  const otherTenantUser = await insertUser(tenants.second.tenantId);
  const backend = await insertBackend(tenants.first.tenantId);
  const runId = randomUUID();
  assert.equal((await putHold(backend, runId, report([approver, otherUser], {
    differences: [
      {
        parameter: "budget",
        requested: { kind: "quantity", value: "12.00", unit: "USD" },
        allowed: { kind: "quantity", value: "10.00", unit: "USD" },
        ceiling: { kind: "quantity", value: "20.00", unit: "USD" },
        classification: "approval-required",
        approvers: [approver, otherUser],
        grant: { kind: "quantity", value: "12.00", unit: "USD" },
      },
      {
        parameter: "tools",
        requested: { kind: "set", values: ["read", "write"] },
        allowed: { kind: "set", values: ["read"] },
        ceiling: { kind: "set", values: ["read", "write"] },
        classification: "approval-required",
        approvers: [approver],
        grant: { kind: "set", values: ["read", "write"] },
      },
    ],
  }))).status, 201);
  assert.equal((await putHold(backend, randomUUID(), report([approver], {
    holdExpiresAt: new Date(Date.now() - 1_000).toISOString(),
  }))).status, 201);

  const approverToken = await userToken(tenants.first, approver);
  const missingActingUser = await fetch(`${baseUrl}/api/v1/held-runs`, {
    headers: { authorization: `Bearer ${approverToken}` },
  });
  assert.equal(missingActingUser.status, 400);

  const list = await fetch(`${baseUrl}/api/v1/held-runs`, { headers: userHeaders(approverToken, approver) });
  assert.equal(list.status, 200);
  const listed = await list.json() as { items: Array<Record<string, unknown>> };
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0]?.runId, runId);
  assert.equal(listed.items[0]?.requestDigest, `sha256:${"1".repeat(64)}`);
  assert.equal("inputs" in listed.items[0]!, false);

  const otherList = await fetch(`${baseUrl}/api/v1/held-runs`, {
    headers: userHeaders(await userToken(tenants.first, otherUser), otherUser),
  });
  assert.equal(otherList.status, 200);
  assert.deepEqual(await otherList.json(), { items: [] });

  const read = await fetch(`${baseUrl}/api/v1/held-runs/${runId}`, {
    headers: userHeaders(approverToken, approver),
  });
  assert.equal(read.status, 200);

  for (const [tenant, user] of [
    [tenants.first, otherUser],
    [tenants.second, otherTenantUser],
  ] as const) {
    const response = await fetch(`${baseUrl}/api/v1/held-runs/${runId}`, {
      headers: userHeaders(await userToken(tenant, user), user),
    });
    assert.ok(response.status === 403 || response.status === 404);
  }

  const serviceResponse = await fetch(`${baseUrl}/api/v1/held-runs`, {
    headers: { authorization: `Bearer ${await serviceToken(tenants.first)}` },
  });
  assert.equal(serviceResponse.status, 403);
});

test("records one decision against the named identity and refuses wrong, expired, or repeated decisions", async () => {
  const approver = await insertUser(tenants.first.tenantId);
  const wrongUser = await insertUser(tenants.first.tenantId);
  const backend = await insertBackend(tenants.first.tenantId);
  const runId = randomUUID();
  assert.equal((await putHold(backend, runId, report([approver]))).status, 201);

  const wrong = await fetch(`${baseUrl}/api/v1/held-runs/${runId}/decision`, {
    method: "POST",
    headers: userHeaders(await userToken(tenants.first, wrongUser), wrongUser),
    body: JSON.stringify({ decision: "approved" }),
  });
  assert.equal(wrong.status, 403);

  const service = await fetch(`${baseUrl}/api/v1/held-runs/${runId}/decision`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${await serviceToken(tenants.first)}`,
      "content-type": "application/json",
      "x-acting-user": approver,
    },
    body: JSON.stringify({ decision: "approved" }),
  });
  assert.equal(service.status, 403);

  const decided = await fetch(`${baseUrl}/api/v1/held-runs/${runId}/decision`, {
    method: "POST",
    headers: userHeaders(await userToken(tenants.first, approver), approver),
    body: JSON.stringify({ decision: "approved" }),
  });
  assert.equal(decided.status, 201, await decided.clone().text());
  assert.deepEqual(await decided.json(), {
    runId,
    decision: "approved",
    approverRef: approver,
  });

  const rows = await sql<Array<{ approver_ref: string; decision: string }>>`
    SELECT approver_ref::text, decision FROM held_run_decisions WHERE run_id = ${runId}
  `;
  assert.deepEqual(rows, [{ approver_ref: approver, decision: "approved" }]);

  const repeated = await fetch(`${baseUrl}/api/v1/held-runs/${runId}/decision`, {
    method: "POST",
    headers: userHeaders(await userToken(tenants.first, approver), approver),
    body: JSON.stringify({ decision: "denied" }),
  });
  assert.equal(repeated.status, 409);

  const expiredRunId = randomUUID();
  assert.equal((await putHold(backend, expiredRunId, report([approver], {
    holdExpiresAt: new Date(Date.now() - 1_000).toISOString(),
  }))).status, 201);
  const expired = await fetch(`${baseUrl}/api/v1/held-runs/${expiredRunId}/decision`, {
    method: "POST",
    headers: userHeaders(await userToken(tenants.first, approver), approver),
    body: JSON.stringify({ decision: "denied" }),
  });
  assert.equal(expired.status, 409);
});

test("signs approved and denied held-run decisions for only their backend", async () => {
  const approver = await insertUser(tenants.first.tenantId);
  const backend = await insertBackend(tenants.first.tenantId);
  const otherBackend = await insertBackend(tenants.first.tenantId);
  const token = await userToken(tenants.first, approver);
  const approvedRunId = randomUUID();
  const deniedRunId = randomUUID();
  const approvedReport = report([approver]);
  const deniedReport = report([approver], {
    requestDigest: `sha256:${"2".repeat(64)}`,
    holdExpiresAt: new Date(Date.now() + 120_000).toISOString(),
  });

  assert.equal((await putHold(backend, approvedRunId, approvedReport)).status, 201);
  assert.equal((await putHold(backend, deniedRunId, deniedReport)).status, 201);
  for (const [runId, decision] of [
    [approvedRunId, "approved"],
    [deniedRunId, "denied"],
  ] as const) {
    const response = await fetch(`${baseUrl}/api/v1/held-runs/${runId}/decision`, {
      method: "POST",
      headers: userHeaders(token, approver),
      body: JSON.stringify({ decision }),
    });
    assert.equal(response.status, 201, await response.clone().text());
  }

  const firstPage = await governorResources(backend, 1);
  assert.equal(firstPage.items.length, 1);
  assert.equal(typeof firstPage.continue, "string");
  const secondPage = await governorResources(backend, 1, firstPage.continue);
  assert.equal(secondPage.items.length, 1);
  assert.equal(secondPage.continue, undefined);
  const records = [...firstPage.items, ...secondPage.items];
  const byRun = new Map(records.map((record) => [record.spec.signed.runRef.id, record]));

  for (const [runId, decision, held] of [
    [approvedRunId, "approved", approvedReport],
    [deniedRunId, "denied", deniedReport],
  ] as const) {
    const record = byRun.get(runId);
    assert.ok(record);
    assert.equal(record.apiVersion, "v0");
    assert.equal(record.kind, "ApprovalRecord");
    assert.equal(record.metadata.id, record.spec.signed.approvalId);
    assert.equal(record.spec.signed.backendRef.id, backend.backendId);
    assert.equal(record.spec.signed.runRef.id, runId);
    assert.equal(record.spec.signed.decisionRequestId, runId);
    assert.equal(record.spec.signed.subjectRef, runId);
    assert.equal(record.spec.signed.decision, decision);
    assert.equal(record.spec.signed.notAfter, held.holdExpiresAt);
    assert.equal(record.spec.signed.heldRun.requestDigest, held.requestDigest);
    assert.equal(record.spec.signed.heldRun.approverRef, approver);
    assert.equal(record.spec.signed.heldRun.useBy, held.holdExpiresAt);
    assert.equal(record.spec.signed.heldRun.singleUse, true);
    assert.deepEqual(
      record.spec.signed.heldRun.grantedDifferences,
      decision === "approved"
        ? (held.differences as Array<Record<string, any>>).map(({ parameter, grant }) => ({
          parameter,
          grant,
        }))
        : [],
    );
    assertSignedApproval(record);
  }

  const otherResources = await governorResources(otherBackend);
  assert.equal(otherResources.apiVersion, "v0");
  assert.deepEqual(otherResources.items, []);
  const stored = await sql<Array<{ count: string }>>`
    SELECT count(*)::text AS count FROM authority_resources WHERE kind = 'ApprovalRecord'
  `;
  assert.deepEqual(stored, [{ count: "2" }]);
});
