import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const expected = `# Pre-release compatibility exceptions for backend authority binding, Run event ordering, and discovery inventory binding.
# Contract v0 is not released or deployed. These fields establish backend isolation, unambiguous event order, and explicit inventory provenance before release.

POST /api/v1/authority/flow-grants added the new required request property \`backendRef\`
POST /api/v1/runs/{run_id}/approval-records added the new required request property \`backendRef\`
POST /api/v1/governor/runs/{run_id}/events the request property \`events/items/sequence\` became required
PUT /api/v1/governor/inventory added the new required request property \`inventory\`
`;

test("the breaking-change exception is limited to four pre-release bindings", async () => {
  const actual = await readFile(
    new URL("../governor/v0/breaking-exceptions.txt", import.meta.url),
    "utf8",
  );
  assert.equal(actual, expected);
});

test("the compatibility checks separate exceptions from stable operations", async () => {
  const check = await readFile(
    new URL("../check-stability.sh", import.meta.url),
    "utf8",
  );
  assert.match(
    check,
    /breaking \\\n  --fail-on ERR \\\n  --err-ignore "\$\{script_dir\}\/governor\/v0\/breaking-exceptions\.txt"/,
  );
  assert.match(
    check,
    /breaking \\\n  --stability-level stable \\\n  --fail-on ERR \\\n  "\$\{temporary_root\}\/stable-base\/openapi\.stability\.json"/,
  );
  assert.equal(check.match(/--err-ignore/g)?.length, 1);

  const workflow = await readFile(
    new URL("../../.github/workflows/contracts.yml", import.meta.url),
    "utf8",
  );
  assert.match(workflow, /fetch-depth: 0/);
  assert.match(workflow, /git tag --list 'contract-v\*' --sort=-version:refname/);
  assert.match(workflow, /contract\/extract-contract\.sh/);
  assert.match(workflow, /contract\/check-stability\.sh/);

  const readme = await readFile(
    new URL("../README.md", import.meta.url),
    "utf8",
  );
  assert.match(readme, /stability promise starts at the first `contract-v\*` release tag/i);
});
