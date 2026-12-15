import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

const contract = new URL("../governor/v0/", import.meta.url);
const openApi = JSON.parse(await readFile(new URL("openapi.json", contract), "utf8"));

async function validator(schemaName) {
  const ajv = new Ajv2020({
    allErrors: true,
    strict: true,
    strictRequired: false,
    validateFormats: false,
  });
  for (const entry of (await readdir(contract)).filter((name) => name.endsWith(".schema.json"))) {
    ajv.addSchema(JSON.parse(await readFile(new URL(entry, contract), "utf8")));
  }
  return ajv.getSchema(`${schemaName === "RunRequest" ? "run-request.schema.json" : schemaName}`);
}

test("a test run is a backend-polled RunRequest and the portal never returns its prompt", async () => {
  assert.equal(
    openApi.components.schemas.RunRequest.$ref,
    "./run-request.schema.json",
  );
  const create = openApi.paths["/api/v1/agents/{agent_id}/test-runs"].post;
  assert.equal(create["x-hypershell-stability"], "internal");
  assert.equal(
    create.requestBody.content["application/json"].schema.$ref,
    "#/components/schemas/TestRunCreateRequest",
  );
  assert.equal(
    create.responses["202"].content["application/json"].schema.$ref,
    "#/components/schemas/TestRunView",
  );
  const read = openApi.paths["/api/v1/test-runs/{request_id}"].get;
  assert.equal(
    read.responses["200"].content["application/json"].schema.$ref,
    "#/components/schemas/TestRunView",
  );

  const input = openApi.components.schemas.TestRunCreateRequest;
  assert.equal(input.additionalProperties, false);
  assert.deepEqual(input.required.sort(), ["prompt", "spendCap", "tools"]);
  assert.equal(input.properties.prompt.minLength, 1);
  // An empty tool list starts a prompt-only run, in which every tool call is refused.
  assert.equal(input.properties.tools.minItems, 0);
  assert.match(input.properties.tools.description, /every tool call is refused/u);
  assert.equal(input.properties.tools.uniqueItems, true);
  assert.equal(input.properties.spendCap.$ref, "#/components/schemas/Money");

  const view = openApi.components.schemas.TestRunView;
  assert.equal(view.properties.prompt, undefined);
  assert.equal(JSON.stringify(view).includes("flowGrant"), false);
});

test("RunRequest binds the signed-in person, exact tools, prompt, budget and expiry", async () => {
  const validate = await validator("RunRequest");
  const request = {
    apiVersion: "v0",
    kind: "RunRequest",
    metadata: {
      id: "request-example",
      generation: 1,
      resourceVersion: "request-example-v1",
      createdAt: "2026-12-12T00:00:00Z",
      updatedAt: "2026-12-12T00:00:00Z",
    },
    spec: {
      backendRef: { id: "backend-example" },
      agentRef: { id: "agent-example" },
      launcherRef: { id: "launcher-example" },
      principal: { userRef: { id: "user-example" } },
      tools: ["issues.read"],
      prompt: "Summarize the open items.",
      spendCap: { amount: "1.00", currency: "USD" },
      notAfter: "2026-12-12T00:01:00Z",
    },
    status: { observedGeneration: 0, conditions: [], phase: "Pending" },
  };
  assert.equal(validate(request), true, JSON.stringify(validate.errors));
  assert.equal(validate({ ...request, spec: { ...request.spec, tools: [] } }), true, "a prompt-only run");
  assert.equal(validate({ ...request, spec: { ...request.spec, tools: [""] } }), false);
  assert.equal(validate({ ...request, spec: { ...request.spec, tools: ["issues.read", "issues.read"] } }), false);
  assert.equal(validate({ ...request, spec: { ...request.spec, prompt: "" } }), false);
  const withoutBudget = structuredClone(request);
  delete withoutBudget.spec.spendCap;
  assert.equal(validate(withoutBudget), false);
  assert.equal(validate({ ...request, spec: { ...request.spec, unexpected: true } }), false);
});

test("the backend status separates preparation, atomic claim, completion, and failure", () => {
  const update = openApi.components.schemas.RunRequestStatusUpdate;
  assert.equal(update.additionalProperties, false);
  assert.deepEqual(update.required.sort(), ["resourceVersion", "status", "updateId"]);
  assert.equal(update.properties.status.oneOf.length, 4);
  const [prepared, running, succeeded, failed] = update.properties.status.oneOf;
  for (const status of [prepared, running, succeeded, failed]) {
    assert.equal(status.additionalProperties, false);
    assert.equal(status.properties.prompt, undefined);
  }
  for (const status of [prepared, running, succeeded]) {
    // A runtime run as itself has no harness, so the backend leaves harnessId out. The update doesn't carry the
    // run's shape, so the schema can't require harnessId for a launcher run; the API refuses a launcher run's
    // update without one (apps/api portal integration tests).
    assert.equal(status.required.includes("harnessId"), false);
    assert.ok(status.properties.harnessId);
  }
  assert.equal(prepared.properties.phase.const, "Prepared");
  assert.equal(prepared.properties.resultText, undefined);
  assert.equal(running.properties.phase.const, "Running");
  assert.equal(running.properties.resultText, undefined);
  assert.equal(succeeded.properties.phase.const, "Succeeded");
  assert.ok(succeeded.properties.runRef);
  assert.equal(succeeded.properties.resultText, undefined);
  // A test run that can't run ends with only a plain reason. It claims no authority (no caller, no harness), so a
  // request whose recorded caller is no longer the backend's invoker can still end.
  assert.equal(failed.properties.phase.const, "Failed");
  assert.deepEqual(failed.required.sort(), ["conditions", "failureReason", "observedGeneration", "phase"]);
  assert.deepEqual(Object.keys(failed.properties).sort(), ["conditions", "failureReason", "observedGeneration", "phase"]);
  assert.equal(failed.properties.failureReason.maxLength, 300);
  assert.equal(failed.properties.runRef, undefined);
  assert.equal(failed.properties.resultText, undefined);
});

test("the shared Failed vector is exactly what the Failed update allows", async () => {
  // The Governor's tests and the API's integration tests both use this vector, so the body one sends is the body the
  // other accepts.
  const vector = JSON.parse(await readFile(new URL("vectors/run-request/failed-status-update.json", contract), "utf8"));
  const failed = openApi.components.schemas.RunRequestStatusUpdate.properties.status.oneOf[3];
  assert.deepEqual(Object.keys(vector.status).sort(), Object.keys(failed.properties).sort());
  assert.equal(vector.status.phase, "Failed");
  assert.ok(vector.status.failureReason.length <= failed.properties.failureReason.maxLength);
});

test("a FlowGrant can name the signed-in person separately from its transport caller", () => {
  const principal = openApi.components.schemas.FlowGrant.$ref;
  assert.equal(principal, "./flow-grant.schema.json");
  return readFile(new URL("flow-grant.schema.json", contract), "utf8").then((source) => {
    const flowGrant = JSON.parse(source);
    assert.equal(
      flowGrant.$defs.signed.properties.principal.properties.userRef.$ref,
      "common.schema.json#/$defs/strictObjectReference",
    );
  });
});
