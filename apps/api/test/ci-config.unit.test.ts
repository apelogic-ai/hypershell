import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const workflow = await readFile(
  new URL("../../../.github/workflows/rust.yml", import.meta.url),
  "utf8",
);

test("governor registration supplies and removes an ephemeral run-token key", () => {
  assert.match(workflow, /openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out/);
  assert.match(workflow, /export RUN_TOKEN_SIGNING_PRIVATE_KEY_FILE=/);
  assert.match(workflow, /export RUN_TOKEN_SIGNING_KEY_ID=/);
  assert.match(workflow, /export RUN_TOKEN_AUDIENCE=/);
  assert.match(workflow, /export RUN_TOKEN_VALID_FOR_SECONDS=/);
  assert.match(workflow, /export GITHUB_OIDC_ISSUER=/);
  assert.match(workflow, /export GITHUB_OIDC_AUDIENCE=/);
  assert.match(workflow, /rm -f "\$\{authority_key_file\}" "\$\{run_token_key_file\}"/);
});
