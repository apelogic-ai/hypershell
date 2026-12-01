import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import { validateAuthorityResource } from "../validate-authority.mjs";

const contractDirectory = new URL("../governor/v0/", import.meta.url);
const examplesDirectory = new URL("../governor/v0/examples/", import.meta.url);
const authorityKinds = new Set(["FlowGrant", "BudgetLease", "ApprovalRecord"]);
const authorityPublicKey = await readJson(
  new URL("./fixtures/authority-public.jwk.json", import.meta.url),
);
const authorityVectorPublicKeys = await readJson(
  new URL("../governor/v0/vectors/authority/public-keys.json", import.meta.url),
);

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

    const document = await readJson(join(examplesDirectory.pathname, fixture));
    const valid = validate(document);
    if (expectation === "valid") {
      assert.equal(valid, true, ajv.errorsText(validate.errors));
      if (authorityKinds.has(document.kind)) {
        assert.doesNotThrow(() => validateAuthorityResource(document, {
          now: new Date("2026-11-10T00:00:00Z"),
          backendId: "backend-1",
          pathRunId: document.kind === "ApprovalRecord" ? "run-1" : undefined,
          publicKeys: {
            "authority-key-1": authorityPublicKey,
            ...authorityVectorPublicKeys,
          },
        }));
      }
    } else {
      if (valid) {
        assert.ok(authorityKinds.has(document.kind), `${fixture} unexpectedly passed validation`);
        assert.throws(() => validateAuthorityResource(document, {
          now: new Date("2026-11-10T00:00:00Z"),
          backendId: fixture.includes("backend-mismatch") ? "backend-other" : "backend-1",
          pathRunId: document.kind === "ApprovalRecord" ? "run-1" : undefined,
          publicKeys: {
            "authority-key-1": authorityPublicKey,
            ...authorityVectorPublicKeys,
          },
        }));
      }
    }
  });
}
