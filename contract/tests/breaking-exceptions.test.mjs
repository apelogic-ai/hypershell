import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const expected = `# Pre-release compatibility exceptions for authority binding, strict event ingestion, and contract evolvability.
# Contract v0 has no release tag. These entries establish isolation and ordering, strictly validate event batches at the Governor boundary, bind inventory provenance, and let response and shared read models accept future fields and values before stable promises begin.

POST /api/v1/connections added the pattern \`^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$\` to the request property \`connectionKind\`
POST /api/v1/authority/flow-grants added the new required request property \`backendRef\`
POST /api/v1/runs/{run_id}/approval-records added the new required request property \`backendRef\`
POST /api/v1/governor/runs/{run_id}/events the request property \`events/items/sequence\` became required
POST /api/v1/governor/runs/{run_id}/events the request property \`attemptId\` became required
POST /api/v1/governor/runs/{run_id}/events the request property \`events\` became required
PUT /api/v1/governor/inventory added the new required request property \`inventory\`
PUT /api/v1/governor/inventory added the new required request property \`inventory/findings/items/topic\`
PUT /api/v1/governor/inventory added the new required request property \`inventory/graph/findings/items/state\`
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
GET /api/v1/backends the \`algorithm\` response property const value \`RSA-OAEP-256\` was removed for the status \`200\`
GET /api/v1/backends removed the required property \`items/items/spec/encryptionKeys/items/publicKeyJwk/e\` from the response with the \`200\` status
GET /api/v1/backends removed the required property \`items/items/spec/encryptionKeys/items/publicKeyJwk/kty\` from the response with the \`200\` status
GET /api/v1/backends removed the required property \`items/items/spec/encryptionKeys/items/publicKeyJwk/n\` from the response with the \`200\` status
POST /api/v1/connections added the new required request property \`encryptedValue/issuedAt\`
POST /api/v1/connections added the new required request property \`encryptedValue/nonce\`
POST /api/v1/connections added the new required request property \`encryptedValue/recipients\`
POST /api/v1/connections added the new required request property \`encryptedValue/suite\`
POST /api/v1/connections added the new required request property \`encryptedValue/version\`
POST /api/v1/connections the \`encryptedValue/ciphertext\` request property's maxLength was set to \`21867\`
POST /api/v1/connections added the pattern \`^[A-Za-z0-9_-]+\$\` to the request property \`encryptedValue/ciphertext\`
GET /api/v1/governor/resources/{kind}/{resource_id}/encrypted-value removed the required property \`encryptedValue/algorithm\` from the response with the \`200\` status
GET /api/v1/governor/resources/{kind}/{resource_id}/encrypted-value removed the required property \`encryptedValue/keyId\` from the response with the \`200\` status
POST /api/v1/connections/{connection_id}/authorization-requests the endpoint scheme security \`UserBearer\` was removed from the API
POST /api/v1/connections/{connection_id}/authorization-requests added the new required \`header\` request parameter \`x-acting-user\`
POST /api/v1/governor/connections/{connection_id}/authorization-code:resolve the request property \`authorizationRequestId\` became required
POST /api/v1/governor/connections/{connection_id}/authorization-code:resolve the request property \`resourceVersion\` became required
POST /api/v1/governor/connections/{connection_id}/authorization-code:resolve the \`resourceVersion\` request property's minLength was set to \`1\`
POST /api/v1/governor/connections/{connection_id}/authorization-code:resolve the \`authorizationRequestId\` request property \`format\` changed from \`none\` to \`uuid\`
GET /api/v1/backends added \`subschema #1, subschema #2\` to the \`items/items/spec/capabilities/connectionKinds/items/oneOf[subschema #2]/delegatedAuthorization\` response property \`oneOf\` list for the response status \`200\`
POST /api/v1/connections/{connection_id}/authorization-requests the response property \`authorizationUrl\` became optional for the status \`201\`
GET /api/v1/backends/{backend_id}/inventory the response property \`reports/items/findingCount\` became optional for the status \`200\`
GET /api/v1/backends/{backend_id}/inventory the response property \`reports/items/gatewayCount\` became optional for the status \`200\`
GET /api/v1/backends/{backend_id}/inventory the response property \`reports/items/runtimeCount\` became optional for the status \`200\`
GET /api/v1/runs the response property \`items/items/roleRef\` became optional for the status \`200\`
PUT /api/v1/governor/resources/{kind}/{resource_id}/status removed \`subschema #1, subschema #2, subschema #3\` from the \`anyOf[#/components/schemas/RunRequestStatusUpdate]/status\` request property \`oneOf\` list
`;

// The last four entries open a published connection key's algorithm and public key in the Backend document, so a
// later algorithm needs no new contract version. No reader of those fields existed when they were opened.
// The nine after those replace the first format of a submitted connection value, one RSA ciphertext of the whole
// value that no backend could ever decrypt, with the version 2 envelope. No caller of the first format exists.
// The six before the final five make the previously unimplemented delegated-authorization placeholders match the
// authenticated, subject-bound, resource-versioned lifecycle before a contract release or caller exists. The next
// two let that pre-release lifecycle add a backend-owned consent variant whose URL arrives asynchronously. The final
// three preserve unknown report counts when a Governor does not report a neutral graph. The last one lets a
// person-started run omit the service role that it does not have. The newest makes harnessId optional in the internal
// Governor test-run status route, a relaxation: a runtime run as itself has no harness. oasdiff reports the
// changed oneOf variants as removed.
test("the breaking-change exception is limited to 57 pre-release changes", async () => {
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
    /breaking \\\n  --fail-on ERR \\\n  --err-ignore "\$\{exceptions_file\}"/,
  );
  assert.match(
    check,
    /breaking \\\n  --stability-level stable \\\n  --fail-on ERR \\\n  "\$\{stable_stability\}" \\\n  "\$\{revision_stability\}"/,
  );
  assert.equal(check.match(/--err-ignore/g)?.length, 1);
  assert.doesNotMatch(check, /governor\/v0\/breaking-exceptions/);

  const documentsCheck = await readFile(
    new URL("../check-contract-documents.sh", import.meta.url),
    "utf8",
  );
  assert.match(documentsCheck, /full_base_root/);
  assert.match(documentsCheck, /revision_root/);
  assert.match(documentsCheck, /stable_base_root/);
  assert.match(documentsCheck, /breaking-exceptions\.txt/);
  assert.match(documentsCheck, /sort -u/);

  const workflow = await readFile(
    new URL("../../.github/workflows/contracts.yml", import.meta.url),
    "utf8",
  );
  assert.match(workflow, /fetch-depth: 0/);
  assert.match(workflow, /git tag --list 'contract-v\*' --sort=-version:refname/);
  assert.match(workflow, /contract\/extract-contract\.sh/);
  assert.match(workflow, /contract\/check-contract-documents\.sh/);
  assert.match(workflow, /contract\/\*\/v\*\/openapi\.json/);
  assert.doesNotMatch(workflow, /contract="contract\/governor\/v0\/openapi\.json"/);

  const runApiExceptions = await readFile(
    new URL("../run-api/v0/breaking-exceptions.txt", import.meta.url),
    "utf8",
  );
  assert.equal(
    runApiExceptions,
    `# Pre-release contract corrections before the first contract tag.
POST /api/v1/runs API path removed without deprecation
GET /api/v1/runs/{run_id}/results API path removed without deprecation
`,
  );

  const readme = await readFile(
    new URL("../README.md", import.meta.url),
    "utf8",
  );
  assert.match(readme, /stability promise starts at the first `contract-v\*` release tag/i);
});
