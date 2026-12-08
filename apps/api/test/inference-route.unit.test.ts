import assert from "node:assert/strict";
import test from "node:test";

import { readModelGateways, withInferenceRoutes } from "../src/inference-route.ts";
import type { components } from "../src/generated/governor.ts";

type Inventory = Omit<components["schemas"]["AgentInventory"], "$defs">;
type Runtime = Inventory["runtimes"][number];

const roleArn = "arn:aws:iam::123456789012:role/example-runtime";

function runtime(inference: Runtime["inference"], executionRoleArn: string | null = roleArn): Runtime {
  return {
    agentRuntimeArn: "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/example",
    agentRuntimeId: "example",
    agentRuntimeName: "example",
    agentRuntimeVersion: "1",
    status: "READY",
    endpoints: [],
    resourcePolicy: { present: true, callerRestricted: false },
    ...(executionRoleArn === null ? {} : { executionRoleArn }),
    ...(inference === undefined ? {} : { inference }),
  };
}

function inventory(runtimes: Runtime[], bedrock: "allow" | "deny" | "none" = "none"): Inventory {
  return {
    runtimes,
    gateways: [],
    policyEngines: [],
    workloadIdentities: [],
    findings: [],
    inferenceAccess: bedrock === "none" ? [] : [{
      executionRoleArn: roleArn,
      resources: [{
        resourceType: "FOUNDATION_MODEL",
        resourceArn: "arn:aws:bedrock:us-west-2::foundation-model/example-model",
        resourceId: "example-model",
        effect: bedrock === "allow" ? "ALLOW" : "DENY",
        actions: ["bedrock:InvokeModel"],
      }],
    }],
  } as Inventory;
}

const gateways = [{ host: "litellm.example.test", label: "HyperShell LiteLLM" }];
const route = (subject: Inventory, configured = gateways) =>
  withInferenceRoutes(subject, configured).runtimes.map((item) => item.inference?.route);

test("a runtime with no model endpoint whose role may call Bedrock goes to Amazon Bedrock directly", () => {
  assert.deepEqual(route(inventory([runtime({ endpoints: [] })], "allow")), ["bedrock"]);
});

test("a runtime with no model endpoint and no Bedrock permission has an unknown route", () => {
  assert.deepEqual(route(inventory([runtime({ endpoints: [] })], "none")), ["unknown"]);
  assert.deepEqual(route(inventory([runtime({ endpoints: [] })], "deny")), ["unknown"]);
  assert.deepEqual(route(inventory([runtime({ endpoints: [] }, null)], "allow")), ["unknown"]);
});

test("an endpoint on a configured gateway host is named by that gateway's label, ahead of other endpoints", () => {
  const subject = inventory([runtime({
    endpoints: [
      { variableName: "A_URL", host: "other.example.test" },
      { variableName: "B_URL", host: "LiteLLM.Example.Test" },
    ],
  })], "allow");
  assert.deepEqual(route(subject), ["HyperShell LiteLLM"]);
});

test("any other endpoint, with or without a reportable host, is another gateway", () => {
  assert.deepEqual(
    route(inventory([runtime({ endpoints: [{ variableName: "MODEL_URL", host: "models.example.test" }] })], "allow")),
    ["gateway"],
  );
  assert.deepEqual(
    route(inventory([runtime({ endpoints: [{ variableName: "CREDENTIAL_URL" }] })], "allow")),
    ["gateway"],
  );
  assert.deepEqual(
    route(inventory([runtime({ endpoints: [{ variableName: "MODEL_URL", host: "litellm.example.test" }] })]), []),
    ["gateway"],
    "without the setting, a hosted gateway is just another gateway",
  );
});

test("the control plane sets the route: a route a Governor sent is replaced, and older reports stay as they are", () => {
  const subject = inventory([
    runtime({ endpoints: [], route: "HyperShell LiteLLM" }),
    runtime(undefined),
  ], "none");
  const result = withInferenceRoutes(subject, gateways);
  assert.equal(result.runtimes[0]!.inference?.route, "unknown");
  assert.equal(result.runtimes[1]!.inference, undefined);
  assert.equal(subject.runtimes[0]!.inference?.route, "HyperShell LiteLLM", "the stored inventory is not changed");
});

test("MODEL_GATEWAYS_JSON is optional and lists bare hosts with plain labels", () => {
  assert.deepEqual(readModelGateways(undefined), []);
  assert.deepEqual(
    readModelGateways('[{"host":"LiteLLM.Example.Test","label":"HyperShell LiteLLM"}]'),
    [{ host: "litellm.example.test", label: "HyperShell LiteLLM" }],
  );
});

test("MODEL_GATEWAYS_JSON refuses anything but a bare host and a plain label", () => {
  for (const source of [
    "not json",
    "{}",
    '[{"label":"x"}]',
    '[{"host":"https://litellm.example.test","label":"x"}]',
    '[{"host":"litellm.example.test/v1","label":"x"}]',
    '[{"host":"user@litellm.example.test","label":"x"}]',
    '[{"host":"litellm.example.test:4000","label":"x"}]',
    '[{"host":"litellm.example.test","label":""}]',
    '[{"host":"litellm.example.test","label":"bedrock"}]',
    '[{"host":"litellm.example.test","label":"line\\nbreak"}]',
    `[{"host":"litellm.example.test","label":"${"x".repeat(81)}"}]`,
    '[{"host":"litellm.example.test","label":"Lite\\u007fLLM"}]',
    '[{"host":"litellm.example.test","label":"a"},{"host":"LiteLLM.example.test","label":"b"}]',
  ]) {
    assert.throws(() => readModelGateways(source), /MODEL_GATEWAYS_JSON/, source);
  }
});
