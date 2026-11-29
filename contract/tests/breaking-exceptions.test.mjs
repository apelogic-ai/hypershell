import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const expected = `# Pre-release compatibility exception for the backend authority binding.
# Contract v0 is not released or deployed, and both admission routes were introduced in #7 with no consumers.
# backendRef is required to isolate authority in multi-backend installations.

POST /api/v1/authority/flow-grants added the new required request property \`backendRef\`
POST /api/v1/runs/{run_id}/approval-records added the new required request property \`backendRef\`
`;

test("the breaking-change exception is limited to the two backend bindings", async () => {
  const actual = await readFile(
    new URL("../governor/v0/breaking-exceptions.txt", import.meta.url),
    "utf8",
  );
  assert.equal(actual, expected);
});

test("the compatibility check applies the narrow exception file", async () => {
  const workflow = await readFile(
    new URL("../../.github/workflows/contracts.yml", import.meta.url),
    "utf8",
  );
  assert.match(
    workflow,
    /oasdiff_bin}" breaking --fail-on ERR --err-ignore contract\/governor\/v0\/breaking-exceptions\.txt/,
  );
});
