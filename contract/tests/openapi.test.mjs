import assert from "node:assert/strict";
import test from "node:test";

import { validateOpenApi } from "../validate-openapi.mjs";

const canonicalDocument = new URL("../governor/v0/openapi.json", import.meta.url);
const fixture = (name) => new URL(`./fixtures/${name}`, import.meta.url);

test("the canonical OpenAPI document is valid", async () => {
  await assert.doesNotReject(validateOpenApi(canonicalDocument));
});

for (const name of [
  "missing.json",
  "openapi-malformed.json",
  "openapi-invalid-structure.json",
  "openapi-dangling-ref.json",
]) {
  test(`the OpenAPI check rejects ${name}`, async () => {
    await assert.rejects(validateOpenApi(fixture(name)));
  });
}
