import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const oasdiff = process.env.OASDIFF_BIN;
const repository = fileURLToPath(new URL("../..", import.meta.url));
const check = fileURLToPath(new URL("../check-stability.sh", import.meta.url));
const fixture = (name) =>
  fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

function runCheck(base) {
  return spawnSync(
    "bash",
    [check, fixture(base), fixture("openapi-stability-removed.json")],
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
  "removing the same internal operation passes the compatibility check",
  { skip: !oasdiff },
  () => {
    const result = runCheck("openapi-stability-internal.json");
    assert.equal(result.status, 0, result.stdout + result.stderr);
  },
);
