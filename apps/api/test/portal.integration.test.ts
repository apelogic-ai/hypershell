import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { decodeJwt, SignJWT } from "jose";
import {
  authorityDigest,
  createApiApplication,
  type ApiApplication,
  type BackendResource,
  hashSecret,
  migrateDatabase,
  signAuthorityPayload,
} from "../src/api.ts";
import type { components } from "../src/generated/governor.ts";
import {
  integrationApiDatabase,
  integrationDatabase as sql,
  integrationDatabaseConfiguration,
} from "./integration-database.ts";

type AgentInventory = Omit<components["schemas"]["AgentInventory"], "$defs">;
type AgentReadItem = components["schemas"]["AgentReadItem"];

function withTestGraph(source: AgentInventory): AgentInventory {
  const inventory = structuredClone(source);
  const harnesses = inventory.harnesses ?? [];
  const agents = harnesses.length > 0
    ? harnesses.map((harness) => ({
      id: `agent:harness:${harness.harnessId}`,
      nativeRef: harness.harnessArn,
      displayName: harness.harnessName,
      nativeKind: "Test harness",
      status: harness.status,
      governanceState: inventory.runtimes[0]?.governanceState,
    }))
    : inventory.runtimes.map((runtime) => ({
      id: `agent:runtime:${runtime.agentRuntimeId}`,
      nativeRef: runtime.agentRuntimeArn,
      displayName: runtime.agentRuntimeName,
      nativeKind: "Test runtime",
      status: runtime.status,
      governanceState: runtime.governanceState,
    }));
  inventory.graphStatus = { status: "reported" };
  inventory.graph = {
    backend: { type: "test", name: "Test backend" },
    capabilities: [{ name: "evidenceCollection", status: "supported" }],
    nodes: [
      ...agents.flatMap((agent) => [{
        id: `caller:${agent.id}`,
        role: "caller",
        displayName: "Test callers",
        nativeKind: "Caller set",
      }, {
        id: agent.id,
        role: "agent",
        displayName: agent.displayName,
        nativeKind: agent.nativeKind,
        nativeRef: agent.nativeRef,
        ...(agent.status === undefined ? {} : { status: agent.status }),
        identity: { mode: "attested", note: "Test identity evidence." },
      }]),
      ...inventory.gateways.map((gateway) => ({
        id: gateway.gatewayArn,
        role: gateway.targets.some((target) => target.detail?.runtimeArn !== undefined) ? "entry" : "toolGateway",
        displayName: gateway.name,
        nativeKind: "Test gateway",
        status: gateway.status,
      })),
    ],
    edges: agents.map((agent) => ({
      id: `edge:${agent.id}:starts`,
      sourceNodeId: `caller:${agent.id}`,
      targetNodeId: agent.id,
      relation: "starts",
      governance: { state: agent.governanceState ?? "notChecked" },
    })),
    findings: inventory.findings.map((finding, index) => ({
      code: finding.code,
      severity: "medium",
      state: "open",
      summary: `Test finding ${index + 1}.`,
      capability: "evidenceCollection",
      nodeIds: agents.map((agent) => agent.id),
      fix: "Review this test finding.",
      evidence: finding.evidence,
    })),
  };
  return inventory;
}

const canonicalInventory = withTestGraph(JSON.parse(readFileSync(new URL(
  "../../../contract/governor/v0/examples/agent-inventory.valid.json",
  import.meta.url,
), "utf8")) as AgentInventory);

const keyDirectory = mkdtempSync(join(tmpdir(), "hypershell-portal-"));
const authorityKeyFile = join(keyDirectory, "authority.pem");
const tokenKeyFile = join(keyDirectory, "token.pem");
const authorityKey = generateKeyPairSync("ed25519").privateKey;
const tokenKey = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
const wrongAlgorithmKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
writeFileSync(authorityKeyFile, authorityKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
writeFileSync(tokenKeyFile, tokenKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });

const clients = [
  { tenantId: "tenant-one", clientId: "client-one", secret: "secret-one" },
  { tenantId: "tenant-two", clientId: "client-two", secret: "secret-two" },
];
const publicOrigin = "https://api.example.test";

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

async function insertBackend(tenantId: string | null, instanceId: string = randomUUID()): Promise<{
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
      ${backendId}, ${tenantId}, ${instanceId}, 1, ${sessionId},
      ${resource.metadata.resourceVersion}, ${sql.json(resource)}, now(), now()
    )
  `;
  await sql`
    INSERT INTO governor_credentials (credential_id, secret_digest, backend_id)
    VALUES (${credentialId}, ${hashSecret(secret)}, ${backendId})
  `;
  return { backendId, credential: `${credentialId}.${secret}`, sessionId };
}

// What the Governor's heartbeat records: the principal the backend starts test runs as.
async function reportInvoker(backendId: string, invokerPrincipal: string): Promise<void> {
  await sql`
    UPDATE backend_registrations
    SET backend_resource = jsonb_set(backend_resource, '{spec,invokerPrincipal}', to_jsonb(${invokerPrincipal}::text))
    WHERE backend_id = ${backendId}
  `;
}

async function insertAgentBackend(
  tenantId: string,
  launcherArn: string,
  tools: Array<{ name: string; action: "read" | "write" | "delete" }>,
  instanceId?: string,
): Promise<{ backendId: string; credential: string; sessionId: string }> {
  const backend = await insertBackend(tenantId, instanceId);
  const resource = backendResource(backend.backendId);
  resource.spec.capabilities.connectionKinds = [{ kind: "example", tools }];
  await sql`
    UPDATE backend_registrations
    SET backend_resource = ${sql.json(resource)}
    WHERE backend_id = ${backend.backendId}
  `;
  let discovered = structuredClone(canonicalInventory);
  discovered.runtimes = [{
    ...discovered.runtimes[0]!,
    agentRuntimeArn: launcherArn,
    agentRuntimeId: launcherArn.split("/").at(-1)!,
    agentRuntimeName: "Shared launcher",
  }];
  discovered = withTestGraph(discovered);
  await sql`
    INSERT INTO backend_inventories (backend_id, tenant_id, request_id, inventory, reported_at)
    VALUES (${backend.backendId}, ${tenantId}, null, ${sql.json(discovered)}, now())
  `;
  return backend;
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

async function userTokenFor(index: number, userId: string): Promise<string> {
  const client = clients[index]!;
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    tenant_id: client.tenantId,
    client_id: client.clientId,
    user_id: userId,
  })
    .setProtectedHeader({ alg: "ES256", kid: "token-key-one", typ: "JWT" })
    .setIssuer(publicOrigin)
    .setAudience("portal-audience")
    .setSubject(userId)
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(tokenKey);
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

const inventory = withTestGraph({
  runtimes: [{
    agentRuntimeArn: "arn:example:runtime/agent-one",
    agentRuntimeId: "agent-one",
    agentRuntimeName: "Agent One",
    agentRuntimeVersion: "1",
    status: "READY",
    endpoints: [],
    resourcePolicy: { present: true, callerRestricted: false },
    governanceState: "ungoverned",
    governanceGaps: [{
      kind: "entry-boundary",
      summary: "The resource policy admits callers outside the governed entry path.",
      evidence: { present: true, callerRestricted: false },
    }],
  }],
  gateways: [{
    gatewayArn: "arn:example:gateway/gateway-one",
    gatewayId: "gateway-one",
    name: "Gateway One",
    status: "READY",
    authorizerType: "NONE",
    targets: [{
      targetId: "target-one",
      name: "Target One",
      status: "READY",
      targetType: "runtime",
      detail: {
        kind: "runtime",
        runtimeArn: "arn:example:runtime/agent-one",
      },
    }],
    interceptors: [],
  }],
  policyEngines: [],
  workloadIdentities: [],
  findings: [{
    topic: "runtime",
    code: "runtime.resource-policy.unrestricted",
    resourceRef: "arn:example:runtime/agent-one",
    evidence: { present: true, callerRestricted: false },
  }, {
    topic: "entry",
    code: "gateway.authorizer.none",
    resourceRef: "arn:example:gateway/gateway-one",
    evidence: { authorizerType: "NONE" },
  }],
} as AgentInventory);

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
    portalClients: clients.map(({ tenantId, clientId, secret }) => ({
      tenantId,
      clientId,
      secretDigest: hashSecret(secret),
    })),
    portalTokenAudience: "portal-audience",
    portalTokenValidForSeconds: 300,
    publicOrigin,
    modelGateways: [{ host: "litellm.example.test", label: "HyperShell LiteLLM" }],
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
    TRUNCATE run_request_status_updates, run_requests, held_run_decisions, held_runs, tenant_owners, end_user_identities, end_users, portal_read_audit, inventory_reports, agent_connections, registered_agents, connection_status_updates, connection_authorization_requests, connections, backend_inventories, discovery_status_updates,
             discovery_requests, run_event_batches, run_events, run_admission_attempts,
             run_status_updates, runs, authority_status_updates, authority_admission_attempts,
             authority_resources, governor_registration_attempts, governor_credentials,
             backend_registrations, enrollment_tokens
  `;
});

test("tenant owners register, edit and unregister a catalog-scoped agent envelope", async () => {
  const firstOwner = randomUUID();
  const secondOwner = randomUUID();
  const firstMember = randomUUID();
  await sql`
    INSERT INTO end_users (user_id, tenant_id, created_at) VALUES
      (${sql.uuid(firstOwner)}, 'tenant-one', now()),
      (${sql.uuid(firstMember)}, 'tenant-one', now()),
      (${sql.uuid(secondOwner)}, 'tenant-two', now())
  `;
  await sql`
    INSERT INTO tenant_owners (tenant_id, user_id, created_at) VALUES
      ('tenant-one', ${sql.uuid(firstOwner)}, now()),
      ('tenant-two', ${sql.uuid(secondOwner)}, now())
  `;
  const firstToken = await userTokenFor(0, firstOwner);
  const secondToken = await userTokenFor(1, secondOwner);
  const memberToken = await userTokenFor(0, firstMember);
  const firstLauncher = "arn:aws:bedrock-agentcore:example-region:example-account:runtime/launcher-one";
  const secondLauncher = "arn:aws:bedrock-agentcore:example-region:other-example-account:runtime/launcher-two";
  const catalog = [
    { name: "getIssue", action: "read" as const },
    { name: "editIssue", action: "write" as const },
  ];
  await insertAgentBackend("tenant-one", firstLauncher, catalog);
  await insertAgentBackend("tenant-two", secondLauncher, catalog);
  const registration = {
    agentId: "agent-shared",
    displayName: "Deployment reviewer",
    launcherArn: firstLauncher,
    owner: "platform-team",
    tools: ["getIssue", "editIssue"],
    definitionHash: `sha256:${"a".repeat(64)}`,
  };
  const write = (token: string, method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown) => fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...portalHeaders(token, decodeJwt(token).user_id as string), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const create = (token: string, body: unknown) => write(token, "POST", "/api/v1/agents", body);

  const unauthenticated = await fetch(`${baseUrl}/api/v1/agents`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-acting-user": firstOwner },
    body: JSON.stringify(registration),
  });
  assert.equal(unauthenticated.status, 401);
  assert.equal((await unauthenticated.json() as { code: string }).code, "AUTHENTICATION_FAILED");

  const serviceClient = await fetch(`${baseUrl}/api/v1/agents`, {
    method: "POST",
    headers: { ...portalHeaders(await tokenFor(0)), "content-type": "application/json" },
    body: JSON.stringify(registration),
  });
  assert.equal(serviceClient.status, 403);
  const member = await create(memberToken, registration);
  assert.equal(member.status, 403);
  assert.equal((await member.json() as { code: string }).code, "PERMISSION_DENIED");

  const unknownLauncher = await create(firstToken, {
    ...registration,
    agentId: "unknown-launcher",
    launcherArn: `${firstLauncher}-missing`,
  });
  assert.equal(unknownLauncher.status, 404);
  const unknownTool = await create(firstToken, {
    ...registration,
    agentId: "unknown-tool",
    tools: ["deleteIssue"],
  });
  assert.equal(unknownTool.status, 400);

  const first = await create(firstToken, registration);
  assert.equal(first.status, 201);
  assert.deepEqual(await first.json(), registration);
  const replay = await create(firstToken, registration);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), registration);

  const legacyRegistration = {
    agentId: "legacy-agent",
    launcherArn: firstLauncher,
    owner: "platform-team",
  };
  const legacy = await create(firstToken, legacyRegistration);
  assert.equal(legacy.status, 201);
  assert.deepEqual(await legacy.json(), {
    ...legacyRegistration,
    displayName: legacyRegistration.agentId,
    tools: [],
  });
  assert.equal((await write(firstToken, "DELETE", "/api/v1/agents/legacy-agent")).status, 204);

  const changed = await create(firstToken, { ...registration, owner: "different-team" });
  assert.equal(changed.status, 409);
  assert.match((await changed.json() as { reason: string }).reason, /already registered/u);

  const otherTenant = { ...registration, launcherArn: secondLauncher };
  assert.equal((await create(secondToken, otherTenant)).status, 201);

  const definition = await create(firstToken, { ...registration, agentId: "agent-definition", definition: { tools: [] } });
  assert.equal(definition.status, 400);
  const privateRegistration = { ...registration, agentId: "private-agent", displayName: "Private agent" };
  assert.equal((await create(firstToken, privateRegistration)).status, 201);

  const [firstBackend] = await sql<Array<{ backend_id: string }>>`
    SELECT backend_id FROM backend_registrations WHERE tenant_id = 'tenant-one'
  `;
  assert.ok(firstBackend);
  const grantFor = (grantId: string, tool: string) => ({
    grantId,
    backendRef: { id: firstBackend.backend_id },
    workflowDigest: `sha256:${grantId}`,
    principal: {
      agentRef: { id: privateRegistration.agentId },
      launcherRef: { id: firstLauncher },
      allowedHarnesses: ["example-harness"],
      callerPrincipals: ["arn:aws:iam::example-account:role/example-caller"],
    },
    toolsByStep: { "step-one": [tool] },
    launcherToolsByStep: { "step-one": ["getIssue", "editIssue"] },
    loopBounds: {},
    spendCap: { amount: "10.00", currency: "USD" },
    policySequence: 1,
    notAfter: "2099-01-01T00:00:00Z",
  });
  const admitStoredGrant = (body: unknown, idempotencyKey = randomUUID()) => fetch(`${baseUrl}/api/v1/authority/flow-grants`, {
    method: "POST",
    headers: {
      authorization: "Bearer admission-token",
      "content-type": "application/json",
      "idempotency-key": idempotencyKey,
    },
    body: JSON.stringify(body),
  });
  const storedGrant = grantFor("grant-private-agent", "getIssue");
  const removedGrant = grantFor("grant-removed-after-shrink", "editIssue");
  const storedGrantKey = randomUUID();
  const removedGrantKey = randomUUID();
  assert.equal((await admitStoredGrant(storedGrant, storedGrantKey)).status, 201);
  assert.equal((await admitStoredGrant(removedGrant, removedGrantKey)).status, 201);

  assert.equal((await write(memberToken, "PATCH", "/api/v1/agents/private-agent", { tools: ["getIssue"] })).status, 403);
  assert.equal((await write(secondToken, "PATCH", "/api/v1/agents/private-agent", { tools: ["getIssue"] })).status, 404);
  const invalidEdit = await write(firstToken, "PATCH", "/api/v1/agents/private-agent", { tools: ["deleteIssue"] });
  assert.equal(invalidEdit.status, 400);
  const edited = await write(firstToken, "PATCH", "/api/v1/agents/private-agent", { tools: ["getIssue"] });
  assert.equal(edited.status, 200);
  assert.deepEqual(await edited.json(), { ...privateRegistration, tools: ["getIssue"] });
  const grantsAfterShrink = await sql<Array<{ resource_id: string }>>`
    SELECT resource_id FROM authority_resources WHERE kind = 'FlowGrant' ORDER BY resource_id
  `;
  assert.deepEqual(grantsAfterShrink, [{ resource_id: storedGrant.grantId }]);
  assert.equal((await admitStoredGrant(storedGrant, storedGrantKey)).status, 200);
  assert.equal((await admitStoredGrant(removedGrant, removedGrantKey)).status, 400);

  assert.equal((await write(memberToken, "DELETE", "/api/v1/agents/private-agent")).status, 403);
  assert.equal((await write(secondToken, "DELETE", "/api/v1/agents/private-agent")).status, 404);
  assert.equal((await write(firstToken, "DELETE", "/api/v1/agents/private-agent")).status, 204);
  const [storedGrantCount] = await sql<Array<{ count: string }>>`
    SELECT count(*)::text AS count FROM authority_resources
    WHERE kind = 'FlowGrant' AND resource_id = ${storedGrant.grantId}
  `;
  assert.equal(storedGrantCount?.count, "0");
  assert.equal((await admitStoredGrant(storedGrant, storedGrantKey)).status, 400);
  assert.equal((await admitStoredGrant({ ...storedGrant, grantId: "grant-after-unregister" })).status, 400);
  assert.equal((await fetch(`${baseUrl}/api/v1/agents/private-agent`, {
    headers: portalHeaders(firstToken, firstOwner),
  })).status, 404);

  const rows = await sql<Array<{
    tenant_id: string;
    agent_id: string;
    display_name: string;
    launcher_arn: string;
    owner_ref: string;
    tools: string[];
    definition_hash: string | null;
  }>>`
    SELECT tenant_id, agent_id, display_name, launcher_arn, owner_ref, tools, definition_hash
    FROM registered_agents ORDER BY tenant_id
  `;
  assert.deepEqual(rows, [
    {
      tenant_id: "tenant-one",
      agent_id: registration.agentId,
      display_name: registration.displayName,
      launcher_arn: registration.launcherArn,
      owner_ref: registration.owner,
      tools: registration.tools,
      definition_hash: registration.definitionHash,
    },
    {
      tenant_id: "tenant-two",
      agent_id: otherTenant.agentId,
      display_name: otherTenant.displayName,
      launcher_arn: otherTenant.launcherArn,
      owner_ref: otherTenant.owner,
      tools: otherTenant.tools,
      definition_hash: otherTenant.definitionHash,
    },
  ]);
});

test("an owner test-runs a discovered runtime behind a governed entry with a direct-runtime grant", async () => {
  const owner = randomUUID();
  const member = randomUUID();
  const foreignOwner = randomUUID();
  await sql`
    INSERT INTO end_users (user_id, tenant_id, created_at) VALUES
      (${sql.uuid(owner)}, 'tenant-one', now()),
      (${sql.uuid(member)}, 'tenant-one', now()),
      (${sql.uuid(foreignOwner)}, 'tenant-two', now())
  `;
  await sql`
    INSERT INTO tenant_owners (tenant_id, user_id, created_at) VALUES
      ('tenant-one', ${sql.uuid(owner)}, now()),
      ('tenant-two', ${sql.uuid(foreignOwner)}, now())
  `;
  const runtimeArn = "arn:aws:bedrock-agentcore:example-region:example-account:runtime/governed";
  const openArn = "arn:aws:bedrock-agentcore:example-region:example-account:runtime/open";
  const backendPrincipal = "arn:aws:iam::example-account:role/backend-runner";
  const backend = await insertAgentBackend("tenant-one", runtimeArn, [
    { name: "issues.read", action: "read" },
  ], "direct-backend-instance");

  const [stored] = await sql<Array<{ inventory: AgentInventory }>>`
    SELECT inventory FROM backend_inventories WHERE backend_id = ${backend.backendId}
  `;
  const inventory = structuredClone(stored!.inventory);
  inventory.runtimes = [
    { ...inventory.runtimes[0]!, governanceState: "governed" },
    { ...inventory.runtimes[0]!, agentRuntimeArn: openArn, agentRuntimeId: "open", governanceState: "ungoverned" },
  ];
  await sql`UPDATE backend_inventories SET inventory = ${sql.json(inventory)} WHERE backend_id = ${backend.backendId}`;
  // Until its Governor reports the invoker it starts test runs as, the backend can't run one: a plain refusal, never a
  // request that stays Pending.
  {
    const ownerToken = await userTokenFor(0, owner);
    const early = await fetch(`${baseUrl}/api/v1/agents/${encodeURIComponent(runtimeArn)}/test-runs`, {
      method: "POST",
      headers: { ...portalHeaders(ownerToken, owner), "content-type": "application/json" },
      body: JSON.stringify({ tools: [], prompt: "Say hello.", spendCap: { amount: "1.00", currency: "USD" } }),
    });
    assert.equal(early.status, 409, await early.clone().text());
    assert.equal((await early.json() as { code: string }).code, "BACKEND_UNAVAILABLE");
  }
  // A backend runs test runs once its Governor reports the invoker it starts them as (its heartbeat records it).
  await reportInvoker(backend.backendId, backendPrincipal);
  const ownerToken = await userTokenFor(0, owner);
  const memberToken = await userTokenFor(0, member);
  const foreignToken = await userTokenFor(1, foreignOwner);
  const create = (token: string, agentId: string, body: unknown) => fetch(
    `${baseUrl}/api/v1/agents/${encodeURIComponent(agentId)}/test-runs`,
    {
      method: "POST",
      headers: { ...portalHeaders(token, decodeJwt(token).user_id as string), "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  const input = { tools: ["issues.read"], prompt: "Summarize the open items.", spendCap: { amount: "1.00", currency: "USD" } };

  // Refused: a member, another tenant, an unknown runtime, a runtime not behind a governed entry, a tool outside the catalog.
  assert.equal((await create(memberToken, runtimeArn, input)).status, 403);
  assert.equal((await create(foreignToken, runtimeArn, input)).status, 404);
  assert.equal((await create(ownerToken, `${runtimeArn}-missing`, input)).status, 404);
  const ungoverned = await create(ownerToken, openArn, input);
  assert.equal(ungoverned.status, 409, await ungoverned.clone().text());
  assert.match((await ungoverned.json() as { reason: string }).reason, /governed entry/u);
  assert.equal((await create(ownerToken, runtimeArn, { ...input, tools: ["issues.delete"] })).status, 400);

  const accepted = await create(ownerToken, runtimeArn, input);
  assert.equal(accepted.status, 202, await accepted.clone().text());
  const requestId = (await accepted.json() as { requestId: string }).requestId;
  const [row] = await sql<Array<{ resource: Record<string, any> }>>`
    SELECT resource FROM run_requests WHERE request_id = ${requestId}
  `;
  assert.deepEqual(row!.resource.spec.agentRef, { id: runtimeArn });
  assert.deepEqual(row!.resource.spec.launcherRef, { id: runtimeArn });
  const heartbeat = await fetch(`${baseUrl}/api/v1/governor/heartbeat`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify({ invokerPrincipal: backendPrincipal }),
  });
  assert.equal(heartbeat.status, 200, await heartbeat.clone().text());

  const prepare = (status: Record<string, unknown>) => fetch(
    `${baseUrl}/api/v1/governor/resources/RunRequest/${requestId}/status`,
    {
      method: "PUT",
      headers: { ...governorHeaders(backend), "content-type": "application/json", "x-request-id": randomUUID() },
      body: JSON.stringify({
        updateId: randomUUID(),
        resourceVersion: row!.resource.metadata.resourceVersion,
        status: { observedGeneration: 1, conditions: [], phase: "Prepared", callerPrincipal: backendPrincipal, ...status },
      }),
    },
  );
  // A direct runtime run names no harness.
  assert.equal((await prepare({ harnessId: "some-harness" })).status, 400);
  const prepared = await prepare({});
  assert.equal(prepared.status, 200, await prepared.clone().text());
  const preparedRequest = await prepared.json() as Record<string, any>;
  assert.equal(preparedRequest.status.phase, "Prepared");
  assert.equal("harnessId" in preparedRequest.status, false);
  const [grant] = await sql<Array<{ document: Record<string, any> }>>`
    SELECT document FROM authority_resources
    WHERE kind = 'FlowGrant' AND resource_id = ${preparedRequest.spec.flowGrantRef.id}
  `;
  const signed = grant!.document.spec.signed;
  assert.deepEqual(signed.principal, {
    userRef: { id: owner },
    agentRef: { id: runtimeArn },
    callerPrincipals: [backendPrincipal],
  });
  assert.deepEqual(signed.toolsByStep, { [requestId]: ["issues.read"] });
  assert.deepEqual(signed.launcherToolsByStep, {});

  const claimed = await fetch(`${baseUrl}/api/v1/governor/resources/RunRequest/${requestId}/status`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json", "x-request-id": randomUUID() },
    body: JSON.stringify({
      updateId: randomUUID(),
      resourceVersion: preparedRequest.metadata.resourceVersion,
      status: {
        observedGeneration: preparedRequest.metadata.generation,
        conditions: [],
        phase: "Running",
        callerPrincipal: backendPrincipal,
      },
    }),
  });
  assert.equal(claimed.status, 200, await claimed.clone().text());
  const running = await claimed.json() as Record<string, any>;

  // A run the backend can't start ends Failed with a plain reason the person sees; nothing ends it twice.
  const fail = (resource: Record<string, any>, status: Record<string, unknown>) => fetch(
    `${baseUrl}/api/v1/governor/resources/RunRequest/${requestId}/status`,
    {
      method: "PUT",
      headers: { ...governorHeaders(backend), "content-type": "application/json", "x-request-id": randomUUID() },
      body: JSON.stringify({
        updateId: randomUUID(),
        resourceVersion: resource.metadata.resourceVersion,
        status: { observedGeneration: resource.metadata.generation, conditions: [], phase: "Failed", ...status },
      }),
    },
  );
  assert.equal((await fail(running, { failureReason: "x".repeat(301) })).status, 400);
  assert.equal((await fail(running, { failureReason: "The agent didn't start.", prompt: "secret" })).status, 400);
  assert.equal((await fail(running, {})).status, 400);
  // A Failed update claims no authority: one that names a caller or a harness is refused.
  assert.equal((await fail(running, { failureReason: "The agent didn't start.", callerPrincipal: backendPrincipal }))
    .status, 400);
  assert.equal((await fail(running, { failureReason: "The agent didn't start.", harnessId: "some-harness" })).status, 400);
  const failed = await fail(running, { failureReason: "The agent didn't start." });
  assert.equal(failed.status, 200, await failed.clone().text());
  const view = await (await fetch(`${baseUrl}/api/v1/test-runs/${requestId}`, {
    headers: portalHeaders(ownerToken, owner),
  })).json() as Record<string, unknown>;
  assert.equal(view.phase, "Failed");
  assert.equal(view.failureReason, "The agent didn't start.");
  const listed = (await (await fetch(`${baseUrl}/api/v1/runs`, { headers: portalHeaders(ownerToken, owner) }))
    .json() as { items: Array<Record<string, unknown>> }).items.find((item) => item.runId === requestId);
  assert.equal(listed?.status, "Failed");
  const again = await fail(await failed.json() as Record<string, any>, { failureReason: "Again." });
  assert.equal(again.status, 409, await again.clone().text());
});

test("a prepared test run whose caller is no longer the backend's invoker ends Failed and never holds up the next", async () => {
  // The Governor's own tests pin that it sends exactly this vector for such a request.
  const vector = JSON.parse(readFileSync(
    new URL("../../../contract/governor/v0/vectors/run-request/failed-status-update.json", import.meta.url),
    "utf8",
  )) as { status: Record<string, unknown> };
  const owner = randomUUID();
  await sql`INSERT INTO end_users (user_id, tenant_id, created_at) VALUES (${sql.uuid(owner)}, 'tenant-one', now())`;
  await sql`INSERT INTO tenant_owners (tenant_id, user_id, created_at) VALUES ('tenant-one', ${sql.uuid(owner)}, now())`;
  const runtimeArn = "arn:aws:bedrock-agentcore:example-region:example-account:runtime/stale-caller";
  const backend = await insertAgentBackend("tenant-one", runtimeArn, [{ name: "issues.read", action: "read" }], "stale-caller-instance");
  const [stored] = await sql<Array<{ inventory: AgentInventory }>>`
    SELECT inventory FROM backend_inventories WHERE backend_id = ${backend.backendId}
  `;
  const inventory = structuredClone(stored!.inventory);
  inventory.runtimes = [{ ...inventory.runtimes[0]!, governanceState: "governed" }];
  await sql`UPDATE backend_inventories SET inventory = ${sql.json(inventory)} WHERE backend_id = ${backend.backendId}`;
  const previousInvoker = "arn:aws:iam::example-account:role/previous-runner";
  const currentInvoker = "arn:aws:iam::example-account:role/current-runner";
  await reportInvoker(backend.backendId, previousInvoker);
  const ownerToken = await userTokenFor(0, owner);
  const create = async () => {
    const accepted = await fetch(`${baseUrl}/api/v1/agents/${encodeURIComponent(runtimeArn)}/test-runs`, {
      method: "POST",
      headers: { ...portalHeaders(ownerToken, owner), "content-type": "application/json" },
      body: JSON.stringify({ tools: [], prompt: "Say hello.", spendCap: { amount: "1.00", currency: "USD" } }),
    });
    assert.equal(accepted.status, 202, await accepted.clone().text());
    const requestId = (await accepted.json() as { requestId: string }).requestId;
    const [row] = await sql<Array<{ resource: Record<string, any> }>>`
      SELECT resource FROM run_requests WHERE request_id = ${requestId}
    `;
    return { requestId, resource: row!.resource };
  };
  const update = (requestId: string, resource: Record<string, any>, status: Record<string, unknown>) => fetch(
    `${baseUrl}/api/v1/governor/resources/RunRequest/${requestId}/status`,
    {
      method: "PUT",
      headers: { ...governorHeaders(backend), "content-type": "application/json", "x-request-id": randomUUID() },
      body: JSON.stringify({ updateId: randomUUID(), resourceVersion: resource.metadata.resourceVersion, status }),
    },
  );

  const first = await create();
  const prepared = await update(first.requestId, first.resource, {
    observedGeneration: first.resource.metadata.generation, conditions: [], phase: "Prepared",
    callerPrincipal: previousInvoker,
  });
  assert.equal(prepared.status, 200, await prepared.clone().text());
  const preparedRequest = await prepared.json() as Record<string, any>;
  // The backend now starts test runs as another principal, so the prepared request's caller is stale.
  await reportInvoker(backend.backendId, currentInvoker);
  const stale = await update(first.requestId, preparedRequest, {
    observedGeneration: preparedRequest.metadata.generation, conditions: [], phase: "Running",
    callerPrincipal: previousInvoker,
  });
  assert.equal(stale.status, 403, await stale.clone().text());

  const failed = await update(first.requestId, preparedRequest, {
    ...vector.status, observedGeneration: preparedRequest.metadata.generation,
  });
  assert.equal(failed.status, 200, await failed.clone().text());
  // The record keeps the caller it had; the Failed update granted nothing new.
  assert.equal((await failed.json() as Record<string, any>).status.callerPrincipal, previousInvoker);
  const view = await (await fetch(`${baseUrl}/api/v1/test-runs/${first.requestId}`, {
    headers: portalHeaders(ownerToken, owner),
  })).json() as Record<string, unknown>;
  assert.equal(view.phase, "Failed");
  assert.equal(view.failureReason, vector.status.failureReason);

  const second = await create();
  const next = await update(second.requestId, second.resource, {
    observedGeneration: second.resource.metadata.generation, conditions: [], phase: "Prepared",
    callerPrincipal: currentInvoker,
  });
  assert.equal(next.status, 200, await next.clone().text());
});

test("a test run that waits past its expiry reads as Failed, whether or not the backend reports it", async () => {
  const owner = randomUUID();
  await sql`INSERT INTO end_users (user_id, tenant_id, created_at) VALUES (${sql.uuid(owner)}, 'tenant-one', now())`;
  await sql`INSERT INTO tenant_owners (tenant_id, user_id, created_at) VALUES ('tenant-one', ${sql.uuid(owner)}, now())`;
  const runtimeArn = "arn:aws:bedrock-agentcore:example-region:example-account:runtime/expiring";
  const backend = await insertAgentBackend("tenant-one", runtimeArn, [{ name: "issues.read", action: "read" }], "expiring-instance");
  const [stored] = await sql<Array<{ inventory: AgentInventory }>>`
    SELECT inventory FROM backend_inventories WHERE backend_id = ${backend.backendId}
  `;
  const inventory = structuredClone(stored!.inventory);
  inventory.runtimes = [{ ...inventory.runtimes[0]!, governanceState: "governed" }];
  await sql`UPDATE backend_inventories SET inventory = ${sql.json(inventory)} WHERE backend_id = ${backend.backendId}`;
  await reportInvoker(backend.backendId, "arn:aws:iam::example-account:role/backend-runner");
  const ownerToken = await userTokenFor(0, owner);
  const accepted = await fetch(`${baseUrl}/api/v1/agents/${encodeURIComponent(runtimeArn)}/test-runs`, {
    method: "POST",
    headers: { ...portalHeaders(ownerToken, owner), "content-type": "application/json" },
    body: JSON.stringify({ tools: [], prompt: "Say hello.", spendCap: { amount: "1.00", currency: "USD" } }),
  });
  assert.equal(accepted.status, 202, await accepted.clone().text());
  const requestId = (await accepted.json() as { requestId: string }).requestId;
  await sql`
    UPDATE run_requests
    SET resource = jsonb_set(resource, '{spec,notAfter}', to_jsonb('2020-01-01T00:00:00.000Z'::text))
    WHERE request_id = ${requestId}
  `;
  const view = await (await fetch(`${baseUrl}/api/v1/test-runs/${requestId}`, {
    headers: portalHeaders(ownerToken, owner),
  })).json() as Record<string, unknown>;
  assert.equal(view.phase, "Failed");
  assert.equal(view.failureReason, "The test run expired before it started.");
  const listed = (await (await fetch(`${baseUrl}/api/v1/runs`, { headers: portalHeaders(ownerToken, owner) }))
    .json() as { items: Array<Record<string, unknown>> }).items.find((item) => item.runId === requestId);
  assert.equal(listed?.status, "Failed");
});

test("an owner test-runs a discovered harness on its governed runtime, with the harness as its agent", async () => {
  const owner = randomUUID();
  await sql`INSERT INTO end_users (user_id, tenant_id, created_at) VALUES (${sql.uuid(owner)}, 'tenant-one', now())`;
  await sql`INSERT INTO tenant_owners (tenant_id, user_id, created_at) VALUES ('tenant-one', ${sql.uuid(owner)}, now())`;
  const runtimeArn = "arn:aws:bedrock-agentcore:example-region:example-account:runtime/harness-host";
  const openRuntimeArn = "arn:aws:bedrock-agentcore:example-region:example-account:runtime/open-host";
  const harnessArn = "arn:aws:bedrock-agentcore:example-region:example-account:harness/demo-harness";
  const openHarnessArn = "arn:aws:bedrock-agentcore:example-region:example-account:harness/open-harness";
  const placelessHarnessArn = "arn:aws:bedrock-agentcore:example-region:example-account:harness/placeless-harness";
  const backendPrincipal = "arn:aws:iam::example-account:role/backend-runner";
  const backend = await insertAgentBackend("tenant-one", runtimeArn, [
    { name: "issues.read", action: "read" },
  ], "harness-backend-instance");
  // A backend runs test runs once its Governor reports the invoker it starts them as (its heartbeat records it).
  await reportInvoker(backend.backendId, backendPrincipal);
  const [stored] = await sql<Array<{ inventory: AgentInventory }>>`
    SELECT inventory FROM backend_inventories WHERE backend_id = ${backend.backendId}
  `;
  const inventory = structuredClone(stored!.inventory);
  const template = structuredClone(canonicalInventory.harnesses![0]!);
  const harnessOn = (arn: string, id: string, environment?: string) => {
    const harness = { ...structuredClone(template), harnessArn: arn, harnessId: id, harnessName: id };
    if (environment === undefined) delete harness.environment;
    else harness.environment = { type: "AGENTCORE_RUNTIME", runtimeArn: environment };
    return harness;
  };
  inventory.runtimes = [
    { ...inventory.runtimes[0]!, governanceState: "governed" },
    { ...inventory.runtimes[0]!, agentRuntimeArn: openRuntimeArn, agentRuntimeId: "open-host", governanceState: "ungoverned" },
  ];
  inventory.harnesses = [
    harnessOn(harnessArn, "demo-harness", runtimeArn),
    harnessOn(openHarnessArn, "open-harness", openRuntimeArn),
    harnessOn(placelessHarnessArn, "placeless-harness"),
  ];
  await sql`UPDATE backend_inventories SET inventory = ${sql.json(inventory)} WHERE backend_id = ${backend.backendId}`;
  const ownerToken = await userTokenFor(0, owner);
  const create = (agentId: string, body: unknown) => fetch(
    `${baseUrl}/api/v1/agents/${encodeURIComponent(agentId)}/test-runs`,
    {
      method: "POST",
      headers: { ...portalHeaders(ownerToken, owner), "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  const input = { tools: ["issues.read"], prompt: "Summarize the open items.", spendCap: { amount: "1.00", currency: "USD" } };

  // A harness whose runtime isn't behind a governed entry, or that runs on no runtime the backend reports: the plain
  // refusal, never "not found". Only an agent that truly doesn't exist is not found.
  for (const arn of [openHarnessArn, placelessHarnessArn]) {
    const refused = await create(arn, input);
    assert.equal(refused.status, 409, await refused.clone().text());
    assert.match((await refused.json() as { reason: string }).reason, /governed entry/u);
  }
  assert.equal((await create(`${harnessArn}-missing`, input)).status, 404);

  const accepted = await create(harnessArn, input);
  assert.equal(accepted.status, 202, await accepted.clone().text());
  const requestId = (await accepted.json() as { requestId: string }).requestId;
  const [row] = await sql<Array<{ resource: Record<string, any> }>>`
    SELECT resource FROM run_requests WHERE request_id = ${requestId}
  `;
  assert.deepEqual(row!.resource.spec.agentRef, { id: harnessArn });
  assert.deepEqual(row!.resource.spec.launcherRef, { id: runtimeArn });
  assert.deepEqual(row!.resource.spec.backendRef, { id: backend.backendId });

  // Runs lists the test run from its creation, before the backend starts it, with its live status.
  const listRuns = async (query = "") => (await (await fetch(`${baseUrl}/api/v1/runs${query}`, {
    headers: portalHeaders(ownerToken, owner),
  })).json() as { items: Array<Record<string, unknown>> }).items;
  const listed = (await listRuns()).filter((item) => item.runId === requestId);
  assert.equal(listed.length, 1);
  assert.equal(listed[0]!.agentId, harnessArn);
  assert.equal(listed[0]!.backendId, backend.backendId);
  assert.equal(listed[0]!.status, "Pending");
  assert.deepEqual((listed[0]!.startedBy as { kind: string; id: string }).id, owner);
  assert.equal((await listRuns("?status=Pending")).some((item) => item.runId === requestId), true);
  assert.equal((await listRuns(`?agent=${encodeURIComponent(harnessArn)}`)).some((item) => item.runId === requestId), true);
  assert.equal((await listRuns("?role=some-role")).some((item) => item.runId === requestId), false);
  assert.equal((await listRuns("?status=Running")).some((item) => item.runId === requestId), false);

  const heartbeat = await fetch(`${baseUrl}/api/v1/governor/heartbeat`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify({ invokerPrincipal: backendPrincipal }),
  });
  assert.equal(heartbeat.status, 200, await heartbeat.clone().text());
  const prepare = (status: Record<string, unknown>) => fetch(
    `${baseUrl}/api/v1/governor/resources/RunRequest/${requestId}/status`,
    {
      method: "PUT",
      headers: { ...governorHeaders(backend), "content-type": "application/json", "x-request-id": randomUUID() },
      body: JSON.stringify({
        updateId: randomUUID(),
        resourceVersion: row!.resource.metadata.resourceVersion,
        status: { observedGeneration: 1, conditions: [], phase: "Prepared", callerPrincipal: backendPrincipal, ...status },
      }),
    },
  );
  // A harness runs on its launcher: the Governor names the harness it starts.
  assert.equal((await prepare({})).status, 400);
  const prepared = await prepare({ harnessId: "demo-harness" });
  assert.equal(prepared.status, 200, await prepared.clone().text());
  const preparedRequest = await prepared.json() as Record<string, any>;
  const [grant] = await sql<Array<{ document: Record<string, any> }>>`
    SELECT document FROM authority_resources
    WHERE kind = 'FlowGrant' AND resource_id = ${preparedRequest.spec.flowGrantRef.id}
  `;
  assert.deepEqual(grant!.document.spec.signed.principal, {
    userRef: { id: owner },
    agentRef: { id: harnessArn },
    launcherRef: { id: runtimeArn },
    allowedHarnesses: ["demo-harness"],
    callerPrincipals: [backendPrincipal],
  });
});

test("an owner starts a prompt-only test run whose grant allows no tool", async () => {
  const owner = randomUUID();
  await sql`INSERT INTO end_users (user_id, tenant_id, created_at) VALUES (${sql.uuid(owner)}, 'tenant-one', now())`;
  await sql`INSERT INTO tenant_owners (tenant_id, user_id, created_at) VALUES ('tenant-one', ${sql.uuid(owner)}, now())`;
  const launcherArn = "arn:aws:bedrock-agentcore:example-region:example-account:runtime/prompt-only";
  const backendPrincipal = "arn:aws:iam::example-account:role/backend-runner";
  const backend = await insertAgentBackend("tenant-one", launcherArn, [
    { name: "issues.read", action: "read" },
  ], "prompt-only-instance");
  // A backend runs test runs once its Governor reports the invoker it starts them as (its heartbeat records it).
  await reportInvoker(backend.backendId, backendPrincipal);
  await sql`
    INSERT INTO registered_agents (
      tenant_id, agent_id, display_name, launcher_arn, owner_ref, tools, created_at, updated_at
    ) VALUES ('tenant-one', 'prompt-agent', 'Prompt agent', ${launcherArn}, 'platform-team',
      ${sql.json(["issues.read"])}, now(), now())
  `;
  const ownerToken = await userTokenFor(0, owner);
  const create = (body: unknown) => fetch(`${baseUrl}/api/v1/agents/prompt-agent/test-runs`, {
    method: "POST",
    headers: { ...portalHeaders(ownerToken, owner), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const input = { tools: [], prompt: "Say hello.", spendCap: { amount: "1.00", currency: "USD" } };

  // Still refused: a tool outside the envelope, a repeated tool, and an empty prompt.
  for (const invalid of [
    { ...input, tools: ["issues.delete"] },
    { ...input, tools: ["issues.read", "issues.read"] },
    { ...input, prompt: "" },
  ]) {
    assert.equal((await create(invalid)).status, 400, JSON.stringify(invalid));
  }
  const accepted = await create(input);
  assert.equal(accepted.status, 202, await accepted.clone().text());
  const requestId = (await accepted.json() as { requestId: string }).requestId;
  const [row] = await sql<Array<{ resource: Record<string, any> }>>`
    SELECT resource FROM run_requests WHERE request_id = ${requestId}
  `;
  assert.deepEqual(row!.resource.spec.tools, []);

  const heartbeat = await fetch(`${baseUrl}/api/v1/governor/heartbeat`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify({ invokerPrincipal: backendPrincipal }),
  });
  assert.equal(heartbeat.status, 200, await heartbeat.clone().text());
  const updateId = randomUUID();
  const prepared = await fetch(`${baseUrl}/api/v1/governor/resources/RunRequest/${requestId}/status`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json", "x-request-id": updateId },
    body: JSON.stringify({
      updateId,
      resourceVersion: row!.resource.metadata.resourceVersion,
      status: {
        observedGeneration: 1,
        conditions: [],
        phase: "Prepared",
        callerPrincipal: backendPrincipal,
        harnessId: "prompt-harness",
      },
    }),
  });
  assert.equal(prepared.status, 200, await prepared.clone().text());
  const preparedRequest = await prepared.json() as Record<string, any>;
  const [grant] = await sql<Array<{ document: Record<string, any> }>>`
    SELECT document FROM authority_resources
    WHERE kind = 'FlowGrant' AND resource_id = ${preparedRequest.spec.flowGrantRef.id}
  `;
  // The grant allows no tool, so admission gives the run token an empty tool list and every call is refused.
  assert.deepEqual(grant!.document.spec.signed.toolsByStep, { [requestId]: [] });
  assert.deepEqual(grant!.document.spec.signed.launcherToolsByStep, { [requestId]: [] });
});

test("an owner creates an exact-tool RunRequest and the enrolled backend prepares its short-lived grant", async () => {
  const owner = randomUUID();
  const member = randomUUID();
  const foreignOwner = randomUUID();
  await sql`
    INSERT INTO end_users (user_id, tenant_id, created_at) VALUES
      (${sql.uuid(owner)}, 'tenant-one', now()),
      (${sql.uuid(member)}, 'tenant-one', now()),
      (${sql.uuid(foreignOwner)}, 'tenant-two', now())
  `;
  await sql`
    INSERT INTO tenant_owners (tenant_id, user_id, created_at) VALUES
      ('tenant-one', ${sql.uuid(owner)}, now()),
      ('tenant-two', ${sql.uuid(foreignOwner)}, now())
  `;
  const launcherArn = "arn:aws:bedrock-agentcore:example-region:example-account:runtime/shared";
  const backendPrincipal = "arn:aws:iam::example-account:role/backend-runner";
  const backend = await insertAgentBackend("tenant-one", launcherArn, [
    { name: "issues.read", action: "read" },
    { name: "issues.edit", action: "write" },
  ], "backend-instance-one");
  // A backend runs test runs once its Governor reports the invoker it starts them as (its heartbeat records it).
  await reportInvoker(backend.backendId, backendPrincipal);
  const foreignBackend = await insertAgentBackend(
    "tenant-two",
    "arn:aws:bedrock-agentcore:example-region:other-example-account:runtime/shared",
    [{ name: "issues.read", action: "read" }],
    "backend-instance-two",
  );
  await sql`
    INSERT INTO registered_agents (
      tenant_id, agent_id, display_name, launcher_arn, owner_ref, tools, created_at, updated_at
    ) VALUES
      ('tenant-one', 'review-agent', 'Review agent', ${launcherArn}, 'platform-team',
       ${sql.json(["issues.read", "issues.delete"])}, now(), now()),
      ('tenant-two', 'review-agent', 'Other review agent',
       'arn:aws:bedrock-agentcore:example-region:other-example-account:runtime/shared',
       'other-team', ${sql.json(["issues.read"])}, now(), now())
  `;
  const ownerToken = await userTokenFor(0, owner);
  const memberToken = await userTokenFor(0, member);
  const foreignToken = await userTokenFor(1, foreignOwner);
  const create = (token: string, body: unknown) => fetch(
    `${baseUrl}/api/v1/agents/review-agent/test-runs`,
    {
      method: "POST",
      headers: {
        ...portalHeaders(token, decodeJwt(token).user_id as string),
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    },
  );
  const input = {
    tools: ["issues.read"],
    prompt: "Summarize the open items.",
    spendCap: { amount: "1.00", currency: "USD" },
  };

  assert.equal((await create(memberToken, input)).status, 403);
  assert.equal((await create(foreignToken, { ...input, tools: ["issues.edit"] })).status, 400);
  for (const invalid of [
    { ...input, tools: ["issues.read", "issues.read"] },
    { ...input, tools: ["issues.edit"] },
    { ...input, tools: ["issues.delete"] },
    { tools: input.tools, prompt: input.prompt },
  ]) {
    const refused = await create(ownerToken, invalid);
    assert.equal(refused.status, 400, await refused.clone().text());
  }

  const accepted = await create(ownerToken, input);
  assert.equal(accepted.status, 202, await accepted.clone().text());
  const view = await accepted.json() as Record<string, any>;
  assert.equal(view.phase, "Pending");
  assert.equal("prompt" in view, false);
  assert.equal(JSON.stringify(view).includes(input.prompt), false);
  const requestId = view.requestId as string;

  const listed = await fetch(`${baseUrl}/api/v1/governor/resources?limit=100`, {
    headers: governorHeaders(backend),
  });
  assert.equal(listed.status, 200, await listed.clone().text());
  const resources = await listed.json() as { items: Array<Record<string, any>> };
  const request = resources.items.find((item) => item.kind === "RunRequest");
  assert.ok(request);
  assert.equal(request.metadata.id, requestId);
  assert.deepEqual(request.spec, {
    backendRef: { id: backend.backendId },
    agentRef: { id: "review-agent" },
    launcherRef: { id: launcherArn },
    principal: { userRef: { id: owner } },
    tools: ["issues.read"],
    prompt: input.prompt,
    spendCap: input.spendCap,
    notAfter: request.spec.notAfter,
  });
  assert.ok(Date.parse(request.spec.notAfter) > Date.now());
  assert.equal((await sql<Array<{ count: string }>>`
    SELECT count(*)::text AS count FROM authority_resources WHERE kind = 'FlowGrant'
  `)[0]?.count, "0");

  const prepare = (target: typeof backend, principal: string, updateId = randomUUID()) => fetch(
    `${baseUrl}/api/v1/governor/resources/RunRequest/${requestId}/status`,
    {
      method: "PUT",
      headers: { ...governorHeaders(target), "content-type": "application/json", "x-request-id": updateId },
      body: JSON.stringify({
        updateId,
        resourceVersion: request.metadata.resourceVersion,
        status: {
          observedGeneration: 1,
          conditions: [],
          phase: "Prepared",
          callerPrincipal: principal,
          harnessId: "review-harness",
        },
      }),
    },
  );
  // A backend that stops reporting its invoker after the request was made: preparing it is refused.
  await sql`
    UPDATE backend_registrations SET backend_resource = backend_resource #- '{spec,invokerPrincipal}'
    WHERE backend_id = ${backend.backendId}
  `;
  const missingInvoker = await prepare(backend, backendPrincipal);
  assert.equal(missingInvoker.status, 409);
  assert.match((await missingInvoker.json() as { reason: string }).reason, /backend has not reported its invoker yet/u);
  const heartbeat = await fetch(`${baseUrl}/api/v1/governor/heartbeat`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify({ invokerPrincipal: backendPrincipal }),
  });
  assert.equal(heartbeat.status, 200, await heartbeat.clone().text());
  const [publishedBackend] = await sql<Array<{ backend_resource: Record<string, any> }>>`
    SELECT backend_resource FROM backend_registrations WHERE backend_id = ${backend.backendId}
  `;
  assert.equal(publishedBackend?.backend_resource.spec.invokerPrincipal, backendPrincipal);
  const wrongPrincipal = await prepare(backend, "arn:aws:iam::example-account:role/other-runner");
  assert.equal(wrongPrincipal.status, 403);
  assert.match((await wrongPrincipal.json() as { reason: string }).reason, /reported invoker/u);
  assert.equal((await prepare(foreignBackend, backendPrincipal)).status, 404);

  const withoutHarness = await fetch(`${baseUrl}/api/v1/governor/resources/RunRequest/${requestId}/status`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json", "x-request-id": randomUUID() },
    body: JSON.stringify({
      updateId: randomUUID(),
      resourceVersion: request.metadata.resourceVersion,
      status: { observedGeneration: 1, conditions: [], phase: "Prepared", callerPrincipal: backendPrincipal },
    }),
  });
  assert.equal(withoutHarness.status, 400, "a launcher run still names its harness");

  const prepareId = randomUUID();
  const prepared = await prepare(backend, backendPrincipal, prepareId);
  assert.equal(prepared.status, 200, await prepared.clone().text());
  const preparedRequest = await prepared.json() as Record<string, any>;
  assert.equal(preparedRequest.status.phase, "Prepared");
  assert.equal(preparedRequest.spec.prompt, input.prompt);
  assert.ok(preparedRequest.spec.flowGrantRef);
  const replay = await prepare(backend, backendPrincipal, prepareId);
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.deepEqual(await replay.json(), preparedRequest);
  const changedReplay = await prepare(
    backend,
    "arn:aws:iam::example-account:role/other-runner",
    prepareId,
  );
  assert.equal(changedReplay.status, 409);
  assert.match((await changedReplay.json() as { reason: string }).reason, /already used/u);
  const updateStatus = (resourceVersion: string, phase: "Running" | "Succeeded", extra: Record<string, unknown> = {}) => fetch(
    `${baseUrl}/api/v1/governor/resources/RunRequest/${requestId}/status`,
    {
      method: "PUT",
      headers: { ...governorHeaders(backend), "content-type": "application/json", "x-request-id": randomUUID() },
      body: JSON.stringify({
        updateId: randomUUID(),
        resourceVersion,
        status: {
          observedGeneration: 2,
          conditions: [],
          phase,
          callerPrincipal: backendPrincipal,
          harnessId: "review-harness",
          ...extra,
        },
      }),
    },
  );
  const claimed = await updateStatus(preparedRequest.metadata.resourceVersion, "Running");
  assert.equal(claimed.status, 200, await claimed.clone().text());
  const runningRequest = await claimed.json() as Record<string, any>;
  assert.equal(runningRequest.status.phase, "Running");
  const duplicateClaim = await updateStatus(preparedRequest.metadata.resourceVersion, "Running");
  assert.equal(duplicateClaim.status, 409);
  const wrongCompletionRun = await updateStatus(runningRequest.metadata.resourceVersion, "Succeeded", {
    runRef: { id: randomUUID() },
  });
  assert.equal(wrongCompletionRun.status, 409);
  assert.match((await wrongCompletionRun.json() as { reason: string }).reason, /does not match the test run request/u);
  const earlyCompletion = await updateStatus(runningRequest.metadata.resourceVersion, "Succeeded", {
    runRef: { id: requestId },
  });
  assert.equal(earlyCompletion.status, 409);
  assert.match((await earlyCompletion.json() as { reason: string }).reason, /has not been materialized/u);
  const materialize = (target: typeof backend, id = requestId) => fetch(
    `${baseUrl}/api/v1/governor/runs/${id}`,
    {
      method: "PUT",
      headers: { ...governorHeaders(target), "content-type": "application/json" },
      body: JSON.stringify({}),
    },
  );
  assert.equal((await materialize(foreignBackend)).status, 404);
  assert.equal((await materialize(backend, randomUUID())).status, 404);
  await sql`
    UPDATE run_requests
    SET resource = jsonb_set(resource, '{spec,flowGrantRef,digest}', to_jsonb(${`sha256:${"b".repeat(64)}`}::text))
    WHERE request_id = ${requestId}
  `;
  assert.equal((await materialize(backend)).status, 409);
  await sql`
    UPDATE run_requests
    SET resource = jsonb_set(resource, '{spec,flowGrantRef,digest}', to_jsonb(${preparedRequest.spec.flowGrantRef.digest}::text))
    WHERE request_id = ${requestId}
  `;
  const materialized = await materialize(backend);
  assert.equal(materialized.status, 201, await materialized.clone().text());
  const run = await materialized.json() as Record<string, any>;
  assert.equal(run.metadata.id, requestId);
  assert.deepEqual(run.spec.principal, { userRef: { id: owner } });
  assert.deepEqual(run.spec.agentDefinitionRef, { id: "review-agent" });
  assert.deepEqual(run.spec.backendRef, { id: backend.backendId });
  assert.deepEqual(run.spec.policySnapshotRef, {
    id: preparedRequest.spec.flowGrantRef.id,
    sequence: 1,
  });
  assert.deepEqual(run.spec.inputs, {});
  const materializedReplay = await materialize(backend);
  assert.equal(materializedReplay.status, 200);
  assert.deepEqual(await materializedReplay.json(), run);
  const runEvent = {
    apiVersion: "v0",
    kind: "RunEvent",
    eventId: randomUUID(),
    sequence: 1,
    eventType: "toolCall",
    runRef: { id: requestId },
    attemptId: requestId,
    occurredAt: new Date().toISOString(),
    payload: {
      callId: "call-one",
      toolName: "issues.read",
      decision: {
        effect: "allow",
        reason: "The tool is in the run envelope.",
        policySnapshotRef: { id: preparedRequest.spec.flowGrantRef.id },
      },
      outcome: { status: "succeeded" },
    },
  };
  const postEvents = (event: Record<string, any>) => fetch(`${baseUrl}/api/v1/governor/runs/${requestId}/events`, {
    method: "POST",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify({ attemptId: requestId, events: [event] }),
  });
  const wrongPolicyEvent = structuredClone(runEvent);
  wrongPolicyEvent.payload.decision.policySnapshotRef.id = "another-policy";
  const wrongPolicy = await postEvents(wrongPolicyEvent);
  assert.equal(wrongPolicy.status, 409);
  assert.match((await wrongPolicy.json() as { reason: string }).reason, /policy does not match the Run/u);
  const outsideGrantEvent = structuredClone(runEvent);
  outsideGrantEvent.payload.toolName = "issues.delete";
  const outsideGrant = await postEvents(outsideGrantEvent);
  assert.equal(outsideGrant.status, 403);
  assert.match((await outsideGrant.json() as { reason: string }).reason, /tool is not in the Run's FlowGrant/u);
  const [{ refusedEventCount }] = await sql<Array<{ refusedEventCount: string }>>`
    SELECT count(*)::text AS "refusedEventCount" FROM run_events WHERE run_id = ${requestId}
  `;
  assert.equal(refusedEventCount, "0");
  const events = await postEvents(runEvent);
  assert.equal(events.status, 200, await events.clone().text());
  // The agent's answer, in two ordered parts, kept exactly as given.
  const answerEvent = (sequence: number, text: string, part: number, parts: number) => ({
    apiVersion: "v0",
    kind: "RunEvent",
    eventId: randomUUID(),
    sequence,
    eventType: "answer",
    runRef: { id: requestId },
    attemptId: requestId,
    occurredAt: new Date().toISOString(),
    payload: { text, part, parts },
  });
  const answers = await fetch(`${baseUrl}/api/v1/governor/runs/${requestId}/events`, {
    method: "POST",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify({
      attemptId: requestId,
      events: [answerEvent(2, "You have 2 open items:\n", 1, 2), answerEvent(3, "  • one\n  • two", 2, 2)],
    }),
  });
  assert.equal(answers.status, 200, await answers.clone().text());
  // Refused: a part beyond its count, and a part already given.
  for (const [label, part, parts] of [["beyond", 3, 2], ["repeated", 1, 2]] as const) {
    const refused = await postEvents(answerEvent(4, "extra", part, parts));
    assert.equal(refused.status, 400, label);
  }
  // The gateway's verdicts: the tool, allowed, refused or awaiting consent, the reason and the time. Never arguments.
  const postVerdicts = (requestKey: string, verdicts: unknown[]) => fetch(`${baseUrl}/api/v1/governor/runs/${requestId}/tool-verdicts`, {
    method: "POST",
    headers: { ...governorHeaders(backend), "content-type": "application/json", "x-request-id": requestKey },
    body: JSON.stringify({ verdicts }),
  });
  const occurredAt = new Date().toISOString();
  // An ordinary event cannot take a gateway verdict's identity, so it can neither pose as one nor block one.
  // A tool call that is otherwise valid (granted tool, the Run's policy, the next sequence).
  const posing = { ...structuredClone(runEvent), eventId: "gateway-call-1", sequence: 4 };
  const posed = await postEvents(posing);
  assert.equal(posed.status, 400, await posed.clone().text());
  assert.match((await posed.json() as { reason: string }).reason, /reserved/u);
  // Another backend cannot report verdicts for this backend's Run, and nothing is written.
  const foreignVerdicts = await fetch(`${baseUrl}/api/v1/governor/runs/${requestId}/tool-verdicts`, {
    method: "POST",
    headers: { ...governorHeaders(foreignBackend), "content-type": "application/json" },
    body: JSON.stringify({ verdicts: [
      { callId: "1", toolName: "issues.read", effect: "allow", reason: "Allowed.", occurredAt },
    ] }),
  });
  assert.equal(foreignVerdicts.status, 404);
  const [{ gatewayEvents }] = await sql<Array<{ gatewayEvents: string }>>`
    SELECT count(*)::text AS "gatewayEvents" FROM run_events WHERE run_id = ${requestId} AND event_id LIKE 'gateway-call-%'
  `;
  assert.equal(gatewayEvents, "0");
  const verdicts = [
    { callId: "1", toolName: "issues.read", effect: "allow", reason: "The tool is in the run's tools.", occurredAt },
    // A refused call may name a tool outside the grant: a refusal claims no authority.
    { callId: "2", toolName: "issues.delete", effect: "deny", reason: "Not in this run's tools.", occurredAt },
    { callId: "3", toolName: "issues.read", effect: "ask", reason: "Consent is required.", occurredAt },
  ];
  const recorded = await postVerdicts(`verdicts-${requestId}`, verdicts);
  assert.equal(recorded.status, 200, await recorded.clone().text());
  const recordedIds = (await recorded.json() as { acceptedEventIds: string[] }).acceptedEventIds;
  assert.deepEqual(recordedIds, ["gateway-call-1", "gateway-call-2", "gateway-call-3"]);
  // The same request again is the same answer, not a second record.
  assert.deepEqual(await (await postVerdicts(`verdicts-${requestId}`, verdicts)).json(), { acceptedEventIds: recordedIds });
  // Refused: an allowed call outside the grant, a verdict carrying arguments, and a call already recorded.
  assert.equal((await postVerdicts(`outside-${requestId}`, [
    { callId: "4", toolName: "issues.delete", effect: "allow", reason: "Allowed.", occurredAt },
  ])).status, 403);
  assert.equal((await postVerdicts(`arguments-${requestId}`, [
    { callId: "4", toolName: "issues.read", effect: "allow", reason: "Allowed.", occurredAt, arguments: { text: "private" } },
  ])).status, 400);
  assert.equal((await postVerdicts(`unknown-${requestId}`, [
    { callId: "4", toolName: "issues.read", effect: "future", reason: "Unknown.", occurredAt },
  ])).status, 400);
  assert.equal((await postVerdicts(`again-${requestId}`, [verdicts[0]])).status, 409);
  const completed = await updateStatus(runningRequest.metadata.resourceVersion, "Succeeded", {
    runRef: { id: requestId },
  });
  assert.equal(completed.status, 200, await completed.clone().text());
  const [grant] = await sql<Array<{ document: Record<string, any> }>>`
    SELECT document FROM authority_resources
    WHERE kind = 'FlowGrant' AND resource_id = ${preparedRequest.spec.flowGrantRef.id}
  `;
  assert.ok(grant);
  const signed = grant.document.spec.signed;
  assert.deepEqual(signed.principal, {
    userRef: { id: owner },
    agentRef: { id: "review-agent" },
    launcherRef: { id: launcherArn },
    allowedHarnesses: ["review-harness"],
    callerPrincipals: [backendPrincipal],
  });
  assert.deepEqual(signed.toolsByStep, { [requestId]: ["issues.read"] });
  assert.deepEqual(signed.launcherToolsByStep, { [requestId]: ["issues.read"] });
  assert.deepEqual(signed.spendCap, input.spendCap);
  assert.equal(signed.notAfter, request.spec.notAfter);

  const read = await fetch(`${baseUrl}/api/v1/test-runs/${requestId}`, {
    headers: portalHeaders(ownerToken, owner),
  });
  assert.equal(read.status, 200);
  const readView = await read.json() as Record<string, unknown>;
  assert.equal(readView.phase, "Succeeded");
  assert.equal(readView.runId, requestId);
  assert.equal("resultText" in readView, false);
  assert.equal(JSON.stringify(readView).includes(input.prompt), false);
  const runRead = await fetch(`${baseUrl}/api/v1/runs/${requestId}`, {
    headers: portalHeaders(ownerToken, owner),
  });
  assert.equal(runRead.status, 200, await runRead.clone().text());
  const runView = await runRead.json() as Record<string, any>;
  assert.deepEqual(runView.startedBy, { kind: "person", id: owner });
  // The Run page shows what the owner asked for: the prompt, the tools, the spend cap and when the grant expires.
  assert.deepEqual(runView.testRun, {
    prompt: input.prompt,
    tools: ["issues.read"],
    spendCap: input.spendCap,
    expiresAt: request.spec.notAfter,
  });
  assert.equal("roleRef" in runView, false);
  // A test run is recorded only after its call returned, so its Run is finished and has nothing left to stop.
  assert.equal(runView.status, "Succeeded");
  assert.equal(runView.canStop, false);
  const [{ finishedAt }] = await sql<Array<{ finishedAt: string | null }>>`
    SELECT document -> 'status' ->> 'finishedAt' AS "finishedAt" FROM runs WHERE run_id = ${requestId}
  `;
  assert.ok(finishedAt !== null && Number.isFinite(Date.parse(finishedAt)));
  // A test-run Run stored as Running before this change is not stoppable either: Stop records no stop request,
  // so the backend is never asked to cancel a run its authority table does not know.
  await sql`
    UPDATE runs SET document = jsonb_set(document, '{status,phase}', to_jsonb('Running'::text))
    WHERE run_id = ${requestId}
  `;
  const olderRead = await fetch(`${baseUrl}/api/v1/runs/${requestId}`, { headers: portalHeaders(ownerToken, owner) });
  assert.equal((await olderRead.json() as Record<string, any>).canStop, false);
  const stopFinished = await fetch(`${baseUrl}/api/v1/runs/${requestId}/stop`, {
    method: "POST",
    headers: { ...portalHeaders(ownerToken, owner), "content-type": "application/json" },
    body: JSON.stringify({ reason: "Stop a finished test run." }),
  });
  assert.equal(stopFinished.status, 204, await stopFinished.clone().text());
  const [{ desiredState, stopRequest }] = await sql<Array<{ desiredState: string; stopRequest: unknown }>>`
    SELECT document -> 'spec' ->> 'desiredState' AS "desiredState", document -> 'spec' -> 'stopRequest' AS "stopRequest"
    FROM runs WHERE run_id = ${requestId}
  `;
  assert.equal(desiredState, "Active");
  assert.equal(stopRequest, null);
  const eventRead = await fetch(`${baseUrl}/api/v1/runs/${requestId}/events`, {
    headers: portalHeaders(ownerToken, owner),
  });
  assert.equal(eventRead.status, 200);
  const readEvents = (await eventRead.json() as Record<string, any>).items;
  assert.deepEqual(readEvents[0].toolCall, {
    toolName: "issues.read",
    source: "runtime",
    decision: { effect: "allow", reason: "The tool is in the run envelope." },
    outcome: { status: "succeeded" },
  });
  assert.deepEqual(readEvents.slice(1, 3).map((event: Record<string, any>) => event.answer), [
    { text: "You have 2 open items:\n", part: 1, parts: 2 },
    { text: "  • one\n  • two", part: 2, parts: 2 },
  ]);
  assert.deepEqual(readEvents.slice(3).map((event: Record<string, any>) => event.toolCall), [
    {
      toolName: "issues.read",
      source: "gateway",
      decision: { effect: "allow", reason: "The tool is in the run's tools." },
      outcome: { status: "forwarded" },
    },
    {
      toolName: "issues.delete",
      source: "gateway",
      decision: { effect: "deny", reason: "Not in this run's tools." },
      outcome: { status: "notExecuted" },
    },
    {
      toolName: "issues.read",
      source: "gateway",
      decision: { effect: "ask", reason: "Consent is required." },
      outcome: { status: "notExecuted" },
    },
  ]);
  assert.equal((await fetch(`${baseUrl}/api/v1/test-runs/${requestId}`, {
    headers: portalHeaders(foreignToken, foreignOwner),
  })).status, 404);

  await sql`
    UPDATE run_requests
    SET resource = jsonb_set(resource, '{spec,notAfter}', to_jsonb('2020-01-01T00:00:00Z'::text))
    WHERE request_id = ${requestId}
  `;
  const expired = await prepare(backend, backendPrincipal);
  assert.equal(expired.status, 409);
  assert.match((await expired.json() as { reason: string }).reason, /expired/u);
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

test("issues and accepts portal tokens for the canonical public origin", async () => {
  const token = await tokenFor(0);
  assert.equal(decodeJwt(token).iss, publicOrigin);
  assert.equal((await fetch(`${baseUrl}/api/v1/backends`, {
    headers: portalHeaders(token),
  })).status, 200);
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

test("refuses portal tokens with the wrong issuer, algorithm, or configured client", async () => {
  const now = Math.floor(Date.now() / 1000);
  const claims = { tenant_id: "tenant-one", client_id: "client-one" };
  const wrongIssuer = await new SignJWT(claims)
    .setProtectedHeader({ alg: "ES256", kid: "token-key-one", typ: "JWT" })
    .setIssuer("https://issuer.example.test")
    .setAudience("portal-audience")
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(tokenKey);
  const wrongAlgorithm = await new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "token-key-one", typ: "JWT" })
    .setIssuer(baseUrl)
    .setAudience("portal-audience")
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(wrongAlgorithmKey);
  const removedClient = await new SignJWT({ tenant_id: "tenant-one", client_id: "removed-client" })
    .setProtectedHeader({ alg: "ES256", kid: "token-key-one", typ: "JWT" })
    .setIssuer(baseUrl)
    .setAudience("portal-audience")
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(tokenKey);

  for (const token of [wrongIssuer, wrongAlgorithm, removedClient]) {
    const response = await fetch(`${baseUrl}/api/v1/backends`, {
      headers: portalHeaders(token),
    });
    assert.equal(response.status, 401);
    assert.equal((await response.json() as { code: string }).code, "AUTHENTICATION_FAILED");
  }
});

test("refuses inventory from a backend without a tenant", async () => {
  const backend = await insertBackend(null);
  const response = await fetch(`${baseUrl}/api/v1/governor/inventory`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify({ inventory }),
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json() as { code: string }).code, "PERMISSION_DENIED");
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
  const inventoryAgent = inventory.graph!.nodes.find((node) => node.role === "agent")!;
  const inventoryReport = (await sql<Array<{ reported_at: Date }>>`
    SELECT reported_at FROM backend_inventories WHERE backend_id = ${first.backendId}
  `)[0]!;
  assert.deepEqual(await agents.json(), {
    items: inventory.runtimes,
    agentItems: [{
      agentId: inventory.runtimes[0]!.agentRuntimeArn,
      displayName: inventory.runtimes[0]!.agentRuntimeName,
      assurance: "attested",
      backend: { id: first.backendId, type: "test", name: "Test backend" },
      kind: inventoryAgent.nativeKind,
      identityNote: inventoryAgent.identity!.note,
      status: inventory.runtimes[0]!.status,
      governanceState: inventory.runtimes[0]!.governanceState,
      instances: { status: "notReported" },
      findingCount: inventory.findings.length,
      lastSeenAt: inventoryReport.reported_at.toISOString(),
    }],
  });

  const agentNode = inventory.graph!.nodes.find((node) => node.role === "agent")!;
  const agentId = agentNode.nativeRef!;
  const detail = await fetch(`${baseUrl}/api/v1/agents/${encodeURIComponent(agentId)}`, {
    headers: portalHeaders(firstToken),
  });
  assert.equal(detail.status, 200);
  const projected = await detail.json() as AgentInventory & { agent: AgentReadItem };
  assert.equal(projected.agent.agentId, agentId);
  assert.deepEqual(projected.runtimes, []);
  assert.deepEqual(projected.gateways, []);
  assert.deepEqual(projected.findings, []);
  assert.equal(projected.graph?.nodes.some((node) => node.id === agentNode.id), true);
  assert.equal(JSON.stringify(projected).includes("Gateway One"), false, "a disconnected legacy gateway is not projected");

  const hiddenAgent = await fetch(`${baseUrl}/api/v1/agents/${encodeURIComponent(agentId)}`, {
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

// The backend page names a backend by the identity it registered with, only inside the caller's tenant.
test("lists each backend's registered identity inside the caller's tenant", async () => {
  const first = await insertBackend("tenant-one", "first-account");
  const second = await insertBackend("tenant-one", "second-account");
  const foreign = await insertBackend("tenant-two", "foreign-account");

  const listed = await fetch(`${baseUrl}/api/v1/backends`, { headers: portalHeaders(await tokenFor(0)) });
  assert.equal(listed.status, 200);
  const list = await listed.json() as { identities: Array<{ backendId: string; backendIdentity: string }> };
  assert.deepEqual(
    list.identities,
    [
      { backendId: first.backendId, backendIdentity: "first-account" },
      { backendId: second.backendId, backendIdentity: "second-account" },
    ].sort((left, right) => left.backendId.localeCompare(right.backendId)),
  );
  assert.equal(JSON.stringify(list).includes(foreign.backendId), false);
  assert.equal(JSON.stringify(list).includes("foreign-account"), false);

  const other = await fetch(`${baseUrl}/api/v1/backends`, { headers: portalHeaders(await tokenFor(1)) });
  assert.deepEqual(
    (await other.json() as { identities: unknown[] }).identities,
    [{ backendId: foreign.backendId, backendIdentity: "foreign-account" }],
  );
});

// The backend page's Inventory tab reads the latest stored report for one backend of the caller's tenant.
test("reads one backend's latest inventory, and refuses another tenant's backend", async () => {
  const first = await insertBackend("tenant-one");
  const unreported = await insertBackend("tenant-one");
  const foreign = await insertBackend("tenant-two");
  for (const backend of [first, foreign]) {
    const stored = await fetch(`${baseUrl}/api/v1/governor/inventory`, {
      method: "PUT",
      headers: { ...governorHeaders(backend), "content-type": "application/json" },
      body: JSON.stringify({ inventory: canonicalInventory }),
    });
    assert.equal(stored.status, 204);
  }
  const token = await tokenFor(0);

  const read = await fetch(`${baseUrl}/api/v1/backends/${first.backendId}/inventory`, {
    headers: portalHeaders(token),
  });
  assert.equal(read.status, 200);
  const view = await read.json() as Record<string, unknown>;
  assert.deepEqual({ ...view, reportedAt: typeof view.reportedAt }, {
    backendId: first.backendId,
    reportedAt: "string",
    source: "scheduled",
    reports: [{
      reportedAt: view.reportedAt,
      source: "scheduled",
      runtimeCount: canonicalInventory.runtimes.length,
      gatewayCount: canonicalInventory.gateways.length,
      findingCount: canonicalInventory.findings.length,
    }],
    // The control plane adds the inference route; the example's endpoint is on no configured gateway.
    inventory: {
      ...canonicalInventory,
      runtimes: canonicalInventory.runtimes.map((runtime) => ({
        ...runtime,
        inference: { ...runtime.inference!, route: "gateway" },
      })),
    },
  });

  for (const backendId of [foreign.backendId, unreported.backendId, "missing-backend"]) {
    const refused = await fetch(`${baseUrl}/api/v1/backends/${backendId}/inventory`, {
      headers: portalHeaders(token),
    });
    assert.equal(refused.status, 404, backendId);
    assert.equal(JSON.stringify(await refused.json()).includes("agentRuntimeArn"), false);
  }

  const audits = await sql<{ operation: string; resource_id: string | null }[]>`
    SELECT operation, resource_id FROM portal_read_audit WHERE operation = 'backends.inventory.read'
  `;
  assert.deepEqual(audits, [{ operation: "backends.inventory.read", resource_id: first.backendId }]);
});

// The Governor tab's scans list a backend's requested discoveries, newest first, inside the caller's tenant.
test("lists one backend's discovery requests, and refuses another tenant's backend", async () => {
  const first = await insertBackend("tenant-one");
  const foreign = await insertBackend("tenant-two");
  const token = await tokenFor(0);
  const requested: string[] = [];
  for (let index = 0; index < 2; index += 1) {
    const created = await fetch(`${baseUrl}/api/v1/backends/${first.backendId}/discovery-requests`, {
      method: "POST",
      headers: portalHeaders(token),
    });
    assert.equal(created.status, 202);
    requested.push((await created.json() as { requestId: string }).requestId);
  }
  const foreignRequest = await fetch(`${baseUrl}/api/v1/backends/${foreign.backendId}/discovery-requests`, {
    method: "POST",
    headers: portalHeaders(await tokenFor(1)),
  });
  assert.equal(foreignRequest.status, 202);
  const foreignId = (await foreignRequest.json() as { requestId: string }).requestId;

  const listed = await fetch(`${baseUrl}/api/v1/backends/${first.backendId}/discovery-requests`, {
    headers: portalHeaders(token),
  });
  assert.equal(listed.status, 200);
  const list = await listed.json() as { items: Array<{ requestId: string; status: string; createdAt: string }> };
  assert.deepEqual(list.items.map(({ requestId, status }) => ({ requestId, status })), [
    { requestId: requested[1], status: "pending" },
    { requestId: requested[0], status: "pending" },
  ]);
  for (const item of list.items) assert.ok(Number.isFinite(Date.parse(item.createdAt)));
  assert.equal(JSON.stringify(list).includes(foreignId), false);

  const refused = await fetch(`${baseUrl}/api/v1/backends/${foreign.backendId}/discovery-requests`, {
    headers: portalHeaders(token),
  });
  assert.equal(refused.status, 404);
  assert.equal(JSON.stringify(await refused.json()).includes(foreignId), false);
});

test("lists and reads a discovered agent only from the neutral graph", async () => {
  const backend = await insertBackend("tenant-one");
  const response = await fetch(`${baseUrl}/api/v1/governor/inventory`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify({ inventory: canonicalInventory }),
  });
  assert.equal(response.status, 204);

  const rows = await sql<{ inventory: AgentInventory; reported_at: Date }[]>`
    SELECT inventory, reported_at FROM backend_inventories WHERE backend_id = ${backend.backendId}
  `;
  assert.deepEqual(rows[0]?.inventory, canonicalInventory);

  const token = await tokenFor(0);
  const runtime = canonicalInventory.runtimes[0]!;
  const harness = canonicalInventory.harnesses?.[0];
  assert.ok(harness);
  const list = await fetch(`${baseUrl}/api/v1/agents`, { headers: portalHeaders(token) });
  assert.equal(list.status, 200);
  assert.deepEqual((await list.json() as { agentItems: unknown[] }).agentItems, [{
    agentId: harness.harnessArn,
    displayName: harness.harnessName,
    assurance: "attested",
    backend: { id: backend.backendId, type: "test", name: "Test backend" },
    kind: "Test harness",
    identityNote: "Test identity evidence.",
    status: harness.status,
    governanceState: runtime.governanceState,
    instances: { status: "notReported" },
    findingCount: canonicalInventory.findings.length,
    lastSeenAt: rows[0]!.reported_at.toISOString(),
  }]);

  const detail = await fetch(`${baseUrl}/api/v1/agents/${encodeURIComponent(harness.harnessArn)}`, {
    headers: portalHeaders(token),
  });
  assert.equal(detail.status, 200);
  const projected = await detail.json() as AgentInventory & { agent: AgentReadItem };
  assert.deepEqual(projected.agent, {
    agentId: harness.harnessArn,
    displayName: harness.harnessName,
    assurance: "attested",
    backend: { id: backend.backendId, type: "test", name: "Test backend" },
    kind: "Test harness",
    identityNote: "Test identity evidence.",
    status: harness.status,
    governanceState: runtime.governanceState,
    instances: { status: "notReported" },
    findingCount: canonicalInventory.graph!.findings.length,
    lastSeenAt: rows[0]!.reported_at.toISOString(),
  });
  assert.deepEqual(projected.runtimes, []);
  assert.deepEqual(projected.gateways, []);
  assert.deepEqual(projected.findings, []);
  assert.equal(projected.graph?.nodes.some((node) => node.nativeRef === harness.harnessArn), true);
  const dependency = await fetch(`${baseUrl}/api/v1/agents/${encodeURIComponent(runtime.agentRuntimeArn)}`, {
    headers: portalHeaders(token),
  });
  assert.equal(dependency.status, 404);
});

test("does not expose compatibility arrays through a neutral agent projection", async () => {
  const backend = await insertBackend("tenant-one");
  const unknownEnvironment = structuredClone(canonicalInventory);
  const harness = unknownEnvironment.harnesses?.[0];
  assert.ok(harness);
  harness.environment = { type: "UNKNOWN" };
  const stored = await fetch(`${baseUrl}/api/v1/governor/inventory`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify({ inventory: unknownEnvironment }),
  });
  assert.equal(stored.status, 204);

  const response = await fetch(`${baseUrl}/api/v1/agents/${encodeURIComponent(harness.harnessArn)}`, {
    headers: portalHeaders(await tokenFor(0)),
  });
  assert.equal(response.status, 200);
  const detail = await response.json() as { runtimes: unknown[]; harnesses?: unknown[] };
  assert.deepEqual(detail.runtimes, []);
  assert.deepEqual(detail.harnesses ?? [], []);
});

test("merges tenant discovered and registered agents with per-agent assurance", async () => {
  const backend = await insertBackend("tenant-one");
  const foreignBackend = await insertBackend("tenant-two");
  const stored = await fetch(`${baseUrl}/api/v1/governor/inventory`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify({ inventory: canonicalInventory }),
  });
  assert.equal(stored.status, 204);

  const launcher = canonicalInventory.graph!.nodes.find((node) => node.role === "agent")!;
  const launcherArn = launcher.nativeRef!;
  const definitionHash = `sha256:${"b".repeat(64)}`;
  const lastSeenAt = new Date("2026-12-12T12:00:00.000Z");
  await sql`
    INSERT INTO registered_agents (
      tenant_id, agent_id, display_name, launcher_arn, owner_ref, tools, definition_hash, created_at, updated_at
    ) VALUES
      ('tenant-one', 'registered-agent', 'Registered agent', ${launcherArn}, 'example-team', '["getIssue"]'::jsonb, ${definitionHash}, now(), now()),
      ('tenant-two', 'foreign-agent', 'Foreign agent', ${launcherArn}, 'other-team', '[]'::jsonb, null, now(), now())
  `;
  await sql`
    INSERT INTO runs (
      run_id, attempt_id, backend_id, role_ref, flow_grant_id,
      flow_grant_digest, document, created_at
    ) VALUES
      (
        'registered-agent-run', 'registered-agent-attempt', ${backend.backendId}, 'run-role',
        'registered-agent-grant', ${`sha256:${"1".repeat(64)}`},
        ${sql.json({ spec: { agentDefinitionRef: { id: "registered-agent" } } })}, ${lastSeenAt}
      ),
      (
        'foreign-registered-agent-run', 'foreign-registered-agent-attempt', ${foreignBackend.backendId}, 'run-role',
        'foreign-registered-agent-grant', ${`sha256:${"2".repeat(64)}`},
        ${sql.json({ spec: { agentDefinitionRef: { id: "registered-agent" } } })},
        ${new Date("2026-12-13T12:00:00.000Z")}
      )
  `;

  const headers = portalHeaders(await tokenFor(0));
  const listed = await fetch(`${baseUrl}/api/v1/agents`, { headers });
  assert.equal(listed.status, 200);
  assert.deepEqual(await listed.json(), {
    items: [{
      ...canonicalInventory.runtimes[0]!,
      inference: { ...canonicalInventory.runtimes[0]!.inference!, route: "gateway" },
    }],
    agentItems: [{
      agentId: canonicalInventory.harnesses![0]!.harnessArn,
      displayName: canonicalInventory.harnesses![0]!.harnessName,
      assurance: "attested",
      backend: { id: backend.backendId, type: "test", name: "Test backend" },
      kind: "Test harness",
      identityNote: "Test identity evidence.",
      status: canonicalInventory.harnesses![0]!.status,
      governanceState: canonicalInventory.runtimes[0]!.governanceState,
      instances: { status: "notReported" },
      findingCount: canonicalInventory.findings.length,
      lastSeenAt: (await sql<Array<{ reported_at: Date }>>`
        SELECT reported_at FROM backend_inventories WHERE backend_id = ${backend.backendId}
      `)[0]!.reported_at.toISOString(),
    }, {
      agentId: "registered-agent",
      displayName: "Registered agent",
      assurance: "vouched",
      backend: { id: backend.backendId, type: "test", name: "Test backend" },
      kind: "Registered agent",
      identityNote: `Shares the identity reported for ${launcher.displayName}.`,
      governanceState: canonicalInventory.runtimes[0]!.governanceState,
      instances: { status: "notReported" },
      lastSeenAt: lastSeenAt.toISOString(),
      launcherArn,
      owner: "example-team",
      tools: ["getIssue"],
      definitionHash,
      findingCount: 0,
    }],
  });

  const registered = await fetch(`${baseUrl}/api/v1/agents/registered-agent`, { headers });
  assert.equal(registered.status, 200);
  const registeredDetail = await registered.json() as AgentInventory & { agent: AgentReadItem };
  assert.deepEqual(registeredDetail.agent, {
    agentId: "registered-agent",
    displayName: "Registered agent",
    assurance: "vouched",
    backend: { id: backend.backendId, type: "test", name: "Test backend" },
    kind: "Registered agent",
    identityNote: `Shares the identity reported for ${launcher.displayName}.`,
    governanceState: canonicalInventory.runtimes[0]!.governanceState,
    instances: { status: "notReported" },
    lastSeenAt: lastSeenAt.toISOString(),
    launcherArn,
    owner: "example-team",
    tools: ["getIssue"],
    definitionHash,
    findingCount: 0,
  });
  assert.deepEqual(registeredDetail.runtimes, []);
  assert.deepEqual(registeredDetail.gateways, []);
  assert.deepEqual(registeredDetail.findings, []);
  assert.equal(registeredDetail.graphStatus?.status, "reported");
  assert.equal(registeredDetail.graph?.nodes.some((node) => node.id === launcher.id), true);
  assert.equal(registeredDetail.graph?.nodes.some((node) => node.id === "disconnected-resource"), false);

  for (const id of ["foreign-agent", "missing-agent"]) {
    const hidden = await fetch(`${baseUrl}/api/v1/agents/${id}`, { headers });
    assert.equal(hidden.status, 404);
  }
});

test("finds high-privilege tools granted to a vouched agent on a shared runtime", async () => {
  const backend = await insertBackend("tenant-one");
  const foreignBackend = await insertBackend("tenant-two");
  const launcherArn = "arn:aws:bedrock-agentcore:example-region:example-account:runtime/shared-launcher";
  const otherLauncherArn = `${launcherArn}-other`;
  const toolDeclarations = [
    { name: "getItem", action: "read" },
    { name: "mutateItem", action: "write" },
    { name: "removeItem", action: "delete" },
  ];
  for (const backendId of [backend.backendId, foreignBackend.backendId]) {
    const resource = backendResource(backendId);
    (resource.spec.capabilities as Record<string, unknown>).connectionKinds = [{
      kind: "example",
      tools: toolDeclarations,
    }];
    await sql`
      UPDATE backend_registrations
      SET backend_resource = ${sql.json(resource)}
      WHERE backend_id = ${backendId}
    `;
  }
  const registrations = [
    ["tenant-one", "write-agent", launcherArn, "mutateItem"],
    ["tenant-one", "delete-agent", launcherArn, "removeItem"],
    ["tenant-one", "unmarked-agent", launcherArn, "legacyAdminTool"],
    ["tenant-one", "read-agent", launcherArn, "getItem"],
    ["tenant-one", "expired-agent", launcherArn, "mutateItem"],
    ["tenant-one", "other-agent", otherLauncherArn, "mutateItem"],
    ["tenant-two", "foreign-agent", launcherArn, "mutateItem"],
  ] as const;
  for (const [tenantId, agentId, registeredLauncher, tool] of registrations) {
    await sql`
      INSERT INTO registered_agents (
        tenant_id, agent_id, launcher_arn, owner_ref, tools, created_at, updated_at
      ) VALUES (
        ${tenantId}, ${agentId}, ${registeredLauncher}, 'example-team', ${sql.json([tool])}, now(), now()
      )
    `;
  }
  const admitGrant = async (
    backendId: string,
    grantId: string,
    agentId: string,
    registeredLauncher: string,
    tools: string[],
  ) => fetch(`${baseUrl}/api/v1/authority/flow-grants`, {
    method: "POST",
    headers: {
      authorization: "Bearer admission-token",
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    body: JSON.stringify({
      grantId,
      backendRef: { id: backendId },
      workflowDigest: `sha256:${grantId}`,
      principal: {
        agentRef: { id: agentId },
        launcherRef: { id: registeredLauncher },
        allowedHarnesses: ["example-harness"],
        callerPrincipals: ["arn:aws:iam::example-account:role/example-caller"],
      },
      toolsByStep: { "step-one": tools },
      loopBounds: {},
      spendCap: { amount: "10.00", currency: "USD" },
      policySequence: 1,
      notAfter: "2099-01-01T00:00:00Z",
    }),
  });
  const grants = [
    [backend.backendId, "grant-write", "write-agent", launcherArn, ["mutateItem"]],
    [backend.backendId, "grant-delete", "delete-agent", launcherArn, ["removeItem"]],
    [backend.backendId, "grant-unmarked", "unmarked-agent", launcherArn, ["legacyAdminTool"]],
    [backend.backendId, "grant-read", "read-agent", launcherArn, ["getItem"]],
    [backend.backendId, "grant-expired", "expired-agent", launcherArn, ["mutateItem"]],
    [backend.backendId, "grant-other", "other-agent", otherLauncherArn, ["mutateItem"]],
    [foreignBackend.backendId, "grant-foreign", "foreign-agent", launcherArn, ["mutateItem"]],
  ] as const;
  let expiredDocument: any;
  for (const [backendId, grantId, agentId, registeredLauncher, tools] of grants) {
    const response = await admitGrant(backendId, grantId, agentId, registeredLauncher, [...tools]);
    assert.equal(response.status, 201, grantId);
    const document = await response.json();
    if (grantId === "grant-expired") expiredDocument = document;
  }
  const expiredSigned = { ...expiredDocument.spec.signed, notAfter: "2020-01-01T00:00:00Z" };
  expiredDocument.spec = {
    ...expiredDocument.spec,
    signed: expiredSigned,
    signature: signAuthorityPayload(expiredSigned, authorityKey, "authority-key-one"),
  };
  await sql`
    UPDATE authority_resources
    SET signed_digest = ${authorityDigest(expiredSigned)}, document = ${sql.json(expiredDocument)}
    WHERE kind = 'FlowGrant' AND resource_id = 'grant-expired'
  `;

  const headers = portalHeaders(await tokenFor(0));
  const listed = await fetch(`${baseUrl}/api/v1/agents`, { headers });
  assert.equal(listed.status, 200);
  const list = await listed.json() as { agentItems: Array<{ agentId: string; findingCount: number }> };
  const counts = new Map(list.agentItems.map((agent) => [agent.agentId, agent.findingCount]));
  assert.equal(counts.get("write-agent"), 1);
  assert.equal(counts.get("delete-agent"), 1);
  assert.equal(counts.get("unmarked-agent"), 1);
  assert.equal(counts.get("read-agent"), 0, "read-only tools are not high privilege");
  assert.equal(counts.get("expired-agent"), 0, "expired grants are ignored");
  assert.equal(counts.get("other-agent"), 1, "another registered agent gets only its own finding");
  assert.equal(counts.has("foreign-agent"), false, "another tenant stays hidden");

  const detail = await fetch(`${baseUrl}/api/v1/agents/unmarked-agent`, { headers });
  assert.equal(detail.status, 200);
  const body = await detail.json() as any;
  assert.equal(body.agent.findingCount, 1);
  assert.deepEqual(body.findings, [{
    topic: "tools",
    code: "agent.shared-runtime.high-privilege",
    resourceRef: "unmarked-agent",
    evidence: { tools: [{ name: "legacyAdminTool", action: "unmarked" }] },
  }]);
});

test("an agent detail keeps only its connected neutral graph component", async () => {
  const inventoryWithOtherLinks = structuredClone(canonicalInventory);
  const graph = inventoryWithOtherLinks.graph!;
  const agentId = canonicalInventory.graph!.nodes.find((node) => node.role === "agent")!.id;
  const inbound = graph.edges.find((edge) => edge.relation === "starts" && edge.targetNodeId === agentId)!;
  inbound.governance = { state: "enforced", checkNodeId: "control:agent-check" };
  graph.nodes.push({
    id: "control:agent-check",
    role: "control",
    displayName: "Agent check",
    nativeKind: "Policy",
    control: { state: "enforced" },
  });
  graph.nodes.push({ id: "evidence:agent", role: "evidence", displayName: "Agent evidence", nativeKind: "Evidence" });
  graph.findings.push({
    code: "agent_evidence_gap",
    severity: "medium",
    state: "open",
    summary: "Agent evidence needs review.",
    capability: "evidenceCollection",
    nodeIds: [agentId, "evidence:agent"],
    fix: "Review the evidence.",
    evidence: {},
  });
  graph.nodes.push({ id: "caller:other", role: "caller", displayName: "Other callers", nativeKind: "Caller set" });
  graph.nodes.push({
    id: "agent:other",
    role: "agent",
    displayName: "Other agent",
    nativeKind: "Agent",
    nativeRef: "arn:example:agent/other",
  });
  graph.edges.push({ id: "edge:other", sourceNodeId: "caller:other", targetNodeId: "agent:other", relation: "starts", governance: { state: "notChecked" } });
  graph.nodes.push({
    id: "identity:shared",
    role: "identity",
    displayName: "Shared identity",
    nativeKind: "Identity",
  });
  graph.edges.push({
    id: "edge:agent-shared-identity",
    sourceNodeId: agentId,
    targetNodeId: "identity:shared",
    relation: "runsAsIdentity",
    governance: { state: "notApplicable" },
  }, {
    id: "edge:other-shared-identity",
    sourceNodeId: "agent:other",
    targetNodeId: "identity:shared",
    relation: "runsAsIdentity",
    governance: { state: "notApplicable" },
  });
  graph.findings.push({
    code: "other_agent_gap",
    severity: "high",
    state: "open",
    summary: "The other agent needs review.",
    capability: "evidenceCollection",
    nodeIds: ["agent:other"],
    fix: "Review the other agent.",
    evidence: {},
  });

  const backend = await insertBackend("tenant-one");
  const report = await fetch(`${baseUrl}/api/v1/governor/inventory`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify({ inventory: inventoryWithOtherLinks }),
  });
  assert.equal(report.status, 204);
  const readId = graph.nodes.find((node) => node.id === agentId)!.nativeRef!;
  const detail = await fetch(`${baseUrl}/api/v1/agents/${encodeURIComponent(readId)}`, {
    headers: portalHeaders(await tokenFor(0)),
  });
  assert.equal(detail.status, 200);
  const body = await detail.json() as AgentInventory;
  assert.equal(body.graph?.nodes.some((node) => node.id === agentId), true);
  assert.equal(body.graph?.nodes.some((node) => node.id === "control:agent-check"), true);
  assert.equal(body.graph?.nodes.some((node) => node.id === "evidence:agent"), true);
  assert.equal(body.graph?.nodes.some((node) => node.id === "agent:other"), false);
  assert.equal(body.graph?.findings.some((finding) => finding.code === "other_agent_gap"), false);
  assert.equal(body.graph?.edges.every((edge) =>
    edge.governance.checkNodeId === undefined || body.graph!.nodes.some((node) => node.id === edge.governance.checkNodeId)), true);
  assert.equal(body.graph?.findings.every((finding) =>
    finding.nodeIds.every((nodeId) => body.graph!.nodes.some((node) => node.id === nodeId))), true);
  assert.deepEqual(body.runtimes, []);
  assert.deepEqual(body.gateways, []);
});

test("an unknown inbound governance state never appears enforced", async () => {
  const mixed = structuredClone(canonicalInventory);
  const graph = mixed.graph!;
  const agent = graph.nodes.find((node) => node.role === "agent")!;
  const existing = graph.edges.find((edge) => edge.relation === "starts" && edge.targetNodeId === agent.id)!;
  existing.governance = { state: "enforced", checkNodeId: "control:known" };
  graph.nodes.push({
    id: "control:known",
    role: "control",
    displayName: "Known check",
    nativeKind: "Policy",
    control: { state: "enforced" },
  });
  graph.findings = [{
    code: "path_check_gap",
    severity: "medium",
    state: "open",
    summary: "The connected path check needs review.",
    capability: "evidenceCollection",
    nodeIds: ["control:known"],
    fix: "Review the path check.",
    evidence: {},
  }];
  graph.nodes.push({ id: "caller:future", role: "caller", displayName: "Future caller", nativeKind: "Caller set" });
  graph.edges.push({
    id: "edge:future-governance",
    sourceNodeId: "caller:future",
    targetNodeId: agent.id,
    relation: "starts",
    governance: { state: "futureState" },
  });
  const backend = await insertBackend("tenant-one");
  const report = await fetch(`${baseUrl}/api/v1/governor/inventory`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify({ inventory: mixed }),
  });
  assert.equal(report.status, 204);

  const listed = await fetch(`${baseUrl}/api/v1/agents`, { headers: portalHeaders(await tokenFor(0)) });
  assert.equal(listed.status, 200);
  const body = await listed.json() as { agentItems: AgentReadItem[] };
  const listedAgent = body.agentItems.find((item) => item.agentId === agent.nativeRef);
  assert.equal(listedAgent?.governanceState, "futureState");
  assert.equal(listedAgent?.findingCount, 0, "a finding must name the agent itself");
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

  // A waiting page repeats this read every few seconds, so it leaves no audit record; asking for the scan did.
  for (let read = 0; read < 3; read += 1) {
    const again = await fetch(
      `${baseUrl}/api/v1/backends/${backend.backendId}/discovery-requests/${acceptedBody.requestId}`,
      { headers: portalHeaders(token) },
    );
    assert.equal(again.status, 200);
  }
  const scanAudits = await sql<{ operation: string; resource_id: string | null }[]>`
    SELECT operation, resource_id FROM portal_read_audit WHERE operation LIKE 'discovery.%' ORDER BY created_at
  `;
  assert.deepEqual(
    scanAudits.filter((row) => row.resource_id === acceptedBody.requestId).map((row) => row.operation),
    ["discovery.create"],
  );
  assert.equal(scanAudits.some((row) => row.operation === "discovery.read"), false);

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

  const currentRows = await sql<{ resource_version: string }[]>`
    SELECT resource_version FROM discovery_requests WHERE request_id = ${acceptedBody.requestId}
  `;
  const reopen = await fetch(
    `${baseUrl}/api/v1/governor/resources/DiscoveryRequest/${acceptedBody.requestId}/status`,
    {
      method: "PUT",
      headers: { ...governorHeaders(backend), "content-type": "application/json" },
      body: JSON.stringify({
        updateId: randomUUID(),
        resourceVersion: currentRows[0]?.resource_version,
        status: { observedGeneration: 1, phase: "running" },
      }),
    },
  );
  assert.equal(reopen.status, 409);
});

test("never reopens or changes a failed discovery request", async () => {
  const backend = await insertBackend("tenant-one");
  const token = await tokenFor(0);
  const accepted = await fetch(
    `${baseUrl}/api/v1/backends/${backend.backendId}/discovery-requests`,
    { method: "POST", headers: portalHeaders(token) },
  );
  const requestId = (await accepted.json() as { requestId: string }).requestId;
  const firstRows = await sql<{ resource_version: string }[]>`
    SELECT resource_version FROM discovery_requests WHERE request_id = ${requestId}
  `;
  const failed = await fetch(
    `${baseUrl}/api/v1/governor/resources/DiscoveryRequest/${requestId}/status`,
    {
      method: "PUT",
      headers: { ...governorHeaders(backend), "content-type": "application/json" },
      body: JSON.stringify({
        updateId: randomUUID(),
        resourceVersion: firstRows[0]?.resource_version,
        status: {
          observedGeneration: 1,
          phase: "failed",
          failureReason: "The inventory scan could not be completed.",
        },
      }),
    },
  );
  assert.equal(failed.status, 200);
  const secondRows = await sql<{ resource_version: string }[]>`
    SELECT resource_version FROM discovery_requests WHERE request_id = ${requestId}
  `;
  const reopen = await fetch(
    `${baseUrl}/api/v1/governor/resources/DiscoveryRequest/${requestId}/status`,
    {
      method: "PUT",
      headers: { ...governorHeaders(backend), "content-type": "application/json" },
      body: JSON.stringify({
        updateId: randomUUID(),
        resourceVersion: secondRows[0]?.resource_version,
        status: { observedGeneration: 1, phase: "running" },
      }),
    },
  );
  assert.equal(reopen.status, 409);
});

test("returns each runtime's inference route, naming a configured gateway by its label", async () => {
  const backend = await insertBackend("tenant-one");
  const inventory = structuredClone(canonicalInventory) as AgentInventory;
  delete inventory.harnesses;
  const runtime = inventory.runtimes[0]!;
  runtime.inference = {
    endpoints: [{ variableName: "LITELLM_URL", host: "litellm.example.test" }],
    route: "bedrock",
  };
  const reportedInventory = withTestGraph(inventory);
  const put = await fetch(`${baseUrl}/api/v1/governor/inventory`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify({ inventory: reportedInventory }),
  });
  assert.equal(put.status, 204);
  const headers = portalHeaders(await tokenFor(0));

  const list = await (await fetch(`${baseUrl}/api/v1/agents`, { headers })).json();
  const backendInventory = await (await fetch(
    `${baseUrl}/api/v1/backends/${backend.backendId}/inventory`,
    { headers },
  )).json();

  // The route a Governor sent is replaced by the control plane's on inventory reads.
  for (const routed of [backendInventory.inventory.runtimes[0]]) {
    assert.equal(routed.inference.route, "HyperShell LiteLLM");
    assert.deepEqual(routed.inference.endpoints, runtime.inference.endpoints);
  }
  assert.deepEqual(list.items, [{
    ...runtime,
    inference: { ...runtime.inference!, route: "HyperShell LiteLLM" },
  }]);
  assert.deepEqual(list.agentItems, [{
    agentId: runtime.agentRuntimeArn,
    displayName: runtime.agentRuntimeName,
    assurance: "attested",
    backend: { id: backend.backendId, type: "test", name: "Test backend" },
    kind: reportedInventory.graph!.nodes.find((node) => node.role === "agent")!.nativeKind,
    identityNote: reportedInventory.graph!.nodes.find((node) => node.role === "agent")!.identity!.note,
    status: runtime.status,
    governanceState: runtime.governanceState,
    instances: { status: "notReported" },
    findingCount: reportedInventory.graph!.findings.length,
    lastSeenAt: backendInventory.reportedAt,
  }]);
});

// The Governor tab's scans list every recent report, scheduled ones too, not only the latest.
test("lists a backend's recent reports newest first, keeping only the newest 20", async () => {
  const backend = await insertBackend("tenant-one");
  const token = await tokenFor(0);
  const report = async (body: Record<string, unknown>) => {
    const stored = await fetch(`${baseUrl}/api/v1/governor/inventory`, {
      method: "PUT",
      headers: { ...governorHeaders(backend), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(stored.status, 204);
  };
  const reports = async () => {
    const read = await fetch(`${baseUrl}/api/v1/backends/${backend.backendId}/inventory`, {
      headers: portalHeaders(token),
    });
    assert.equal(read.status, 200);
    return (await read.json() as { reports: Array<Record<string, unknown>> }).reports;
  };

  await report({ inventory: { ...inventory, findings: [] } });
  const accepted = await fetch(
    `${baseUrl}/api/v1/backends/${backend.backendId}/discovery-requests`,
    { method: "POST", headers: portalHeaders(token) },
  );
  const { requestId } = await accepted.json() as { requestId: string };
  await report({ requestId, inventory });

  const listed = await reports();
  assert.deepEqual(listed.map(({ reportedAt: _, ...rest }) => rest), [
    {
      source: "requested",
      requestId,
      runtimeCount: inventory.runtimes.length,
      gatewayCount: inventory.gateways.length,
      findingCount: inventory.findings.length,
    },
    { source: "scheduled", runtimeCount: inventory.runtimes.length, gatewayCount: inventory.gateways.length, findingCount: inventory.graph!.findings.length },
  ]);
  assert.ok(Date.parse(String(listed[0]!.reportedAt)) >= Date.parse(String(listed[1]!.reportedAt)));
  assert.equal(JSON.stringify(listed).includes("agentRuntimeArn"), false, "a report entry carries counts, not the inventory");

  for (let index = 0; index < 20; index += 1) await report({ inventory });
  const kept = await reports();
  assert.equal(kept.length, 20);
  assert.equal(kept.some((entry) => entry.source === "requested"), false, "the oldest reports are dropped");
  const rows = await sql<{ count: string }[]>`
    SELECT count(*)::text AS count FROM inventory_reports WHERE backend_id = ${backend.backendId}
  `;
  assert.equal(rows[0]?.count, "20", "older reports are deleted, not only hidden");
});

test("recent reports keep graph counts unknown when the graph is absent or withheld", async () => {
  const backend = await insertBackend("tenant-one");
  const store = async (reported: AgentInventory) => {
    const response = await fetch(`${baseUrl}/api/v1/governor/inventory`, {
      method: "PUT",
      headers: { ...governorHeaders(backend), "content-type": "application/json" },
      body: JSON.stringify({ inventory: reported }),
    });
    assert.equal(response.status, 204);
  };
  const absent = structuredClone(inventory);
  delete absent.graph;
  delete absent.graphStatus;
  await store(absent);

  const withheld = structuredClone(inventory);
  delete withheld.graph;
  withheld.graphStatus = {
    status: "withheld",
    reason: "The neutral graph did not pass validation.",
    validationError: { kind: "missing node", referenceId: "edge:test" },
  };
  await store(withheld);

  const read = await fetch(`${baseUrl}/api/v1/backends/${backend.backendId}/inventory`, {
    headers: portalHeaders(await tokenFor(0)),
  });
  assert.equal(read.status, 200);
  const body = await read.json() as { reports: Array<Record<string, unknown>> };
  assert.equal(body.reports.length, 2);
  for (const report of body.reports) {
    assert.equal("runtimeCount" in report, false);
    assert.equal("gatewayCount" in report, false);
    assert.equal("findingCount" in report, false);
  }
});

test("re-running migrations preserves graph counts reported after the neutral count migration", async () => {
  const backend = await insertBackend("tenant-one");
  const stored = await fetch(`${baseUrl}/api/v1/governor/inventory`, {
    method: "PUT",
    headers: { ...governorHeaders(backend), "content-type": "application/json" },
    body: JSON.stringify({ inventory }),
  });
  assert.equal(stored.status, 204);

  const reportCounts = async () => await sql<Array<{
    runtime_count: number | null;
    gateway_count: number | null;
    finding_count: number | null;
  }>>`
    SELECT runtime_count, gateway_count, finding_count
    FROM inventory_reports
    WHERE backend_id = ${backend.backendId}
  `;
  const expected = [{
    runtime_count: inventory.graph!.nodes.filter((node) => node.role === "agent").length,
    gateway_count: inventory.graph!.nodes.filter((node) =>
      node.role === "entry" || node.role === "toolGateway"
    ).length,
    finding_count: inventory.graph!.findings.length,
  }];
  assert.deepEqual(await reportCounts(), expected);

  await migrateDatabase(integrationDatabaseConfiguration);

  assert.deepEqual(await reportCounts(), expected);
});

test("signed-in tenant members list and read runs without exposing another tenant or task inputs", async () => {
  const backend = await insertBackend("tenant-one");
  const otherBackend = await insertBackend("tenant-two");
  const runId = randomUUID();
  const olderRunId = randomUUID();
  const otherRunId = randomUUID();
  const startedAt = "2026-12-12T04:00:00.000Z";
  const runDocument = (id: string, backendId: string, agentId: string, roleRef: string) => ({
    apiVersion: "v0",
    kind: "Run",
    metadata: {
      id,
      generation: 1,
      resourceVersion: randomUUID(),
      createdAt: startedAt,
      updatedAt: startedAt,
    },
    spec: {
      attemptId: `attempt-${id}`,
      desiredState: "Active",
      principal: { roleRef: { id: roleRef } },
      policySnapshotRef: { id: "policy-one", sequence: 1 },
      connectionRefs: [{ id: "connection-one" }],
      agentDefinitionRef: { id: agentId },
      backendRef: { id: backendId },
      inputs: { prompt: "must remain private" },
    },
    status: { observedGeneration: 0, conditions: [], phase: "Running" },
  });
  for (const [id, backendId, agentId, roleRef] of [
    [runId, backend.backendId, "agent-one", "service-one"],
    [olderRunId, backend.backendId, "agent-old", "service-old"],
    [otherRunId, otherBackend.backendId, "agent-two", "service-two"],
  ] as const) {
    await sql`
      INSERT INTO runs (
        run_id, attempt_id, backend_id, role_ref, flow_grant_id,
        flow_grant_digest, document, created_at
      ) VALUES (
        ${id}, ${`attempt-${id}`}, ${backendId}, ${roleRef}, ${`grant-${id}`},
        ${`sha256:${"1".repeat(64)}`}, ${sql.json(runDocument(id, backendId, agentId, roleRef))}, ${new Date(startedAt)}
      )
    `;
  }
  const toolEvent = {
    apiVersion: "v0",
    kind: "RunEvent",
    eventId: randomUUID(),
    sequence: 1,
    eventType: "toolCall",
    runRef: { id: runId },
    attemptId: `attempt-${runId}`,
    occurredAt: "2026-12-12T04:00:01.000Z",
    payload: {
      callId: "call-one",
      toolName: "issues.read",
      decision: {
        effect: "allow",
        reason: "The tool is in the run envelope.",
        policySnapshotRef: { id: "policy-one" },
      },
      outcome: { status: "succeeded", outputRef: "artifact://result-one" },
      tokenExchange: {
        issuer: "https://issuer.example.test",
        audience: "private-audience",
        requestedScopes: ["read"],
        grantedScopes: ["read"],
        tokenId: "private-token-id",
      },
    },
  };
  await sql`
    INSERT INTO run_events (
      run_id, event_id, sequence, attempt_id, event_digest, document, occurred_at
    ) VALUES (
      ${runId}, ${toolEvent.eventId}, 1, ${toolEvent.attemptId}, ${Buffer.alloc(32)},
      ${sql.json(toolEvent)}, ${new Date(toolEvent.occurredAt)}
    )
  `;
  const stepEvent = {
    apiVersion: "v0",
    kind: "RunEvent",
    eventId: randomUUID(),
    sequence: 2,
    eventType: "step",
    runRef: { id: runId },
    attemptId: `attempt-${runId}`,
    occurredAt: "2026-12-12T04:00:02.000Z",
    payload: { stepId: "step-one", name: "Test run", phase: "completed" },
  };
  await sql`
    INSERT INTO run_events (
      run_id, event_id, sequence, attempt_id, event_digest, document, occurred_at
    ) VALUES (
      ${runId}, ${stepEvent.eventId}, 2, ${stepEvent.attemptId}, ${Buffer.alloc(32)},
      ${sql.json(stepEvent)}, ${new Date(stepEvent.occurredAt)}
    )
  `;
  const outputEvent = {
    apiVersion: "v0",
    kind: "RunEvent",
    eventId: randomUUID(),
    sequence: 3,
    eventType: "output",
    runRef: { id: runId },
    attemptId: `attempt-${runId}`,
    occurredAt: "2026-12-12T04:00:03.000Z",
    payload: {
      outputs: [{
        name: "summary",
        ref: "artifact://private-output",
        mediaType: "text/plain",
        digest: `sha256:${"2".repeat(64)}`,
      }],
    },
  };
  await sql`
    INSERT INTO run_events (
      run_id, event_id, sequence, attempt_id, event_digest, document, occurred_at
    ) VALUES (
      ${runId}, ${outputEvent.eventId}, 3, ${outputEvent.attemptId}, ${Buffer.alloc(32)},
      ${sql.json(outputEvent)}, ${new Date(outputEvent.occurredAt)}
    )
  `;

  const userId = randomUUID();
  const token = await userTokenFor(0, userId);
  const headers = portalHeaders(token, userId);
  const list = await fetch(
    `${baseUrl}/api/v1/runs?agent=agent-one&backend=${encodeURIComponent(backend.backendId)}&status=Running&role=service-one&limit=1`,
    { headers },
  );
  assert.equal(list.status, 200, await list.clone().text());
  const listed = await list.json() as { items: Array<Record<string, any>> };
  assert.equal(listed.items.length, 1);
  assert.deepEqual(listed.items[0], {
    runId,
    agentId: "agent-one",
    backendId: backend.backendId,
    roleRef: "service-one",
    startedBy: { kind: "service", id: "service-one" },
    status: "Running",
    result: "done",
    startedAt,
  });
  assert.equal(JSON.stringify(listed).includes("must remain private"), false);

  const firstPageResponse = await fetch(`${baseUrl}/api/v1/runs?limit=1`, { headers });
  assert.equal(firstPageResponse.status, 200, await firstPageResponse.clone().text());
  const firstPage = await firstPageResponse.json() as { items: Array<{ runId: string }>; nextCursor?: string };
  assert.equal(firstPage.items.length, 1);
  assert.ok(firstPage.nextCursor);
  const secondPageResponse = await fetch(
    `${baseUrl}/api/v1/runs?limit=1&cursor=${encodeURIComponent(firstPage.nextCursor!)}`,
    { headers },
  );
  assert.equal(secondPageResponse.status, 200, await secondPageResponse.clone().text());
  const secondPage = await secondPageResponse.json() as { items: Array<{ runId: string }>; nextCursor?: string };
  assert.equal(secondPage.items.length, 1);
  assert.notEqual(secondPage.items[0]!.runId, firstPage.items[0]!.runId);
  assert.equal(secondPage.nextCursor, undefined);
  for (const query of ["limit=101", "cursor=not-a-cursor"]) {
    const invalidPage = await fetch(`${baseUrl}/api/v1/runs?${query}`, { headers });
    assert.equal(invalidPage.status, 400);
  }

  const detail = await fetch(`${baseUrl}/api/v1/runs/${runId}`, { headers });
  assert.equal(detail.status, 200, await detail.clone().text());
  const read = await detail.json() as Record<string, any>;
  assert.equal(read.runId, runId);
  assert.deepEqual(read.admission, { decision: "allowed" });
  assert.deepEqual(read.runToken, {});
  assert.equal(read.testRun, undefined, "a Run that did not come from a test run has no test-run details");
  assert.deepEqual(read.approvals, []);
  assert.deepEqual(read.outputs, [{ name: "summary", mediaType: "text/plain" }]);
  assert.deepEqual(read.artifactAccessRequests, []);
  assert.equal(read.canStop, false);
  assert.deepEqual(read.connections, [{ id: "connection-one" }]);
  assert.equal(read.stop, undefined);
  assert.equal("inputs" in read, false);
  const detailText = JSON.stringify(read);
  for (const privateValue of ["artifact://private-output", `sha256:${"2".repeat(64)}`]) {
    assert.equal(detailText.includes(privateValue), false, `${privateValue} is not returned in the run detail`);
  }

  const events = await fetch(`${baseUrl}/api/v1/runs/${runId}/events`, { headers });
  assert.equal(events.status, 200, await events.clone().text());
  assert.deepEqual(await events.json(), { items: [{
    eventId: toolEvent.eventId,
    sequence: 1,
    eventType: "toolCall",
    occurredAt: toolEvent.occurredAt,
    toolCall: {
      toolName: "issues.read",
      source: "runtime",
      decision: { effect: "allow", reason: "The tool is in the run envelope." },
      outcome: { status: "succeeded" },
    },
  }, {
    eventId: stepEvent.eventId,
    sequence: 2,
    eventType: "step",
    occurredAt: stepEvent.occurredAt,
    step: { name: "Test run", phase: "completed" },
  }, {
    eventId: outputEvent.eventId,
    sequence: 3,
    eventType: "output",
    occurredAt: outputEvent.occurredAt,
    outputs: [{ name: "summary", mediaType: "text/plain" }],
  }] });
  const eventText = JSON.stringify(await (await fetch(`${baseUrl}/api/v1/runs/${runId}/events`, { headers })).json());
  for (const privateValue of ["artifact://", "policy-one", "private-audience", "private-token-id", "issuer.example.test"]) {
    assert.equal(eventText.includes(privateValue), false, `${privateValue} is not returned in portal events`);
  }

  const otherTenantUser = randomUUID();
  const otherTenantHeaders = portalHeaders(await userTokenFor(1, otherTenantUser), otherTenantUser);
  for (const path of [`/api/v1/runs/${runId}`, `/api/v1/runs/${runId}/events`]) {
    const refused = await fetch(`${baseUrl}${path}`, { headers: otherTenantHeaders });
    assert.equal(refused.status, 404);
  }
  const serviceOnly = await fetch(`${baseUrl}/api/v1/runs`, {
    headers: portalHeaders(await tokenFor(0)),
  });
  assert.equal(serviceOnly.status, 403);
});

test("tenant owners and admins stop only their active runs without claiming revocation", async () => {
  const owner = randomUUID();
  const member = randomUUID();
  const foreignOwner = randomUUID();
  await sql`
    INSERT INTO end_users (user_id, tenant_id, created_at) VALUES
      (${sql.uuid(owner)}, 'tenant-one', now()),
      (${sql.uuid(member)}, 'tenant-one', now()),
      (${sql.uuid(foreignOwner)}, 'tenant-two', now())
  `;
  await sql`
    INSERT INTO tenant_owners (tenant_id, user_id, created_at) VALUES
      ('tenant-one', ${sql.uuid(owner)}, now()),
      ('tenant-two', ${sql.uuid(foreignOwner)}, now())
  `;
  const backend = await insertBackend("tenant-one");
  const foreignBackend = await insertBackend("tenant-two");
  const activeRunId = randomUUID();
  const endedRunId = randomUUID();
  const foreignRunId = randomUUID();
  const runDocument = (runId: string, backendId: string, phase: "Running" | "Succeeded") => ({
    apiVersion: "v0",
    kind: "Run",
    metadata: {
      id: runId,
      generation: 1,
      resourceVersion: randomUUID(),
      createdAt: "2026-12-12T10:00:00.000Z",
      updatedAt: "2026-12-12T10:00:00.000Z",
    },
    spec: {
      attemptId: `attempt-${runId}`,
      desiredState: "Active",
      principal: { userRef: { id: owner } },
      policySnapshotRef: { id: "policy-one", sequence: 1 },
      connectionRefs: [],
      agentDefinitionRef: { id: "agent-one" },
      backendRef: { id: backendId },
      inputs: {},
    },
    status: { observedGeneration: 1, conditions: [], phase },
  });
  for (const [runId, backendId, phase] of [
    [activeRunId, backend.backendId, "Running"],
    [endedRunId, backend.backendId, "Succeeded"],
    [foreignRunId, foreignBackend.backendId, "Running"],
  ] as const) {
    await sql`
      INSERT INTO runs (
        run_id, attempt_id, backend_id, role_ref, flow_grant_id,
        flow_grant_digest, document, created_at
      ) VALUES (
        ${runId}, ${`attempt-${runId}`}, ${backendId}, 'run-operator', ${`grant-${runId}`},
        ${`sha256:${"1".repeat(64)}`}, ${sql.json(runDocument(runId, backendId, phase))},
        ${new Date("2026-12-12T10:00:00.000Z")}
      )
    `;
  }
  const stop = (runId: string, token: string, userId: string, reason = "No longer needed.") => fetch(
    `${baseUrl}/api/v1/runs/${runId}/stop`,
    {
      method: "POST",
      headers: { ...portalHeaders(token, userId), "content-type": "application/json" },
      body: JSON.stringify({ reason }),
    },
  );
  const ownerToken = await userTokenFor(0, owner);
  const memberToken = await userTokenFor(0, member);
  const foreignToken = await userTokenFor(1, foreignOwner);

  const beforeStop = await fetch(`${baseUrl}/api/v1/runs/${activeRunId}`, {
    headers: portalHeaders(ownerToken, owner),
  });
  assert.equal(beforeStop.status, 200);
  assert.equal((await beforeStop.json() as Record<string, any>).canStop, true);
  const endedDetail = await fetch(`${baseUrl}/api/v1/runs/${endedRunId}`, {
    headers: portalHeaders(ownerToken, owner),
  });
  assert.equal(endedDetail.status, 200);
  assert.equal((await endedDetail.json() as Record<string, any>).canStop, false);

  assert.equal((await stop(activeRunId, memberToken, member)).status, 403);
  assert.equal((await stop(activeRunId, foreignToken, foreignOwner)).status, 404);
  assert.equal((await stop(activeRunId, ownerToken, owner, "")).status, 400);
  assert.equal((await stop(activeRunId, ownerToken, owner, "   ")).status, 400);

  const stopped = await stop(activeRunId, ownerToken, owner, "  No longer needed.  ");
  assert.equal(stopped.status, 204, await stopped.clone().text());
  const [changed] = await sql<Array<{ document: Record<string, any> }>>`
    SELECT document FROM runs WHERE run_id = ${activeRunId}
  `;
  assert.equal(changed!.document.metadata.generation, 2);
  assert.notEqual(changed!.document.metadata.resourceVersion, undefined);
  assert.equal(changed!.document.spec.desiredState, "Cancelled");
  assert.deepEqual(changed!.document.spec.stopRequest, {
    requestedBy: { id: owner },
    reason: "No longer needed.",
    requestedAt: changed!.document.metadata.updatedAt,
  });
  const stoppingDetail = await fetch(`${baseUrl}/api/v1/runs/${activeRunId}`, {
    headers: portalHeaders(ownerToken, owner),
  });
  assert.equal(stoppingDetail.status, 200);
  const stoppingRead = await stoppingDetail.json() as Record<string, any>;
  assert.equal(stoppingRead.canStop, false);
  assert.deepEqual(stoppingRead.stop, {
    state: "stopping",
    requestedBy: { id: owner },
    reason: "No longer needed.",
    requestedAt: stoppingRead.stop.requestedAt,
  });
  assert.ok(Number.isFinite(Date.parse(stoppingRead.stop.requestedAt)));
  assert.deepEqual(changed!.document.status, {
    observedGeneration: 1,
    conditions: [],
    phase: "Running",
  });

  assert.equal((await stop(activeRunId, ownerToken, owner, "A different reason.")).status, 204);
  const [replayed] = await sql<Array<{ document: Record<string, any> }>>`
    SELECT document FROM runs WHERE run_id = ${activeRunId}
  `;
  assert.deepEqual(replayed!.document, changed!.document);

  assert.equal((await stop(endedRunId, ownerToken, owner)).status, 204);
  const [ended] = await sql<Array<{ document: Record<string, any> }>>`
    SELECT document FROM runs WHERE run_id = ${endedRunId}
  `;
  assert.equal(ended!.document.metadata.generation, 1);
  assert.equal(ended!.document.spec.desiredState, "Active");
  assert.equal("stopRequest" in ended!.document.spec, false);

  const resources = await fetch(`${baseUrl}/api/v1/governor/resources?limit=100`, {
    headers: governorHeaders(backend),
  });
  assert.equal(resources.status, 200, await resources.clone().text());
  const stoppedResource = (await resources.json() as { items: Array<Record<string, any>> }).items
    .find((item) => item.kind === "Run" && item.metadata.id === activeRunId);
  assert.deepEqual(stoppedResource, changed!.document);
  const foreignResources = await fetch(`${baseUrl}/api/v1/governor/resources?limit=100`, {
    headers: governorHeaders(foreignBackend),
  });
  assert.equal(foreignResources.status, 200);
  assert.equal(
    (await foreignResources.json() as { items: Array<Record<string, any>> }).items
      .some((item) => item.kind === "Run" && item.metadata.id === activeRunId),
    false,
  );

  const updateId = randomUUID();
  const confirmedStatus = {
    observedGeneration: 2,
    conditions: [{
      type: "Revoked",
      status: "True",
      reason: "BackendConfirmed",
      lastTransitionTime: "2026-12-12T10:01:00.000Z",
    }],
    phase: "Cancelled",
    finishedAt: "2026-12-12T10:01:00.000Z",
  };
  const updateStatus = (
    target: typeof backend,
    runId: string,
    id: string,
    resourceVersion: string,
    status = confirmedStatus,
  ) => fetch(
    `${baseUrl}/api/v1/governor/resources/Run/${runId}/status`,
    {
      method: "PUT",
      headers: { ...governorHeaders(target), "content-type": "application/json" },
      body: JSON.stringify({ updateId: id, resourceVersion, status }),
    },
  );
  assert.equal((await updateStatus(
    foreignBackend,
    activeRunId,
    randomUUID(),
    changed!.document.metadata.resourceVersion,
  )).status, 404);
  assert.equal((await updateStatus(
    backend,
    endedRunId,
    randomUUID(),
    ended!.document.metadata.resourceVersion,
    { ...confirmedStatus, observedGeneration: 1 },
  )).status, 409);
  const confirmed = await updateStatus(
    backend,
    activeRunId,
    updateId,
    changed!.document.metadata.resourceVersion,
  );
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const confirmedRun = await confirmed.json() as Record<string, any>;
  assert.deepEqual(confirmedRun.status, confirmedStatus);
  assert.equal(confirmedRun.metadata.generation, 2);
  assert.notEqual(confirmedRun.metadata.resourceVersion, changed!.document.metadata.resourceVersion);
  const revokedDetail = await fetch(`${baseUrl}/api/v1/runs/${activeRunId}`, {
    headers: portalHeaders(ownerToken, owner),
  });
  assert.equal(revokedDetail.status, 200);
  assert.equal((await revokedDetail.json() as Record<string, any>).stop.state, "revoked");
  const replayedConfirmation = await updateStatus(
    backend,
    activeRunId,
    updateId,
    changed!.document.metadata.resourceVersion,
  );
  assert.equal(replayedConfirmation.status, 200);
  assert.deepEqual(await replayedConfirmation.json(), confirmedRun);
  assert.equal((await updateStatus(
    backend,
    activeRunId,
    randomUUID(),
    changed!.document.metadata.resourceVersion,
  )).status, 409);
});

test("runs name the person who started them from the tenant's own users, never a service or another tenant", async () => {
  const alex = randomUUID();
  const nameless = randomUUID();
  const foreign = randomUUID();
  await sql`
    INSERT INTO end_users (user_id, tenant_id, display_name, created_at) VALUES
      (${sql.uuid(alex)}, 'tenant-one', 'Alex Example', now()),
      (${sql.uuid(nameless)}, 'tenant-one', NULL, now()),
      (${sql.uuid(foreign)}, 'tenant-two', 'Foreign Person', now())
  `;
  const backend = await insertBackend("tenant-one");
  const agent = `agent-names-${randomUUID()}`;
  const runs = {
    alex: { userRef: { id: alex } },
    nameless: { userRef: { id: nameless } },
    foreign: { userRef: { id: foreign } },
    service: { roleRef: { id: alex } },
  } as const;
  for (const [label, principal] of Object.entries(runs)) {
    const runId = `${label}-${agent}`;
    await sql`
      INSERT INTO runs (
        run_id, attempt_id, backend_id, role_ref, flow_grant_id,
        flow_grant_digest, document, created_at
      ) VALUES (
        ${runId}, ${`attempt-${runId}`}, ${backend.backendId}, NULL, ${`grant-${runId}`},
        ${`sha256:${"1".repeat(64)}`}, ${sql.json({
          apiVersion: "v0",
          kind: "Run",
          metadata: {
            id: runId,
            generation: 1,
            resourceVersion: randomUUID(),
            createdAt: "2026-12-12T10:00:00.000Z",
            updatedAt: "2026-12-12T10:00:00.000Z",
          },
          spec: {
            attemptId: `attempt-${runId}`,
            desiredState: "Active",
            principal,
            policySnapshotRef: { id: "policy-one", sequence: 1 },
            connectionRefs: [],
            agentDefinitionRef: { id: agent },
            backendRef: { id: backend.backendId },
            inputs: {},
          },
          status: { observedGeneration: 1, conditions: [], phase: "Running" },
        })},
        ${new Date("2026-12-12T10:00:00.000Z")}
      )
    `;
  }
  const token = await userTokenFor(0, alex);
  const expected = {
    alex: { kind: "person", id: alex, name: "Alex Example" },
    nameless: { kind: "person", id: nameless },
    foreign: { kind: "person", id: foreign },
    service: { kind: "service", id: alex },
  };

  const list = await fetch(`${baseUrl}/api/v1/runs?agent=${encodeURIComponent(agent)}`, {
    headers: portalHeaders(token, alex),
  });
  assert.equal(list.status, 200);
  const items = (await list.json() as { items: Array<{ runId: string; startedBy: unknown }> }).items;
  assert.deepEqual(
    Object.fromEntries(items.map((item) => [item.runId.slice(0, item.runId.indexOf("-agent-names-")), item.startedBy])),
    expected,
  );
  for (const [label, startedBy] of Object.entries(expected)) {
    const detail = await fetch(`${baseUrl}/api/v1/runs/${encodeURIComponent(`${label}-${agent}`)}`, {
      headers: portalHeaders(token, alex),
    });
    assert.equal(detail.status, 200);
    assert.deepEqual((await detail.json() as { startedBy: unknown }).startedBy, startedBy, label);
  }
});
