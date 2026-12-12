import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

const contract = new URL("../governor/v0/", import.meta.url);

async function readJson(path) {
  return JSON.parse(await readFile(new URL(path, contract), "utf8"));
}

async function validator(schemaName) {
  const ajv = new Ajv2020({
    allErrors: true,
    strict: true,
    strictRequired: false,
    validateFormats: false,
  });
  for (const entry of (await readdir(contract)).filter((name) => name.endsWith(".schema.json"))) {
    ajv.addSchema(await readJson(entry));
  }
  return ajv.getSchema(schemaName);
}

const openApi = await readJson("openapi.json");
const findingCodes = [
  "agent.shared-runtime.high-privilege",
  "gateway.interceptor.unapproved",
  "gateway.authorizer.none",
  "runtime.resource-policy.unrestricted",
  "runtime.network.public",
  "runtime.network.evidence-missing",
  "connection.provisioner.network.open",
  "gateway.policy-enforcement.log-only",
  "gateway.policy-enforcement.evidence-missing",
  "policy.enforcement.log-only",
  "policy.enforcement.evidence-missing",
  "inventory.evidence-missing",
];
const findingTopics = ["entry", "runtime", "network", "tools", "upgrades"];
const governanceStates = [
  "enforced",
  "auditOnly",
  "failsOpen",
  "notChecked",
  "bypass",
  "notApplicable",
];

const validGovernanceGraph = {
  backend: { type: "example", name: "Example backend" },
  capabilities: [
    { name: "instanceInventory", status: "supported" },
    { name: "admission", status: "supported" },
    { name: "networkEgress", status: "notApplicable", note: "There is no network path." },
  ],
  nodes: [
    {
      id: "agent:example",
      role: "agent",
      displayName: "example-agent",
      nativeKind: "Example agent",
      status: "ready",
      identity: { mode: "attested", note: "Uses a distinct runtime identity." },
      nativeRef: "example/agents/example-agent",
      nativeDetail: { revision: "sha256:example" },
    },
    {
      id: "instance:example-1",
      role: "instance",
      displayName: "example-1",
      nativeKind: "Example instance",
      status: "ready",
    },
    {
      id: "control:admission",
      role: "control",
      displayName: "Admission check",
      nativeKind: "Request check",
      control: { state: "enforced", note: "Fails closed." },
    },
  ],
  edges: [
    {
      id: "edge:instance-agent",
      sourceNodeId: "instance:example-1",
      targetNodeId: "agent:example",
      relation: "instanceOf",
      governance: { state: "notApplicable" },
    },
    {
      id: "edge:admission-agent",
      sourceNodeId: "control:admission",
      targetNodeId: "agent:example",
      relation: "controls",
      governance: { state: "enforced", checkNodeId: "control:admission" },
    },
  ],
  findings: [{
    code: "start_not_governed",
    severity: "medium",
    state: "open",
    summary: "A second start path is not governed.",
    capability: "admission",
    nodeIds: ["agent:example"],
    fix: "Route starts through the admission check.",
    evidence: { observedPath: "direct" },
  }],
};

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
    "#/components/schemas/InventoryReport",
  );
});

test("portal token and inventory read operations are internal", () => {
  const token = openApi.paths["/api/v1/auth/token"].post;
  assert.equal(token["x-hypershell-stability"], "internal");
  assert.deepEqual(token.security, [{ PortalClientCredentials: [] }]);
  assert.deepEqual(
    token.requestBody.content["application/x-www-form-urlencoded"].schema.oneOf
      .map((grant) => grant.properties.grant_type.const),
    ["client_credentials", "urn:ietf:params:oauth:grant-type:token-exchange"],
  );
  assert.ok(!token.parameters?.some(
    (parameter) => parameter.$ref === "#/components/parameters/ActingUser",
  ));

  for (const [path, responseSchema] of [
    ["/api/v1/agents", "AgentList"],
    ["/api/v1/agents/{agent_id}", "AgentDetail"],
    ["/api/v1/backends", "BackendList"],
    ["/api/v1/backends/{backend_id}/inventory", "BackendInventoryView"],
  ]) {
    const operation = openApi.paths[path].get;
    assert.equal(operation["x-hypershell-stability"], "internal");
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

test("agent reads merge discovered and registered identities without closing future fields", () => {
  const item = openApi.components.schemas.AgentReadItem;
  assert.deepEqual(item.required, ["agentId", "displayName", "assurance", "findingCount"]);
  assert.equal(item.additionalProperties, undefined);
  assert.match(item.properties.agentId.description, /ARN.*discovered.*registered agent ID/iu);
  assert.match(item.properties.assurance.description, /attested.*vouched/iu);
  assert.deepEqual(item.properties.backend.required, ["id", "type", "name"]);
  assert.equal(item.properties.backend.properties.type.description.includes("driver"), true);
  assert.equal(item.properties.kind.description.includes("driver"), true);
  assert.equal(item.properties.identityNote.type, "string");
  assert.deepEqual(item.properties.instances.required, ["status"]);
  assert.equal(item.properties.instances.properties.count.minimum, 0);
  assert.equal(item.properties.lastSeenAt.format, "date-time");

  const list = openApi.components.schemas.AgentList;
  assert.equal(list.properties.items.items.$ref, "./agent-inventory.schema.json#/$defs/runtime");
  assert.equal(list.properties.agentItems.items.$ref, "#/components/schemas/AgentReadItem");

  const detail = openApi.components.schemas.AgentDetail;
  assert.equal(detail.allOf[0].$ref, "#/components/schemas/AgentInventory");
  assert.equal(detail.allOf[1].properties.agent.$ref, "#/components/schemas/AgentReadItem");
  assert.deepEqual(detail.allOf[1].required, ["agent"]);
});

test("the platform registers and manages an agent envelope without its definition", () => {
  const operation = openApi.paths["/api/v1/agents"].post;
  assert.equal(operation["x-hypershell-stability"], "internal");
  assert.deepEqual(operation.security, [{ PortalAccessToken: [] }]);
  assert.ok(operation.parameters.some(
    (parameter) => parameter.$ref === "#/components/parameters/ActingUser",
  ));
  assert.equal(
    operation.requestBody.content["application/json"].schema.$ref,
    "#/components/schemas/AgentRegistrationRequest",
  );
  assert.equal(
    operation.responses["201"].content["application/json"].schema.$ref,
    "#/components/schemas/RegisteredAgent",
  );

  const request = openApi.components.schemas.AgentRegistrationRequest;
  assert.equal(request.additionalProperties, false);
  assert.deepEqual(request.required, ["agentId", "launcherArn", "owner"]);
  assert.deepEqual(Object.keys(request.properties), [
    "agentId",
    "displayName",
    "launcherArn",
    "owner",
    "tools",
    "definitionHash",
  ]);
  assert.ok(!Object.hasOwn(request.properties, "definition"));
  assert.match(request.properties.displayName.description, /defaults to the agent ID/iu);
  assert.match(request.properties.tools.description, /defaults to an empty envelope/iu);

  const registered = openApi.components.schemas.RegisteredAgent;
  assert.deepEqual(registered.required, ["agentId", "displayName", "launcherArn", "owner", "tools"]);
  assert.deepEqual(Object.keys(registered.properties), [
    "agentId",
    "displayName",
    "launcherArn",
    "owner",
    "tools",
    "definitionHash",
  ]);
  assert.ok(!Object.hasOwn(registered.properties, "definition"));

  const item = openApi.components.schemas.AgentReadItem;
  assert.equal(item.properties.tools.items.type, "string");

  const lifecycle = openApi.paths["/api/v1/agents/{agent_id}"];
  assert.equal(lifecycle.patch.requestBody.content["application/json"].schema.$ref, "#/components/schemas/AgentEnvelopeUpdate");
  assert.equal(lifecycle.patch.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/RegisteredAgent");
  assert.equal(lifecycle.delete.responses["204"].description, "The agent was unregistered.");
  const update = openApi.components.schemas.AgentEnvelopeUpdate;
  assert.equal(update.additionalProperties, false);
  assert.deepEqual(update.required, ["tools"]);
  assert.deepEqual(Object.keys(update.properties), ["tools"]);
});

test("AgentInventory documents its required discovery fields and known finding codes", async () => {
  const schema = await readJson("agent-inventory.schema.json");
  assert.deepEqual(schema.required, [
    "runtimes",
    "gateways",
    "policyEngines",
    "workloadIdentities",
    "findings",
  ]);
  assert.deepEqual(schema.$defs.finding.required, ["topic", "code", "resourceRef", "evidence"]);
  assert.equal(schema.$defs.finding.properties.topic.type, "string");
  for (const topic of findingTopics) {
    assert.match(schema.$defs.finding.properties.topic.description, new RegExp(topic));
  }
  assert.equal(schema.$defs.finding.properties.code.type, "string");
  for (const code of findingCodes) {
    assert.match(schema.$defs.finding.properties.code.description, new RegExp(code));
  }
  assert.deepEqual(schema.$defs.runtime.required, [
    "agentRuntimeArn",
    "agentRuntimeId",
    "agentRuntimeName",
    "agentRuntimeVersion",
    "status",
    "endpoints",
    "resourcePolicy",
  ]);
  assert.equal(schema.$defs.runtime.properties.governanceState.type, "string");
  assert.equal(
    schema.$defs.runtime.properties.governanceGaps.items.$ref,
    "#/$defs/governanceGap",
  );
  assert.deepEqual(schema.$defs.governanceGap.required, ["kind", "summary", "evidence"]);
  assert.equal(schema.$defs.governanceGap.properties.kind.type, "string");
  assert.equal(schema.$defs.governanceGap.properties.summary.type, "string");
  assert.equal(schema.$defs.governanceGap.properties.evidence.type, "object");
  assert.deepEqual(schema.$defs.gateway.required, [
    "gatewayArn",
    "gatewayId",
    "name",
    "status",
    "authorizerType",
    "targets",
    "interceptors",
  ]);
  assert.equal(schema.$defs.gateway.properties.interceptorSlots.$ref, "#/$defs/gatewayInterceptorSlots");
  assert.deepEqual(schema.$defs.gatewayInterceptorSlots.required, ["request", "response"]);
  assert.deepEqual(schema.$defs.gatewayInterceptorSlot.required, ["classification"]);
  assert.deepEqual(Object.keys(schema.$defs.gatewayInterceptorSlot.properties), [
    "classification",
    "functionName",
    "lambdaArn",
    "reason",
  ]);
  for (const classification of ["empty", "hypershell", "customer", "unknown"]) {
    assert.match(
      schema.$defs.gatewayInterceptorSlot.properties.classification.description,
      new RegExp(classification),
    );
  }
});

test("AgentInventory accepts the previous runtime shape without governance fields", async () => {
  const validate = await validator("agent-inventory.schema.json");
  assert.ok(validate);
  const inventory = await readJson("examples/agent-inventory.valid.json");
  delete inventory.runtimes[0].governanceState;
  delete inventory.runtimes[0].governanceGaps;

  assert.equal(validate(inventory), true, validate.errors?.map(String).join("\n"));
});

test("AgentInventory carries a backend-neutral governance graph", async () => {
  const schema = await readJson("agent-inventory.schema.json");
  assert.equal(schema.properties.graph.$ref, "#/$defs/governanceGraph");
  assert.equal(schema.properties.graphStatus.$ref, "#/$defs/governanceGraphStatus");
  assert.deepEqual(schema.$defs.governanceGraph.required, [
    "backend",
    "capabilities",
    "nodes",
    "edges",
    "findings",
  ]);
  assert.deepEqual(schema.$defs.governanceNode.required, [
    "id",
    "role",
    "displayName",
    "nativeKind",
  ]);
  assert.deepEqual(schema.$defs.governanceEdge.required, [
    "id",
    "sourceNodeId",
    "targetNodeId",
    "relation",
    "governance",
  ]);
  assert.equal(schema.properties.driverDetail.type, "object");
  assert.equal(schema.properties.driverDetail.additionalProperties, true);
  for (const state of governanceStates) {
    assert.match(schema.$defs.governanceState.description, new RegExp(state));
  }
  for (const role of [
    "caller",
    "entry",
    "agent",
    "instance",
    "dependency",
    "toolGateway",
    "toolTarget",
    "identity",
    "control",
  ]) {
    assert.match(schema.$defs.governanceNode.properties.role.description, new RegExp(role));
  }

  const validate = await validator("agent-inventory.schema.json");
  const inventory = await readJson("examples/agent-inventory.valid.json");
  inventory.graph = structuredClone(validGovernanceGraph);
  inventory.graphStatus = { status: "reported" };
  inventory.driverDetail = { providerInventory: { futureField: true } };
  assert.equal(validate(inventory), true, validate.errors?.map(String).join("\n"));
});

test("neutral findings carry an open severity and lifecycle state", async () => {
  const schema = await readJson("agent-inventory.schema.json");
  const finding = schema.$defs.neutralFinding;
  assert.equal(finding.required.includes("severity"), true);
  assert.equal(finding.required.includes("state"), true);
  assert.equal(finding.properties.state.type, "string");
  assert.equal(finding.properties.state.minLength, 1);
  for (const state of ["open", "waiting", "observing", "fixed", "accepted"]) {
    assert.match(finding.properties.state.description, new RegExp(state));
  }

  const validate = await validator("agent-inventory.schema.json");
  const inventory = await readJson("examples/agent-inventory.valid.json");
  inventory.graph = structuredClone(validGovernanceGraph);
  inventory.graphStatus = { status: "reported" };
  assert.equal(validate(inventory), true, validate.errors?.map(String).join("\n"));

  delete inventory.graph.findings[0].state;
  assert.equal(validate(inventory), false, "a neutral finding without state must be refused");
  inventory.graph.findings[0].state = "";
  assert.equal(validate(inventory), false, "an empty neutral finding state must be refused");
  inventory.graph.findings[0].state = "future-state";
  inventory.graph.findings[0].severity = "future-severity";
  assert.equal(validate(inventory), true, "future non-empty state and severity values remain open");
});

test("neutral findings may carry an optional fix playbook with open kinds", async () => {
  const schema = await readJson("agent-inventory.schema.json");
  const finding = schema.$defs.neutralFinding;
  assert.equal(finding.required.includes("fix"), true, "the one-line fix stays required for older readers");
  assert.equal(finding.required.includes("fixDetail"), false);
  assert.equal(finding.properties.fixDetail.$ref, "#/$defs/fixDetail");
  for (const kind of ["cli", "terraform", "policy", "console", "note"]) {
    assert.match(schema.$defs.fixEntryKind.description, new RegExp(kind));
  }

  const validate = await validator("agent-inventory.schema.json");
  const inventory = await readJson("examples/agent-inventory.valid.json");
  inventory.graph = structuredClone(validGovernanceGraph);
  inventory.graphStatus = { status: "reported" };
  inventory.graph.findings[0].fixDetail = {
    actor: { kind: "customer", text: "Needs a change in the account that owns the agent." },
    before: "Changes who can start the agent.",
    playbook: [
      { kind: "cli", title: "Limit starts", text: "example-cli --limit" },
      { kind: "terraform", title: "Limit starts", text: "resource \"example\" \"limit\" {}" },
    ],
    verify: { kind: "cli", text: "example-cli --show" },
    undo: { kind: "note", text: "Remove the limit." },
  };
  assert.equal(validate(inventory), true, validate.errors?.map(String).join("\n"));

  inventory.graph.findings[0].fixDetail.playbook[0].kind = "future-kind";
  inventory.graph.findings[0].fixDetail.actor.kind = "future-actor";
  assert.equal(validate(inventory), true, "future step and actor kinds remain open");

  for (const [field, value, reason] of [
    ["actor", undefined, "a playbook without an actor must be refused"],
    ["playbook", [], "an empty playbook must be refused"],
    ["playbook", [{ kind: "cli", text: "example-cli" }], "a step without a title must be refused"],
    ["verify", { kind: "cli", text: "" }, "an empty check must be refused"],
  ]) {
    const changed = structuredClone(inventory);
    if (value === undefined) delete changed.graph.findings[0].fixDetail[field];
    else changed.graph.findings[0].fixDetail[field] = value;
    assert.equal(validate(changed), false, reason);
  }
});

test("graph status distinguishes reported, withheld, and older reports", async () => {
  const validate = await validator("agent-inventory.schema.json");
  const older = await readJson("examples/agent-inventory.valid.json");
  assert.equal(validate(older), true, validate.errors?.map(String).join("\n"));

  const notReported = structuredClone(older);
  notReported.graphStatus = {
    status: "notReported",
    reason: "This Governor did not report a governance graph.",
  };
  assert.equal(validate(notReported), true, validate.errors?.map(String).join("\n"));

  const reported = structuredClone(older);
  reported.graph = structuredClone(validGovernanceGraph);
  reported.graphStatus = { status: "reported" };
  assert.equal(validate(reported), true, validate.errors?.map(String).join("\n"));

  const withheld = structuredClone(older);
  withheld.graphStatus = {
    status: "withheld",
    reason: "The governance graph contains a duplicate edge ID.",
    validationError: {
      kind: "duplicate edge ID",
      referenceId: "edge:gateway:runtime:starts",
    },
  };
  assert.equal(validate(withheld), true, validate.errors?.map(String).join("\n"));

});

test("governed and observed edges identify their enforcing check", async () => {
  const validate = await validator("agent-inventory.schema.json");
  for (const state of ["enforced", "auditOnly", "failsOpen"]) {
    const inventory = await readJson("examples/agent-inventory.valid.json");
    inventory.graph = structuredClone(validGovernanceGraph);
    inventory.graphStatus = { status: "reported" };
    inventory.graph.edges[1].governance = { state };
    assert.equal(validate(inventory), false, `${state} without a check must be refused`);
  }

  for (const state of ["notChecked", "bypass", "notApplicable", "futureState"]) {
    const inventory = await readJson("examples/agent-inventory.valid.json");
    inventory.graph = structuredClone(validGovernanceGraph);
    inventory.graphStatus = { status: "reported" };
    inventory.graph.edges[1].governance = { state };
    assert.equal(validate(inventory), true, validate.errors?.map(String).join("\n"));
  }

  for (const state of ["notChecked", "bypass", "notApplicable"]) {
    const inventory = await readJson("examples/agent-inventory.valid.json");
    inventory.graph = structuredClone(validGovernanceGraph);
    inventory.graphStatus = { status: "reported" };
    inventory.graph.edges[1].governance = {
      state,
      checkNodeId: "control:admission",
    };
    assert.equal(validate(inventory), false, `${state} with a check must be refused`);
  }
});

test("AgentInventory documents runtime and gateway target detail from existing reads", async () => {
  const schema = await readJson("agent-inventory.schema.json");
  assert.equal(schema.$defs.runtime.properties.authorizerType.type, "string");
  assert.equal(schema.$defs.runtime.properties.executionRoleArn.type, "string");
  assert.equal(schema.$defs.runtime.properties.network.$ref, "#/$defs/runtimeNetwork");
  assert.deepEqual(schema.$defs.runtimeNetwork.required, ["mode"]);
  assert.deepEqual(
    Object.keys(schema.$defs.runtimeNetwork.properties),
    ["mode", "subnetIds", "securityGroupIds", "requiresServiceS3Endpoint"],
  );
  assert.equal(
    schema.$defs.gatewayTarget.properties.detail.$ref,
    "#/$defs/gatewayTargetDetail",
  );
  assert.deepEqual(schema.$defs.gatewayTargetDetail.required, ["kind"]);
  assert.deepEqual(
    Object.keys(schema.$defs.gatewayTargetDetail.properties),
    [
      "kind",
      "runtimeArn",
      "qualifier",
      "lambdaArn",
      "restApiId",
      "stage",
      "connectorId",
      "connectorVersion",
      "endpointHost",
      "schemaSource",
    ],
  );

  const validate = await validator("agent-inventory.schema.json");
  const inventory = await readJson("examples/agent-inventory.valid.json");
  assert.equal(validate(inventory), true, validate.errors?.map(String).join("\n"));
  assert.equal(inventory.runtimes[0].authorizerType, "IAM");
  assert.equal(inventory.runtimes[0].network.mode, "PUBLIC");
  assert.ok(inventory.runtimes[0].executionRoleArn);
  assert.equal(inventory.gateways[0].targets[0].detail.kind, "AGENTCORE_RUNTIME");
  assert.ok(inventory.gateways[0].targets[0].detail.runtimeArn);
});

test("AgentInventory still accepts reports that predate runtime and target detail", async () => {
  const validate = await validator("agent-inventory.schema.json");
  const inventory = await readJson("examples/agent-inventory.valid.json");
  delete inventory.runtimes[0].authorizerType;
  delete inventory.runtimes[0].network;
  delete inventory.runtimes[0].executionRoleArn;
  delete inventory.gateways[0].targets[0].detail;

  assert.equal(validate(inventory), true, validate.errors?.map(String).join("\n"));
});

test("AgentInventory documents optional provider, inference, and AgentCore resource reads", async () => {
  const schema = await readJson("agent-inventory.schema.json");
  assert.equal(schema.properties.credentialProviders.items.$ref, "#/$defs/credentialProvider");
  assert.equal(schema.properties.inferenceAccess.items.$ref, "#/$defs/roleInferenceAccess");
  for (const field of ["memories", "codeInterpreters", "browsers"]) {
    assert.equal(schema.properties[field].items.$ref, "#/$defs/agentCoreResource");
  }
  assert.deepEqual(schema.$defs.credentialProvider.required, [
    "credentialProviderArn",
    "name",
    "type",
    "targetRefs",
  ]);
  assert.deepEqual(schema.$defs.roleInferenceAccess.required, [
    "executionRoleArn",
    "resources",
  ]);
  assert.deepEqual(schema.$defs.inferenceResourceAccess.required, [
    "effect",
    "resourceArn",
    "resourceType",
    "resourceId",
    "actions",
  ]);
  assert.deepEqual(schema.$defs.agentCoreResource.required, [
    "resourceArn",
    "resourceId",
    "status",
  ]);

  const validate = await validator("agent-inventory.schema.json");
  const inventory = await readJson("examples/agent-inventory.valid.json");
  assert.equal(validate(inventory), true, validate.errors?.map(String).join("\n"));
  assert.equal(inventory.credentialProviders[0].targetRefs.length, 1);
  assert.equal(inventory.inferenceAccess[0].resources[0].effect, "ALLOW");
  assert.equal(inventory.memories[0].status, "ACTIVE");
  assert.equal(inventory.codeInterpreters[0].status, "READY");
  assert.equal(inventory.browsers[0].status, "READY");
});

test("AgentInventory accepts reports that predate optional site resource reads", async () => {
  const validate = await validator("agent-inventory.schema.json");
  const inventory = await readJson("examples/agent-inventory.valid.json");
  for (const field of [
    "credentialProviders",
    "inferenceAccess",
    "memories",
    "codeInterpreters",
    "browsers",
  ]) {
    delete inventory[field];
  }

  assert.equal(validate(inventory), true, validate.errors?.map(String).join("\n"));
});

test("AgentInventory reports harness references without harness content or credentials", async () => {
  const schema = await readJson("agent-inventory.schema.json");
  assert.equal(schema.properties.harnesses.items.$ref, "#/$defs/harness");
  assert.deepEqual(schema.$defs.harness.required, [
    "harnessArn",
    "harnessId",
    "harnessName",
    "status",
    "executionRoleArn",
    "endpoints",
    "versions",
    "tools",
    "hooks",
  ]);
  assert.deepEqual(Object.keys(schema.$defs.harness.properties), [
    "harnessArn",
    "harnessId",
    "harnessName",
    "status",
    "harnessVersion",
    "executionRoleArn",
    "model",
    "environment",
    "endpoints",
    "versions",
    "tools",
    "memory",
    "hooks",
  ]);
  assert.deepEqual(schema.$defs.harnessModel.required, ["provider", "modelId"]);
  assert.deepEqual(schema.$defs.harnessEnvironment.required, ["type"]);
  assert.deepEqual(schema.$defs.harnessEndpoint.required, [
    "harnessEndpointArn",
    "name",
    "status",
  ]);
  assert.deepEqual(schema.$defs.harnessVersion.required, ["harnessVersion", "status"]);
  assert.deepEqual(schema.$defs.harnessTool.required, ["type"]);
  assert.deepEqual(schema.$defs.harnessMemory.required, ["type"]);
  assert.deepEqual(schema.$defs.harnessHook.required, ["event", "targetType"]);

  const serialized = JSON.stringify(schema.$defs.harness);
  for (const forbidden of [
    "systemPrompt",
    "environmentVariables",
    "headers",
    "inputSchema",
    "additionalParams",
    "apiKeyArn",
  ]) {
    assert.ok(!serialized.includes(forbidden), `harness contract exposed ${forbidden}`);
  }

  const validate = await validator("agent-inventory.schema.json");
  const current = await readJson("examples/agent-inventory.valid.json");
  assert.equal(validate(current), true, validate.errors?.map(String).join("\n"));
  assert.equal(current.harnesses[0].model.provider, "BEDROCK");
  assert.equal(current.harnesses[0].tools[1].endpointHost, "mcp.example.test");
  assert.equal(current.harnesses[0].environment.runtimeId, "example-runtime");

  const previous = structuredClone(current);
  delete previous.harnesses;
  assert.equal(validate(previous), true, validate.errors?.map(String).join("\n"));
});

test("AgentInventory accepts future fields and finding codes", async () => {
  const schema = await readJson("agent-inventory.schema.json");
  const closedObjects = [];
  const visit = (value, path = "$") => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    if (value.additionalProperties === false) closedObjects.push(path);
    for (const [key, child] of Object.entries(value)) visit(child, `${path}.${key}`);
  };
  visit(schema);
  assert.deepEqual(closedObjects, []);

  const validate = await validator("agent-inventory.schema.json");
  assert.ok(validate);
  const inventory = await readJson("examples/agent-inventory.valid.json");
  inventory.futureField = true;
  inventory.runtimes[0].futureField = true;
  inventory.runtimes[0].governanceState = "future-state";
  inventory.runtimes[0].governanceGaps = [{
    kind: "future-gap",
    summary: "A future signal is incomplete.",
    evidence: { futureEvidence: true },
    futureField: true,
  }];
  inventory.runtimes[0].network.futureField = true;
  inventory.runtimes[0].endpoints[0].futureField = true;
  inventory.gateways[0].targets[0].detail.kind = "future-target-kind";
  inventory.gateways[0].targets[0].detail.futureField = true;
  inventory.credentialProviders[0].type = "future-provider";
  inventory.credentialProviders[0].futureField = true;
  inventory.inferenceAccess[0].resources[0].effect = "future-effect";
  inventory.inferenceAccess[0].resources[0].resourceType = "future-resource";
  inventory.inferenceAccess[0].resources[0].futureField = true;
  inventory.memories[0].futureField = true;
  inventory.findings[0].futureField = true;
  inventory.findings[0].topic = "future-topic";
  inventory.findings[0].code = "future.finding.code";
  assert.equal(validate(inventory), true, validate.errors?.map(String).join("\n"));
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

test("portal discovery request operations are internal acting-user boundaries", async () => {
  for (const [method, path, status, responseSchema] of [
    ["post", "/api/v1/backends/{backend_id}/discovery-requests", "202", "DiscoveryRequestAccepted"],
    [
      "get",
      "/api/v1/backends/{backend_id}/discovery-requests/{request_id}",
      "200",
      "DiscoveryRequestView",
    ],
    ["get", "/api/v1/backends/{backend_id}/discovery-requests", "200", "DiscoveryRequestList"],
  ]) {
    const operation = openApi.paths[path][method];
    assert.equal(operation["x-hypershell-stability"], "internal");
    assert.deepEqual(operation.security, [{ PortalAccessToken: [] }]);
    assert.ok(operation.parameters.some(
      (parameter) => parameter.$ref === "#/components/parameters/ActingUser",
    ));
    assert.equal(
      operation.responses[status].content["application/json"].schema.$ref,
      `#/components/schemas/${responseSchema}`,
    );
    assert.notEqual(openApi.components.schemas[responseSchema].additionalProperties, false);
  }

  const ajv = new Ajv2020({ strict: true, strictRequired: false, validateFormats: false });
  const phase = (await readJson("discovery-request.schema.json")).$defs.phase;
  for (const responseSchema of ["DiscoveryRequestAccepted", "DiscoveryRequestView"]) {
    const schema = structuredClone(openApi.components.schemas[responseSchema]);
    if (schema.properties.status.$ref) schema.properties.status = phase;
    const validate = ajv.compile(schema);
    assert.equal(validate({
      requestId: "request-1",
      status: "future-status",
      futureField: true,
    }), true, validate.errors?.map(String).join("\n"));
  }
});

test("DiscoveryRequest reuses the Governor resource and status operations", async () => {
  assert.equal(
    openApi.components.schemas.DiscoveryRequest.$ref,
    "./discovery-request.schema.json",
  );
  for (const [path, method] of [
    ["/api/v1/governor/resources", "get"],
    ["/api/v1/governor/resources/{kind}/{resource_id}", "get"],
    ["/api/v1/governor/resources/{kind}/{resource_id}/status", "put"],
  ]) {
    assert.equal(openApi.paths[path][method]["x-hypershell-stability"], "internal");
  }

  const schema = await readJson("discovery-request.schema.json");
  assert.equal(schema.$defs.phase.type, "string");
  assert.match(schema.$defs.phase.description, /pending, running, done, and failed/);
  assert.equal(
    openApi.components.schemas.StatusUpdate.properties.status.properties.phase.$ref,
    "./discovery-request.schema.json#/$defs/phase",
  );
  const validate = await validator("discovery-request.schema.json");
  const request = await readJson("examples/discovery-request.valid.json");
  request.status.phase = "future-status";
  request.futureField = true;
  assert.equal(validate(request), true, validate.errors?.map(String).join("\n"));
});

test("inventory reports distinguish scheduled and requested scans", async () => {
  assert.equal(
    openApi.paths["/api/v1/governor/inventory"].put
      .requestBody.content["application/json"].schema.$ref,
    "#/components/schemas/InventoryReport",
  );
  const validate = await validator("inventory-report.schema.json");
  assert.ok(validate);
  const inventory = await readJson("examples/agent-inventory.valid.json");
  assert.equal(validate({ inventory }), true, validate.errors?.map(String).join("\n"));
  assert.equal(validate({ requestId: "", inventory }), false);
  assert.equal(validate({ requestId: "request-1", inventory }), true);
  assert.equal(validate({ inventory, futureField: true }), true);
});

test("BackendList reports the latest inventory source by backend", () => {
  const backendList = openApi.components.schemas.BackendList;
  assert.notEqual(backendList.additionalProperties, false);
  const inventories = backendList.properties.inventories;
  const latestInventory = inventories.items;
  assert.deepEqual(latestInventory.required, ["backendId", "reportedAt", "source"]);
  assert.notEqual(latestInventory.additionalProperties, false);
  assert.equal(latestInventory.properties.source.type, "string");
  assert.match(latestInventory.properties.source.description, /scheduled and requested/);
  assert.equal(latestInventory.properties.requestId.minLength, 1);
  assert.equal(latestInventory.allOf[0].if.properties.source.const, "scheduled");
  assert.deepEqual(latestInventory.allOf[0].then.not.required, ["requestId"]);
  assert.equal(latestInventory.allOf[1].if.properties.source.const, "requested");
  assert.deepEqual(latestInventory.allOf[1].then.required, ["requestId"]);

  const validate = new Ajv2020({
    strict: true,
    strictRequired: false,
    validateFormats: false,
  }).compile(latestInventory);
  const base = { backendId: "backend-1", reportedAt: "2026-11-30T00:00:00Z" };
  assert.equal(validate({ ...base, source: "future-source", futureField: true }), true);
  assert.equal(validate({ ...base, source: "requested" }), false);
  assert.equal(validate({ ...base, source: "scheduled", requestId: "request-1" }), false);
});

test("BackendList names each backend by the identity it registered with", () => {
  const identities = openApi.components.schemas.BackendList.properties.identities;
  assert.equal(identities.type, "array");
  assert.deepEqual(identities.items.required, ["backendId", "backendIdentity"]);
  assert.notEqual(identities.items.additionalProperties, false);
  const validate = new Ajv2020({ strict: true, validateFormats: false }).compile(identities.items);
  assert.equal(validate({ backendId: "backend-1", backendIdentity: "example-account", futureField: true }), true);
  assert.equal(validate({ backendId: "backend-1" }), false);
  assert.equal(validate({ backendId: "backend-1", backendIdentity: "" }), false);
});

test("a backend's inventory read returns the latest stored report with when and how it was made", () => {
  const view = openApi.components.schemas.BackendInventoryView;
  assert.deepEqual(view.required, ["backendId", "reportedAt", "source", "inventory"]);
  assert.notEqual(view.additionalProperties, false);
  assert.equal(view.properties.reportedAt.format, "date-time");
  assert.equal(view.properties.source.type, "string");
  assert.match(view.properties.source.description, /scheduled and requested/);
  assert.equal(view.properties.inventory.$ref, "#/components/schemas/AgentInventory");
});

test("a backend's discovery requests list each requested scan with its creation time", () => {
  const list = openApi.components.schemas.DiscoveryRequestList;
  assert.deepEqual(list.required, ["items"]);
  assert.notEqual(list.additionalProperties, false);
  assert.equal(list.properties.items.items.$ref, "#/components/schemas/DiscoveryRequestView");
  const view = openApi.components.schemas.DiscoveryRequestView;
  assert.equal(view.properties.createdAt.format, "date-time");
  assert.equal(view.required.includes("createdAt"), false);
});

test("AgentInventory reports a runtime's model endpoints by variable name and host only", async () => {
  const schema = await readJson("agent-inventory.schema.json");
  assert.equal(schema.$defs.runtime.properties.inference.$ref, "#/$defs/runtimeInference");
  assert.deepEqual(Object.keys(schema.$defs.runtimeInference.properties), ["endpoints", "route"]);
  // A URL with user information in it gets no host at all: only the variable name is reported.
  assert.deepEqual(schema.$defs.runtimeInferenceEndpoint.required, ["variableName"]);

  const validate = await validator("agent-inventory.schema.json");
  const inventory = await readJson("examples/agent-inventory.valid.json");
  assert.equal(validate(inventory), true, validate.errors?.map(String).join("\n"));
  assert.deepEqual(inventory.runtimes[0].inference.endpoints[0], {
    variableName: "MODEL_BASE_URL",
    host: "models.example.test",
  });

  // The route is an open value set the control plane fills in; readers show unknown values as they are.
  inventory.runtimes[0].inference.route = "future-route";
  assert.equal(validate(inventory), true, validate.errors?.map(String).join("\n"));

  inventory.runtimes[0].inference.endpoints.push({ variableName: "CREDENTIAL_URL" });
  assert.equal(validate(inventory), true, "an endpoint may be reported by name only");

  delete inventory.runtimes[0].inference;
  assert.equal(validate(inventory), true, "reports from older Governors have no inference field");
});

test("AgentInventory refuses an inference endpoint that carries more than a host", async () => {
  const validate = await validator("agent-inventory.schema.json");
  for (const host of [
    "https://models.example.test",
    "models.example.test/v1",
    "user:secret@models.example.test",
    "models.example.test?key=abc",
    "models.example.test:4000",
    "",
  ]) {
    const inventory = await readJson("examples/agent-inventory.valid.json");
    inventory.runtimes[0].inference.endpoints[0].host = host;
    assert.equal(validate(inventory), false, `host ${JSON.stringify(host)} must be refused`);
  }
});

test("a backend's inventory read may list its recent reports, newest first, with what each found", () => {
  const view = openApi.components.schemas.BackendInventoryView;
  assert.equal(view.required.includes("reports"), false, "reports is optional, for clients that predate it");
  const reports = view.properties.reports;
  assert.equal(reports.type, "array");
  assert.equal(reports.maxItems, 20);
  assert.match(reports.description, /newest first/u);
  const item = reports.items;
  assert.deepEqual(
    [...item.required].sort(),
    ["reportedAt", "source"],
  );
  assert.equal(item.properties.reportedAt.format, "date-time");
  assert.equal(item.properties.source.enum, undefined, "source is an open value set");
  assert.equal(item.properties.requestId.type, "string");
  for (const count of ["runtimeCount", "gatewayCount", "findingCount"]) {
    assert.equal(item.properties[count].type, "integer", count);
    assert.equal(item.properties[count].minimum, 0, count);
    assert.match(item.properties[count].description, /Absent when the graph was not reported/u, count);
  }
  assert.notEqual(item.additionalProperties, false);
});

test("a gateway target may say how many tools it defines, only when its definitions are inline", async () => {
  const schema = await readJson("agent-inventory.schema.json");
  const target = schema.$defs.gatewayTarget;
  assert.equal(target.required.includes("toolCount"), false, "a count is optional: unknown is left out");
  assert.equal(target.properties.toolCount.type, "integer");
  assert.equal(target.properties.toolCount.minimum, 0);
  assert.match(target.properties.toolCount.description, /inline/u);

  const validate = await validator("agent-inventory.schema.json");
  const inventory = await readJson("examples/agent-inventory.valid.json");
  inventory.gateways[0].targets[0].toolCount = 3;
  assert.equal(validate(inventory), true, validate.errors?.map(String).join("\n"));
  inventory.gateways[0].targets[0].toolCount = 0;
  assert.equal(validate(inventory), true, "an inline schema may define no tools");
  for (const bad of [-1, 1.5, "3"]) {
    inventory.gateways[0].targets[0].toolCount = bad;
    assert.equal(validate(inventory), false, `toolCount ${JSON.stringify(bad)} is refused`);
  }
  delete inventory.gateways[0].targets[0].toolCount;
  assert.equal(validate(inventory), true, "reports without a count stay valid");
});

test("AgentInventory reports a runtime's callers and tool gateways, open to later values", async () => {
  const validate = await validator("agent-inventory.schema.json");
  const schema = await readJson("agent-inventory.schema.json");
  assert.equal(schema.$defs.runtime.properties.callers.$ref, "#/$defs/runtimeCallers");
  assert.deepEqual(schema.$defs.runtimeCallers.required, ["evaluation", "principals"]);
  assert.deepEqual(schema.$defs.runtimeCaller.required, ["principalArn", "route"]);

  const inventory = await readJson("examples/agent-inventory.valid.json");
  assert.equal(validate(inventory), true);
  assert.deepEqual(inventory.runtimes[0].callers.principals.map((caller) => caller.route), ["entryGateway", "direct"]);
  assert.equal(inventory.runtimes[0].toolGatewayArns.length, 1);

  inventory.runtimes[0].callers.evaluation = "future-evaluation";
  inventory.runtimes[0].callers.principals[0].route = "future-route";
  inventory.runtimes[0].callers.principals[0].futureField = true;
  assert.equal(validate(inventory), true, "later evaluations, routes and fields are accepted");

  delete inventory.runtimes[0].callers;
  delete inventory.runtimes[0].toolGatewayArns;
  assert.equal(validate(inventory), true, "reports from older Governors have neither field");
});

test("AgentInventory reports each gateway's caller selectors, open to later values", async () => {
  const validate = await validator("agent-inventory.schema.json");
  const schema = await readJson("agent-inventory.schema.json");
  assert.equal(schema.$defs.gateway.properties.callers.$ref, "#/$defs/gatewayCallers");
  assert.deepEqual(schema.$defs.gatewayCallers.required, ["evaluation", "subjects"]);
  assert.deepEqual(schema.$defs.gatewayCaller.required, ["kind", "value"]);

  const inventory = await readJson("examples/agent-inventory.valid.json");
  inventory.gateways[0].callers = {
    evaluation: "listed",
    subjects: [
      { kind: "iamPrincipal", value: "arn:aws:iam::example-account:role/example-caller" },
      { kind: "jwtAudience", value: "example-audience" },
      { kind: "jwtClient", value: "example-client" },
    ],
  };
  assert.equal(validate(inventory), true, validate.errors?.map(String).join("\n"));

  inventory.gateways[0].callers.evaluation = "future-evaluation";
  inventory.gateways[0].callers.subjects[0].kind = "future-kind";
  inventory.gateways[0].callers.subjects[0].futureField = true;
  assert.equal(validate(inventory), true, "later evaluations, kinds and fields are accepted");

  delete inventory.gateways[0].callers;
  assert.equal(validate(inventory), true, "reports from older Governors remain valid");
});

test("AgentInventory refuses gateway callers without an evaluation or a complete subject", async () => {
  const validate = await validator("agent-inventory.schema.json");
  for (const change of [
    (gateway) => { delete gateway.callers.evaluation; },
    (gateway) => { delete gateway.callers.subjects; },
    (gateway) => { delete gateway.callers.subjects[0].kind; },
    (gateway) => { gateway.callers.subjects[0].value = ""; },
  ]) {
    const inventory = await readJson("examples/agent-inventory.valid.json");
    inventory.gateways[0].callers = {
      evaluation: "listed",
      subjects: [{ kind: "iamPrincipal", value: "arn:aws:iam::example-account:role/example-caller" }],
    };
    change(inventory.gateways[0]);
    assert.equal(validate(inventory), false);
  }
});

test("AgentInventory refuses callers without an evaluation or a principal without its route", async () => {
  const validate = await validator("agent-inventory.schema.json");
  for (const change of [
    (runtime) => { delete runtime.callers.evaluation; },
    (runtime) => { delete runtime.callers.principals; },
    (runtime) => { delete runtime.callers.principals[1].route; },
    (runtime) => { runtime.callers.principals[1].principalArn = ""; },
    (runtime) => { runtime.toolGatewayArns = [""]; },
    (runtime) => { runtime.toolGatewayArns = "arn"; },
  ]) {
    const inventory = await readJson("examples/agent-inventory.valid.json");
    change(inventory.runtimes[0]);
    assert.equal(validate(inventory), false);
  }
});
