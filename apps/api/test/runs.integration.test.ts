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

const keyDirectory = mkdtempSync(join(tmpdir(), "hypershell-runs-"));
const authorityKeyFile = join(keyDirectory, "authority.pem");
const runTokenKeyFile = join(keyDirectory, "run-token.pem");
const authorityKeyId = "authority-key-1";
const runTokenKeyId = "run-token-key-1";
const admissionToken = "authority-admission-token";
const ciToken = "ci-token";
const workflowRef = "example/repository/.github/workflows/run.yml@refs/heads/main";
const repositoryId = "12345";
const roleRef = "role-1";
const publicOrigin = "https://api.example.test";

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
      principal: { repositoryId, workflowRef, roleRef },
      toolsByStep: {},
      loopBounds: {},
      spendCap: { amount: "10.00", currency: "USD" },
      policySequence: 1,
      notAfter: "2099-01-01T00:00:00Z",
      ...overrides,
    }),
  });
  assert.equal(response.status, 201);
  return response.json();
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

function governorHeaders(backend = backends.first, requestId = randomUUID()) {
  return {
    authorization: `Bearer ${backend.credential}`,
    "content-type": "application/json",
    "x-request-id": requestId,
    "x-governor-session": backend.session,
    "x-governor-lease-generation": "1",
  };
}

function events(runId: string) {
  return {
    attemptId: "attempt-1",
    events: [1, 2, 3].map((sequence) => ({
      apiVersion: "v0",
      kind: "RunEvent",
      eventId: `event-${sequence}`,
      sequence,
      eventType: "step",
      runRef: { id: runId },
      attemptId: "attempt-1",
      occurredAt: `2026-01-01T00:00:0${sequence}Z`,
      payload: {
        stepId: `step-${sequence}`,
        name: `Step ${sequence}`,
        phase: sequence === 3 ? "completed" : "started",
      },
    })),
  };
}

before(async () => {
  application = testApplication(publicOrigin);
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
             authority_resources, governor_registration_attempts,
             governor_credentials, backend_registrations, enrollment_tokens
  `;
  await insertBackend(backends.first);
  await insertBackend(backends.second);
  flowGrant = await admitFlowGrant();
});

after(async () => {
  await application.close();
  await sql.end();
  rmSync(keyDirectory, { recursive: true });
});

test("admits a Run from matching CI identity and publishes verifiable run-token keys", async () => {
  const response = await admitRun();
  assert.equal(response.status, 201);
  const admitted: any = await response.json();
  assert.equal(admitted.run.spec.backendRef.id, backends.first.id);
  assert.deepEqual(admitted.run.spec.principal, { roleRef: { id: roleRef } });

  const discovery = await fetch(`${baseUrl}/.well-known/openid-configuration`).then((value) => value.json()) as any;
  assert.equal(discovery.issuer, publicOrigin);
  assert.equal(discovery.jwks_uri, `${publicOrigin}/jwks.json`);
  const jwks = await fetch(`${baseUrl}/jwks.json`).then((value) => value.json()) as any;
  assert.equal(jwks.keys[0].kid, runTokenKeyId);
  const key = await importJWK(jwks.keys[0], "ES256");
  const verified = await jwtVerify(admitted.runToken, key, {
    issuer: publicOrigin,
    audience: "hypershell-gateway",
  });
  assert.equal(verified.payload.run, admitted.run.metadata.id);
  assert.equal(verified.payload.envelope, roleRef);
  assert.ok((verified.payload.exp as number) - (verified.payload.iat as number) <= 300);
});

test("publishes the FlowGrant authority key in the Governor's exact map shape", async () => {
  const expected = createPublicKey(readFileSync(authorityKeyFile)).export({ format: "jwk" });

  const response = await fetch(`${baseUrl}/.well-known/hypershell-authority-keys.json`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "public, max-age=300");
  assert.deepEqual(await response.json(), {
    [authorityKeyId]: {
      kty: "OKP",
      crv: "Ed25519",
      x: expected.x,
    },
  });
});

test("derives discovery and the run-token issuer from the request by default", async () => {
  const selfHostedApplication = testApplication();
  try {
    await new Promise<void>((resolve, reject) => {
      selfHostedApplication.server.once("error", reject);
      selfHostedApplication.server.listen(0, "127.0.0.1", resolve);
    });
    const address = selfHostedApplication.server.address() as AddressInfo;
    const requestOrigin = `http://127.0.0.1:${address.port}`;
    const response = await admitRun(admissionBody(), { origin: requestOrigin });
    assert.equal(response.status, 201);
    const admitted = await response.json() as any;

    const discovery = await fetch(`${requestOrigin}/.well-known/openid-configuration`)
      .then((value) => value.json()) as any;
    assert.equal(discovery.issuer, requestOrigin);
    assert.equal(discovery.jwks_uri, `${requestOrigin}/jwks.json`);
    const jwks = await fetch(discovery.jwks_uri).then((value) => value.json()) as any;
    const key = await importJWK(jwks.keys[0], "ES256");
    await jwtVerify(admitted.runToken, key, {
      issuer: requestOrigin,
      audience: "hypershell-gateway",
    });
  } finally {
    await selfHostedApplication.close();
  }
});

test("refuses CI identity that does not match the signed FlowGrant principal", async () => {
  flowGrant = await admitFlowGrant({
    principal: { repositoryId: "different-repository", workflowRef, roleRef },
  });
  assert.equal((await admitRun()).status, 403);

  flowGrant = await admitFlowGrant({
    principal: { repositoryId, workflowRef: "different/workflow@refs/heads/main", roleRef },
  });
  assert.equal((await admitRun()).status, 403);
});

test("refuses caller-selected backend or principal identity", async () => {
  assert.equal((await admitRun(admissionBody({ backendRef: { id: backends.second.id } }))).status, 400);
  assert.equal((await admitRun(admissionBody({ principal: { roleRef: "other" } }))).status, 400);
});

test("replays identical admission and refuses changed content for the same key", async () => {
  const key = randomUUID();
  const first = await admitRun(admissionBody(), { idempotencyKey: key });
  const replay = await admitRun(admissionBody(), { idempotencyKey: key });
  assert.equal(first.status, 201);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json() as any).run.metadata.id, (await first.json() as any).run.metadata.id);
  assert.equal(
    (await admitRun(admissionBody({ attemptId: "attempt-2" }), { idempotencyKey: key })).status,
    409,
  );
});

test("atomically accepts ordered backend-scoped events and idempotent replay", async () => {
  const admitted: any = await (await admitRun()).json();
  const body = events(admitted.run.metadata.id);
  const requestId = randomUUID();
  const path = `${baseUrl}/api/v1/governor/runs/${admitted.run.metadata.id}/events`;
  const first = await fetch(path, {
    method: "POST",
    headers: governorHeaders(backends.first, requestId),
    body: JSON.stringify(body),
  });
  assert.equal(first.status, 200);
  assert.deepEqual((await first.json() as any).acceptedEventIds, ["event-1", "event-2", "event-3"]);
  assert.equal((await fetch(path, {
    method: "POST",
    headers: governorHeaders(backends.first, requestId),
    body: JSON.stringify(body),
  })).status, 200);

  const [{ count }] = await sql<{ count: string }[]>`
    SELECT count(*)::text AS count FROM run_events WHERE run_id = ${admitted.run.metadata.id}
  `;
  assert.equal(count, "3");
  assert.equal((await fetch(path, {
    method: "POST",
    headers: governorHeaders(backends.second),
    body: JSON.stringify(body),
  })).status, 404);
});

test("refuses event identity, sequence gaps, and conflicting replay without partial writes", async () => {
  const admitted: any = await (await admitRun()).json();
  const runId = admitted.run.metadata.id;
  const path = `${baseUrl}/api/v1/governor/runs/${runId}/events`;
  const invalidCases = [
    { ...events(runId), attemptId: "other-attempt" },
    { ...events(runId), events: events(runId).events.map((event, index) => ({ ...event, sequence: index + 2 })) },
    { ...events(runId), events: events(runId).events.map((event) => ({ ...event, runRef: { id: "other-run" } })) },
  ];
  for (const body of invalidCases) {
    assert.equal((await fetch(path, {
      method: "POST",
      headers: governorHeaders(),
      body: JSON.stringify(body),
    })).status, 409);
  }
  const [{ count }] = await sql<{ count: string }[]>`
    SELECT count(*)::text AS count FROM run_events WHERE run_id = ${runId}
  `;
  assert.equal(count, "0");

  for (const invalidEvent of [
    { ...events(runId).events[0]!, eventType: "unknown" },
    { ...events(runId).events[0]!, payload: {} },
  ]) {
    const body = events(runId);
    (body.events as unknown[])[0] = invalidEvent;
    assert.equal((await fetch(path, {
      method: "POST",
      headers: governorHeaders(),
      body: JSON.stringify(body),
    })).status, 400);
  }
  const [{ invalidCount }] = await sql<{ invalidCount: string }[]>`
    SELECT count(*)::text AS "invalidCount" FROM run_events WHERE run_id = ${runId}
  `;
  assert.equal(invalidCount, "0");

  const requestId = randomUUID();
  assert.equal((await fetch(path, {
    method: "POST",
    headers: governorHeaders(backends.first, requestId),
    body: JSON.stringify(events(runId)),
  })).status, 200);
  const changed = events(runId);
  changed.events[2]!.payload.name = "Changed step";
  assert.equal((await fetch(path, {
    method: "POST",
    headers: governorHeaders(backends.first, requestId),
    body: JSON.stringify(changed),
  })).status, 409);

  const duplicateEventId = events(runId);
  duplicateEventId.events = [{
    ...duplicateEventId.events[0]!,
    sequence: 4,
  }];
  assert.equal((await fetch(path, {
    method: "POST",
    headers: governorHeaders(),
    body: JSON.stringify(duplicateEventId),
  })).status, 409);
});
