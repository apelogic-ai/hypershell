import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const contract = new URL("../governor/v0/", import.meta.url);

async function readJson(path) {
  return JSON.parse(await readFile(new URL(path, contract), "utf8"));
}

const openApi = await readJson("openapi.json");
const findingCodes = [
  "gateway.interceptor.missing",
  "gateway.authorizer.none",
  "runtime.resource-policy.unrestricted",
  "gateway.policy-engine.missing",
];

test("the Governor reports an internal inventory snapshot", () => {
  const operation = openApi.paths["/api/v1/governor/inventory"].put;
  assert.equal(operation["x-hypershell-stability"], "internal");
  assert.deepEqual(operation.security, [{
    GovernorCredential: [],
    GovernorSession: [],
    GovernorLeaseGeneration: [],
  }]);
  assert.ok(operation.parameters.some(
    (parameter) => parameter.$ref === "#/components/parameters/XRequestId",
  ));
  assert.equal(
    operation.requestBody.content["application/json"].schema.$ref,
    "#/components/schemas/AgentInventory",
  );
});

test("the stable portal contract uses client credentials and an acting user per read", () => {
  const token = openApi.paths["/api/v1/auth/token"].post;
  assert.equal(token["x-hypershell-stability"], "stable");
  assert.deepEqual(token.security, [{ PortalClientCredentials: [] }]);
  assert.equal(
    token.requestBody.content["application/x-www-form-urlencoded"].schema.properties.grant_type.const,
    "client_credentials",
  );
  assert.ok(!token.parameters?.some(
    (parameter) => parameter.$ref === "#/components/parameters/ActingUser",
  ));

  for (const [path, responseSchema] of [
    ["/api/v1/agents", "AgentList"],
    ["/api/v1/agents/{agent_id}", "AgentInventory"],
    ["/api/v1/backends", "BackendList"],
  ]) {
    const operation = openApi.paths[path].get;
    assert.equal(operation["x-hypershell-stability"], "stable");
    assert.deepEqual(operation.security, [{ PortalAccessToken: [] }]);
    assert.ok(operation.parameters.some(
      (parameter) => parameter.$ref === "#/components/parameters/ActingUser",
    ));
    assert.equal(
      operation.responses["200"].content["application/json"].schema.$ref,
      `#/components/schemas/${responseSchema}`,
    );
  }
});

test("AgentInventory exposes only the agreed discovery fields and finding codes", async () => {
  const schema = await readJson("agent-inventory.schema.json");
  assert.deepEqual(schema.required, [
    "runtimes",
    "gateways",
    "policyEngines",
    "workloadIdentities",
    "findings",
  ]);
  assert.deepEqual(schema.$defs.finding.required, ["code", "resourceRef", "evidence"]);
  assert.deepEqual(schema.$defs.finding.properties.code.enum, findingCodes);
  assert.deepEqual(schema.$defs.runtime.required, [
    "agentRuntimeArn",
    "agentRuntimeId",
    "agentRuntimeName",
    "agentRuntimeVersion",
    "status",
    "endpoints",
    "resourcePolicy",
  ]);
  assert.deepEqual(schema.$defs.gateway.required, [
    "gatewayArn",
    "gatewayId",
    "name",
    "status",
    "authorizerType",
    "targets",
    "interceptors",
  ]);
});

test("the valid inventory binds endpoint ARNs to runtime IDs and endpoint names", async () => {
  const inventory = await readJson("examples/agent-inventory.valid.json");

  for (const runtime of inventory.runtimes) {
    assert.ok(runtime.agentRuntimeArn.endsWith(`runtime/${runtime.agentRuntimeId}`));

    for (const endpoint of runtime.endpoints) {
      assert.equal(
        endpoint.agentRuntimeEndpointArn,
        `${runtime.agentRuntimeArn}/runtime-endpoint/${endpoint.name}`,
      );
    }
  }
});
