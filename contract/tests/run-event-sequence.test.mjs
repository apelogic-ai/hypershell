import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const contract = new URL("../governor/v0/", import.meta.url);

async function readJson(relativePath) {
  return JSON.parse(await readFile(new URL(relativePath, contract), "utf8"));
}

test("RunEvent requires a positive sequence", async () => {
  const schema = await readJson("run-event.schema.json");
  assert.ok(schema.required.includes("sequence"));
  assert.deepEqual(schema.properties.sequence, { type: "integer", minimum: 1 });
});

test("RunEventBatch requires each event sequence", async () => {
  const openApi = await readJson("openapi.json");
  const event = openApi.components.schemas.RunEventBatch.properties.events.items;
  assert.ok(event.required.includes("sequence"));
  assert.deepEqual(event.properties.sequence, { type: "integer", minimum: 1 });
});

test("the valid RunEvent example declares its first sequence", async () => {
  const example = await readJson("examples/run-event.valid.json");
  assert.equal(example.sequence, 1);
});
