import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

const contract = new URL("../governor/v0/", import.meta.url);

async function readJson(relativePath) {
  return JSON.parse(await readFile(new URL(relativePath, contract), "utf8"));
}

test("RunEvent requires a positive sequence", async () => {
  const schema = await readJson("run-event.schema.json");
  assert.ok(schema.required.includes("sequence"));
  assert.deepEqual(schema.properties.sequence, { type: "integer", minimum: 1 });
});

async function actualRequestValidator() {
  const openApi = await readJson("openapi.json");
  const request =
    openApi.paths["/api/v1/governor/runs/{run_id}/events"].post.requestBody.content[
      "application/json"
    ].schema;
  assert.deepEqual(request, { $ref: "#/components/schemas/RunEventBatch" });

  const ajv = new Ajv2020({
    allErrors: true,
    strict: true,
    strictRequired: false,
    validateFormats: false,
  });
  ajv.addSchema(await readJson("common.schema.json"));
  ajv.addSchema(await readJson("run-event.schema.json"));
  ajv.addKeyword("components");
  const schemas = openApi.components.schemas;
  return {
    schema: schemas.RunEventBatch,
    validate: ajv.compile({
      $ref: "#/components/schemas/RunEventBatch",
      components: {
        schemas: {
          RunEvent: schemas.RunEvent,
          RunEventBatch: schemas.RunEventBatch,
        },
      },
    }),
  };
}

async function validBatch() {
  const event = await readJson("examples/run-event.valid.json");
  return { attemptId: event.attemptId, events: [event] };
}

test("the actual RunEventBatch request reuses the strict RunEvent schema", async () => {
  const { schema } = await actualRequestValidator();
  assert.equal(schema.additionalProperties, false);
  assert.match(schema.description, /^Strict because /);
  assert.deepEqual(schema.required, ["attemptId", "events"]);
  assert.deepEqual(schema.properties.events.items, { $ref: "#/components/schemas/RunEvent" });
});

test("the actual RunEventBatch request refuses an unknown batch field", async () => {
  const { validate } = await actualRequestValidator();
  const batch = await validBatch();
  batch.futureField = true;
  assert.equal(validate(batch), false);
});

test("the actual RunEventBatch request refuses an unknown event field", async () => {
  const { validate } = await actualRequestValidator();
  const batch = await validBatch();
  batch.events[0].futureField = true;
  assert.equal(validate(batch), false);
});

test("the actual RunEventBatch request refuses an unknown event type", async () => {
  const { validate } = await actualRequestValidator();
  const batch = await validBatch();
  batch.events[0].eventType = "futureEvent";
  assert.equal(validate(batch), false);
});

test("the valid RunEvent example declares its first sequence", async () => {
  const example = await readJson("examples/run-event.valid.json");
  assert.equal(example.sequence, 1);
});
