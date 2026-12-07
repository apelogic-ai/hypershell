import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

import {
  agentRows,
  backendRows,
  bootstrapSnippet,
  discoveryText,
  enrollmentText,
  isEnrollmentId,
  installSnippet,
  isSettledEnrollment,
  maskCode,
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

// The module inputs a snippet must set: top-level variables with no default, and the required (non-optional)
// keys of `names`. Read from the module itself, so the page cannot drift from what the module needs. The web
// image build has no deploy/ directory, so there (and only outside CI) this check is skipped, not passed.
const moduleVariables = (module: string) => new URL(`../../../../deploy/${module}/variables.tf`, import.meta.url);
const skipModuleCheck = !existsSync(moduleVariables("agentcore")) && !process.env.CI
  ? "deploy/ is not in this build context; CI runs this check on the full checkout"
  : false;

function requiredInputs(module: string): { variables: string[]; names: string[] } {
  const source = readFileSync(moduleVariables(module), "utf8");
  const blocks = source.split(/^variable "/m).slice(1);
  const variables = blocks.filter((block) => !/^  default\s*=/m.test(block)).map((block) => block.slice(0, block.indexOf('"')));
  const namesBlock = blocks.find((block) => block.startsWith('names"')) ?? "";
  const names = [...namesBlock.matchAll(/^\s+(\w+)\s*=\s*string$/gm)].map((match) => match[1]!);
  return { variables, names };
}

function assertSetsEveryInput(snippet: string, module: string) {
  const { variables, names } = requiredInputs(module);
  assert.ok(variables.length > 0 && names.length > 0, `found the required inputs of deploy/${module}`);
  for (const variable of variables) assert.match(snippet, new RegExp(`^${variable}\\s*=`, "m"), `sets ${variable}`);
  for (const name of names) assert.match(snippet, new RegExp(`^  ${name}\\s*=`, "m"), `sets names.${name}`);
}

test("the registration snippet sets every input deploy/agentcore-bootstrap requires", { skip: skipModuleCheck }, () => {
  assertSetsEveryInput(bootstrapSnippet("https://api.example.test"), "agentcore-bootstrap");
});

test("the install snippet sets every input deploy/agentcore requires", { skip: skipModuleCheck }, () => {
  assertSetsEveryInput(installSnippet("https://api.example.test"), "agentcore");
});

test("the registration snippet names the region, the Governor package and the secret", () => {
  const snippet = bootstrapSnippet("https://api.example.test");
  for (const variable of ["aws_region", "names", "governor_artifact", "registration", "governor_credential_secret"]) {
    assert.match(snippet, new RegExp(`^${variable}\\s*=`, "m"), `sets ${variable}`);
  }
  assert.match(snippet, /^aws_region\s+= "<region of the secret>"$/m);
  assert.match(snippet, /handler\s+= "bootstrap"/);
  assert.match(snippet, /runtime\s+= "provided\.al2023"/);
});

test("the install snippet uses the discovery-only profile with the same secret and no backend ID", () => {
  const snippet = installSnippet("https://api.example.test");
  assert.match(snippet, /^discovery_only\s+= true$/m);
  for (const variable of ["aws_region", "names", "governor_artifact", "governor_renewal_interval_minutes", "handler_contract", "governor_credential_secret"]) {
    assert.match(snippet, new RegExp(`^${variable}\\s*=`, "m"), `sets ${variable}`);
  }
  assert.match(snippet, /api_url\s+= "https:\/\/api\.example\.test"/);
  assert.match(snippet, /secret_arn\s+= "<secret ARN from step 1>"/);
  assert.doesNotMatch(snippet, /backend_id\s*=/, "discovery-only does not need the backend ID");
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

test("a masked code keeps only the enr_ prefix and never reveals the length", () => {
  assert.equal(maskCode("enr_6d1f0b2e-1c3a-4e5f-8a9b-0c1d2e3f4a5b.Q2x0dV9leGFtcGxl"), "enr_••••••••••••••••");
  assert.equal(maskCode("enr_x"), "enr_••••••••••••••••");
  assert.equal(maskCode("other-code"), "••••••••••••••••");
});
