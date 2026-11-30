import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const oasdiff = process.env.OASDIFF_BIN;
const repository = fileURLToPath(new URL("../..", import.meta.url));
const check = fileURLToPath(new URL("../check-stability.sh", import.meta.url));
const fixture = (name) =>
  fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

function runCheck(base, revision = "openapi-stability-removed.json") {
  return spawnSync(
    "bash",
    [check, fixture(base), fixture(revision)],
    {
      cwd: repository,
      encoding: "utf8",
      env: { ...process.env, OASDIFF_BIN: oasdiff },
    },
  );
}

test(
  "removing a stable operation fails the compatibility check",
  { skip: !oasdiff },
  () => {
    const result = runCheck("openapi-stability-stable.json");
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
  },
);

test(
  "removing an internal operation fails the full compatibility check",
  { skip: !oasdiff },
  () => {
    const result = runCheck("openapi-stability-internal.json");
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
  },
);

test(
  "an internal operation may use a listed pre-release exception",
  { skip: !oasdiff },
  () => {
    const result = runCheck(
      "openapi-stability-exception-internal.json",
      "openapi-stability-exception-internal-revision.json",
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
  },
);

test(
  "a stable operation cannot use a listed pre-release exception",
  { skip: !oasdiff },
  () => {
    const result = runCheck(
      "openapi-stability-exception-stable.json",
      "openapi-stability-exception-stable-revision.json",
    );
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
  },
);

test(
  "a stable operation cannot be downgraded to bypass compatibility",
  { skip: !oasdiff },
  () => {
    const result = runCheck(
      "openapi-stability-exception-stable.json",
      "openapi-stability-exception-internal-revision.json",
    );
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
  },
);
