import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const openApi = JSON.parse(
  await readFile(new URL("../governor/v0/openapi.json", import.meta.url), "utf8"),
);

const requirements = [
  ["post", "/api/v1/connections/{connection_id}/authorization-requests", "UserBearer"],
  ["get", "/api/v1/oauth/callback", "AuthorizationState"],
  ["post", "/api/v1/runs/{run_id}/artifact-access-requests", "UserBearer"],
];

for (const [method, path, scheme] of requirements) {
  test(`${method.toUpperCase()} ${path} requires ${scheme}`, () => {
    assert.deepEqual(openApi.paths[path][method].security, [{ [scheme]: [] }]);
    assert.ok(openApi.components.securitySchemes[scheme]);
  });
}
