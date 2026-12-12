import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

const openApi = JSON.parse(
  await readFile(new URL("../governor/v0/openapi.json", import.meta.url), "utf8"),
);
const schemas = openApi.components.schemas;

test("a signed-in tenant owner starts an enrollment and receives a one-time code", () => {
  const operation = openApi.paths["/api/v1/enrollments"]?.post;
  assert.ok(operation, "POST /api/v1/enrollments exists");
  assert.equal(operation["x-hypershell-stability"], "internal");
  assert.deepEqual(operation.security, [{ PortalAccessToken: [] }]);
  assert.deepEqual(
    operation.parameters.map((parameter) => parameter.$ref),
    ["#/components/parameters/ActingUser"],
  );
  assert.equal(operation.requestBody, undefined, "the request carries nothing to trust");
  assert.match(operation.description, /owner/);
  assert.match(operation.description, /once/);
  assert.deepEqual(Object.keys(operation.responses).sort(), ["201", "403", "default"]);
  assert.equal(
    operation.responses["201"].content["application/json"].schema.$ref,
    "#/components/schemas/EnrollmentCreated",
  );

  const created = schemas.EnrollmentCreated;
  assert.notEqual(created.additionalProperties, false);
  assert.deepEqual([...created.required].sort(), ["code", "enrollmentId", "expiresAt"]);
});

test("a signed-in user reads an enrollment's status without its code", () => {
  const operation = openApi.paths["/api/v1/enrollments/{enrollment_id}"]?.get;
  assert.ok(operation, "GET /api/v1/enrollments/{enrollment_id} exists");
  assert.equal(operation["x-hypershell-stability"], "internal");
  assert.deepEqual(operation.security, [{ PortalAccessToken: [] }]);
  assert.deepEqual(
    operation.parameters.map((parameter) => parameter.$ref),
    ["#/components/parameters/EnrollmentId", "#/components/parameters/ActingUser"],
  );
  assert.deepEqual(Object.keys(operation.responses).sort(), ["200", "403", "404", "default"]);
  assert.equal(
    operation.responses["200"].content["application/json"].schema.$ref,
    "#/components/schemas/EnrollmentView",
  );

  const view = schemas.EnrollmentView;
  assert.notEqual(view.additionalProperties, false);
  assert.equal(view.properties.code, undefined, "the code is never returned again");
  assert.deepEqual([...view.required].sort(), ["enrollmentId", "expiresAt", "state"]);
  assert.equal(view.properties.state.type, "string");
  assert.equal(view.properties.state.enum, undefined, "state is an open value set");
  for (const known of ["pending", "expired", "registered", "online", "discovered"]) {
    assert.match(view.properties.state.description, new RegExp(known));
  }
  const backend = view.properties.backend;
  assert.notEqual(backend.additionalProperties, false);
  assert.deepEqual([...backend.required].sort(), ["id", "registeredAt"]);
  for (const field of ["lastHeartbeatAt", "inventoryReportedAt"]) {
    assert.equal(backend.properties[field].format, "date-time");
  }
});

test("the backend list reports each backend's last heartbeat beside the resource", () => {
  const list = schemas.BackendList;
  const heartbeats = list.properties.heartbeats;
  assert.ok(heartbeats, "BackendList.heartbeats exists");
  assert.equal(list.required.includes("heartbeats"), false, "heartbeats is optional");
  assert.equal(heartbeats.type, "array");
  assert.notEqual(heartbeats.items.additionalProperties, false);
  assert.deepEqual([...heartbeats.items.required].sort(), ["backendId", "lastHeartbeatAt"]);
  assert.equal(heartbeats.items.properties.lastHeartbeatAt.format, "date-time");
  assert.match(heartbeats.description, /heard from \(heartbeat or registration\)/,
    "re-registration also counts as being heard from");
  assert.equal(
    schemas.Backend.$ref ?? schemas.Backend.properties?.lastHeartbeatAt,
    schemas.Backend.$ref,
    "the shared Backend resource is unchanged",
  );
});

test("a heartbeat may say which Governor version and profile is running, and older Governors send nothing", () => {
  const operation = openApi.paths["/api/v1/governor/heartbeat"].put;
  assert.ok(operation.requestBody, "the heartbeat declares a body");
  assert.equal(operation.requestBody.required, false, "the body is optional, so older Governors stay valid");
  const request = schemas.HeartbeatRequest;
  assert.equal(operation.requestBody.content["application/json"].schema.$ref, "#/components/schemas/HeartbeatRequest");
  assert.equal(request.type, "object");
  assert.equal(request.required, undefined, "every field is optional");
  assert.notEqual(request.additionalProperties, false, "fields added later are ignored, not refused");
  assert.deepEqual(Object.keys(request.properties), [
    "governorVersion",
    "profile",
    "invokerPrincipal",
    "encryptionKeys",
    "connectionKinds",
    "connectionProvisionerNetwork",
  ]);
  assert.equal(request.properties.profile.enum, undefined, "profile is an open value set");
  assert.match(request.properties.profile.description, /discovery.*governance/u);
  assert.match(request.properties.invokerPrincipal.description, /start runs/u);
});

test("a backend keeps its instance identity separate from the principal that starts runs", async () => {
  const backend = JSON.parse(await readFile(new URL("../governor/v0/backend.schema.json", import.meta.url), "utf8"));
  const principal = backend.properties.spec.properties.invokerPrincipal;
  assert.equal(backend.properties.spec.required.includes("invokerPrincipal"), false, "older Governors have not reported it");
  assert.equal(principal.type, "string");
  assert.equal(principal.minLength, 1);
  assert.match(principal.description, /opaque/u);
  assert.match(principal.description, /start runs/u);
});

test("a heartbeat publishes the backend's connection keys as data, with an open algorithm and an opaque key name", () => {
  const key = schemas.HeartbeatRequest.properties.encryptionKeys.items;
  assert.deepEqual(key.required, ["keyId", "algorithm", "suites", "publicKeyJwk"]);
  assert.equal(key.properties.suites.items.enum, undefined, "suites are open names");
  assert.match(key.properties.suites.description, /RSA-OAEP-256\+A256GCM/u);
  assert.equal(key.additionalProperties, false, "nothing beside the declared public-key fields is published");
  assert.equal(key.properties.algorithm.const, undefined, "the algorithm is a named value, not a constant");
  assert.equal(key.properties.algorithm.enum, undefined, "the algorithm is an open value set");
  assert.match(key.properties.algorithm.description, /RSA-OAEP-256/u);
  const keyId = new RegExp(key.properties.keyId.pattern, "u");
  assert.ok(keyId.test("0b9c1f6e-7a2d-4c35-9e8f-1a2b3c4d5e6f"));
  for (const leaking of [
    "arn:aws:kms:us-east-1:123456789012:key/0b9c1f6e-7a2d-4c35-9e8f-1a2b3c4d5e6f",
    "123456789012/key",
    "key id",
    "",
  ]) {
    assert.equal(keyId.test(leaking), false, `${leaking} is not an opaque key name`);
  }
  assert.equal(
    schemas.HeartbeatRequest.properties.connectionKinds.items.$ref,
    "./backend.schema.json#/properties/spec/properties/capabilities/properties/connectionKinds/items",
  );
  const provisionerNetwork = schemas.HeartbeatRequest.properties.connectionProvisionerNetwork;
  assert.equal(provisionerNetwork.type, "string");
  assert.equal(provisionerNetwork.enum, undefined, "the network capability is an open value set");
  assert.match(provisionerNetwork.description, /open.*no-route.*no-route-with-dns-firewall/u);
});

test("the backend list reports what each backend's Governor last said about its version and profile", () => {
  const items = schemas.BackendList.properties.heartbeats.items;
  assert.deepEqual([...items.required].sort(), ["backendId", "lastHeartbeatAt"], "both stay optional");
  assert.equal(items.properties.governorVersion.type, "string");
  assert.equal(items.properties.profile.type, "string");
  assert.equal(items.properties.profile.enum, undefined, "profile is an open value set");
});

test("a backend's capabilities may name the driver its Governor runs, as registration reports it", async () => {
  const backend = JSON.parse(await readFile(new URL("../governor/v0/backend.schema.json", import.meta.url), "utf8"));
  const capabilities = backend.properties.spec.properties.capabilities;
  assert.equal(capabilities.required.includes("driver"), false, "driver is optional, for Governors that don't send it");
  const driver = capabilities.properties.driver;
  assert.equal(driver.type, "object");
  assert.deepEqual(driver.required, ["kind"]);
  assert.deepEqual(Object.keys(driver.properties), ["kind", "version", "interfaceVersion"]);
  assert.equal(driver.properties.kind.enum, undefined, "kind is an open value set");
});

test("a backend publishes only public encryption keys, with the algorithm open and the RSA rule tied to its algorithm", async () => {
  const contract = new URL("../governor/v0/", import.meta.url);
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, validateFormats: false });
  for (const entry of (await readdir(contract)).filter((name) => name.endsWith(".schema.json"))) {
    ajv.addSchema(JSON.parse(await readFile(new URL(entry, contract), "utf8")));
  }
  const validate = ajv.getSchema("backend.schema.json");
  const backend = JSON.parse(await readFile(new URL("backend.schema.json", contract), "utf8"));
  const keys = backend.properties.spec.properties.encryptionKeys;
  assert.deepEqual([...keys.items.required].sort(), ["algorithm", "keyId", "publicKeyJwk"]);
  assert.equal(keys.items.properties.algorithm.const, undefined, "the algorithm is a named value, not a constant");
  assert.equal(keys.items.properties.algorithm.enum, undefined, "the algorithm is an open value set");
  assert.match(keys.items.properties.algorithm.description, /RSA-OAEP-256/u);
  assert.match(keys.items.properties.algorithm.description, /ignore/u, "readers skip a key they do not know");
  assert.ok(backend.properties.spec.properties.capabilities.properties.connectionKinds);
  assert.ok(backend.properties.spec.properties.capabilities.properties.connectionProvisionerNetwork);

  const example = JSON.parse(await readFile(new URL("examples/backend.valid.json", contract), "utf8"));
  const withKeys = (encryptionKeys) => ({ ...example, spec: { ...example.spec, encryptionKeys } });
  const rsa = { keyId: "key-1", algorithm: "RSA-OAEP-256", suites: ["RSA-OAEP-256+A256GCM"], publicKeyJwk: { kty: "RSA", n: "modulus", e: "AQAB" } };
  assert.equal(validate(withKeys([rsa])), true, JSON.stringify(validate.errors));
  // A key for an algorithm added later is a valid document: no new contract version is needed for it.
  assert.equal(validate(withKeys([rsa, {
    keyId: "key-2",
    algorithm: "A-LATER-ALGORITHM",
    suites: ["A-LATER-SUITE"],
    publicKeyJwk: { kty: "LATER", pub: "value" },
  }])), true, JSON.stringify(validate.errors));
  // The RSA rule still holds for RSA keys: exactly the public members, never a private one.
  for (const publicKeyJwk of [
    { ...rsa.publicKeyJwk, d: "private" },
    { ...rsa.publicKeyJwk, p: "prime" },
    { kty: "RSA", n: "modulus" },
    { kty: "EC", n: "modulus", e: "AQAB" },
    { ...rsa.publicKeyJwk, alg: "RSA-OAEP-256" },
  ]) {
    assert.equal(validate(withKeys([{ ...rsa, publicKeyJwk }])), false, JSON.stringify(publicKeyJwk));
  }
  // Whatever the algorithm, nothing beside the declared key fields is published.
  assert.equal(validate(withKeys([{ ...rsa, privateKey: "x" }])), false);
  assert.equal(validate(withKeys([{ keyId: "key-3", algorithm: "A-LATER-ALGORITHM", publicKeyJwk: { kty: "LATER" }, secret: "x" }])), false);
  assert.equal(validate(withKeys([{ keyId: "key-3", algorithm: "", publicKeyJwk: { kty: "LATER" } }])), false);
});
