import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

import SwaggerParser from "@apidevtools/swagger-parser";
import Ajv2020 from "ajv/dist/2020.js";
import { prepareStabilitySpec } from "../prepare-stability-spec.mjs";
import { validateOpenApi } from "../validate-openapi.mjs";

const contract = new URL("../run-api/v0/", import.meta.url);
const openApi = JSON.parse(await readFile(new URL("openapi.json", contract), "utf8"));

const operations = [
  ["post", "/api/v1/runs"],
  ["get", "/api/v1/runs/{run_id}"],
  ["get", "/api/v1/runs/{run_id}/results"],
];
const credentialFields = [
  "runToken",
  "token",
  "accessToken",
  "idToken",
  "credential",
  "credentials",
  "secret",
];
const toolContentFields = [
  "content",
  "toolCalls",
  "toolInput",
  "toolInputs",
  "toolOutput",
  "toolOutputs",
  "output",
  "body",
];

async function responseValidator(schemaName) {
  const dereferenced = await SwaggerParser.dereference(
    fileURLToPath(new URL("openapi.json", contract)),
    { dereference: { circular: "ignore" } },
  );
  const ajv = new Ajv2020({ strict: false, validateFormats: false });
  return ajv.compile({
    ...dereferenced,
    $ref: `#/components/schemas/${schemaName}`,
  });
}

function objectPaths(value, path = []) {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => objectPaths(item, [...path, index]));
  }
  if (value === null || typeof value !== "object") return [];
  return [
    ...Object.entries(value).flatMap(([name, child]) => objectPaths(child, [...path, name])),
    path,
  ];
}

function addFieldAtPath(document, path, name, value = "injected") {
  const changed = structuredClone(document);
  let target = changed;
  for (const segment of path) target = target[segment];
  target[name] = value;
  return changed;
}

test("the in-account run API OpenAPI document is valid and fully stability-marked", async () => {
  await assert.doesNotReject(validateOpenApi(new URL("openapi.json", contract)));
  assert.doesNotThrow(() => prepareStabilitySpec(openApi));
});

test("the in-account run API uses IAM SigV4 on every stable caller operation", () => {
  const scheme = openApi.components.securitySchemes.AwsSigV4;
  assert.equal(scheme.type, "apiKey");
  assert.equal(scheme.in, "header");
  assert.equal(scheme.name, "Authorization");
  assert.match(scheme.description, /AWS IAM/i);
  assert.match(scheme.description, /Signature Version 4|SigV4/i);

  for (const [method, path] of operations) {
    const operation = openApi.paths[path][method];
    assert.equal(operation["x-hypershell-stability"], "stable");
    assert.deepEqual(operation.security, [{ AwsSigV4: [] }]);
  }
});

test("starting a run is asynchronous and idempotent", () => {
  const operation = openApi.paths["/api/v1/runs"].post;
  assert.ok(
    operation.parameters.some(
      (parameter) => parameter.$ref === "#/components/parameters/IdempotencyKey",
    ),
  );
  assert.equal(
    operation.requestBody.content["application/json"].schema.$ref,
    "#/components/schemas/StartRunRequest",
  );
  assert.equal(
    operation.responses["202"].content["application/json"].schema.$ref,
    "#/components/schemas/RunStatus",
  );
  assert.equal(
    operation.responses["200"].content["application/json"].schema.$ref,
    "#/components/schemas/RunStatus",
  );
  assert.ok(operation.responses["202"].headers.Location);
  assert.match(operation.description, /identical retry/i);
  assert.match(operation.description, /different request/i);
});

test("the caller selects only an agent and task inputs", () => {
  const schema = openApi.components.schemas.StartRunRequest;
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ["agentRef", "inputs"]);
  assert.equal(schema.properties.agentRef.$ref, "#/components/schemas/StrictObjectReference");
  assert.equal(schema.properties.inputs.type, "object");
  assert.equal(schema.properties.inputs.additionalProperties, true);
  for (const forbidden of [
    "attemptId",
    "backendRef",
    "flowGrantRef",
    "policySnapshotRef",
    "principal",
    "runToken",
  ]) {
    assert.equal(schema.properties[forbidden], undefined);
  }
});

test("admission delivers the run token only to the agent runtime and returns pollable status", () => {
  const startOperation = openApi.paths["/api/v1/runs"].post;
  assert.match(startOperation.description, /run token/i);
  assert.match(startOperation.description, /agent runtime/i);
  assert.match(startOperation.description, /never.*caller/i);
  const statusOperation = openApi.paths["/api/v1/runs/{run_id}"].get;
  assert.equal(
    statusOperation.responses["200"].content["application/json"].schema.$ref,
    "#/components/schemas/RunStatus",
  );
  const status = openApi.components.schemas.RunStatus;
  assert.notEqual(status.additionalProperties, false);
  assert.deepEqual(status.required, ["runId", "agentRef", "phase", "createdAt", "updatedAt"]);
  assert.equal(status.properties.phase.type, "string");
  assert.equal(status.properties.phase.enum, undefined);
  assert.match(status.properties.phase.description, /unknown/i);
});

test("every nested caller response object refuses credential and tool-content fields", async () => {
  const status = JSON.parse(await readFile(new URL("examples/run-status.valid.json", contract), "utf8"));
  status.error = {
    code: "BACKEND_UNAVAILABLE",
    reason: "The backend is temporarily unavailable.",
    retryable: true,
    details: { retryAfter: "later" },
  };
  const results = JSON.parse(
    await readFile(new URL("examples/run-results.valid.json", contract), "utf8"),
  );
  const error = {
    code: "RESOURCE_NOT_FOUND",
    reason: "The requested run was not found.",
    details: { resource: "run-example" },
  };
  for (const [schemaName, document] of [
    ["RunStatus", status],
    ["RunResults", results],
    ["ProtocolError", error],
  ]) {
    const validate = await responseValidator(schemaName);
    assert.equal(validate(document), true, `${schemaName}: ${JSON.stringify(validate.errors)}`);
    for (const path of objectPaths(document)) {
      assert.equal(
        validate(addFieldAtPath(document, path, "futureField")),
        true,
        `${schemaName}.${path.join(".")}.futureField: ${JSON.stringify(validate.errors)}`,
      );
      assert.equal(
        validate(
          addFieldAtPath(document, path, "futureObject", {
            nested: { futureField: "accepted" },
          }),
        ),
        true,
        `${schemaName}.${path.join(".")}.futureObject: ${JSON.stringify(validate.errors)}`,
      );
      assert.equal(
        validate(
          addFieldAtPath(document, path, "futureArray", [
            { nested: { futureField: "accepted" } },
          ]),
        ),
        true,
        `${schemaName}.${path.join(".")}.futureArray: ${JSON.stringify(validate.errors)}`,
      );
      for (const name of [...credentialFields, ...toolContentFields]) {
        assert.equal(
          validate(addFieldAtPath(document, path, name)),
          false,
          `${schemaName}.${path.join(".")}.${name}`,
        );
        assert.equal(
          validate(addFieldAtPath(document, path, "futureObject", { [name]: "injected" })),
          false,
          `${schemaName}.${path.join(".")}.futureObject.${name}`,
        );
        assert.equal(
          validate(
            addFieldAtPath(document, path, "futureObject", {
              nested: { [name]: "injected" },
            }),
          ),
          false,
          `${schemaName}.${path.join(".")}.futureObject.nested.${name}`,
        );
        assert.equal(
          validate(addFieldAtPath(document, path, "futureArray", [{ [name]: "injected" }])),
          false,
          `${schemaName}.${path.join(".")}.futureArray.0.${name}`,
        );
      }
    }
  }
});

test("results expose references without tool content or run-summary details", () => {
  const operation = openApi.paths["/api/v1/runs/{run_id}/results"].get;
  assert.equal(
    operation.responses["200"].content["application/json"].schema.$ref,
    "#/components/schemas/RunResults",
  );
  const results = openApi.components.schemas.RunResults;
  const reference = openApi.components.schemas.RunResultReference;
  assert.notEqual(results.additionalProperties, false);
  assert.notEqual(reference.additionalProperties, false);
  assert.deepEqual(results.required, ["runRef", "items"]);
  assert.equal(results.properties.items.items.$ref, "#/components/schemas/RunResultReference");
  assert.deepEqual(reference.required, ["resultRef"]);
  assert.match(reference.description, /reference/i);
  assert.match(reference.description, /never.*tool content/i);
  for (const forbidden of ["content", "events", "output", "payload", "toolCalls"]) {
    assert.equal(reference.properties[forbidden], undefined);
    assert.equal(results.properties[forbidden], undefined);
  }
});

test("generic examples cover asynchronous admission, status, and result references", async () => {
  const request = JSON.parse(
    await readFile(new URL("examples/start-run-request.valid.json", contract), "utf8"),
  );
  const start = JSON.parse(
    await readFile(new URL("examples/start-run-response.valid.json", contract), "utf8"),
  );
  const status = JSON.parse(await readFile(new URL("examples/run-status.valid.json", contract), "utf8"));
  const results = JSON.parse(await readFile(new URL("examples/run-results.valid.json", contract), "utf8"));
  assert.deepEqual(Object.keys(request), ["agentRef", "inputs"]);
  assert.equal(start.runId, status.runId);
  assert.equal(Object.keys(start).some((name) => /token/i.test(name)), false);
  assert.deepEqual(results.runRef, { id: status.runId });
  assert.equal(Object.hasOwn(results.items[0], "content"), false);
});
