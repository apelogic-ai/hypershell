import assert from "node:assert/strict";
import { test } from "node:test";

import {
  agentRows,
  backendRows,
  bootstrapSnippet,
  discoveryText,
  enrollmentSteps,
  enrollmentText,
  isEnrollmentId,
  isSettledEnrollment,
  registerSnippet,
  secretCommand,
  startFailureMessage,
  tokenPreview,
} from "./onboarding.ts";

test("enrollment progress walks through registration, heartbeat and discovery", () => {
  const labels = enrollmentSteps({ enrollmentId: "enr_1", state: "pending", expiresAt: "2026-12-04T00:00:00Z" })
    .map((step) => step.label);
  assert.deepEqual(labels, ["Code created", "Account registered", "Heartbeat received", "Agents discovered"]);

  const done = (state: string) => enrollmentSteps({ enrollmentId: "enr_1", state, expiresAt: "2026-12-04T00:00:00Z" })
    .map((step) => step.done);
  assert.deepEqual(done("pending"), [true, false, false, false]);
  assert.deepEqual(done("registered"), [true, true, false, false]);
  assert.deepEqual(done("online"), [true, true, true, false]);
  assert.deepEqual(done("discovered"), [true, true, true, true]);
});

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

test("discovery text covers every known phase and unknown ones", () => {
  assert.match(discoveryText({ requestId: "r", status: "pending" }), /queued/i);
  assert.match(discoveryText({ requestId: "r", status: "running" }), /running/i);
  assert.match(discoveryText({ requestId: "r", status: "done", inventoryReportedAt: "2026-12-04T00:00:00Z" }), /finished/i);
  assert.match(discoveryText({ requestId: "r", status: "failed", failureReason: "No access." }), /No access\./);
  assert.match(discoveryText({ requestId: "r", status: "paused" }), /paused/);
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
    },
    { id: "b2", name: "b2", registeredAt: undefined, lastDiscoveryAt: undefined, lastHeartbeatAt: undefined },
  ]);
});

test("agent rows say whether each agent is governed, in plain language", () => {
  const rows = agentRows([
    { agentRuntimeId: "a1", agentRuntimeName: "Support", status: "READY", governanceState: "governed" },
    { agentRuntimeId: "a2", status: "READY", governanceState: "ungoverned" },
    { agentRuntimeId: "a3", status: "CREATING", governanceState: "x-new" },
  ]);
  assert.deepEqual(rows.map((row) => [row.id, row.name, row.governance]), [
    ["a1", "Support", "Governed"],
    ["a2", "a2", "Not governed"],
    ["a3", "a3", "x-new"],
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

test("the register snippet holds the three real setup steps, with the code quoted for the shell", () => {
  const snippet = registerSnippet("enr_abc.d'ef", "https://api.example.test");
  const lines = snippet.split("\n");
  assert.match(lines[0]!, /^# 1\. Store the code in a secret in your AWS account/);
  assert.ok(snippet.includes(`aws secretsmanager create-secret --name <secret-name> --secret-string 'enr_abc.d'"'"'ef'`));
  assert.match(snippet, /# 2\. Register: apply deploy\/agentcore-bootstrap with/);
  assert.match(snippet, /api_url\s+= "https:\/\/api\.example\.test"/);
  assert.match(snippet, /secret_arn\s+= "<secret ARN from step 1>"/);
  assert.match(snippet, /# 3\. Install: apply deploy\/agentcore with the same secret and API URL/);
});

test("the token preview shows the start and end of the code only", () => {
  assert.equal(tokenPreview("enr_6d1f0b2e-1c3a-4e5f-8a9b-0c1d2e3f4a5b.Q2x0dV9leGFtcGxl"), "enr_6d1f0b2e…cGxl");
  assert.equal(tokenPreview("short"), "short");
});
