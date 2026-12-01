import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { prepareStabilitySpec } from "../prepare-stability-spec.mjs";

const canonicalDocument = new URL("../governor/v0/openapi.json", import.meta.url);
const runApiDocument = new URL("../run-api/v0/openapi.json", import.meta.url);

async function canonical() {
  return JSON.parse(await readFile(canonicalDocument, "utf8"));
}

test("every canonical operation has a valid stability mark", async () => {
  const document = await canonical();
  assert.doesNotThrow(() => prepareStabilitySpec(document));
});

test("only in-account run status and cancellation are stable", async () => {
  const stable = [];
  for (const documentUrl of [canonicalDocument, runApiDocument]) {
    const document = JSON.parse(await readFile(documentUrl, "utf8"));
    for (const [path, pathItem] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(pathItem)) {
        if (operation["x-hypershell-stability"] === "stable") {
          stable.push(`${method.toUpperCase()} ${path}`);
        }
      }
    }
  }
  assert.deepEqual(stable.sort(), [
    "GET /api/v1/runs/{run_id}",
    "POST /api/v1/runs/{run_id}/cancel",
  ]);
});

test("missing and unknown stability marks are rejected", () => {
  const operation = {
    responses: { 200: { description: "The example is returned." } },
  };
  const document = {
    openapi: "3.1.0",
    info: { title: "Stability fixture", version: "1" },
    paths: { "/example": { get: operation } },
  };

  assert.throws(() => prepareStabilitySpec(document), /GET \/example/);
  operation["x-hypershell-stability"] = "preview";
  assert.throws(() => prepareStabilitySpec(document), /GET \/example/);
});

test("an unmarked historical base is treated as internal", () => {
  const document = {
    openapi: "3.1.0",
    info: { title: "Stability fixture", version: "1" },
    paths: {
      "/example": {
        get: {
          responses: { 200: { description: "The example is returned." } },
        },
      },
    },
  };

  const projected = prepareStabilitySpec(document, {
    allowUnmarkedInternal: true,
  });
  assert.equal(projected.paths["/example"].get["x-stability-level"], "draft");
});

test("Governor operations cannot be marked stable", () => {
  const document = {
    openapi: "3.1.0",
    info: { title: "Stability fixture", version: "1" },
    paths: {
      "/api/v1/governor/example": {
        get: {
          "x-hypershell-stability": "stable",
          responses: { 200: { description: "The example is returned." } },
        },
      },
    },
  };

  assert.throws(() => prepareStabilitySpec(document), /Governor operation/);
});

test("internal operations project to the diff tool's draft level", () => {
  const document = {
    openapi: "3.1.0",
    info: { title: "Stability fixture", version: "1" },
    paths: {
      "/example": {
        get: {
          "x-hypershell-stability": "internal",
          responses: { 200: { description: "The example is returned." } },
        },
      },
    },
  };

  const projected = prepareStabilitySpec(document);
  assert.equal(projected.paths["/example"].get["x-stability-level"], "draft");
  assert.equal(
    projected.paths["/example"].get["x-hypershell-stability"],
    "internal",
  );
});
