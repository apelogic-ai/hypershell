import assert from "node:assert/strict";
import {
  generateKeyPairSync,
  randomUUID,
  verify,
} from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import canonicalize from "canonicalize";
import {
  authorityDigest,
  createApiApplication,
  hashSecret,
  signAuthorityPayload,
  type ApiApplication,
} from "../src/api.ts";
import { integrationApiDatabase, integrationDatabase as sql } from "./integration-database.ts";

const admissionToken = "admission-token-for-tests";
const authorityKeyId = "authority-key-1";
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const keyDirectory = mkdtempSync(join(tmpdir(), "hypershell-authority-"));
const privateKeyFile = join(keyDirectory, "signing-key.pem");
const runTokenKeyFile = join(keyDirectory, "run-token-key.pem");
writeFileSync(privateKeyFile, privateKey.export({ format: "pem", type: "pkcs8" }), {
  mode: 0o600,
});
writeFileSync(
  runTokenKeyFile,
  generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "pem", type: "pkcs8" }),
  { mode: 0o600 },
);

const backends = {
  first: {
    id: "backend-1",
    credential: "gov_backend_1.backend-secret-1",
    session: "session-1",
    leaseGeneration: "1",
  },
  second: {
    id: "backend-2",
    credential: "gov_backend_2.backend-secret-2",
    session: "session-2",
    leaseGeneration: "1",
  },
};

let application: ApiApplication;
let baseUrl: string;

function flowGrant(overrides: Record<string, unknown> = {}) {
  return {
    grantId: "grant-1",
    backendRef: { id: backends.first.id },
    workflowDigest: "sha256:workflow",
    principal: { subjectRef: "subject-1" },
    toolsByStep: {},
    loopBounds: {},
    spendCap: { amount: "10.00", currency: "USD" },
    policySequence: 1,
    notAfter: "2099-01-01T00:00:00Z",
    ...overrides,
  };
}

function budgetLease(overrides: Record<string, unknown> = {}) {
  return {
    leaseId: "lease-1",
    backendRef: { id: backends.first.id },
    amount: { amount: "8.00", currency: "USD" },
    cap: { amount: "10.00", currency: "USD" },
    notAfter: "2099-01-01T00:00:00Z",
    ...overrides,
  };
}

function approvalRecord(overrides: Record<string, unknown> = {}) {
  return {
    approvalId: "approval-1",
    backendRef: { id: backends.first.id },
    runRef: { id: "run-1" },
    decisionRequestId: "decision-1",
    subjectRef: "step-1",
    decision: "approved",
    notAfter: "2099-01-01T00:00:00Z",
    ...overrides,
  };
}

async function admit(
  path: string,
  body: unknown,
  options: { token?: string; idempotencyKey?: string } = {},
): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${options.token ?? admissionToken}`,
      "content-type": "application/json",
      "idempotency-key": options.idempotencyKey ?? randomUUID(),
    },
    body: JSON.stringify(body),
  });
}

function governorHeaders(backend = backends.first): Record<string, string> {
  return {
    authorization: `Bearer ${backend.credential}`,
    "x-request-id": randomUUID(),
    "x-governor-session": backend.session,
    "x-governor-lease-generation": backend.leaseGeneration,
  };
}

async function readResource(kind: string, id: string, backend = backends.first) {
  return fetch(`${baseUrl}/api/v1/governor/resources/${kind}/${id}`, {
    headers: governorHeaders(backend),
  });
}

async function updateStatus(
  kind: string,
  id: string,
  body: unknown,
  backend = backends.first,
) {
  return fetch(`${baseUrl}/api/v1/governor/resources/${kind}/${id}/status`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function renew(body: unknown, backend = backends.first) {
  return fetch(`${baseUrl}/api/v1/governor/authority:renew`, {
    method: "POST",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function listFlowGrants(
  headers: Record<string, string> = governorHeaders(),
): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/governor/authority/flow-grants`, { headers });
}

function assertAuthoritySignature(resource: any): void {
  assert.equal(resource.spec.signature.algorithm, "Ed25519");
  assert.equal(resource.spec.signature.keyId, authorityKeyId);
  assert.match(resource.spec.signature.value, /^[A-Za-z0-9_-]{85}[AQgw]$/);
  assert.equal(
    verify(
      null,
      Buffer.from(canonicalize(resource.spec.signed)!, "utf8"),
      publicKey,
      Buffer.from(resource.spec.signature.value, "base64url"),
    ),
    true,
  );
}

async function insertBackend(backend: typeof backends.first, tenantId: string): Promise<void> {
  const [credentialId, secret] = backend.credential.split(".", 2) as [string, string];
  const document = {
    apiVersion: "v0",
    kind: "Backend",
    metadata: { id: backend.id, generation: 1, resourceVersion: `version-${backend.id}` },
    spec: { displayName: backend.id, capabilities: {} },
    status: { observedGeneration: 1, conditions: [] },
  };
  await sql`
    INSERT INTO backend_registrations (
      backend_id, tenant_id, instance_id, lease_generation, active_session_id,
      resource_version, backend_resource, created_at, updated_at
    ) VALUES (
      ${backend.id}, ${tenantId}, ${`instance-${backend.id}`}, ${sql.numeric(backend.leaseGeneration)},
      ${backend.session}, ${document.metadata.resourceVersion}, ${sql.json(document)},
      now(), now()
    )
  `;
  await sql`
    INSERT INTO governor_credentials (credential_id, secret_digest, backend_id)
    VALUES (${credentialId}, ${hashSecret(secret)}, ${backend.id})
  `;
}

before(async () => {
  application = createApiApplication({
    ...integrationApiDatabase,
    leaseDurationSeconds: 90,
    authoritySigningPrivateKeyFile: privateKeyFile,
    authoritySigningKeyId: authorityKeyId,
    authorityFreshnessValidForSeconds: 60,
    authorityAdmissionBearerDigest: hashSecret(admissionToken),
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
             authority_resources, governor_registration_attempts,
             governor_credentials, backend_registrations, enrollment_tokens
  `;
  await insertBackend(backends.first, "tenant-one");
  await insertBackend(backends.second, "tenant-two");
});

after(async () => {
  await application.close();
  await sql.end();
  rmSync(keyDirectory, { recursive: true });
});

test("admits and signs each authority resource", async () => {
  const cases = [
    ["/api/v1/authority/flow-grants", flowGrant(), "FlowGrant", "grant-1"],
    ["/api/v1/authority/budget-leases", budgetLease(), "BudgetLease", "lease-1"],
    ["/api/v1/runs/run-1/approval-records", approvalRecord(), "ApprovalRecord", "approval-1"],
  ] as const;
  for (const [path, body, kind, id] of cases) {
    const result = await admit(path, body);
    assert.equal(result.status, 201);
    const resource: any = await result.json();
    assert.equal(resource.kind, kind);
    assert.equal(resource.metadata.id, id);
    assert.equal(resource.spec.signed.backendRef.id, backends.first.id);
    assertAuthoritySignature(resource);
  }
});

test("admits shared-launcher authority only for its tenant registration", async () => {
  const launcherArn = "arn:aws:bedrock-agentcore:us-west-2:111122223333:runtime/launcher-one";
  await sql`
    INSERT INTO registered_agents (tenant_id, agent_id, launcher_arn, owner_ref, tools, created_at, updated_at)
    VALUES
      ('tenant-one', 'agent-one', ${launcherArn}, 'platform-team', '["shared-tool", "second-tool"]'::jsonb, now(), now()),
      ('tenant-one', 'empty-agent', ${launcherArn}, 'platform-team', '[]'::jsonb, now(), now())
  `;
  const launcherGrant = (overrides: Record<string, unknown> = {}) => flowGrant({
    principal: {
      agentRef: { id: "agent-one" },
      launcherRef: { id: launcherArn },
      allowedHarnesses: ["harness-one"],
      callerPrincipals: ["arn:aws:iam::111122223333:role/launcher-caller"],
    },
    toolsByStep: { "step-one": ["shared-tool"] },
    launcherToolsByStep: { "step-one": ["shared-tool"] },
    ...overrides,
  });

  const admitted = await admit("/api/v1/authority/flow-grants", launcherGrant());
  assert.equal(admitted.status, 201);

  const outsideEnvelope = await admit("/api/v1/authority/flow-grants", launcherGrant({
    grantId: "grant-outside-envelope",
    toolsByStep: { "step-one": ["shared-tool", "other-tool"] },
  }));
  assert.equal(outsideEnvelope.status, 400);
  assert.equal(
    (await outsideEnvelope.json() as { reason: string }).reason,
    "The FlowGrant includes tools outside this agent's envelope.",
  );

  const emptyEnvelope = await admit("/api/v1/authority/flow-grants", launcherGrant({
    grantId: "grant-empty-envelope",
    principal: {
      agentRef: { id: "empty-agent" },
      launcherRef: { id: launcherArn },
      allowedHarnesses: ["harness-one"],
      callerPrincipals: ["arn:aws:iam::111122223333:role/launcher-caller"],
    },
  }));
  assert.equal(emptyEnvelope.status, 400);
  assert.equal(
    (await emptyEnvelope.json() as { reason: string }).reason,
    "The FlowGrant includes tools outside this agent's envelope.",
  );

  for (const [label, principal] of [
    ["agent", { agentRef: { id: "agent-other" }, launcherRef: { id: launcherArn } }],
    ["launcher", { agentRef: { id: "agent-one" }, launcherRef: { id: `${launcherArn}-other` } }],
  ] as const) {
    const result = await admit("/api/v1/authority/flow-grants", launcherGrant({
      grantId: `grant-wrong-${label}`,
      principal: {
        ...principal,
        allowedHarnesses: ["harness-one"],
        callerPrincipals: ["arn:aws:iam::111122223333:role/launcher-caller"],
      },
    }));
    assert.equal(result.status, 400);
    assert.equal(
      (await result.json() as { reason: string }).reason,
      "The agent is not registered to this launcher.",
    );
  }

  const otherTenant = await admit("/api/v1/authority/flow-grants", launcherGrant({
    grantId: "grant-other-tenant",
    backendRef: { id: backends.second.id },
  }));
  assert.equal(otherTenant.status, 400);
  assert.equal(
    (await otherTenant.json() as { reason: string }).reason,
    "The agent is not registered to this launcher.",
  );
});

test("refuses authority admission without the configured bearer", async () => {
  const result = await admit("/api/v1/authority/flow-grants", flowGrant(), { token: "wrong" });
  assert.equal(result.status, 401);
});

test("lists only active signed FlowGrants for the authenticated backend", async () => {
  const activeSigned = flowGrant({ grantId: "grant-active" });
  const expiredOriginal = flowGrant({ grantId: "grant-expired" });
  const otherSigned = flowGrant({
    grantId: "grant-other",
    backendRef: { id: backends.second.id },
  });
  const active: any = await (
    await admit("/api/v1/authority/flow-grants", activeSigned)
  ).json();
  const expired: any = await (
    await admit("/api/v1/authority/flow-grants", expiredOriginal)
  ).json();
  const other: any = await (
    await admit("/api/v1/authority/flow-grants", otherSigned)
  ).json();
  const expiredSigned = { ...expiredOriginal, notAfter: "2020-01-01T00:00:00Z" };
  const expiredDocument = {
    ...expired,
    spec: {
      signed: expiredSigned,
      signature: signAuthorityPayload(expiredSigned, privateKey, authorityKeyId),
    },
  };
  await sql`
    UPDATE authority_resources
    SET signed_digest = ${authorityDigest(expiredSigned)},
        document = ${sql.json(expiredDocument)}
    WHERE kind = 'FlowGrant' AND resource_id = ${expired.metadata.id}
  `;

  const firstResponse = await listFlowGrants(governorHeaders(backends.first));
  assert.equal(firstResponse.status, 200);
  const firstBody: any = await firstResponse.json();
  assert.deepEqual(firstBody.items.map((grant: any) => grant.metadata.id), ["grant-active"]);
  assert.deepEqual(firstBody.items[0], active);
  assertAuthoritySignature(firstBody.items[0]);

  const secondResponse = await listFlowGrants(governorHeaders(backends.second));
  assert.equal(secondResponse.status, 200);
  const secondBody: any = await secondResponse.json();
  assert.deepEqual(secondBody.items.map((grant: any) => grant.metadata.id), ["grant-other"]);
  assert.deepEqual(secondBody.items[0], other);
  assertAuthoritySignature(secondBody.items[0]);
});

test("refuses FlowGrant listing when a stored signature is invalid", async () => {
  assert.equal((await admit("/api/v1/authority/flow-grants", flowGrant())).status, 201);
  await sql`
    UPDATE authority_resources
    SET document = jsonb_set(document, '{spec,signed,workflowDigest}', '"sha256:changed"')
    WHERE kind = 'FlowGrant' AND resource_id = 'grant-1'
  `;

  assert.equal((await listFlowGrants()).status, 409);
});

test("refuses FlowGrant listing when a stored digest does not match", async () => {
  assert.equal((await admit("/api/v1/authority/flow-grants", flowGrant())).status, 201);
  await sql`
    UPDATE authority_resources
    SET signed_digest = ${`sha256:${"0".repeat(64)}`}
    WHERE kind = 'FlowGrant' AND resource_id = 'grant-1'
  `;

  assert.equal((await listFlowGrants()).status, 409);
});

test("refuses FlowGrant listing without valid Governor credentials and session", async () => {
  const missingCredential = governorHeaders();
  delete missingCredential.authorization;
  assert.equal((await listFlowGrants(missingCredential)).status, 401);

  const missingSession = governorHeaders();
  delete missingSession["x-governor-session"];
  assert.equal((await listFlowGrants(missingSession)).status, 400);

  const missingLeaseGeneration = governorHeaders();
  delete missingLeaseGeneration["x-governor-lease-generation"];
  assert.equal((await listFlowGrants(missingLeaseGeneration)).status, 400);

  assert.equal((await listFlowGrants({
    ...governorHeaders(),
    "x-governor-session": "session-other",
  })).status, 409);
  assert.equal((await listFlowGrants({
    ...governorHeaders(),
    "x-governor-lease-generation": "999",
  })).status, 409);
  assert.equal((await listFlowGrants({
    ...governorHeaders(),
    authorization: "Bearer gov_backend_1.wrong-secret",
  })).status, 401);
});

test("replays an identical admission and refuses changed content", async () => {
  const key = randomUUID();
  const first = await admit("/api/v1/authority/flow-grants", flowGrant(), { idempotencyKey: key });
  const replay = await admit("/api/v1/authority/flow-grants", flowGrant(), { idempotencyKey: key });
  const conflict = await admit(
    "/api/v1/authority/flow-grants",
    flowGrant({ workflowDigest: "sha256:changed" }),
    { idempotencyKey: key },
  );
  assert.equal(first.status, 201);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), await first.json());
  assert.equal(conflict.status, 409);
});

test("refuses an expired grant", async () => {
  const result = await admit(
    "/api/v1/authority/flow-grants",
    flowGrant({ notAfter: "2020-01-01T00:00:00Z" }),
  );
  assert.equal(result.status, 400);
});

test("refuses a budget lease over its cap", async () => {
  const result = await admit(
    "/api/v1/authority/budget-leases",
    budgetLease({ amount: { amount: "11.00", currency: "USD" } }),
  );
  assert.equal(result.status, 400);
});

test("refuses a budget lease whose amount and cap use different currencies", async () => {
  const result = await admit(
    "/api/v1/authority/budget-leases",
    budgetLease({ cap: { amount: "10.00", currency: "EUR" } }),
  );
  assert.equal(result.status, 400);
});

test("refuses an approval for another run", async () => {
  const result = await admit(
    "/api/v1/runs/run-1/approval-records",
    approvalRecord({ runRef: { id: "run-other" } }),
  );
  assert.equal(result.status, 400);
});

test("refuses delivery of an unsigned grant", async () => {
  assert.equal((await admit("/api/v1/authority/flow-grants", flowGrant())).status, 201);
  await sql`
    UPDATE authority_resources
    SET document = document #- '{spec,signature}'
    WHERE kind = 'FlowGrant' AND resource_id = 'grant-1'
  `;
  assert.equal((await readResource("FlowGrant", "grant-1")).status, 409);
});

test("refuses delivery of a tampered grant", async () => {
  assert.equal((await admit("/api/v1/authority/flow-grants", flowGrant())).status, 201);
  await sql`
    UPDATE authority_resources
    SET document = jsonb_set(document, '{spec,signed,workflowDigest}', '"sha256:changed"')
    WHERE kind = 'FlowGrant' AND resource_id = 'grant-1'
  `;
  assert.equal((await readResource("FlowGrant", "grant-1")).status, 409);
});

test("refuses cross-backend authority delivery", async () => {
  assert.equal((await admit("/api/v1/authority/flow-grants", flowGrant())).status, 201);
  assert.equal((await readResource("FlowGrant", "grant-1", backends.second)).status, 404);
});

test("applies and exactly replays an authority observation", async () => {
  const admitted: any = await (await admit("/api/v1/authority/flow-grants", flowGrant())).json();
  const body = {
    updateId: "update-1",
    resourceVersion: admitted.metadata.resourceVersion,
    status: { observedGeneration: 1, conditions: [] },
  };
  const first = await updateStatus("FlowGrant", "grant-1", body);
  const replay = await updateStatus("FlowGrant", "grant-1", body);
  assert.equal(first.status, 200);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), await first.json());
});

test("refuses reuse of a status update identity for changed content", async () => {
  const admitted: any = await (await admit("/api/v1/authority/flow-grants", flowGrant())).json();
  const body = {
    updateId: "update-1",
    resourceVersion: admitted.metadata.resourceVersion,
    status: { observedGeneration: 1, conditions: [] },
  };
  assert.equal((await updateStatus("FlowGrant", "grant-1", body)).status, 200);
  const changed = { ...body, status: { observedGeneration: 0, conditions: [] } };
  assert.equal((await updateStatus("FlowGrant", "grant-1", changed)).status, 409);
});

test("refuses an observation for a stale resource version", async () => {
  await admit("/api/v1/authority/flow-grants", flowGrant());
  const result = await updateStatus("FlowGrant", "grant-1", {
    updateId: "update-stale",
    resourceVersion: "stale-version",
    status: { observedGeneration: 1, conditions: [] },
  });
  assert.equal(result.status, 409);
});

test("refuses a cross-backend authority observation", async () => {
  const admitted: any = await (await admit("/api/v1/authority/flow-grants", flowGrant())).json();
  const result = await updateStatus(
    "FlowGrant",
    "grant-1",
    {
      updateId: "update-cross-backend",
      resourceVersion: admitted.metadata.resourceVersion,
      status: { observedGeneration: 1, conditions: [] },
    },
    backends.second,
  );
  assert.equal(result.status, 404);
});

test("renews only exact authority held by the authenticated backend", async () => {
  const grantBody = flowGrant();
  const leaseBody = budgetLease();
  const grant: any = await (await admit("/api/v1/authority/flow-grants", grantBody)).json();
  const lease: any = await (await admit("/api/v1/authority/budget-leases", leaseBody)).json();
  const result = await renew({
    flowGrants: [{
      id: grant.metadata.id,
      resourceVersion: grant.metadata.resourceVersion,
      digest: authorityDigest(grantBody),
    }],
    budgetLease: {
      id: lease.metadata.id,
      resourceVersion: lease.metadata.resourceVersion,
      digest: authorityDigest(leaseBody),
    },
  });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
  const response: any = await result.json();
  const { signature, ...freshness } = response.freshness;
  assert.deepEqual(freshness.flowGrants, [{ id: "grant-1", digest: authorityDigest(grantBody) }]);
  assert.deepEqual(freshness.budgetLease, { id: "lease-1", digest: authorityDigest(leaseBody) });
  assert.equal(freshness.backendId, backends.first.id);
  assert.equal(freshness.validForSeconds, 60);
  assert.equal(freshness.keyId, authorityKeyId);
  assert.equal(verify(
    null,
    Buffer.from(canonicalize(freshness)!, "utf8"),
    publicKey,
    Buffer.from(signature, "base64url"),
  ), true);
});

test("refuses renewal that changes an authority digest", async () => {
  const grantBody = flowGrant();
  const grant: any = await (await admit("/api/v1/authority/flow-grants", grantBody)).json();
  const result = await renew({
    flowGrants: [{
      id: grant.metadata.id,
      resourceVersion: grant.metadata.resourceVersion,
      digest: "sha256:changed",
    }],
  });
  assert.equal(result.status, 200);
  const response: any = await result.json();
  assert.equal(response.freshness.flowGrants, undefined);
});

test("refuses cross-backend authority renewal", async () => {
  const grantBody = flowGrant();
  const grant: any = await (await admit("/api/v1/authority/flow-grants", grantBody)).json();
  const result = await renew({
    flowGrants: [{
      id: grant.metadata.id,
      resourceVersion: grant.metadata.resourceVersion,
      digest: authorityDigest(grantBody),
    }],
  }, backends.second);
  assert.equal(result.status, 200);
  const response: any = await result.json();
  assert.equal(response.freshness.flowGrants, undefined);
});
