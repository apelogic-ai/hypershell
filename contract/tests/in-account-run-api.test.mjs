import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

import SwaggerParser from "@apidevtools/swagger-parser";
import Ajv2020 from "ajv/dist/2020.js";
import { prepareStabilitySpec } from "../prepare-stability-spec.mjs";
import { validateOpenApi } from "../validate-openapi.mjs";

const contract = new URL("../run-api/v0/", import.meta.url);
const openApi = JSON.parse(await readFile(new URL("openapi.json", contract), "utf8"));

const operations = [
  ["get", "/api/v1/runs/{run_id}"],
  ["post", "/api/v1/runs/{run_id}/cancel"],
];
const credentialFields = [
  "runToken",
  "token",
  "accessToken",
  "idToken",
  "credential",
  "credentials",
  "secret",
];
const toolContentFields = [
  "content",
  "toolCalls",
  "toolInput",
  "toolInputs",
  "toolOutput",
  "toolOutputs",
  "output",
  "body",
];

async function responseValidator(schemaName) {
  const dereferenced = await SwaggerParser.dereference(
    fileURLToPath(new URL("openapi.json", contract)),
    { dereference: { circular: "ignore" } },
  );
  const ajv = new Ajv2020({ strict: false, validateFormats: false });
  return ajv.compile({
    ...dereferenced,
    $ref: `#/components/schemas/${schemaName}`,
  });
}

function objectPaths(value, path = []) {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => objectPaths(item, [...path, index]));
  }
  if (value === null || typeof value !== "object") return [];
  return [
    ...Object.entries(value).flatMap(([name, child]) => objectPaths(child, [...path, name])),
    path,
  ];
}

function addFieldAtPath(document, path, name, value = "injected") {
  const changed = structuredClone(document);
  let target = changed;
  for (const segment of path) target = target[segment];
  target[name] = value;
  return changed;
}

test("the in-account run API OpenAPI document is valid and fully stability-marked", async () => {
  await assert.doesNotReject(validateOpenApi(new URL("openapi.json", contract)));
  assert.doesNotThrow(() => prepareStabilitySpec(openApi));
});

test("a run starts through the entry gateway and uses its returned session id", () => {
  assert.match(openApi.info.description, /entry gateway/i);
  assert.match(
    openApi.info.description,
    /X-Amzn-Bedrock-AgentCore-Runtime-Session-Id/,
  );
  assert.match(openApi.info.description, /session id.*run id/i);
  assert.equal(openApi.paths["/api/v1/runs"], undefined);
  assert.equal(openApi.paths["/api/v1/runs/{run_id}/results"], undefined);
});

test("status and cancellation are the only stable caller operations and use IAM SigV4", () => {
  assert.deepEqual(Object.keys(openApi.paths).sort(), [
    "/api/v1/runs/{run_id}",
    "/api/v1/runs/{run_id}/cancel",
  ]);

  const scheme = openApi.components.securitySchemes.AwsSigV4;
  assert.equal(scheme.type, "apiKey");
  assert.equal(scheme.in, "header");
  assert.equal(scheme.name, "Authorization");
  assert.match(scheme.description, /AWS IAM/i);
  assert.match(scheme.description, /Signature Version 4|SigV4/i);

  for (const [method, path] of operations) {
    const operation = openApi.paths[path][method];
    assert.equal(operation["x-hypershell-stability"], "stable");
    assert.deepEqual(operation.security, [{ AwsSigV4: [] }]);
    assert.ok(
      operation.parameters.some(
        (parameter) => parameter.$ref === "#/components/parameters/RunId",
      ),
    );
  }
});

test("run status reports an open governance state without execution phases", () => {
  const operation = openApi.paths["/api/v1/runs/{run_id}"].get;
  assert.equal(
    operation.responses["200"].content["application/json"].schema.$ref,
    "#/components/schemas/RunStatus",
  );

  const status = openApi.components.schemas.RunStatus;
  assert.notEqual(status.additionalProperties, false);
  assert.deepEqual(status.required, ["runId", "agentRef", "state", "createdAt", "updatedAt"]);
  assert.equal(status.properties.state.type, "string");
  assert.equal(status.properties.state.enum, undefined);
  for (const value of [
    "admitted",
    "running",
    "completed",
    "failed",
    "refused",
    "cancelled",
  ]) {
    assert.match(status.properties.state.description, new RegExp(value));
  }
  assert.match(status.properties.state.description, /parked.*reserved/i);
  assert.match(status.properties.state.description, /unknown/i);
  for (const executionField of ["phase", "startedAt", "finishedAt", "links", "results"]) {
    assert.equal(status.properties[executionField], undefined);
  }
});

test("cancellation returns the resulting governance status", () => {
  const operation = openApi.paths["/api/v1/runs/{run_id}/cancel"].post;
  assert.equal(operation.requestBody, undefined);
  assert.equal(
    operation.responses["200"].content["application/json"].schema.$ref,
    "#/components/schemas/RunStatus",
  );
});

test("entry refusal reason codes are open and do not invoke the target", async () => {
  const refusal = openApi.components.schemas.EntryGatewayRefusal;
  assert.deepEqual(refusal.required, ["code", "reason"]);
  assert.equal(refusal.properties.code.type, "string");
  assert.equal(refusal.properties.code.enum, undefined);
  assert.match(refusal.properties.code.description, /unknown/i);
  assert.match(refusal.description, /target.*not invoked/i);

  const example = JSON.parse(
    await readFile(new URL("examples/entry-refusal.valid.json", contract), "utf8"),
  );
  const validate = await responseValidator("EntryGatewayRefusal");
  assert.equal(validate(example), true, JSON.stringify(validate.errors));
  assert.equal(validate({ ...example, code: "future_refusal" }), true);
});

test("caller responses recursively refuse credentials and tool or model content", async () => {
  const status = JSON.parse(
    await readFile(new URL("examples/run-status.valid.json", contract), "utf8"),
  );
  status.error = {
    code: "backend_unavailable",
    reason: "The backend is temporarily unavailable.",
    retryable: true,
    details: { retryAfter: "later" },
  };
  const refusal = JSON.parse(
    await readFile(new URL("examples/entry-refusal.valid.json", contract), "utf8"),
  );
  const error = {
    code: "resource_not_found",
    reason: "The requested run was not found.",
    details: { resource: "run-example" },
  };

  for (const [schemaName, document] of [
    ["RunStatus", status],
    ["EntryGatewayRefusal", refusal],
    ["ProtocolError", error],
  ]) {
    const validate = await responseValidator(schemaName);
    assert.equal(validate(document), true, `${schemaName}: ${JSON.stringify(validate.errors)}`);
    for (const path of objectPaths(document)) {
      assert.equal(
        validate(addFieldAtPath(document, path, "futureField")),
        true,
        `${schemaName}.${path.join(".")}.futureField: ${JSON.stringify(validate.errors)}`,
      );
      for (const name of [...credentialFields, ...toolContentFields]) {
        assert.equal(
          validate(addFieldAtPath(document, path, name)),
          false,
          `${schemaName}.${path.join(".")}.${name}`,
        );
        assert.equal(
          validate(addFieldAtPath(document, path, "futureObject", { [name]: "injected" })),
          false,
          `${schemaName}.${path.join(".")}.futureObject.${name}`,
        );
        assert.equal(
          validate(
            addFieldAtPath(document, path, "futureObject", {
              nested: { [name]: "injected" },
            }),
          ),
          false,
          `${schemaName}.${path.join(".")}.futureObject.nested.${name}`,
        );
        assert.equal(
          validate(addFieldAtPath(document, path, "futureArray", [{ [name]: "injected" }])),
          false,
          `${schemaName}.${path.join(".")}.futureArray.0.${name}`,
        );
      }
    }
  }
});

test("run-token claims are issued by the in-account key and never returned to the caller", () => {
  const header = openApi.components.schemas.RunTokenHeader;
  assert.equal(header.additionalProperties, false);
  assert.deepEqual(header.required, ["alg", "typ", "kid"]);
  assert.equal(header.properties.alg.const, "ES256");
  assert.equal(header.properties.typ.const, "JWT");
  assert.equal(header.properties.kid.type, "string");

  const claims = openApi.components.schemas.RunTokenClaims;
  assert.equal(claims.additionalProperties, false);
  assert.deepEqual(claims.required, ["iss", "aud", "run", "runtime", "authority", "iat", "exp"]);
  assert.equal(claims.properties.iss.type, "string");
  assert.equal(claims.properties.iss.format, "uri");
  assert.equal(claims.properties.aud.type, "array");
  assert.equal(claims.properties.aud.minItems, 2);
  assert.equal(claims.properties.aud.maxItems, 2);
  assert.equal(claims.properties.aud.uniqueItems, true);
  assert.equal(claims.properties.aud.items.type, "string");
  assert.match(claims.properties.aud.description, /runtime.*tool gateway/i);
  assert.equal(claims.properties.run.type, "string");
  assert.equal(claims.properties.runtime.type, "string");
  assert.match(claims.properties.runtime.description, /runtime ARN/i);
  assert.equal(claims.properties.authority.type, "string");
  assert.equal(claims.properties.authority.pattern, "^sha256:[0-9a-f]{64}$");
  assert.equal(claims.properties.iat.type, "integer");
  assert.equal(claims.properties.exp.type, "integer");
  assert.match(claims.description, /in-account key/i);
  assert.match(claims.description, /ES256/i);
  assert.match(claims.description, /never.*caller/i);
});

test("the generic status example is a governance object and accepts future states", async () => {
  const status = JSON.parse(
    await readFile(new URL("examples/run-status.valid.json", contract), "utf8"),
  );
  assert.equal(status.state, "running");
  assert.equal(Object.hasOwn(status, "phase"), false);
  assert.equal(Object.hasOwn(status, "results"), false);

  const validate = await responseValidator("RunStatus");
  assert.equal(validate(status), true, JSON.stringify(validate.errors));
  assert.equal(validate({ ...status, state: "future-state" }), true);
});
