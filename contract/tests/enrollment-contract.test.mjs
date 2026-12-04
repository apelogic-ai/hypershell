import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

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
