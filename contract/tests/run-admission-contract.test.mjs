import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

// A backend reports each run its entry admitted, so the run appears on Runs and the existing Stop path can reach it.
// The report carries only identifiers, the caller, the run's state and its times: never task content.
const contract = new URL("../governor/v0/", import.meta.url);
const readJson = async (url) => JSON.parse(await readFile(url, "utf8"));
const example = (name) => readJson(new URL(`examples/${name}`, contract));
const openApi = await readJson(new URL("openapi.json", contract));

async function validator(schema) {
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, validateFormats: false });
  for (const entry of (await readdir(contract)).filter((name) => name.endsWith(".schema.json"))) {
    ajv.addSchema(await readJson(new URL(entry, contract)));
  }
  const validate = ajv.getSchema(schema);
  assert.ok(validate, `${schema} is registered`);
  return validate;
}

test("a run admission report validates and refuses task content and undeclared fields", async () => {
  const validate = await validator("run-admission-report.schema.json");
  const report = await example("run-admission-report.valid.json");
  assert.equal(validate(report), true, JSON.stringify(validate.errors));
  for (const field of ["task", "inputs", "prompt", "messages", "outputs", "tenantRef", "backendRef", "runToken", "metadata"]) {
    assert.equal(validate({ ...report, [field]: "anything" }), false, `${field} must be refused`);
  }
  assert.equal(validate({ ...report, agentRef: { ...report.agentRef, task: "text" } }), false);
  assert.equal(validate({ ...report, caller: { ...report.caller, inputs: { text: "x" } } }), false);
});

test("a run admission report requires its identifiers, a lowercase grant digest and the caller", async () => {
  const validate = await validator("run-admission-report.schema.json");
  const report = await example("run-admission-report.valid.json");
  for (const field of ["grantDigest", "agentRef", "caller", "state", "startedAt", "updatedAt"]) {
    const { [field]: _removed, ...rest } = report;
    assert.equal(validate(rest), false, `${field} is required`);
  }
  assert.equal(validate(await example("run-admission-report.uppercase-digest.invalid.json")), false);
  assert.equal(validate({ ...report, caller: {} }), false, "the caller names its principal");
  assert.equal(validate({ ...report, state: "" }), false);
  // The state is an open set: a later backend may report a state this control plane does not know yet.
  assert.equal(validate({ ...report, state: "suspended" }), true);
});

test("the OpenAPI document takes the report on the Governor session, keyed by the run ID", () => {
  const operation = openApi.paths["/api/v1/governor/runs/{run_id}/admission"]?.put;
  assert.ok(operation, "the admission report operation exists");
  assert.deepEqual(operation.security, [{ GovernorCredential: [], GovernorSession: [], GovernorLeaseGeneration: [] }]);
  assert.equal(operation.requestBody.content["application/json"].schema.$ref, "#/components/schemas/RunAdmissionReport");
  assert.equal(openApi.components.schemas.RunAdmissionReport.$ref, "./run-admission-report.schema.json");
  for (const status of ["200", "201"]) {
    assert.equal(operation.responses[status].content["application/json"].schema.$ref, "#/components/schemas/Run");
  }
  assert.ok(operation.responses["404"] && operation.responses["409"]);
});
