import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const openApi = JSON.parse(await readFile(
  new URL("../governor/v0/openapi.json", import.meta.url),
  "utf8",
));

test("signed-in tenant members can list and read runs and their events", () => {
  const list = openApi.paths["/api/v1/runs"].get;
  assert.deepEqual(list.security, [{ PortalAccessToken: [] }]);
  assert.ok(list.parameters.some((parameter) => parameter.$ref === "#/components/parameters/ActingUser"));
  for (const name of ["agent", "backend", "status", "role", "limit", "cursor"]) {
    assert.ok(list.parameters.some((parameter) => parameter.name === name));
  }
  assert.equal(
    list.responses["200"].content["application/json"].schema.$ref,
    "#/components/schemas/PortalRunList",
  );

  const detail = openApi.paths["/api/v1/runs/{run_id}"].get;
  assert.deepEqual(detail.security, [{ PortalAccessToken: [] }]);
  assert.equal(
    detail.responses["200"].content["application/json"].schema.$ref,
    "#/components/schemas/PortalRunDetail",
  );
  assert.ok(detail.responses["404"]);

  const events = openApi.paths["/api/v1/runs/{run_id}/events"].get;
  assert.deepEqual(events.security, [{ PortalAccessToken: [] }]);
  assert.equal(
    events.responses["200"].content["application/json"].schema.$ref,
    "#/components/schemas/PortalRunEventList",
  );
  assert.ok(events.responses["404"]);
});

test("privileged tenant users can request a neutral run stop without claiming revocation", () => {
  const stop = openApi.paths["/api/v1/runs/{run_id}/stop"].post;
  assert.deepEqual(stop.security, [{ PortalAccessToken: [] }]);
  assert.equal(
    stop.requestBody.content["application/json"].schema.$ref,
    "#/components/schemas/PortalRunStopRequest",
  );
  assert.ok(stop.responses["204"]);
  assert.ok(stop.responses["403"]);
  assert.ok(stop.responses["404"]);

  const request = openApi.components.schemas.PortalRunStopRequest;
  assert.deepEqual(request.required, ["reason"]);
  assert.equal(request.additionalProperties, false);
  assert.equal(request.properties.reason.minLength, 1);
  assert.equal(request.properties.reason.pattern, "\\S");
});

test("an enrolled backend reports neutral run status after it handles a stop", () => {
  const update = openApi.paths["/api/v1/governor/resources/{kind}/{resource_id}/status"].put;
  const choices = update.requestBody.content["application/json"].schema.anyOf;
  assert.ok(choices.some((choice) => choice.$ref === "#/components/schemas/RunStatusUpdate"));
  const run = openApi.components.schemas.RunStatusUpdate;
  assert.deepEqual(run.required, ["updateId", "resourceVersion", "status"]);
  assert.deepEqual(run.properties.status.required, ["observedGeneration", "conditions", "phase"]);
  assert.equal(run.properties.status.properties.finishedAt.format, "date-time");
});

test("portal run views are evolvable projections, not task input documents", () => {
  const schemas = openApi.components.schemas;
  for (const name of ["PortalRunSummary", "PortalRunDetail", "PortalRunEventList"]) {
    assert.notEqual(schemas[name].additionalProperties, false);
  }
  assert.equal(JSON.stringify(schemas.PortalRunDetail).includes('"inputs"'), false);
  assert.equal(schemas.PortalRunSummary.properties.inputs, undefined);
  assert.equal(schemas.PortalRunSummary.required.includes("roleRef"), false);
  assert.equal(schemas.PortalRunSummary.required.includes("startedBy"), false);
  assert.ok(schemas.PortalRunList.properties.nextCursor);

  const token = schemas.PortalRunDetail.allOf[1].properties.runToken;
  assert.deepEqual(token.required ?? [], []);
  const approval = schemas.PortalRunDetail.allOf[1].properties.approvals.items;
  assert.deepEqual(approval.required, ["state", "runId"]);
  assert.equal(approval.properties.href, undefined);

  const events = schemas.PortalRunEventList.properties.items.items;
  assert.equal(events.$ref, "#/components/schemas/PortalRunEvent");
  const eventText = JSON.stringify(schemas.PortalRunEvent);
  for (const privateField of ["outputRef", "policySnapshotRef", "tokenExchange", "tokenId", "issuer", "audience", "ref"]) {
    assert.equal(eventText.includes(`\"${privateField}\"`), false, `${privateField} is not a portal event field`);
  }
});

test("a run detail projects stop permission, linked connections, and confirmed state", () => {
  const detail = openApi.components.schemas.PortalRunDetail.allOf[1];
  assert.ok(detail.required.includes("canStop"));
  assert.ok(detail.required.includes("connections"));
  assert.equal(detail.properties.canStop.type, "boolean");
  assert.equal(detail.properties.connections.type, "array");
  assert.deepEqual(
    detail.properties.stop.required,
    ["state", "requestedBy", "reason", "requestedAt"],
  );
  assert.match(detail.properties.stop.properties.state.description, /stopping.*revoked/iu);
});

test("a backend-created test run derives its evidence identity from the stored request", () => {
  const operation = openApi.paths["/api/v1/governor/runs/{run_id}"].put;
  assert.deepEqual(
    operation.requestBody.content["application/json"].schema,
    { $ref: "#/components/schemas/BackendCreatedRunRequest" },
  );
  const request = openApi.components.schemas.BackendCreatedRunRequest;
  assert.equal(request.additionalProperties, false);
  assert.deepEqual(request.required, []);
  assert.deepEqual(request.properties, {});
  assert.deepEqual(
    openApi.components.schemas.PortalRunSummary.properties.startedBy.required,
    ["kind", "id"],
  );
});
