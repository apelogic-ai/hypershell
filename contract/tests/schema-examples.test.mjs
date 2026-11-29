import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

const contractDirectory = new URL("../governor/v0/", import.meta.url);
const examplesDirectory = new URL("../governor/v0/examples/", import.meta.url);

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function loadValidator() {
  const ajv = new Ajv2020({
    allErrors: true,
    strict: true,
    strictRequired: false,
    validateFormats: false,
  });
  const entries = await readdir(contractDirectory);

  for (const entry of entries.filter((name) => name.endsWith(".schema.json"))) {
    ajv.addSchema(await readJson(new URL(entry, contractDirectory)));
  }

  return ajv;
}

for (const fixture of await readdir(examplesDirectory)) {
  const match = fixture.match(/^([^.]+)(?:\.[^.]+)*\.(valid|invalid)\.json$/);
  if (!match) continue;

  const [, schemaName, expectation] = match;
  test(`${fixture} is ${expectation}`, async () => {
    const ajv = await loadValidator();
    const validate = ajv.getSchema(`${schemaName}.schema.json`);
    assert.ok(validate, `missing schema for ${basename(fixture)}`);

    const valid = validate(await readJson(join(examplesDirectory.pathname, fixture)));
    if (expectation === "valid") {
      assert.equal(valid, true, ajv.errorsText(validate.errors));
    } else {
      assert.equal(valid, false, `${fixture} unexpectedly passed validation`);
    }
  });
}
