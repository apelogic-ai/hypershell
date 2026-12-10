import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const openApi = JSON.parse(
  await readFile(new URL("../governor/v0/openapi.json", import.meta.url), "utf8"),
);

const requirements = [
  ["delete", "/api/v1/connections/{connection_id}", "PortalAccessToken"],
  ["post", "/api/v1/connections/{connection_id}/authorization-requests", "PortalAccessToken"],
  ["post", "/api/v1/connections/{connection_id}/authorization-requests/{authorization_request_id}:confirm", "PortalAccessToken"],
  ["get", "/api/v1/oauth/callback", "AuthorizationState"],
  ["post", "/api/v1/runs/{run_id}/artifact-access-requests", "UserBearer"],
  ["post", "/api/v1/authority/flow-grants", "UserBearer"],
  ["post", "/api/v1/authority/budget-leases", "UserBearer"],
  ["post", "/api/v1/runs/{run_id}/approval-records", "UserBearer"],
];

for (const [method, path, scheme] of requirements) {
  test(`${method.toUpperCase()} ${path} requires ${scheme}`, () => {
    assert.deepEqual(openApi.paths[path][method].security, [{ [scheme]: [] }]);
    assert.ok(openApi.components.securitySchemes[scheme]);
  });
}

for (const path of [
  "/api/v1/authority/flow-grants",
  "/api/v1/authority/budget-leases",
  "/api/v1/runs/{run_id}/approval-records",
]) {
  test(`POST ${path} requires Idempotency-Key`, () => {
    assert.ok(
      openApi.paths[path].post.parameters.some(
        (parameter) => parameter.$ref === "#/components/parameters/IdempotencyKey",
      ),
    );
  });
}
