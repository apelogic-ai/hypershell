import assert from "node:assert/strict";
import { test } from "node:test";

import {
  agentRows,
  backendRows,
  bootstrapSnippet,
  enrollmentText,
  governorSecretCommand,
  isEnrollmentId,
  isSettledEnrollment,
  maskCode,
  regionOnlySnippet,
  secretCommand,
  startFailureMessage,
} from "./onboarding.ts";

test("enrollment text is plain language and handles states it does not know", () => {
  const text = (state: string) => enrollmentText({ enrollmentId: "enr_1", state, expiresAt: "2026-12-04T00:00:00Z" });
  assert.match(text("pending"), /Waiting/);
  assert.match(text("expired"), /expired.*new code/);
  assert.match(text("discovered"), /connected/);
  assert.match(text("something-new"), /something-new/);
  for (const state of ["pending", "expired", "registered", "online", "discovered"]) {
    assert.doesNotMatch(text(state), /enrollment|token|Governor|lease/i, `${state} avoids jargon`);
  }
});

test("polling stops once an enrollment can no longer change", () => {
  assert.equal(isSettledEnrollment("expired"), true);
  assert.equal(isSettledEnrollment("discovered"), true);
  assert.equal(isSettledEnrollment("pending"), false);
  assert.equal(isSettledEnrollment("online"), false);
  assert.equal(isSettledEnrollment("something-new"), false);
});

test("the secret command quotes the code safely for a shell", () => {
  const command = secretCommand("enr_abc.d'ef");
  assert.match(command, /^aws secretsmanager create-secret --name <secret-name> --secret-string /);
  assert.ok(command.endsWith(`'enr_abc.d'"'"'ef'`), command);
});

test("the registration snippet points at this API and leaves account-specific values to fill in", () => {
  const snippet = bootstrapSnippet("https://api.example.test");
  assert.match(snippet, /api_url\s+= "https:\/\/api\.example\.test"/);
  assert.match(snippet, /secret_arn\s+= "<secret ARN from step 1>"/);
  assert.doesNotMatch(snippet, /enr_/, "the code never appears in the snippet");
});

test("backend rows join each backend with its latest inventory", () => {
  const rows = backendRows({
    items: [
      { metadata: { id: "b1", createdAt: "2026-12-01T00:00:00Z" }, spec: { displayName: "Production" } },
      { metadata: { id: "b2" } },
    ],
    inventories: [{ backendId: "b1", reportedAt: "2026-12-02T00:00:00Z", source: "requested" }],
    heartbeats: [{ backendId: "b1", lastHeartbeatAt: "2026-12-02T01:00:00Z" }],
  });
  assert.deepEqual(rows, [
    {
      id: "b1",
      name: "Production",
      registeredAt: "2026-12-01T00:00:00Z",
      lastDiscoveryAt: "2026-12-02T00:00:00Z",
      lastHeartbeatAt: "2026-12-02T01:00:00Z",
      governorVersion: undefined,
      profile: undefined,
      kind: undefined,
    },
    {
      id: "b2", name: "b2", registeredAt: undefined, lastDiscoveryAt: undefined, lastHeartbeatAt: undefined,
      governorVersion: undefined, profile: undefined, kind: undefined,
    },
  ]);
});

// What the Governor last reported about itself, and the driver it registered with.
test("backend rows carry the Governor's reported version, profile and kind when the API has them", () => {
  const [row] = backendRows({
    items: [{ metadata: { id: "b1" }, spec: { displayName: "b1", capabilities: { driver: { kind: "agentcore" } } } }],
    heartbeats: [{ backendId: "b1", lastHeartbeatAt: "2026-12-02T01:00:00Z", governorVersion: "v0.1.4", profile: "discovery" }],
  });
  assert.equal(row?.governorVersion, "v0.1.4");
  assert.equal(row?.profile, "discovery");
  assert.equal(row?.kind, "agentcore");
});

// A backend is named by the identity it registered with; the ID stays visible as its ID.
test("backend rows are named by the registered identity, then the display name, then the ID", () => {
  const rows = backendRows({
    items: [
      { metadata: { id: "b1" }, spec: { displayName: "b1" } },
      { metadata: { id: "b2" }, spec: { displayName: "Production" } },
      { metadata: { id: "b3" } },
    ],
    identities: [{ backendId: "b1", backendIdentity: "example-account" }, { backendId: "other", backendIdentity: "other-account" }],
  });
  assert.deepEqual(rows.map(({ id, name }) => ({ id, name })), [
    { id: "b1", name: "example-account" },
    { id: "b2", name: "Production" },
    { id: "b3", name: "b3" },
  ]);
});

test("agent rows show each discovered or registered agent's assurance in plain language", () => {
  const rows = agentRows([
    {
      agentId: "arn:example:a1", displayName: "Support", assurance: "attested", status: "READY",
      backend: { id: "b1", type: "runtime", name: "Production" }, kind: "Worker", identityNote: "Identity reported.",
      instances: { status: "supported", count: 2 }, governanceState: "governed", findingCount: 0,
      lastSeenAt: "2026-12-12T08:00:00Z",
    },
    { agentId: "a2", displayName: "a2", assurance: "vouched", launcherArn: "arn:example:launcher", findingCount: 1 },
    { agentId: "a3", displayName: "a3", assurance: "future-proof", status: "CREATING", governanceState: "x-new", findingCount: 0 },
    { agentId: "a4", displayName: "Review", assurance: "notReported", governanceState: "auditOnly", findingCount: 2 },
  ]);
  assert.deepEqual(rows[0], {
    id: "arn:example:a1",
    name: "Support",
    kind: "Worker",
    backend: { id: "b1", type: "runtime", name: "Production" },
    assurance: "Attested",
    identityNote: "Identity reported.",
    status: "READY",
    instances: { status: "supported", count: 2 },
    governanceState: "governed",
    governance: "Governed",
    findingCount: 0,
    lastSeenAt: "2026-12-12T08:00:00Z",
  });
  assert.deepEqual(rows.slice(1).map((row) => [row.id, row.assurance, row.governance, row.findingCount]), [
    ["a2", "Vouched", "Unknown", 1],
    ["a3", "future-proof", "x-new", 0],
    ["a4", "Not reported", "Audit only", 2],
  ]);
});

test("the progress relay accepts only enrollment IDs the API issues", () => {
  assert.equal(isEnrollmentId("enr_6d1f0b2e-1c3a-4e5f-8a9b-0c1d2e3f4a5b"), true);
  assert.equal(isEnrollmentId(`enr_${"a".repeat(64)}`), true);
  for (const value of ["", ".", "..", "enr_", "enr_../backends", "enr_a/b", "enr_a?x=1", "gov_abc", "enr_a.secret"]) {
    assert.equal(isEnrollmentId(value), false, JSON.stringify(value));
  }
});

test("a refused or failed code request gets a plain-language message", () => {
  assert.match(startFailureMessage(403), /Only the owner/);
  for (const status of [500, 502, 503, 429, 400]) {
    assert.match(startFailureMessage(status), /could not create a code.*Try again/i, String(status));
  }
});

test("a masked code keeps only the enr_ prefix and never reveals the length", () => {
  assert.equal(maskCode("enr_6d1f0b2e-1c3a-4e5f-8a9b-0c1d2e3f4a5b.Q2x0dV9leGFtcGxl"), "enr_••••••••••••••••");
  assert.equal(maskCode("enr_x"), "enr_••••••••••••••••");
  assert.equal(maskCode("other-code"), "••••••••••••••••");
});

const governorPackage = { version: "v0.1.2", sha256: "be3649e9420f05ab7383b5f9ac1cb1a11a9da27276f8a8de3f1bdd104744b365" };

test("the region-only install has the AWS region as its only placeholder", () => {
  const snippet = regionOnlySnippet("https://api.example.test", governorPackage);
  assert.deepEqual(snippet.match(/<[^>]+>/gu), ["<your AWS region>"]);
  assert.match(snippet, /^ {2}discovery_only\s+= true$/mu);
  assert.match(snippet, /api_url = "https:\/\/api\.example\.test"/u);
  assert.match(snippet, /sha256\s+= "be3649e9420f05ab7383b5f9ac1cb1a11a9da27276f8a8de3f1bdd104744b365"/u);
  assert.match(snippet, /^output "backend_id"/mu);
  assert.doesNotMatch(snippet, /enr_|secret_arn|names|governor_artifact/u, "nothing else to fill in or keep secret");
  assert.doesNotMatch(snippet, /provider "aws"/u, "the module configures its own provider from aws_region");
});

test("the module source and the Governor package always come from the same release", () => {
  for (const version of ["v0.1.2", "v0.10.3"]) {
    const snippet = regionOnlySnippet("https://api.example.test", { ...governorPackage, version });
    const ref = /\?ref=(v[0-9.]+)"/u.exec(snippet)?.[1];
    const packageVersion = /version = "(v[0-9.]+)"/u.exec(snippet)?.[1];
    assert.equal(ref, version);
    assert.equal(packageVersion, version);
  }
});

test("the code goes into the secret with the fixed name the install reads", () => {
  assert.equal(
    governorSecretCommand("enr_abc.d'ef"),
    `aws secretsmanager create-secret --name hypershell/governor-credential --secret-string 'enr_abc.d'"'"'ef'`,
  );
});
