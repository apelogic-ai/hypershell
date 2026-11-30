import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const expected = `# Pre-release compatibility exceptions for backend authority binding and Run event ordering.
# Contract v0 is not released or deployed. These fields establish backend isolation and unambiguous event order before release.

POST /api/v1/authority/flow-grants added the new required request property \`backendRef\`
POST /api/v1/runs/{run_id}/approval-records added the new required request property \`backendRef\`
POST /api/v1/governor/runs/{run_id}/events the request property \`events/items/sequence\` became required
`;

test("the breaking-change exception is limited to three pre-release bindings", async () => {
  const actual = await readFile(
    new URL("../governor/v0/breaking-exceptions.txt", import.meta.url),
    "utf8",
  );
  assert.equal(actual, expected);
});

test("the compatibility check applies the narrow exception file", async () => {
  const check = await readFile(
    new URL("../check-stability.sh", import.meta.url),
    "utf8",
  );
  assert.match(
    check,
    /--stability-level stable[\s\S]*--err-ignore "\$\{script_dir\}\/governor\/v0\/breaking-exceptions\.txt"/,
  );

  const workflow = await readFile(
    new URL("../../.github/workflows/contracts.yml", import.meta.url),
    "utf8",
  );
  assert.match(workflow, /contract\/check-stability\.sh/);
});
