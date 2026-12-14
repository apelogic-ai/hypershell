import assert from "node:assert/strict";
import { constants, createCipheriv, createDecipheriv, createPrivateKey, privateDecrypt } from "node:crypto";
import { readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";
import canonicalize from "canonicalize";

// A connection is a named instance of a system's credential, bound to agents by id. Several can exist per system.
const contract = new URL("../governor/v0/", import.meta.url);
const readJson = async (path) => JSON.parse(await readFile(new URL(path, contract), "utf8"));
const openApi = await readJson("openapi.json");
const schemas = openApi.components.schemas;
// The limits and suite parameters both sides read, and one worked example of an encrypted value.
const limits = await readJson("connection-value.json");
const vector = await readJson("vectors/connection-value/suite-a.json");
const vector_ = vector;
const delegatedVector = await readJson("vectors/connection-value/suite-a-delegated.json");
const parametersVector = await readJson("vectors/connection-value/suite-a-parameters.json");
const scopesVector = await readJson("vectors/connection-value/suite-a-scopes.json");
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
  for (const connectionKind of ["", "Example", "example system", "-example", "example-", "x".repeat(33)]) {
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

test("an admin chooses a connection's scopes in either mode, with no count limit", async () => {
  const validate = await validator("connection.schema.json");
  const example = await readJson("examples/connection.valid.json");
  const withScopes = (mode, requestedScopes) => ({
    ...example,
    spec: { ...example.spec, authorization: { mode, ...(mode === "delegated" ? { subjectRef: "user-1" } : {}), requestedScopes } },
  });
  for (const mode of ["service", "delegated"]) {
    for (const scopes of [[], ["read:items"], ["read:items", "write:items", "offline_access"], Array.from({ length: 64 }, (_, index) => `scope:${index}`)]) {
      assert.equal(validate(withScopes(mode, scopes)), true, `${mode} ${JSON.stringify(scopes)}: ${JSON.stringify(validate.errors)}`);
    }
    assert.equal(validate(withScopes(mode, ["read:items", "read:items"])), false, `${mode}: a scope listed twice is refused`);
  }
  // The API and the backend check the rest of the syntax, as the contract says.
  const connection = await readJson("connection.schema.json");
  assert.match(connection.properties.spec.properties.authorization.properties.requestedScopes.description,
    /chosen by the admin.*printable ASCII without spaces, listed once/su);
});

test("a delegated connection's identity checks are the admin's settings, each on unless turned off", async () => {
  const validate = await validator("connection.schema.json");
  const example = await readJson("examples/connection.valid.json");
  const withChecks = (identityChecks) => ({
    ...example,
    spec: { ...example.spec, authorization: { mode: "delegated", subjectRef: "user-1", identityChecks } },
  });
  for (const checks of [{}, { sameAsSignIn: false }, { accountEmail: false, sameAsSignIn: false, verifiedSignInEmail: false }]) {
    assert.equal(validate(withChecks(checks)), true, `${JSON.stringify(checks)}: ${JSON.stringify(validate.errors)}`);
  }
  // Only these three checks, each true or false.
  for (const checks of [{ sameAsSignIn: "no" }, { skipEverything: true }, false]) {
    assert.equal(validate(withChecks(checks)), false, `${JSON.stringify(checks)} is refused`);
  }
  const connection = await readJson("connection.schema.json");
  assert.match(connection.properties.spec.properties.authorization.properties.identityChecks.description,
    /on unless the admin set it to false/u);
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
      authorizationCallbackUrl: "https://identity.example.test/oauth/callback/provider-1",
      targetRef: "target/opaque",
    },
  }), true, JSON.stringify(validate.errors));
  assert.match(status.properties.authorizationCallbackUrl.description, /non-secret HTTPS callback URL/u);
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
  assert.deepEqual([...encrypted.required].sort(), ["ciphertext", "format", "issuedAt", "nonce", "recipients", "suite", "version"]);
  assert.deepEqual(encrypted.properties.format, { type: "string", const: "encrypted" });
  assert.deepEqual(encrypted.properties.version, { type: "integer", const: 2 });
  assert.equal(encrypted.properties.suite.const, undefined, "the suite is a named value, not a constant");
  assert.equal(encrypted.properties.suite.enum, undefined, "the suite is an open value set");
  assert.equal(encrypted.properties.recipients.items.additionalProperties, false);
  assert.equal(request.properties.name.pattern, SLUG_PATTERN);
  assert.equal(request.properties.connectionKind.pattern, request.properties.name.pattern,
    "systems and connection names use the same slug shape");

  const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: false });
  const validate = ajv.compile({ ...request, $defs: undefined });
  const body = { backendId: "b1", connectionKind: "example-system", name: "triage", authorization: { mode: "service" } };
  assert.equal(validate(body), true, JSON.stringify(validate.errors));
  const withEncryptedValue = {
    ...body,
    encryptedValue: vector.encryptedValue,
  };
  assert.equal(validate(withEncryptedValue), true, JSON.stringify(validate.errors));
  // The first format, one RSA ciphertext of the whole value, is no longer a valid request.
  assert.equal(validate({
    ...body,
    encryptedValue: { format: "encrypted", keyId: "key-1", algorithm: "RSA-OAEP-256", ciphertext: "opaque-ciphertext" },
  }), false);
  for (const change of [
    (value) => { value.version = 1; },
    (value) => { delete value.suite; },
    (value) => { delete value.issuedAt; },
    (value) => { value.issuedAt = "1796850000"; },
    (value) => { value.issuedAt = 1796850000.5; },
    (value) => { value.issuedAt = -1; },
    (value) => { value.recipients = []; },
    (value) => { value.recipients[0].privateKey = "x"; },
    (value) => { value.nonce = "not base64url!"; },
    (value) => { value.ciphertext = "A".repeat(encrypted.properties.ciphertext.maxLength + 1); },
  ]) {
    const value = structuredClone(vector.encryptedValue);
    change(value);
    assert.equal(validate({ ...body, encryptedValue: value }), false);
  }
  for (const field of ["secret", "apiToken", "value", "credentialRef", "clientSecret"]) {
    assert.equal(validate({ ...body, [field]: "x" }), false, `${field} is refused`);
  }
  assert.equal(validate({ ...withEncryptedValue, encryptedValue: { ...withEncryptedValue.encryptedValue, plaintext: "x" } }), false);
  for (const connectionKind of ["", "Example", "example system", "-example", "example-", "x".repeat(33)]) {
    assert.equal(validate({ ...body, connectionKind }), false, `system ${JSON.stringify(connectionKind)} is refused`);
  }
  assert.equal(validate({ ...body, authorization: { mode: "service", subjectRef: "user-1" } }), false,
    "a service connection never names a user");
  assert.equal(validate({ ...body, authorization: { mode: "delegated" } }), false, "a delegated one always does");
  assert.equal(validate({ ...body, authorization: { mode: "delegated", subjectRef: "user-1" } }), true);
  // Parameters are short printable text by plain names: never an object, a number, a line break or a long value.
  assert.equal(validate({ ...body, parameters: { siteId: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b", label: "main site" } }), true, JSON.stringify(validate.errors));
  for (const parameters of [
    { siteId: 7 },
    { siteId: "" },
    { siteId: { nested: "x" } },
    { siteId: "line\nbreak" },
    { siteId: "x".repeat(257) },
    { "site-id": "x" },
    { "1site": "x" },
    Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`p${index}`, "x"])),
    ["siteId"],
  ]) {
    assert.equal(validate({ ...body, parameters }), false, `parameters ${JSON.stringify(parameters).slice(0, 40)} are refused`);
  }
});

test("the size limit is one contract number, and the schema's ciphertext limit follows from it", () => {
  const suite = limits.suites["RSA-OAEP-256+A256GCM"];
  assert.equal(limits.maxPlaintextBytes, 16384);
  // A value waits at most one five-minute renewal before its backend sees it; the window covers three of them
  // and more. The tolerance is how far a device's clock may run ahead.
  assert.equal(limits.freshnessSeconds, 1200);
  assert.equal(limits.clockToleranceSeconds, 120);
  assert.deepEqual(suite, { recipientAlgorithms: ["RSA-OAEP-256"], dataKeyBytes: 32, nonceBytes: 12, tagBytes: 16 });
  const encodedLength = (bytes) => Math.ceil((bytes * 4) / 3);
  assert.equal(
    schemas.ConnectionCreateRequest.properties.encryptedValue.properties.ciphertext.maxLength,
    encodedLength(limits.maxPlaintextBytes + suite.tagBytes),
  );
});

for (const [label, vector] of [["service", vector_], ["delegated", delegatedVector], ["parameters", parametersVector], ["scopes", scopesVector]]) {
  test(`the shared ${label} vector decrypts to its plaintext only with its own binding, and re-encrypts to the same bytes`, () => {
    const delegated = label === "delegated" || label === "scopes";
    const suite = limits.suites[vector.encryptedValue.suite];
    const decode = (value) => Buffer.from(value, "base64url");
    const [recipient] = vector.encryptedValue.recipients;
    assert.equal(vector.authenticatedData, canonicalize(vector.binding));
    // The user is bound exactly when the connection is delegated, and never otherwise.
    assert.deepEqual(
      Object.keys(vector.binding).sort(),
      ["backendId", "connectionKind", "issuedAt", "keyIds", "mode", "name", ...(label === "parameters" || label === "scopes" ? ["parameters"] : []), ...(label === "scopes" ? ["scopes"] : []), ...(delegated ? ["subjectRef"] : []), "suite", "version"],
    );
    assert.equal(vector.binding.mode, delegated ? "delegated" : "service");
    assert.equal(vector.binding.version, vector.encryptedValue.version);
    assert.equal(vector.binding.issuedAt, vector.encryptedValue.issuedAt);
    assert.deepEqual(vector.binding.keyIds, vector.encryptedValue.recipients.map((entry) => entry.keyId));
    assert.equal(vector.binding.suite, vector.encryptedValue.suite);

    const privateKey = createPrivateKey(readFileSync(new URL(`vectors/connection-value/${vector.privateKeyFile}`, contract)));
    const dataKey = privateDecrypt(
      { key: privateKey, oaepHash: "sha256", padding: constants.RSA_PKCS1_OAEP_PADDING },
      decode(recipient.encapsulation),
    );
    assert.equal(dataKey.length, suite.dataKeyBytes);
    assert.equal(dataKey.toString("base64url"), vector.dataKey);
    assert.equal(decode(vector.encryptedValue.nonce).length, suite.nonceBytes);
    assert.equal(decode(recipient.encapsulation).length, decode(vector.publicKey.publicKeyJwk.n).length);

    const open = (authenticatedData, ciphertext = decode(vector.encryptedValue.ciphertext)) => {
      const decipher = createDecipheriv("aes-256-gcm", dataKey, decode(vector.encryptedValue.nonce));
      decipher.setAAD(Buffer.from(authenticatedData, "utf8"));
      decipher.setAuthTag(ciphertext.subarray(ciphertext.length - suite.tagBytes));
      return Buffer.concat([decipher.update(ciphertext.subarray(0, ciphertext.length - suite.tagBytes)), decipher.final()]).toString("utf8");
    };
    assert.equal(open(vector.authenticatedData), vector.plaintext);
    assert.ok(Buffer.byteLength(vector.plaintext) <= limits.maxPlaintextBytes);

    // Another backend, system, name, mode, key name, suite or format version, or another time of encryption: the
    // tag does not verify. So a value cannot be moved to another slot, and its issuedAt cannot be made newer.
    for (const [member, other] of [
      ["backendId", "backend-other"],
      ["connectionKind", "other-system"],
      ["name", "other-connection"],
      ["mode", delegated ? "service" : "delegated"],
      ["keyIds", ["other-key"]],
      ["suite", "A-LATER-SUITE"],
      ["version", 3],
      ["issuedAt", vector.binding.issuedAt + 1],
    ]) {
      assert.throws(() => open(canonicalize({ ...vector.binding, [member]: other })), `${member} is bound`);
    }
    if (delegated) {
      // A value one person submitted cannot be opened under another person's connection in the same slot, nor
      // with the user left out.
      assert.throws(() => open(canonicalize({ ...vector.binding, subjectRef: "another-user" })));
      const { subjectRef: _subject, ...withoutSubject } = vector.binding;
      assert.throws(() => open(canonicalize(withoutSubject)));
    } else {
      // A service value does not open when a user is added to its binding.
      assert.throws(() => open(canonicalize({ ...vector.binding, subjectRef: "a-user" })));
    }
    if (label === "scopes") {
      // The admin's scopes are bound as a list in order: another, a reordered, an empty list, or none fails.
      assert.throws(() => open(canonicalize({ ...vector.binding, scopes: [...vector.binding.scopes, "delete:items"] })));
      assert.throws(() => open(canonicalize({ ...vector.binding, scopes: [...vector.binding.scopes].reverse() })));
      assert.throws(() => open(canonicalize({ ...vector.binding, scopes: [] })));
      const { scopes: _scopes, ...withoutScopes } = vector.binding;
      assert.throws(() => open(canonicalize(withoutScopes)));
    }
    if (label === "parameters") {
      // The connection's parameters are bound: another site, one left out, one added, or none at all fails.
      assert.throws(() => open(canonicalize({ ...vector.binding, parameters: { ...vector.binding.parameters, siteId: "another-site" } })));
      assert.throws(() => open(canonicalize({ ...vector.binding, parameters: { siteId: vector.binding.parameters.siteId } })));
      assert.throws(() => open(canonicalize({ ...vector.binding, parameters: { ...vector.binding.parameters, extra: "x" } })));
      const { parameters: _parameters, ...withoutParameters } = vector.binding;
      assert.throws(() => open(canonicalize(withoutParameters)));
      // Canonical JSON orders the members, so the order they were written in does not matter.
      assert.equal(
        canonicalize({ ...vector.binding, parameters: Object.fromEntries(Object.entries(vector.binding.parameters).reverse()) }),
        vector.authenticatedData,
      );
    } else {
      // A value made without parameters does not open under a connection that has them.
      assert.throws(() => open(canonicalize({ ...vector.binding, parameters: { siteId: "a-site" } })));
    }
    // One changed bit of the ciphertext is refused too.
    const tampered = decode(vector.encryptedValue.ciphertext);
    tampered[0] ^= 1;
    assert.throws(() => open(vector.authenticatedData, tampered));

    const cipher = createCipheriv("aes-256-gcm", dataKey, decode(vector.encryptedValue.nonce));
    cipher.setAAD(Buffer.from(vector.authenticatedData, "utf8"));
    const again = Buffer.concat([cipher.update(vector.plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
    assert.equal(again.toString("base64url"), vector.encryptedValue.ciphertext);
  });
}

test("the delegated vector's free-text members exercise canonical escaping", () => {
  const text = delegatedVector.authenticatedData;
  assert.ok(text.includes(String.raw`\"Zürich\"`), "a quote is escaped");
  assert.ok(text.includes(String.raw`\\`), "a backslash is escaped");
  assert.ok(text.includes(String.raw`\u0007`), "a control character is escaped");
  assert.ok(text.includes("漢字") && text.includes("🔑"), "other characters stay as UTF-8");
  assert.equal(Buffer.from(delegatedVector.publicKey.publicKeyJwk.n, "base64url").length * 8, 4096);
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
    [
      "#/components/schemas/StatusUpdate",
      "#/components/schemas/ConnectionStatusUpdate",
      "#/components/schemas/AuthorizationRequestStatusUpdate",
      "#/components/schemas/RunRequestStatusUpdate",
      "#/components/schemas/RunStatusUpdate",
    ],
    "the shared status operation includes each resource-specific result",
  );
  const update = schemas.ConnectionStatusUpdate;
  assert.equal(update.additionalProperties, false);
  assert.deepEqual([...update.required].sort(), ["resourceVersion", "status", "updateId"]);
  assert.ok(update.properties.status.properties.credentialProviderRef);
  assert.ok(update.properties.status.properties.targetRef);
  assert.deepEqual(update.properties.status.allOf, [{
    if: { properties: { phase: {
      enum: ["Active", "AwaitingAuthorization"],
      description: "Strict because only phases with provisioned backend references may require those references.",
    } }, required: ["phase"] },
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
    ["delete", "/api/v1/connections/{connection_id}", "202"],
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
  const tools = described.properties.tools;
  assert.equal(tools.type, "array");
  assert.deepEqual(tools.items.required, ["name", "action"]);
  assert.equal(tools.items.additionalProperties, false);
  assert.deepEqual(tools.items.properties.action.enum, ["read", "write", "delete"]);
  assert.match(tools.description, /unlisted.*high privilege/iu);
});

test("delegated authorization uses a backend declaration, PKCE S256 and a strict encrypted handoff", () => {
  const kinds = schemas.RegistrationRequest.properties.capabilities.properties.connectionKinds;
  const described = kinds.items.oneOf[1];
  const authorization = described.properties.delegatedAuthorization;
  const apiOwned = authorization.oneOf.find((candidate) => candidate.properties?.authorizationEndpoint);
  assert.equal(apiOwned.additionalProperties, false);
  assert.deepEqual([...apiOwned.required].sort(), ["authorizationEndpoint", "clientIdParameter", "scopes"]);
  assert.equal(apiOwned.properties.authorizationEndpoint.format, "uri");
  assert.equal(apiOwned.properties.clientIdParameter.pattern, "^[A-Za-z][A-Za-z0-9]{0,31}$");
  assert.equal(apiOwned.properties.scopes.uniqueItems, true);
  assert.equal(apiOwned.properties.queryParameters.additionalProperties.type, "string");

  const start = openApi.paths["/api/v1/connections/{connection_id}/authorization-requests"].post;
  assert.deepEqual(start.security, [{ PortalAccessToken: [] }]);
  assert.ok(start.parameters.some((parameter) => parameter.$ref === "#/components/parameters/ActingUser"));
  assert.ok(start.parameters.some((parameter) => parameter.$ref === "#/components/parameters/IdempotencyKey"));
  assert.equal(start.responses["201"].content["application/json"].schema.$ref,
    "#/components/schemas/AuthorizationRequestAccepted");
  assert.match(start.description, /S256/u);

  const accepted = schemas.AuthorizationRequestAccepted;
  assert.equal(accepted.additionalProperties, false);
  assert.deepEqual([...accepted.required].sort(), ["authorizationRequestId", "expiresAt", "resourceVersion"]);
  assert.equal(accepted.properties.authorizationUrl.format, "uri");

  const callback = openApi.paths["/api/v1/oauth/callback"].get;
  assert.deepEqual(callback.security, [{ AuthorizationState: [] }]);
  assert.ok(callback.parameters.some((parameter) => parameter.$ref === "#/components/parameters/AuthorizationCode"));
  assert.ok(callback.parameters.some((parameter) => parameter.$ref === "#/components/parameters/AuthorizationError"));
  assert.equal(openApi.components.parameters.AuthorizationCode.required, false);
  assert.equal(openApi.components.parameters.AuthorizationError.required, false);
  assert.ok(callback.responses["303"]);
  assert.match(callback.description, /HyperShell API.*one-time confirmation/su);

  const confirm = openApi.paths[
    "/api/v1/connections/{connection_id}/authorization-requests/{authorization_request_id}:confirm"
  ].post;
  assert.deepEqual(confirm.security, [{ PortalAccessToken: [] }]);
  assert.ok(confirm.parameters.some((parameter) => parameter.$ref === "#/components/parameters/ActingUser"));
  assert.equal(confirm.requestBody.content["application/json"].schema.$ref,
    "#/components/schemas/AuthorizationRequestConfirmRequest");
  const apiConfirmation = schemas.AuthorizationRequestConfirmRequest.oneOf.find((candidate) =>
    candidate.required?.includes("confirmationToken")
  );
  assert.equal(apiConfirmation.additionalProperties, false);
  assert.deepEqual(apiConfirmation.required, ["confirmationToken"]);

  const resolve = openApi.paths["/api/v1/governor/connections/{connection_id}/authorization-code:resolve"].post;
  assert.equal(resolve.responses["200"].content["application/json"].schema.$ref,
    "#/components/schemas/AuthorizationCodeResolveResponse");
  const request = schemas.AuthorizationCodeResolveRequest;
  assert.equal(request.additionalProperties, false);
  assert.deepEqual([...request.required].sort(), ["authorizationRequestId", "resourceVersion"]);
  const response = schemas.AuthorizationCodeResolveResponse;
  assert.equal(response.additionalProperties, false);
  assert.deepEqual([...response.required].sort(), [
    "authorizationCode", "authorizationRequestId", "connectionId", "pkceVerifier", "subjectRef",
  ]);
  assert.equal(response.properties.authorizationCode.$ref, "#/components/schemas/EncryptedAuthorizationMaterial");
  assert.equal(response.properties.pkceVerifier.$ref, "#/components/schemas/EncryptedAuthorizationMaterial");
  assert.equal(schemas.EncryptedAuthorizationMaterial.$ref,
    "#/components/schemas/ConnectionCreateRequest/properties/encryptedValue");
  assert.equal(schemas.AuthorizationRequest.$ref, "./authorization-request.schema.json");
});

test("a vault backend owns delegated consent without exposing tokens to HyperShell", async () => {
  const kinds = schemas.RegistrationRequest.properties.capabilities.properties.connectionKinds;
  const authorization = kinds.items.oneOf[1].properties.delegatedAuthorization;
  const backendOwned = authorization.oneOf.find((candidate) =>
    candidate.properties?.owner?.const === "backend"
  );
  assert.ok(backendOwned, "the declaration has a neutral backend-owned consent variant");
  assert.equal(backendOwned.additionalProperties, false);
  assert.deepEqual([...backendOwned.required].sort(), ["owner", "scopes"]);
  assert.equal(backendOwned.properties.scopes.uniqueItems, true);
  // The known systems come from the system-name guard's list, so this test names none itself.
  const systems = Object.keys(JSON.parse(readFileSync(new URL("fixtures/system-name-baseline.json", import.meta.url), "utf8")));
  const implementations = new RegExp([...systems, "agentcore"].join("|"), "giu");
  assert.ok(systems.length > 0);
  assert.equal(JSON.stringify(backendOwned), JSON.stringify(backendOwned).replace(implementations, ""),
    "the bridge is not tied to a system or backend implementation");

  const request = await readJson("authorization-request.schema.json");
  assert.equal(request.properties.spec.properties.consentOwner.const, "backend");
  assert.equal(request.properties.spec.properties.subjectEmail.type, "string");
  assert.match(request.properties.spec.properties.subjectEmail.description, /provider-verified.*sameAsSignIn/su);
  const backendSubject = request.properties.spec.allOf.find((candidate) =>
    candidate.if?.properties?.consentOwner?.const === "backend"
  );
  // The verified subject email goes only to backend-owned consent, and only while the admin keeps the comparison.
  assert.ok(backendSubject);
  assert.equal(backendSubject.then, undefined);
  assert.deepEqual(backendSubject.else, {
    allOf: [{ not: { required: ["subjectEmail"] } }, { not: { required: ["identityChecks"] } }],
  });
  // The backend holds consent to exactly the checks applied, all three named.
  const checks = request.properties.spec.properties.identityChecks;
  assert.equal(checks.additionalProperties, false);
  assert.deepEqual([...checks.required].sort(), ["accountEmail", "sameAsSignIn", "verifiedSignInEmail"]);
  const status = request.properties.status.allOf[1].properties;
  assert.equal(status.authorizationUrl.format, "uri");
  assert.equal(status.sessionUri.type, "string");
  assert.match(status.sessionUri.description, /opaque/u);
  assert.match(status.sessionUri.description, /never by the subject read/u);
  assert.doesNotMatch(JSON.stringify(status), /access.?token|refresh.?token|authorization.?code/iu);

  const requestPath = "/api/v1/connections/{connection_id}/authorization-requests/{authorization_request_id}";
  const read = openApi.paths[requestPath]?.get;
  assert.ok(read, "the returning browser can read its own authorization request");
  assert.deepEqual(read.security, [{ PortalAccessToken: [] }]);
  assert.ok(read.parameters.some((parameter) => parameter.$ref === "#/components/parameters/ActingUser"));
  assert.equal(read.responses["200"].content["application/json"].schema.$ref,
    "#/components/schemas/AuthorizationRequest");

  const confirm = schemas.AuthorizationRequestConfirmRequest;
  const backendConfirmation = confirm.oneOf.find((candidate) => candidate.required?.includes("sessionUri"));
  assert.ok(backendConfirmation, "backend consent confirmation requires the returned consent session");
  assert.equal(backendConfirmation.additionalProperties, false);
  assert.deepEqual(backendConfirmation.required, ["sessionUri"]);

  const statusUpdate = schemas.AuthorizationRequestStatusUpdate;
  assert.equal(statusUpdate.additionalProperties, false);
  assert.deepEqual([...statusUpdate.required].sort(), ["resourceVersion", "status", "updateId"]);
  assert.deepEqual([...statusUpdate.properties.status.required].sort(), [
    "authorizationUrl", "conditions", "observedGeneration", "phase", "sessionUri",
  ]);
  assert.equal(statusUpdate.properties.status.properties.phase.const, "AwaitingConfirmation");
  assert.doesNotMatch(JSON.stringify(statusUpdate), /access.?token|refresh.?token|authorization.?code/iu);
});
