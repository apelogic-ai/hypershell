import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import {
  canonicalizeAuthority,
  validateAuthorityResource,
} from "../validate-authority.mjs";
import { createHash, createPrivateKey, sign } from "node:crypto";

const contract = new URL("../governor/v0/", import.meta.url);
const vectors = new URL("../governor/v0/vectors/authority/", import.meta.url);

async function readJson(url) {
  return JSON.parse(await readFile(url, "utf8"));
}

async function validator(schema) {
  const ajv = new Ajv2020({
    allErrors: true,
    strict: true,
    strictRequired: false,
    validateFormats: false,
  });
  for (const entry of (await readdir(contract)).filter((name) => name.endsWith(".schema.json"))) {
    ajv.addSchema(await readJson(new URL(entry, contract)));
  }
  const validate = ajv.getSchema(schema);
  assert.ok(validate, `${schema} is registered`);
  return validate;
}

const example = (name) => readJson(new URL(`examples/${name}`, contract));
const openApi = await readJson(new URL("openapi.json", contract));
const vectorPublicKeys = await readJson(new URL("public-keys.json", vectors));

test("a held-run report refuses task content and undeclared fields at the top level", async () => {
  const validate = await validator("held-run-report.schema.json");
  const report = await example("held-run-report.valid.json");
  assert.equal(validate(report), true, JSON.stringify(validate.errors));

  for (const field of ["task", "inputs", "prompt", "messages", "tenantRef", "backendRef", "channel", "metadata"]) {
    assert.equal(
      validate({ ...report, [field]: "anything" }),
      false,
      `${field} must be refused`,
    );
  }
});

test("a held-run report refuses content hidden in its nested objects", async () => {
  const validate = await validator("held-run-report.schema.json");
  const report = await example("held-run-report.valid.json");

  assert.equal(validate({ ...report, agentRef: { ...report.agentRef, task: "text" } }), false);
  assert.equal(validate({ ...report, caller: { ...report.caller, inputs: { text: "x" } } }), false);
  const [difference] = report.differences;
  assert.equal(
    validate({ ...report, differences: [{ ...difference, inputs: "text" }] }),
    false,
  );
  assert.equal(
    validate({
      ...report,
      differences: [{ ...difference, grant: { ...difference.grant, note: "text" } }],
    }),
    false,
  );
});

test("a held-run report keeps parameter names, units, values and classifications open", async () => {
  const validate = await validator("held-run-report.schema.json");
  const report = await example("held-run-report.valid.json");
  const evolved = {
    ...report,
    caller: { principal: "user-7", harness: "any-harness" },
    differences: [{
      parameter: "x-new-parameter",
      requested: { kind: "quantity", value: "3", unit: "x-new-unit" },
      allowed: { kind: "quantity", value: "1", unit: "x-new-unit" },
      ceiling: { kind: "quantity", value: "5", unit: "x-new-unit" },
      classification: "x-new-classification",
      approvers: ["user-7"],
      grant: { kind: "quantity", value: "3", unit: "x-new-unit" },
    }],
  };
  assert.equal(validate(evolved), true, JSON.stringify(validate.errors));
});

test("held-run report digests and value kinds are checked for shape", async () => {
  const validate = await validator("held-run-report.schema.json");
  const report = await example("held-run-report.valid.json");
  const [difference] = report.differences;

  for (const requestDigest of [
    `sha256:${"A".repeat(64)}`,
    `sha256:${"a".repeat(63)}`,
    `sha512:${"a".repeat(64)}`,
    "a".repeat(64),
  ]) {
    assert.equal(validate({ ...report, requestDigest }), false, requestDigest);
  }
  assert.equal(
    validate({
      ...report,
      differences: [{ ...difference, requested: { kind: "range", value: "1" } }],
    }),
    false,
  );
  assert.equal(
    validate({
      ...report,
      differences: [{
        ...difference,
        requested: { kind: "quantity", value: "1e3", unit: "USD" },
      }],
    }),
    false,
  );
  assert.equal(
    validate({
      ...report,
      differences: [{ ...difference, requested: { kind: "set", values: ["a", "a"] } }],
    }),
    false,
  );
});

test("a held run lists at least one approvable difference with a grant and named approvers", async () => {
  const validate = await validator("held-run-report.schema.json");
  const report = await example("held-run-report.valid.json");
  const [difference] = report.differences;
  const { grant: _grant, ...withoutGrant } = difference;

  assert.equal(validate({ ...report, differences: [] }), false, "no differences");
  assert.equal(validate({ ...report, differences: [withoutGrant] }), false, "no grant");
  assert.equal(
    validate({ ...report, differences: [{ ...difference, approvers: [] }] }),
    false,
    "no approvers",
  );
  assert.equal(
    validate({ ...report, differences: [{ ...difference, approvers: ["user-2", "user-2"] }] }),
    false,
    "repeated approver",
  );
  const schema = await readJson(new URL("held-run-report.schema.json", contract));
  assert.match(
    schema.$defs.difference.properties.classification.description,
    /approvable, aboveCeiling/,
  );
});

test("the Governor reports a held run idempotently by run ID", () => {
  const operation = openApi.paths["/api/v1/governor/runs/{run_id}/hold"]?.put;
  assert.ok(operation, "PUT /api/v1/governor/runs/{run_id}/hold exists");
  assert.equal(operation["x-hypershell-stability"], "internal");
  assert.deepEqual(
    operation.parameters.map((parameter) => parameter.$ref).sort(),
    ["#/components/parameters/RunId", "#/components/parameters/XRequestId"],
  );
  assert.deepEqual(operation.security, [{
    GovernorCredential: [],
    GovernorSession: [],
    GovernorLeaseGeneration: [],
  }]);
  assert.equal(
    operation.requestBody.content["application/json"].schema.$ref,
    "#/components/schemas/HeldRunReport",
  );
  assert.deepEqual(
    Object.keys(operation.responses).sort(),
    ["200", "201", "409", "default"],
  );
  assert.equal(
    openApi.components.schemas.HeldRunReport.$ref,
    "./held-run-report.schema.json",
  );
});

test("signed-in users list the held runs they can decide", () => {
  const operation = openApi.paths["/api/v1/held-runs"]?.get;
  assert.ok(operation, "GET /api/v1/held-runs exists");
  assert.equal(operation["x-hypershell-stability"], "internal");
  assert.deepEqual(operation.security, [{ PortalAccessToken: [] }]);
  assert.deepEqual(
    operation.parameters.map((parameter) => parameter.$ref),
    ["#/components/parameters/ActingUser"],
  );
  assert.equal(
    operation.responses["200"].content["application/json"].schema.$ref,
    "#/components/schemas/HeldRunList",
  );
  const list = openApi.components.schemas.HeldRunList;
  assert.notEqual(list.additionalProperties, false);
  assert.equal(list.properties.items.items.$ref, "#/components/schemas/HeldRunView");
});

test("the held-run view is an open read model except its decision", () => {
  const view = openApi.components.schemas.HeldRunView;
  assert.notEqual(view.additionalProperties, false);
  assert.deepEqual(
    [...view.required].sort(),
    ["agentRef", "caller", "differences", "holdExpiresAt", "requestDigest", "runId", "state"],
  );
  for (const field of ["agentRef", "caller"]) {
    assert.notEqual(view.properties[field].additionalProperties, false, `${field} is open`);
  }
  assert.notEqual(view.properties.differences.items.additionalProperties, false);
  assert.equal(view.properties.state.type, "string");
  assert.equal(view.properties.state.enum, undefined, "state is an open value set");
  assert.match(view.properties.state.description, /held/);
  assert.deepEqual(view.properties.decision.enum, ["approved", "denied"]);
  assert.match(view.properties.decision.description, /^Strict because /);

  for (const status of ["200", "201"]) {
    assert.equal(
      openApi.paths["/api/v1/governor/runs/{run_id}/hold"].put.responses[status]
        .content["application/json"].schema.$ref,
      "#/components/schemas/HeldRunView",
    );
  }
});

test("only a named approver reads one held run", () => {
  const operation = openApi.paths["/api/v1/held-runs/{run_id}"]?.get;
  assert.ok(operation, "GET /api/v1/held-runs/{run_id} exists");
  assert.equal(operation["x-hypershell-stability"], "internal");
  assert.deepEqual(operation.security, [{ PortalAccessToken: [] }]);
  assert.deepEqual(
    operation.parameters.map((parameter) => parameter.$ref).sort(),
    ["#/components/parameters/ActingUser", "#/components/parameters/RunId"],
  );
  assert.equal(
    operation.responses["200"].content["application/json"].schema.$ref,
    "#/components/schemas/HeldRunView",
  );
  assert.deepEqual(Object.keys(operation.responses).sort(), ["200", "403", "404", "default"]);
});

test("a named approver decides a held run once with a closed request", async () => {
  const operation = openApi.paths["/api/v1/held-runs/{run_id}/decision"]?.post;
  assert.ok(operation, "POST /api/v1/held-runs/{run_id}/decision exists");
  assert.equal(operation["x-hypershell-stability"], "internal");
  assert.deepEqual(operation.security, [{ PortalAccessToken: [] }]);
  assert.deepEqual(
    operation.parameters.map((parameter) => parameter.$ref).sort(),
    ["#/components/parameters/ActingUser", "#/components/parameters/RunId"],
  );
  assert.deepEqual(
    Object.keys(operation.responses).sort(),
    ["201", "403", "404", "409", "default"],
  );
  assert.match(operation.description, /already been decided|second decision/);

  const request = openApi.components.schemas.HeldRunDecisionRequest;
  assert.equal(
    operation.requestBody.content["application/json"].schema.$ref,
    "#/components/schemas/HeldRunDecisionRequest",
  );
  assert.equal(request.additionalProperties, false);
  assert.match(request.description, /^Strict because /);
  assert.deepEqual(request.required, ["decision"]);
  assert.deepEqual(request.properties.decision.enum, ["approved", "denied"]);

  const result = openApi.components.schemas.HeldRunDecision;
  assert.equal(
    operation.responses["201"].content["application/json"].schema.$ref,
    "#/components/schemas/HeldRunDecision",
  );
  assert.notEqual(result.additionalProperties, false);
  assert.deepEqual([...result.required].sort(), ["approverRef", "decision", "runId"]);
  assert.deepEqual(result.properties.decision.enum, ["approved", "denied"]);

  const ajv = new Ajv2020({ strict: true, strictRequired: false, validateFormats: false });
  const validate = ajv.compile(request);
  assert.equal(validate({ decision: "approved" }), true);
  assert.equal(validate({ decision: "denied" }), true);
  for (const body of [
    {},
    { decision: "maybe" },
    { decision: "approved", grants: [] },
    { decision: "approved", approverRef: "someone-else" },
  ]) {
    assert.equal(validate(body), false, JSON.stringify(body));
  }
});

test("an existing decision-request approval stays valid without the held-run group", async () => {
  const validate = await validator("approval-record.schema.json");
  const approval = await example("approval-record.valid.json");
  assert.equal(approval.spec.signed.heldRun, undefined);
  assert.equal(validate(approval), true, JSON.stringify(validate.errors));
});

test("a held-run approval must carry the whole held-run group", async () => {
  const validate = await validator("approval-record.schema.json");
  const approval = await example("approval-record.held-run.valid.json");
  assert.equal(validate(approval), true, JSON.stringify(validate.errors));

  for (const field of ["requestDigest", "grantedDifferences", "approverRef", "useBy", "singleUse"]) {
    const { [field]: _removed, ...partial } = approval.spec.signed.heldRun;
    const document = structuredClone(approval);
    document.spec.signed.heldRun = partial;
    assert.equal(validate(document), false, `${field} is required in the held-run group`);
  }
});

test("a held-run approval is explicitly single-use and closed", async () => {
  const validate = await validator("approval-record.schema.json");
  const approval = await example("approval-record.held-run.valid.json");

  const reusable = structuredClone(approval);
  reusable.spec.signed.heldRun.singleUse = false;
  assert.equal(validate(reusable), false);

  const undeclared = structuredClone(approval);
  undeclared.spec.signed.heldRun.note = "text";
  assert.equal(validate(undeclared), false);

  const undeclaredGrant = structuredClone(approval);
  undeclaredGrant.spec.signed.heldRun.grantedDifferences[0].note = "text";
  assert.equal(validate(undeclaredGrant), false);
});

test("a correctly signed denial that grants a difference is refused", async () => {
  const approval = await example("approval-record.held-run.valid.json");
  const key = createPrivateKey(await readFile(new URL("test-only-private-key.pem", vectors)));
  const resign = (signed) => {
    const document = structuredClone(approval);
    document.spec.signed = signed;
    document.spec.signature.value = sign(
      null,
      Buffer.from(canonicalizeAuthority(signed), "utf8"),
      key,
    ).toString("base64url");
    return document;
  };
  const options = {
    now: new Date("2026-11-10T00:00:00Z"),
    backendId: "backend-1",
    pathRunId: "run-1",
    publicKeys: vectorPublicKeys,
  };

  const deniedWithGrant = resign({ ...approval.spec.signed, decision: "denied" });
  assert.equal((await validator("approval-record.schema.json"))(deniedWithGrant), true);
  assert.throws(
    () => validateAuthorityResource(deniedWithGrant, options),
    /must not grant/,
  );

  const denied = resign({
    ...approval.spec.signed,
    decision: "denied",
    heldRun: { ...approval.spec.signed.heldRun, grantedDifferences: [] },
  });
  assert.doesNotThrow(() => validateAuthorityResource(denied, options));
});

test("the held-run approval vector signs canonical bytes that TS verifies and tampering breaks", async () => {
  const validate = await validator("approval-record.schema.json");
  const vector = await readJson(new URL("held-run-approval-record.json", vectors));
  const digests = await readJson(new URL("digests.json", vectors));
  assert.equal(validate(vector), true, JSON.stringify(validate.errors));

  const digest = `sha256:${createHash("sha256")
    .update(canonicalizeAuthority(vector.spec.signed), "utf8")
    .digest("hex")}`;
  assert.equal(digest, digests["held-run-approval-record.json"]);

  const options = {
    now: new Date("2026-11-10T00:00:00Z"),
    backendId: "backend-vector",
    pathRunId: "vector-held-run",
    publicKeys: vectorPublicKeys,
  };
  assert.doesNotThrow(() => validateAuthorityResource(vector, options));

  const tampered = structuredClone(vector);
  tampered.spec.signed.heldRun.grantedDifferences[0].grant.value = "999.00";
  assert.throws(() => validateAuthorityResource(tampered, options), /signature/);
});
