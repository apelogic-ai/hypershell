import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  canonicalizeAuthority,
  validateAuthorityResource,
} from "../validate-authority.mjs";

const example = async (name) => JSON.parse(
  await readFile(new URL(`../governor/v0/examples/${name}`, import.meta.url), "utf8"),
);
const publicKey = JSON.parse(
  await readFile(new URL("./fixtures/authority-public.jwk.json", import.meta.url), "utf8"),
);
const vectorPublicKeys = JSON.parse(
  await readFile(
    new URL("../governor/v0/vectors/authority/public-keys.json", import.meta.url),
    "utf8",
  ),
);
const schema = async (name) => JSON.parse(
  await readFile(new URL(`../governor/v0/${name}.schema.json`, import.meta.url), "utf8"),
);
const openApi = JSON.parse(
  await readFile(new URL("../governor/v0/openapi.json", import.meta.url), "utf8"),
);
const validation = {
  now: new Date("2026-11-10T00:00:00Z"),
  publicKeys: { "authority-key-1": publicKey },
};

test("authority canonicalization matches the RFC 8785 sample", () => {
  const value = {
    numbers: [333333333.33333329, 1E30, 4.50, 2e-3, 0.000000000000000000000000001],
    string: "€$\u000f\nA'B\"\\\\\"/",
    literals: [null, true, false],
  };
  assert.equal(
    canonicalizeAuthority(value),
    "{\"literals\":[null,true,false],\"numbers\":[333333333.3333333,1e+30,4.5,0.002,1e-27],\"string\":\"€$\\u000f\\nA'B\\\"\\\\\\\\\\\"/\"}",
  );
});

test("the Governor lists only its active signed FlowGrants", () => {
  const operation = openApi.paths["/api/v1/governor/authority/flow-grants"].get;
  assert.equal(operation["x-hypershell-stability"], "internal");
  assert.ok(
    operation.parameters.some(
      (parameter) => parameter.$ref === "#/components/parameters/XRequestId",
    ),
  );
  assert.deepEqual(operation.security, [{
    GovernorCredential: [],
    GovernorSession: [],
    GovernorLeaseGeneration: [],
  }]);
  assert.equal(
    operation.responses["200"].content["application/json"].schema.$ref,
    "#/components/schemas/FlowGrantList",
  );

  const response = openApi.components.schemas.FlowGrantList;
  assert.notEqual(response.additionalProperties, false);
  assert.deepEqual(response.required, ["items"]);
  assert.equal(response.properties.items.type, "array");
  assert.equal(response.properties.items.items.$ref, "#/components/schemas/FlowGrant");
});

test("FlowGrant documents entry runtime and caller principal authority", async () => {
  const document = await schema("flow-grant");
  const principal = document.$defs.signed.properties.principal;
  assert.equal(principal.additionalProperties, true);
  assert.equal(
    principal.properties.agentRef.$ref,
    "common.schema.json#/$defs/strictObjectReference",
  );
  assert.equal(principal.properties.callerPrincipals.type, "array");
  assert.equal(principal.properties.callerPrincipals.items.type, "string");
  assert.match(principal.properties.agentRef.description, /agent/i);
  assert.equal(
    principal.properties.launcherRef.$ref,
    "common.schema.json#/$defs/strictObjectReference",
  );
  assert.match(principal.properties.launcherRef.description, /launcher runtime ARN/i);
  assert.equal(principal.properties.allowedHarnesses.type, "array");
  assert.equal(principal.properties.allowedHarnesses.minItems, 1);
  assert.equal(principal.properties.allowedHarnesses.uniqueItems, true);
  assert.match(principal.properties.callerPrincipals.description, /IAM role ARN/i);
  assert.match(principal.properties.callerPrincipals.description, /path.*ignored/i);
  assert.match(
    principal.properties.callerPrincipals.description,
    /partition.*account.*role name/i,
  );
  assert.equal(document.$defs.signed.properties.launcherToolsByStep.type, "object");
  assert.match(document.$defs.signed.properties.launcherToolsByStep.description, /ceiling/i);
});

test("the entry gateway FlowGrant example has valid signed principal authority", async () => {
  const document = await example("flow-grant.entry-gateway.valid.json");
  assert.match(document.spec.signed.principal.agentRef.id, /^arn:/);
  assert.ok(
    document.spec.signed.principal.callerPrincipals.every((value) => value.startsWith("arn:")),
  );
  assert.ok(document.spec.signed.principal.callerPrincipals.length > 0);
  assert.equal(Object.keys(document.spec.signed.toolsByStep).length, 1);
  assert.doesNotThrow(() => validateAuthorityResource(document, {
    now: new Date("2026-11-10T00:00:00Z"),
    backendId: "backend-1",
    publicKeys: vectorPublicKeys,
  }));
});

for (const name of ["flow-grant", "approval-record"]) {
  test(`${name} signed authority requires a backend reference`, async () => {
    const document = await schema(name);
    assert.ok(document.$defs.signed.required.includes("backendRef"));
    assert.deepEqual(
      document.$defs.signed.properties.backendRef,
      { "$ref": "common.schema.json#/$defs/strictObjectReference" },
    );
  });
}

for (const name of [
  "flow-grant.valid.json",
  "budget-lease.valid.json",
  "approval-record.valid.json",
]) {
  test(`${name} has valid signed authority`, async () => {
    const document = await example(name);
    assert.doesNotThrow(() => validateAuthorityResource(
      document,
      {
        ...validation,
        backendId: "backend-1",
        ...(name === "approval-record.valid.json" ? { pathRunId: "run-1" } : {}),
      },
    ));
  });
}

for (const [name, context] of [
  ["flow-grant.tampered.invalid.json", {}],
  ["flow-grant.noncanonical-base64url.invalid.json", {}],
  ["flow-grant.expired.invalid.json", {}],
  ["budget-lease.currency-mismatch.invalid.json", {}],
  ["budget-lease.over-cap.invalid.json", {}],
  ["approval-record.run-mismatch.invalid.json", { pathRunId: "run-1" }],
  ["flow-grant.backend-mismatch.invalid.json", { backendId: "backend-other" }],
  ["approval-record.backend-mismatch.invalid.json", { backendId: "backend-other" }],
]) {
  test(`${name} is refused by authority semantics`, async () => {
    const document = await example(name);
    assert.throws(() => validateAuthorityResource(
      document,
      { ...validation, ...context },
    ));
  });
}
