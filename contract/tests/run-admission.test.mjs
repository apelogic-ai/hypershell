import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const openApi = JSON.parse(
  await readFile(new URL("../governor/v0/openapi.json", import.meta.url), "utf8"),
);

test("run admission is an idempotent CI identity boundary", () => {
  const operation = openApi.paths["/api/v1/runs"].post;
  assert.deepEqual(operation.security, [{ CiOidc: [] }]);
  assert.ok(openApi.components.securitySchemes.CiOidc);
  assert.ok(
    operation.parameters.some(
      (parameter) => parameter.$ref === "#/components/parameters/IdempotencyKey",
    ),
  );
  assert.equal(
    operation.requestBody.content["application/json"].schema.$ref,
    "#/components/schemas/RunAdmissionRequest",
  );
  assert.equal(
    operation.responses["201"].content["application/json"].schema.$ref,
    "#/components/schemas/RunAdmissionResponse",
  );
});

test("run admission cannot accept backend or envelope identity", () => {
  const schema = openApi.components.schemas.RunAdmissionRequest;
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, [
    "attemptId",
    "flowGrantRef",
    "policySnapshotRef",
    "agentDefinitionRef",
    "inputs",
  ]);
  assert.equal(schema.properties.backendRef, undefined);
  assert.equal(schema.properties.principal, undefined);
  assert.equal(schema.properties.envelope, undefined);
  assert.deepEqual(
    schema.properties.flowGrantRef.required,
    ["id", "resourceVersion", "digest"],
  );
  assert.equal(schema.properties.flowGrantRef.additionalProperties, false);
});

test("run admission returns a Run and short-lived run token", () => {
  const schema = openApi.components.schemas.RunAdmissionResponse;
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ["run", "runToken"]);
  assert.equal(schema.properties.run.$ref, "#/components/schemas/Run");
  assert.equal(schema.properties.runToken.type, "string");
});

test("ordered event batches require atomic run and sequence identity", () => {
  const batch = openApi.components.schemas.RunEventBatch;
  assert.equal(batch.additionalProperties, false);
  assert.deepEqual(batch.required, ["attemptId", "events"]);
  const event = batch.properties.events.items;
  assert.equal(event.additionalProperties, false);
  for (const field of [
    "apiVersion",
    "kind",
    "eventId",
    "sequence",
    "eventType",
    "runRef",
    "attemptId",
    "occurredAt",
    "payload",
  ]) {
    assert.ok(event.required.includes(field), `${field} must be required`);
  }
});

test("run-token discovery and keys are public contract surfaces", () => {
  assert.ok(openApi.paths["/.well-known/openid-configuration"].get);
  assert.ok(openApi.paths["/jwks.json"].get);
});
