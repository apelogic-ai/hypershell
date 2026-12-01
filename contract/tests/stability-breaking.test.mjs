import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const oasdiff = process.env.OASDIFF_BIN;
const repository = fileURLToPath(new URL("../..", import.meta.url));
const check = process.env.STABILITY_CHECK ??
  fileURLToPath(new URL("../check-stability.sh", import.meta.url));
const documentsCheck = process.env.CONTRACT_DOCUMENTS_CHECK ??
  fileURLToPath(new URL("../check-contract-documents.sh", import.meta.url));
const fixture = (name) =>
  fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const defaultExceptions = fileURLToPath(
  new URL("../governor/v0/breaking-exceptions.txt", import.meta.url),
);
const removedRunApiExceptions = `POST /api/v1/runs API path removed without deprecation
GET /api/v1/runs/{run_id} API path removed without deprecation
GET /api/v1/runs/{run_id}/results API path removed without deprecation
`;

function runCheckPaths(base, revision, stableBase, exceptions = defaultExceptions) {
  const arguments_ = [check, base, revision, exceptions];
  if (stableBase) arguments_.push(stableBase);
  return spawnSync(
    "bash",
    arguments_,
    {
      cwd: repository,
      encoding: "utf8",
      env: { ...process.env, OASDIFF_BIN: oasdiff },
    },
  );
}

function runCheck(
  base,
  revision = "openapi-stability-removed.json",
  stableBase,
) {
  return runCheckPaths(
    fixture(base),
    fixture(revision),
    stableBase ? fixture(stableBase) : undefined,
  );
}

async function seededRunApiBreak(t) {
  const root = await mkdtemp(join(tmpdir(), "run-api-stability-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const governorSource = fileURLToPath(new URL("../governor/v0", import.meta.url));
  const runApiSource = fileURLToPath(new URL("../run-api/v0", import.meta.url));

  for (const version of ["base", "revision", "stable"]) {
    const contractRoot = join(root, version, "contract");
    await mkdir(contractRoot, { recursive: true });
    await cp(governorSource, join(contractRoot, "governor/v0"), { recursive: true });
    await cp(runApiSource, join(contractRoot, "run-api/v0"), { recursive: true });
  }

  const revision = join(root, "revision/contract/run-api/v0/openapi.json");
  const document = JSON.parse(await readFile(revision, "utf8"));
  delete document.paths["/api/v1/runs/{run_id}"];
  await writeFile(revision, `${JSON.stringify(document, null, 2)}\n`);

  return {
    baseRoot: join(root, "base"),
    revisionRoot: join(root, "revision"),
    stableRoot: join(root, "stable"),
    base: join(root, "base/contract/run-api/v0/openapi.json"),
    revision,
    stable: join(root, "stable/contract/run-api/v0/openapi.json"),
    exceptions: join(root, "revision/contract/run-api/v0/breaking-exceptions.txt"),
  };
}

function assertBreakingRule(result, rule) {
  const output = result.stdout + result.stderr;
  assert.equal(result.status, 1, output);
  assert.match(output, new RegExp(`\\[${rule}\\]`));
  assert.doesNotMatch(output, /Usage:/);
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
  "deleting a whole contract document fails full compatibility discovery",
  { skip: !oasdiff },
  async (t) => {
    const seeded = await seededRunApiBreak(t);
    await rm(seeded.revision, { force: true });
    const result = spawnSync(
      "bash",
      [documentsCheck, seeded.baseRoot, seeded.revisionRoot],
      {
        cwd: repository,
        encoding: "utf8",
        env: { ...process.env, OASDIFF_BIN: oasdiff },
      },
    );
    assert.equal(result.error, undefined, String(result.error));
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, /\/api\/v1\/runs/);
  },
);

test(
  "stable compatibility refuses a deleted document even when the full layer excepts it",
  { skip: !oasdiff },
  async (t) => {
    const seeded = await seededRunApiBreak(t);
    await rm(seeded.revision, { force: true });
    await writeFile(seeded.exceptions, removedRunApiExceptions);
    const runDocumentsCheck = (...roots) => spawnSync(
      "bash",
      [documentsCheck, ...roots],
      {
        cwd: repository,
        encoding: "utf8",
        env: { ...process.env, OASDIFF_BIN: oasdiff },
      },
    );
    const full = runDocumentsCheck(seeded.baseRoot, seeded.revisionRoot);
    assert.equal(full.status, 0, full.stdout + full.stderr);

    const stable = runDocumentsCheck(
      seeded.baseRoot,
      seeded.revisionRoot,
      seeded.stableRoot,
    );
    assert.notEqual(stable.status, 0, stable.stdout + stable.stderr);
    assert.match(stable.stdout + stable.stderr, /\/api\/v1\/runs/);
  },
);

test(
  "removing a stable run-api operation fails the compatibility check",
  { skip: !oasdiff },
  async (t) => {
    const seeded = await seededRunApiBreak(t);
    const result = runCheckPaths(
      seeded.base,
      seeded.revision,
      seeded.stable,
      seeded.exceptions,
    );
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, /\/api\/v1\/runs\/\{run_id\}/);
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
  "without a release contract a listed stable change passes the full layer",
  { skip: !oasdiff },
  () => {
    const result = runCheck(
      "openapi-stability-exception-stable.json",
      "openapi-stability-exception-stable-revision.json",
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, /no contract release tag/i);
  },
);

test(
  "a release contract refuses a listed stable change",
  { skip: !oasdiff },
  () => {
    const result = runCheck(
      "openapi-stability-exception-stable.json",
      "openapi-stability-exception-stable-revision.json",
      "openapi-stability-exception-stable.json",
    );
    assertBreakingRule(result, "new-required-request-property");
  },
);

test(
  "a stable operation cannot be downgraded to bypass compatibility",
  { skip: !oasdiff },
  () => {
    const result = runCheck(
      "openapi-stability-exception-stable.json",
      "openapi-stability-exception-internal-revision.json",
      "openapi-stability-exception-stable.json",
    );
    assertBreakingRule(result, "api-stability-decreased");
  },
);
