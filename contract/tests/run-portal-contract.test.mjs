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
  for (const name of ["agent", "backend", "status", "person"]) {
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

test("portal run views are evolvable projections, not task input documents", () => {
  const schemas = openApi.components.schemas;
  for (const name of ["PortalRunSummary", "PortalRunDetail", "PortalRunEventList"]) {
    assert.notEqual(schemas[name].additionalProperties, false);
  }
  assert.equal(JSON.stringify(schemas.PortalRunDetail).includes('"inputs"'), false);
  assert.equal(schemas.PortalRunSummary.properties.inputs, undefined);
});
