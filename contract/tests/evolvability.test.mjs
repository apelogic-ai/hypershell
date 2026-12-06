import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

const contract = new URL("../governor/v0/", import.meta.url);

async function readJson(path) {
  return JSON.parse(await readFile(new URL(path, contract), "utf8"));
}

async function validators() {
  const ajv = new Ajv2020({
    allErrors: true,
    strict: true,
    strictRequired: false,
    validateFormats: false,
  });
  for (const entry of (await readdir(contract)).filter((name) => name.endsWith(".schema.json"))) {
    ajv.addSchema(await readJson(entry));
  }
  return ajv;
}

function at(document, pointer) {
  return pointer.split("/").slice(1).reduce((value, key) => value?.[key], document);
}

function visit(value, callback, path = "$") {
  if (!value || typeof value !== "object") return;
  callback(value, path);
  if (Array.isArray(value)) {
    value.forEach((child, index) => visit(child, callback, `${path}[${index}]`));
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    visit(child, callback, `${path}.${key}`);
  }
}

test("every closed object and fixed value set states its strictness reason", async () => {
  const failures = [];
  for (const entry of (await readdir(contract)).filter(
    (name) => name === "openapi.json" || name.endsWith(".schema.json"),
  )) {
    visit(await readJson(entry), (value, path) => {
      if (
        value.additionalProperties === false ||
        value.unevaluatedProperties === false ||
        Array.isArray(value.enum)
      ) {
        if (!/^Strict because /.test(value.description ?? "")) {
          failures.push(`${entry} ${path}`);
        }
      }
    });
  }
  assert.deepEqual(failures, []);
});

test("response and shared read objects stay open", async () => {
  const expectedOpen = {
    "common.schema.json": [
      "/$defs/condition",
      "/$defs/metadata",
      "/$defs/objectReference",
      "/$defs/resourceStatus",
      "/$defs/digest",
    ],
    "agent-definition.schema.json": ["/"],
    "approval-record.schema.json": ["/", "/properties/spec"],
    "backend.schema.json": [
      "/",
      "/properties/spec",
      "/properties/spec/properties/capabilities",
      "/properties/spec/properties/capabilities/properties/runtimeContainment",
      "/properties/spec/properties/capabilities/properties/runtimeContainment/properties/controls/items",
      "/properties/spec/properties/capabilities/properties/modelGateway",
    ],
    "budget-lease.schema.json": ["/", "/properties/spec"],
    "connection.schema.json": ["/"],
    "error.schema.json": ["/"],
    "flow-grant.schema.json": ["/", "/properties/spec"],
    "policy-snapshot.schema.json": ["/", "/properties/spec"],
    "run.schema.json": [
      "/",
      "/properties/spec",
      "/properties/spec/properties/principal",
      "/properties/spec/properties/policySnapshotRef",
      "/properties/status",
    ],
  };

  for (const [file, pointers] of Object.entries(expectedOpen)) {
    const schema = await readJson(file);
    for (const pointer of pointers) {
      const value = pointer === "/" ? schema : at(schema, pointer);
      assert.ok(value, `${file} ${pointer} exists`);
      assert.notEqual(value.additionalProperties, false, `${file} ${pointer} is open`);
    }
  }

  const openApi = await readJson("openapi.json");
  for (const name of [
    "AccessTokenResponse",
    "AgentList",
    "RunAdmissionResponse",
    "RunEventBatchResponse",
    "AuthorityRenewResponse",
    "HeldRunList",
    "HeldRunView",
    "HeldRunDecision",
    "EnrollmentCreated",
    "EnrollmentView",
  ]) {
    assert.notEqual(
      openApi.components.schemas[name].additionalProperties,
      false,
      `${name} is open`,
    );
  }
});

test("growing read-model values are strings with known values documented", async () => {
  const cases = [
    ["common.schema.json", "/$defs/condition/properties/status", ["True", "False", "Unknown"]],
    ["backend.schema.json", "/properties/spec/properties/capabilities/properties/modelGateway/properties/spendLevel", ["enforced", "observed", "none"]],
    ["error.schema.json", "/properties/code", ["INVALID_REQUEST", "INTERNAL_ERROR"]],
    ["run.schema.json", "/properties/spec/properties/desiredState", ["Active", "Cancelled"]],
    ["run.schema.json", "/properties/status/properties/phase", ["Pending", "Cancelled"]],
    ["openapi.json", "/components/schemas/WatchResponse/properties/events/items/properties/operation", ["upsert", "delete"]],
  ];

  for (const [file, pointer, knownValues] of cases) {
    const value = at(await readJson(file), pointer);
    assert.equal(value.type, "string", `${file} ${pointer}`);
    assert.equal(value.enum, undefined, `${file} ${pointer}`);
    assert.match(value.description, /unknown/i, `${file} ${pointer}`);
    for (const known of knownValues) {
      assert.match(value.description, new RegExp(known), `${file} ${pointer}`);
    }
  }
});

test("read resources accept future fields and values", async () => {
  const ajv = await validators();

  const backend = await readJson("examples/backend.valid.json");
  backend.futureField = true;
  backend.metadata.futureField = true;
  backend.spec.futureField = true;
  backend.spec.capabilities.futureField = true;
  backend.spec.capabilities.runtimeContainment.futureField = true;
  backend.spec.capabilities.modelGateway.futureField = true;
  backend.spec.capabilities.modelGateway.spendLevel = "future-level";
  backend.status.futureField = true;
  const validateBackend = ajv.getSchema("backend.schema.json");
  assert.equal(validateBackend(backend), true, JSON.stringify(validateBackend.errors));

  const run = await readJson("examples/run.valid.json");
  run.futureField = true;
  run.spec.futureField = true;
  run.spec.principal.futureField = true;
  run.spec.policySnapshotRef.futureField = true;
  run.spec.desiredState = "FutureState";
  run.status.futureField = true;
  run.status.phase = "FuturePhase";
  const validateRun = ajv.getSchema("run.schema.json");
  assert.equal(validateRun(run), true, JSON.stringify(validateRun.errors));

  const error = await readJson("examples/error.valid.json");
  error.futureField = true;
  error.code = "FUTURE_ERROR";
  const validateError = ajv.getSchema("error.schema.json");
  assert.equal(validateError(error), true, JSON.stringify(validateError.errors));

  const condition = {
    type: "Ready",
    status: "FutureStatus",
    reason: "A future condition status was reported.",
    lastTransitionTime: "2026-11-30T00:00:00Z",
    futureField: true,
  };
  const validateCondition = ajv.getSchema("common.schema.json#/$defs/condition");
  assert.equal(validateCondition(condition), true, JSON.stringify(validateCondition.errors));
});

test("signed authority stays strict while its response envelope evolves", async () => {
  const ajv = await validators();
  const validate = ajv.getSchema("flow-grant.schema.json");
  const grant = await readJson("examples/flow-grant.valid.json");
  grant.futureField = true;
  grant.metadata.futureField = true;
  grant.spec.futureField = true;
  grant.status.futureField = true;
  assert.equal(validate(grant), true, JSON.stringify(validate.errors));

  grant.spec.signed.futureField = true;
  assert.equal(validate(grant), false);
  delete grant.spec.signed.futureField;
  grant.spec.signed.backendRef.futureField = true;
  assert.equal(validate(grant), false);
});

test("the contract documents its evolvability rules", async () => {
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  assert.match(readme, /response and shared read models are open objects/i);
  assert.match(readme, /clients ignore unknown fields/i);
  assert.match(readme, /known values/i);
  assert.match(readme, /split/i);
});
