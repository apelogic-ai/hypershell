import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const extract = fileURLToPath(new URL("../extract-contract.sh", import.meta.url));

function git(repository, ...arguments_) {
  const result = spawnSync("git", arguments_, { cwd: repository, encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
}

async function fixtureRepository(t) {
  const repository = await mkdtemp(join(tmpdir(), "contract-extract-"));
  t.after(() => rm(repository, { recursive: true, force: true }));
  git(repository, "init", "--quiet");
  git(repository, "config", "user.name", "Contract Test");
  git(repository, "config", "user.email", "contract-test@example.invalid");

  await writeFile(join(repository, "README.md"), "fixture\n");
  git(repository, "add", "README.md");
  git(repository, "commit", "--quiet", "-m", "initial fixture");
  git(repository, "tag", "no-contract");

  const governorContract = join(repository, "contract/governor/v0");
  const runApiContract = join(repository, "contract/run-api/v0");
  await mkdir(governorContract, { recursive: true });
  await mkdir(runApiContract, { recursive: true });
  await writeFile(join(governorContract, "openapi.json"), '{"openapi":"3.1.0"}\n');
  await writeFile(
    join(governorContract, "only-at-tag.schema.json"),
    '{"type":"object"}\n',
  );
  await writeFile(join(runApiContract, "openapi.json"), '{"openapi":"3.1.0"}\n');
  await writeFile(join(runApiContract, "breaking-exceptions.txt"), "# none\n");
  git(repository, "add", "contract");
  git(repository, "commit", "--quiet", "-m", "add contract fixture");
  git(repository, "tag", "contract-v0.1.0");

  await unlink(join(governorContract, "only-at-tag.schema.json"));
  git(repository, "add", "--all");
  git(repository, "commit", "--quiet", "-m", "remove schema from head");
  return repository;
}

test("contract extraction reads every document from the selected tag", async (t) => {
  const repository = await fixtureRepository(t);
  const output = join(repository, "extracted");
  const result = spawnSync("bash", [extract, "contract-v0.1.0", output], {
    cwd: repository,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(
    await readFile(
      join(output, "contract/governor/v0/only-at-tag.schema.json"),
      "utf8",
    ),
    '{"type":"object"}\n',
  );
  assert.equal(
    await readFile(
      join(output, "contract/run-api/v0/openapi.json"),
      "utf8",
    ),
    '{"openapi":"3.1.0"}\n',
  );
  assert.equal(
    await readFile(
      join(output, "contract/run-api/v0/breaking-exceptions.txt"),
      "utf8",
    ),
    "# none\n",
  );
});

test("contract extraction clearly refuses a ref without OpenAPI", async (t) => {
  const repository = await fixtureRepository(t);
  const output = join(repository, "extracted");
  const result = spawnSync("bash", [extract, "no-contract", output], {
    cwd: repository,
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(
    result.stdout + result.stderr,
    /no versioned OpenAPI contract documents were found at no-contract/i,
  );
});
