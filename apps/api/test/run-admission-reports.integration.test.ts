import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { importJWK, jwtVerify } from "jose";
import {
  authorityDigest,
  createApiApplication,
  hashSecret,
  type ApiApplication,
  type CiIdentityVerifier,
} from "../src/api.ts";
import { integrationApiDatabase, integrationDatabase as sql } from "./integration-database.ts";

const keyDirectory = mkdtempSync(join(tmpdir(), "hypershell-run-admission-"));
const authorityKeyFile = join(keyDirectory, "authority.pem");
const runTokenKeyFile = join(keyDirectory, "run-token.pem");
const authorityKeyId = "authority-key-1";
const runTokenKeyId = "run-token-key-1";
const admissionToken = "authority-admission-token";
const ciToken = "ci-token";
const workflowRef = "example/repository/workflows/run.yml@refs/heads/main";
const repositoryId = "12345";
const roleRef = "role-1";
const publicOrigin = "https://api.example.test";
const callerPrincipal = "arn:aws:iam::123456789012:role/example-caller";
const runtimeArn = "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/example";

writeFileSync(
  authorityKeyFile,
  generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }),
  { mode: 0o600 },
);
writeFileSync(
  runTokenKeyFile,
  generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({
    format: "pem",
    type: "pkcs8",
  }),
  { mode: 0o600 },
);

const ciIdentityVerifier: CiIdentityVerifier = {
  async verify(token) {
    if (token !== ciToken) throw new Error("invalid CI token");
    return { repositoryId, workflowRef };
  },
};

function testApplication(configuredPublicOrigin?: string): ApiApplication {
  return createApiApplication({
    ...integrationApiDatabase,
    leaseDurationSeconds: 90,
    authoritySigningPrivateKeyFile: authorityKeyFile,
    authoritySigningKeyId: authorityKeyId,
    authorityFreshnessValidForSeconds: 60,
    authorityAdmissionBearerDigest: hashSecret(admissionToken),
    ciIdentityVerifier,
    runTokenSigningPrivateKeyFile: runTokenKeyFile,
    runTokenSigningKeyId: runTokenKeyId,
    runTokenAudience: "hypershell-gateway",
    runTokenValidForSeconds: 300,
    ...(configuredPublicOrigin === undefined ? {} : { publicOrigin: configuredPublicOrigin }),
  });
}

const backends = {
  first: {
    id: "backend-1",
    credential: "gov_backend_1.backend-secret-1",
    session: "session-1",
  },
  second: {
    id: "backend-2",
    credential: "gov_backend_2.backend-secret-2",
    session: "session-2",
  },
};

let application: ApiApplication;
let baseUrl: string;
let flowGrant: any;

async function insertBackend(backend: typeof backends.first): Promise<void> {
  const [credentialId, secret] = backend.credential.split(".", 2) as [string, string];
  const resourceVersion = `version-${backend.id}`;
  const document = {
    apiVersion: "v0",
    kind: "Backend",
    metadata: { id: backend.id, generation: 1, resourceVersion },
    spec: { displayName: backend.id, capabilities: {} },
    status: { observedGeneration: 1, conditions: [] },
  };
  await sql`
    INSERT INTO backend_registrations (
      backend_id, instance_id, lease_generation, active_session_id,
      resource_version, backend_resource, created_at, updated_at
    ) VALUES (
      ${backend.id}, ${`instance-${backend.id}`}, '1', ${backend.session},
      ${resourceVersion}, ${sql.json(document)}, now(), now()
    )
  `;
  await sql`
    INSERT INTO governor_credentials (credential_id, secret_digest, backend_id)
    VALUES (${credentialId}, ${hashSecret(secret)}, ${backend.id})
  `;
}

async function admitFlowGrant(overrides: Record<string, unknown> = {}): Promise<any> {
  const response = await fetch(`${baseUrl}/api/v1/authority/flow-grants`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${admissionToken}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    body: JSON.stringify({
      grantId: randomUUID(),
      backendRef: { id: backends.first.id },
      workflowDigest: `sha256:${"1".repeat(64)}`,
      principal: {
        userRef: { id: "user-1" },
        agentRef: { id: runtimeArn },
        callerPrincipals: [callerPrincipal],
      },
      toolsByStep: {},
      loopBounds: {},
      spendCap: { amount: "10.00", currency: "USD" },
      policySequence: 1,
      notAfter: "2099-01-01T00:00:00Z",
      ...overrides,
    }),
  });
  assert.equal(response.status, 201, await response.clone().text());
  return response.json();
}

async function admitRun(
  body: unknown = admissionBody(),
  options: { token?: string; idempotencyKey?: string; origin?: string } = {},
): Promise<Response> {
  return fetch(`${options.origin ?? baseUrl}/api/v1/runs`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${options.token ?? ciToken}`,
      "content-type": "application/json",
      "idempotency-key": options.idempotencyKey ?? randomUUID(),
    },
    body: JSON.stringify(body),
  });
}

function admissionBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    attemptId: "attempt-1",
    flowGrantRef: {
      id: flowGrant.metadata.id,
      resourceVersion: flowGrant.metadata.resourceVersion,
      digest: authorityDigest(flowGrant.spec.signed),
    },
    policySnapshotRef: { id: "policy-1", sequence: 1 },
    agentDefinitionRef: { id: "agent-definition-1" },
    inputs: { task: "test" },
    ...overrides,
  };
}

function governorHeaders(backend = backends.first, requestId = randomUUID()) {
  return {
    authorization: `Bearer ${backend.credential}`,
    "content-type": "application/json",
    "x-request-id": requestId,
    "x-governor-session": backend.session,
    "x-governor-lease-generation": "1",
  };
}

function report(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    grantDigest: authorityDigest(flowGrant.spec.signed),
    agentRef: { id: runtimeArn },
    caller: { principal: callerPrincipal },
    state: "running",
    startedAt: "2026-12-13T10:00:00Z",
    updatedAt: "2026-12-13T10:00:05Z",
    ...overrides,
  };
}

function putReport(runId: string, body: unknown, backend = backends.first): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/governor/runs/${encodeURIComponent(runId)}/admission`, {
    method: "PUT",
    headers: governorHeaders(backend),
    body: JSON.stringify(body),
  });
}

async function storedRun(runId: string): Promise<Record<string, any> | undefined> {
  const rows = await sql<Array<{ backend_id: string; flow_grant_digest: string; document: Record<string, any> }>>`
    SELECT backend_id, flow_grant_digest, document FROM runs WHERE run_id = ${runId}
  `;
  return rows[0] === undefined ? undefined : { ...rows[0].document, backendId: rows[0].backend_id, grantDigest: rows[0].flow_grant_digest };
}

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

before(async () => {
  application = testApplication(publicOrigin);
  await new Promise<void>((resolve) => application.server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(application.server.address() as AddressInfo).port}`;
});

beforeEach(async () => {
  await cleanDatabase();
  await insertBackend(backends.first);
  await insertBackend(backends.second);
  flowGrant = await admitFlowGrant();
});

after(async () => {
  await cleanDatabase();
  await application.close();
  await sql.end();
  rmSync(keyDirectory, { recursive: true });
});

test("the first report creates the Run from its grant, keyed by the entry's run ID, and a replay changes nothing", async () => {
  const runId = randomUUID();
  const created = await putReport(runId, report());
  assert.equal(created.status, 201, await created.clone().text());
  const run = await created.json() as Record<string, any>;
  assert.equal(run.metadata.id, runId);
  assert.equal(run.status.phase, "Running");
  assert.deepEqual(run.spec.principal, { userRef: { id: "user-1" } });
  assert.deepEqual(run.spec.policySnapshotRef, { id: flowGrant.metadata.id, sequence: 1 });
  assert.deepEqual(run.spec.agentDefinitionRef, { id: runtimeArn });
  assert.deepEqual(run.spec.backendRef, { id: backends.first.id });
  assert.equal(run.spec.desiredState, "Active");
  assert.deepEqual(run.spec.inputs, {});
  assert.equal(run.status.startedAt, "2026-12-13T10:00:00Z");
  const stored = await storedRun(runId);
  assert.equal(stored?.backendId, backends.first.id);
  assert.equal(stored?.grantDigest, authorityDigest(flowGrant.spec.signed));

  const replay = await putReport(runId, report());
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), run);
});

test("later reports move the phase forward only, and a finished Run never reopens", async () => {
  const runId = randomUUID();
  assert.equal((await putReport(runId, report({ state: "admitted" }))).status, 201);
  const completed = await putReport(runId, report({ state: "completed", updatedAt: "2026-12-13T10:01:00Z" }));
  assert.equal(completed.status, 200, await completed.clone().text());
  const finished = await completed.json() as Record<string, any>;
  assert.equal(finished.status.phase, "Succeeded");
  assert.equal(finished.status.finishedAt, "2026-12-13T10:01:00Z");

  const reopened = await putReport(runId, report({ state: "running", updatedAt: "2026-12-13T10:02:00Z" }));
  assert.equal(reopened.status, 409);
  assert.equal((await storedRun(runId))?.status.phase, "Succeeded");
  for (const [state, phase] of [["failed", "Failed"], ["refused", "Failed"], ["cancelled", "Cancelled"], ["responded", "Succeeded"]]) {
    const id = randomUUID();
    const response = await putReport(id, report({ state }));
    assert.equal(response.status, 201, state);
    assert.equal((await response.json() as Record<string, any>).status.phase, phase, state);
  }
});

test("a state this control plane does not know keeps the Run's phase", async () => {
  const runId = randomUUID();
  assert.equal((await putReport(runId, report())).status, 201);
  const unknown = await putReport(runId, report({ state: "suspended", updatedAt: "2026-12-13T10:03:00Z" }));
  assert.equal(unknown.status, 200, await unknown.clone().text());
  assert.equal((await unknown.json() as Record<string, any>).status.phase, "Running");
});

test("a backend cannot report a run under another backend's grant or a grant that does not exist", async () => {
  const runId = randomUUID();
  const foreign = await putReport(runId, report(), backends.second);
  assert.equal(foreign.status, 409);
  const unknown = await putReport(runId, report({ grantDigest: `sha256:${"0".repeat(64)}` }));
  assert.equal(unknown.status, 409);
  assert.equal(await storedRun(runId), undefined);
});

test("a report cannot take over another backend's Run or a CI-admitted Run", async () => {
  const runId = randomUUID();
  assert.equal((await putReport(runId, report())).status, 201);
  const secondGrant = await admitFlowGrant({ backendRef: { id: backends.second.id } });
  const takeover = await putReport(runId, report({ grantDigest: authorityDigest(secondGrant.spec.signed) }), backends.second);
  assert.equal(takeover.status, 404);
  assert.equal((await storedRun(runId))?.backendId, backends.first.id);

  const ciGrant = await admitFlowGrant({ principal: { repositoryId, workflowRef, roleRef } });
  flowGrant = ciGrant;
  const admitted = await admitRun();
  assert.equal(admitted.status, 201, await admitted.clone().text());
  const ciRunId = (await admitted.json() as Record<string, any>).run.metadata.id;
  const before = await storedRun(ciRunId);
  const overwrite = await putReport(ciRunId, report({ grantDigest: authorityDigest(ciGrant.spec.signed), state: "completed" }));
  assert.equal(overwrite.status, 409);
  assert.deepEqual(await storedRun(ciRunId), before);
});

test("a report cannot carry a stop request, a revocation or any undeclared field", async () => {
  const runId = randomUUID();
  for (const extra of [
    { stopRequest: { requestedBy: { id: "user-1" }, reason: "x", requestedAt: "2026-12-13T10:00:00Z" } },
    { conditions: [{ type: "Revoked", status: "True" }] },
    { inputs: { task: "text" } },
    { tenantRef: { id: "tenant-1" } },
  ]) {
    const response = await putReport(runId, { ...report(), ...extra });
    assert.equal(response.status, 400, JSON.stringify(extra));
  }
  assert.equal(await storedRun(runId), undefined);
});

test("a cancelled report never marks the Run Revoked: only the backend's stop confirmation does", async () => {
  const runId = randomUUID();
  assert.equal((await putReport(runId, report({ state: "cancelled" }))).status, 201);
  const run = await storedRun(runId);
  assert.equal(run?.status.phase, "Cancelled");
  assert.deepEqual(run?.status.conditions, []);
});

test("a report needs the Governor session", async () => {
  const response = await fetch(`${baseUrl}/api/v1/governor/runs/${randomUUID()}/admission`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-request-id": randomUUID() },
    body: JSON.stringify(report()),
  });
  assert.equal(response.status, 401);
});

test("an expired grant cannot create a Run, and can only finish one it already admitted", async () => {
  const expired = await admitFlowGrant({ notAfter: new Date(Date.now() + 2_000).toISOString() });
  const runId = randomUUID();
  const created = await putReport(runId, report({ grantDigest: authorityDigest(expired.spec.signed) }));
  assert.equal(created.status, 201, await created.clone().text());
  await new Promise((resolve) => setTimeout(resolve, 2_500));

  const late = await putReport(randomUUID(), report({ grantDigest: authorityDigest(expired.spec.signed) }));
  assert.equal(late.status, 409);
  assert.equal((await sql<Array<{ count: string }>>`SELECT count(*)::text AS count FROM runs`)[0]?.count, "1");
  // A run outlives its grant only to finish: the grant can no longer keep it Running.
  const held = await putReport(runId, report({ grantDigest: authorityDigest(expired.spec.signed), state: "held" }));
  assert.equal(held.status, 409);
  const finished = await putReport(runId, report({ grantDigest: authorityDigest(expired.spec.signed), state: "completed" }));
  assert.equal(finished.status, 200, await finished.clone().text());
  assert.equal((await storedRun(runId))?.status.phase, "Succeeded");
});

test("a report cannot take the ID of a test run whose Run is not materialized yet", async () => {
  const requestId = randomUUID();
  const resource = { kind: "RunRequest", metadata: { id: requestId }, spec: {}, status: { phase: "Running" } };
  await sql`
    INSERT INTO run_requests (request_id, tenant_id, backend_id, agent_id, resource_version, resource, created_at, updated_at)
    VALUES (${requestId}, 'tenant-1', ${backends.first.id}, 'agent-1', 'version-1', ${sql.json(resource)}, now(), now())
  `;
  const taken = await putReport(requestId, report());
  assert.equal(taken.status, 409);
  assert.equal(await storedRun(requestId), undefined);
  const [{ stored }] = await sql<Array<{ stored: Record<string, unknown> }>>`
    SELECT resource AS stored FROM run_requests WHERE request_id = ${requestId}
  `;
  assert.deepEqual(stored, resource);
});

test("identical first deliveries at the same time all succeed and return the same Run", async () => {
  for (let round = 0; round < 5; round += 1) {
    const runId = randomUUID();
    const responses = await Promise.all(Array.from({ length: 8 }, () => putReport(runId, report())));
    const statuses = responses.map((response) => response.status).sort();
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 200, 200, 201], `round ${round}`);
    const runs = await Promise.all(responses.map((response) => response.json()));
    for (const run of runs) assert.deepEqual(run, runs[0]);
  }
});
