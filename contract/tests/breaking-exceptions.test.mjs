import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const expected = `# Pre-release compatibility exceptions for authority binding, strict event ingestion, and contract evolvability.
# Contract v0 has no release tag. These entries establish isolation and ordering, strictly validate event batches at the Governor boundary, bind inventory provenance, and let response and shared read models accept future fields and values before stable promises begin.

POST /api/v1/authority/flow-grants added the new required request property \`backendRef\`
POST /api/v1/runs/{run_id}/approval-records added the new required request property \`backendRef\`
POST /api/v1/governor/runs/{run_id}/events the request property \`events/items/sequence\` became required
POST /api/v1/governor/runs/{run_id}/events added \`subschema #1, subschema #2, subschema #3, subschema #4, subschema #5\` to the \`events/items\` request property \`allOf\` list
POST /api/v1/governor/runs/{run_id}/events request property \`events/items/eventType\` was restricted to a list of enum values
POST /api/v1/governor/runs/{run_id}/events the request property \`attemptId\` became required
POST /api/v1/governor/runs/{run_id}/events the request property \`events\` became required
POST /api/v1/governor/runs/{run_id}/events the request property \`events/items/apiVersion\` became required
POST /api/v1/governor/runs/{run_id}/events the request property \`events/items/attemptId\` became required
POST /api/v1/governor/runs/{run_id}/events the request property \`events/items/eventId\` became required
POST /api/v1/governor/runs/{run_id}/events the request property \`events/items/eventType\` became required
POST /api/v1/governor/runs/{run_id}/events the request property \`events/items/kind\` became required
POST /api/v1/governor/runs/{run_id}/events the request property \`events/items/occurredAt\` became required
POST /api/v1/governor/runs/{run_id}/events the request property \`events/items/payload\` became required
POST /api/v1/governor/runs/{run_id}/events the request property \`events/items/runRef\` became required
POST /api/v1/governor/runs/{run_id}/events the \`apiVersion\` request property const value \`v0\` was added
POST /api/v1/governor/runs/{run_id}/events the \`kind\` request property const value \`RunEvent\` was added
PUT /api/v1/governor/inventory added the new required request property \`inventory\`
GET /api/v1/agents/{agent_id} removed the enum constraint from the \`findings/items/code\` response property for the response status \`200\`
PUT /api/v1/governor/inventory the \`inventory/findings/items/code\` request property's minLength was set to \`1\`
PUT /api/v1/governor/inventory the \`inventory/findings/items/code\` request property \`type\` changed from \`any\` to \`string\`
POST /api/v1/authority/budget-leases removed the enum constraint from the \`status/conditions/items/status\` response property for the response status \`200\`
POST /api/v1/authority/budget-leases removed the enum constraint from the \`status/conditions/items/status\` response property for the response status \`201\`
POST /api/v1/authority/flow-grants removed the enum constraint from the \`status/conditions/items/status\` response property for the response status \`200\`
POST /api/v1/authority/flow-grants removed the enum constraint from the \`status/conditions/items/status\` response property for the response status \`201\`
GET /api/v1/backends removed the enum constraint from the \`items/items/spec/capabilities/modelGateway/spendLevel\` response property for the response status \`200\`
GET /api/v1/backends removed the enum constraint from the \`items/items/status/conditions/items/status\` response property for the response status \`200\`
PUT /api/v1/governor/resources/{kind}/{resource_id}/status the \`status/conditions/items/status\` request property's minLength was set to \`1\`
PUT /api/v1/governor/resources/{kind}/{resource_id}/status the \`status/conditions/items/status\` request property \`type\` changed from \`any\` to \`string\`
GET /api/v1/governor/watch removed the enum constraint from the \`events/items/operation\` response property for the response status \`2XX\`
POST /api/v1/runs removed the enum constraint from the \`run/spec/desiredState\` response property for the response status \`200\`
POST /api/v1/runs removed the enum constraint from the \`run/spec/desiredState\` response property for the response status \`201\`
POST /api/v1/runs removed the enum constraint from the \`run/status/conditions/items/status\` response property for the response status \`200\`
POST /api/v1/runs removed the enum constraint from the \`run/status/conditions/items/status\` response property for the response status \`201\`
POST /api/v1/runs removed the enum constraint from the \`run/status/error/code\` response property for the response status \`200\`
POST /api/v1/runs removed the enum constraint from the \`run/status/error/code\` response property for the response status \`201\`
POST /api/v1/runs removed the enum constraint from the \`run/status/phase\` response property for the response status \`200\`
POST /api/v1/runs removed the enum constraint from the \`run/status/phase\` response property for the response status \`201\`
POST /api/v1/runs/{run_id}/approval-records removed the enum constraint from the \`status/conditions/items/status\` response property for the response status \`200\`
POST /api/v1/runs/{run_id}/approval-records removed the enum constraint from the \`status/conditions/items/status\` response property for the response status \`201\`
`;

test("the breaking-change exception is limited to 40 pre-release changes", async () => {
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
