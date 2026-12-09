import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

// A connection is a named instance of a system's credential, bound to agents by id. Several can exist per system.
const contract = new URL("../governor/v0/", import.meta.url);
const readJson = async (path) => JSON.parse(await readFile(new URL(path, contract), "utf8"));
const openApi = await readJson("openapi.json");
const schemas = openApi.components.schemas;
const SLUG_PATTERN = "^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$";

async function validator(schemaName) {
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, validateFormats: false });
  for (const entry of (await readdir(contract)).filter((name) => name.endsWith(".schema.json"))) {
    ajv.addSchema(await readJson(entry));
  }
  return ajv.getSchema(schemaName);
}

const SECRET_WORDS = /secret|token|password|apiKey|api_key|privateKey|credentialValue|^value$/iu;

function propertyNames(schema, seen = new Set()) {
  if (schema === null || typeof schema !== "object" || seen.has(schema)) return [];
  seen.add(schema);
  const own = Object.keys(schema.properties ?? {});
  return [...own, ...Object.values(schema).flatMap((child) => propertyNames(child, seen))];
}

test("a connection has an immutable name, unique per tenant and system, so several per system stay apart", async () => {
  const connection = await readJson("connection.schema.json");
  const spec = connection.properties.spec;
  assert.ok(spec.required.includes("name"));
  assert.equal(spec.properties.name.pattern, SLUG_PATTERN);
  assert.equal(spec.properties.connectionKind.pattern, spec.properties.name.pattern,
    "systems and connection names use the same slug shape");
  assert.match(spec.properties.name.description, /unique.*tenant.*connectionKind/su);
  assert.match(spec.properties.name.description, /never changes/u);
  assert.equal(spec.properties.connectionKind.enum, undefined, "systems are an open set");

  const validate = await validator("connection.schema.json");
  const example = await readJson("examples/connection.valid.json");
  assert.equal(validate(example), true, JSON.stringify(validate.errors));
  for (const name of ["", "Triage", "has space", "-lead", "trail-", "x".repeat(33)]) {
    assert.equal(validate({ ...example, spec: { ...example.spec, name } }), false, `name ${JSON.stringify(name)} is refused`);
  }
  for (const connectionKind of ["", "Jira", "jira cloud", "-jira", "jira-", "x".repeat(33)]) {
    assert.equal(validate({ ...example, spec: { ...example.spec, connectionKind } }), false,
      `system ${JSON.stringify(connectionKind)} is refused`);
  }
});

test("a service connection is the agent's own credential and never names a user; a delegated one always does", async () => {
  const validate = await validator("connection.schema.json");
  const example = await readJson("examples/connection.valid.json");
  const withAuthorization = (authorization) => ({ ...example, spec: { ...example.spec, authorization } });

  assert.equal(validate(withAuthorization({ mode: "service" })), true, JSON.stringify(validate.errors));
  assert.equal(validate(withAuthorization({ mode: "service", subjectRef: "user-1" })), false,
    "a shared credential is never presented as a user's delegated identity");
  assert.equal(validate(withAuthorization({ mode: "delegated", subjectRef: "user-1" })), true, JSON.stringify(validate.errors));
  assert.equal(validate(withAuthorization({ mode: "delegated" })), false, "a delegated connection names its contributing user");
  assert.equal(validate(withAuthorization({ mode: "future-mode" })), true, "modes are an open set");

  const connection = await readJson("connection.schema.json");
  assert.match(connection.properties.spec.properties.authorization.properties.mode.description, /service.*delegated/su);
});

test("a connection's status keeps the identity its system verified apart from what was declared", async () => {
  const connection = await readJson("connection.schema.json");
  const status = connection.properties.status;
  assert.notEqual(status.additionalProperties, false, "status stays open");
  assert.match(status.properties.phase.description, /Unverified.*Active.*Revoked/su);
  assert.equal(status.properties.phase.enum, undefined, "phases are an open set");
  const identity = status.properties.verifiedIdentity;
  assert.deepEqual([...identity.required].sort(), ["scopeVerified", "subject", "verifiedAt"]);
  assert.equal(identity.properties.scopeVerified.type, "boolean");
  assert.equal(identity.properties.verifiedAt.format, "date-time");

  const validate = await validator("connection.schema.json");
  const example = await readJson("examples/connection.valid.json");
  assert.equal(validate({
    ...example,
    status: {
      ...example.status,
      phase: "Active",
      verifiedIdentity: { subject: "svc-triage@example.test", verifiedAt: "2026-12-08T20:00:00Z", scopeVerified: false },
      credentialProviderRef: "provider/opaque",
      targetRef: "target/opaque",
    },
  }), true, JSON.stringify(validate.errors));
  assert.equal(validate({
    ...example,
    status: { ...example.status, phase: "Active" },
  }), false, "an active connection names both provisioned backend resources");
});

test("the public connection resource never carries submitted encrypted material", async () => {
  const connection = await readJson("connection.schema.json");
  const names = [
    ...propertyNames(connection),
    ...propertyNames(schemas.ConnectionList),
  ];
  assert.deepEqual(names.filter((name) => SECRET_WORDS.test(name)), []);
  assert.equal(names.includes("encryptedValue"), false);
  assert.match(connection.properties.spec.properties.credentialRef.description, /never a credential value/u);
});

test("creating a connection may carry only a strict browser-encrypted value", async () => {
  const request = schemas.ConnectionCreateRequest;
  assert.equal(request.additionalProperties, false, "strict, so a secret can't ride along");
  assert.deepEqual([...request.required].sort(), ["authorization", "backendId", "connectionKind", "name"]);
  assert.equal(request.properties.credentialRef, undefined, "the Governor, not the caller, sets the credential reference");
  const encrypted = request.properties.encryptedValue;
  assert.equal(encrypted.additionalProperties, false);
  assert.deepEqual([...encrypted.required].sort(), ["algorithm", "ciphertext", "format", "keyId"]);
  assert.deepEqual(encrypted.properties.format, { type: "string", const: "encrypted" });
  assert.deepEqual(encrypted.properties.algorithm, { type: "string", const: "RSA-OAEP-256" });
  assert.equal(request.properties.name.pattern, SLUG_PATTERN);
  assert.equal(request.properties.connectionKind.pattern, request.properties.name.pattern,
    "systems and connection names use the same slug shape");

  const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: false });
  const validate = ajv.compile({ ...request, $defs: undefined });
  const body = { backendId: "b1", connectionKind: "jira", name: "triage", authorization: { mode: "service" } };
  assert.equal(validate(body), true, JSON.stringify(validate.errors));
  const withEncryptedValue = {
    ...body,
    encryptedValue: {
      format: "encrypted", keyId: "key-1", algorithm: "RSA-OAEP-256", ciphertext: "opaque-ciphertext",
    },
  };
  assert.equal(validate(withEncryptedValue), true, JSON.stringify(validate.errors));
  for (const field of ["secret", "apiToken", "value", "credentialRef", "clientSecret"]) {
    assert.equal(validate({ ...body, [field]: "x" }), false, `${field} is refused`);
  }
  assert.equal(validate({ ...withEncryptedValue, encryptedValue: { ...withEncryptedValue.encryptedValue, plaintext: "x" } }), false);
  for (const connectionKind of ["", "Jira", "jira cloud", "-jira", "jira-", "x".repeat(33)]) {
    assert.equal(validate({ ...body, connectionKind }), false, `system ${JSON.stringify(connectionKind)} is refused`);
  }
  assert.equal(validate({ ...body, authorization: { mode: "service", subjectRef: "user-1" } }), false,
    "a service connection never names a user");
  assert.equal(validate({ ...body, authorization: { mode: "delegated" } }), false, "a delegated one always does");
  assert.equal(validate({ ...body, authorization: { mode: "delegated", subjectRef: "user-1" } }), true);
});

test("a Governor fetches encrypted material separately and reports an idempotent provisioning result", () => {
  const encryptedPath = "/api/v1/governor/resources/{kind}/{resource_id}/encrypted-value";
  const fetchEncrypted = openApi.paths[encryptedPath].get;
  assert.deepEqual(fetchEncrypted.security, [{
    GovernorCredential: [], GovernorSession: [], GovernorLeaseGeneration: [],
  }]);
  assert.equal(fetchEncrypted.responses["200"].content["application/json"].schema.$ref,
    "#/components/schemas/EncryptedConnectionValue");
  assert.match(fetchEncrypted.responses["200"].headers["Cache-Control"].$ref, /CacheControl/u);

  const result = openApi.paths["/api/v1/governor/resources/{kind}/{resource_id}/status"].put;
  assert.match(result.description, /idempotent/u);
  assert.deepEqual(
    result.requestBody.content["application/json"].schema.anyOf.map((schema) => schema.$ref),
    ["#/components/schemas/StatusUpdate", "#/components/schemas/ConnectionStatusUpdate"],
    "the shared status operation includes the connection provisioning result",
  );
  const update = schemas.ConnectionStatusUpdate;
  assert.equal(update.additionalProperties, false);
  assert.deepEqual([...update.required].sort(), ["resourceVersion", "status", "updateId"]);
  assert.ok(update.properties.status.properties.credentialProviderRef);
  assert.ok(update.properties.status.properties.targetRef);
  assert.deepEqual(update.properties.status.allOf, [{
    if: { properties: { phase: { const: "Active" } }, required: ["phase"] },
    then: { required: ["credentialProviderRef", "targetRef"] },
  }]);
});

test("tenant owners create, list and read connections, and bind them to agents by id", () => {
  const portal = { PortalAccessToken: [] };
  const acting = { $ref: "#/components/parameters/ActingUser" };
  const operations = [
    ["post", "/api/v1/connections", "201"],
    ["get", "/api/v1/connections", "200"],
    ["get", "/api/v1/connections/{connection_id}", "200"],
    ["get", "/api/v1/agents/{agent_id}/connections", "200"],
    ["put", "/api/v1/agents/{agent_id}/connections/{connection_id}", "204"],
    ["delete", "/api/v1/agents/{agent_id}/connections/{connection_id}", "204"],
  ];
  for (const [method, path, status] of operations) {
    const operation = openApi.paths[path]?.[method];
    assert.ok(operation, `${method.toUpperCase()} ${path} exists`);
    assert.equal(operation["x-hypershell-stability"], "internal");
    assert.deepEqual(operation.security, [portal], `${path} is a portal call`);
    assert.ok(operation.parameters.some((parameter) => parameter.$ref === acting.$ref), `${path} names the acting user`);
    assert.ok(operation.responses[status], `${method.toUpperCase()} ${path} answers ${status}`);
  }
  for (const [method, path] of [["post", "/api/v1/connections"], ["put", "/api/v1/agents/{agent_id}/connections/{connection_id}"],
    ["delete", "/api/v1/agents/{agent_id}/connections/{connection_id}"]]) {
    assert.match(openApi.paths[path][method].description, /tenant owner/u, `${path} is owner-only`);
  }
  assert.equal(openApi.paths["/api/v1/connections"].post.requestBody.content["application/json"].schema.$ref,
    "#/components/schemas/ConnectionCreateRequest");
  assert.equal(openApi.paths["/api/v1/agents/{agent_id}/connections"].get.responses["200"].content["application/json"].schema.$ref,
    "#/components/schemas/ConnectionList");
  assert.match(openApi.paths["/api/v1/agents/{agent_id}/connections"].get.description, /only.*bound.*no shared or default/su);
  assert.equal(openApi.paths["/api/v1/agents/{agent_id}/connections/{connection_id}"].put.requestBody, undefined,
    "binding takes no body");
});

test("a Governor's driver declares which systems it can verify, by name alone or with the fields an admin supplies", () => {
  const kinds = schemas.RegistrationRequest.properties.capabilities.properties.connectionKinds;
  const [byName, described] = kinds.items.oneOf;
  assert.equal(byName.type, "string", "a bare name stays valid, so today's Governors and their requests are unchanged");
  assert.equal(described.type, "object");
  assert.deepEqual(described.required, ["kind"]);
  assert.notEqual(described.additionalProperties, false, "drivers may add fields later");
  assert.equal(described.properties.modes.items.type, "string");
  assert.equal(described.properties.secretFields.items.type, "string");
  assert.match(described.properties.secretFields.description, /names only/u);
});
