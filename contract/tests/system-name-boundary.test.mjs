import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repository = fileURLToPath(new URL("../..", import.meta.url));
const baselinePath = "contract/tests/fixtures/system-name-baseline.json";
const guardPaths = new Set([
  "contract/tests/system-name-boundary.test.mjs",
  baselinePath,
]);

function parseBaseline(raw, source) {
  const parsed = JSON.parse(raw);
  assert.ok(parsed && typeof parsed === "object" && !Array.isArray(parsed), `${source} must be an object`);
  const names = Object.keys(parsed);
  assert.deepEqual(names, [...names].sort(), `${source} system names must be sorted`);
  for (const name of names) {
    assert.match(name, /^[a-z][a-z0-9-]*$/u, `${source} has an invalid system name`);
    const entries = parsed[name];
    assert.ok(entries && typeof entries === "object" && !Array.isArray(entries), `${source} has no ${name} ceiling`);
    const paths = Object.keys(entries);
    assert.deepEqual(paths, [...paths].sort(), `${source} ${name} paths must be sorted`);
    for (const [path, count] of Object.entries(entries)) {
      assert.ok(Number.isSafeInteger(count) && count > 0, `${source} has an invalid ${name} ceiling for ${path}`);
    }
  }
  return parsed;
}

const baseline = parseBaseline(readFileSync(join(repository, baselinePath), "utf8"), baselinePath);
// The guarded systems and, for each, its exact system-owned files or roots. A Jira-owned path, for example, does not
// exempt Slack. Connection kinds are an open set declared by each backend's driver, so HyperShell has no product
// system catalog; this map is the guard's own list, and the baseline may name no system outside it.
const systemOwnedPaths = {
  confluence: [],
  github: [
    ".github",
    // Tests of the CI configuration in .github.
    "apps/api/test/bun-version.unit.test.ts",
    "apps/api/test/ci-config.unit.test.ts",
    "contract/tests/breaking-exceptions.test.mjs",
    "apps/api/src/systems/github",
    // The adapter registry: the one shared file that names the adapters it wires in.
    "apps/api/src/systems/registry.ts",
    "backends/agentcore/exit-admit.sh",
    // The source of HyperShell's own published Terraform modules, which fix playbooks point at: hosting, not a connected system.
    "backends/agentcore/src/published_modules.rs",
    "backends/agentcore/tests/exit_admit.rs",
    "backends/agentcore/tests/exit_workflow.rs",
    "deploy/agentcore/scripts/fetch-governor-package.sh",
    "deploy/agentcore/scripts/release-governor-package.sh",
    // Tests of the two release-download scripts above.
    "deploy/agentcore/tests/test_fetch_governor_package.py",
    "deploy/agentcore/tests/test_release_governor_package.py",
  ],
  jira: [
    "apps/web/dev/fixture-api.mjs",
    "apps/web/e2e/connections.spec.ts",
    "apps/web/scripts/e2e-image.sh",
    "backends/agentcore/src/connection_recipe.rs",
    "backends/agentcore/tests/connection_provisioning.rs",
    "backends/agentcore/tests/delegated_authorization.rs",
    "backends/agentcore/tests/provisioner_process.rs",
    "deploy/agentcore/connection-recipes.tf",
  ],
  slack: [],
};
const systems = Object.keys(systemOwnedPaths).sort();

const generatedPaths = new Set([
  "apps/api/src/generated/governor.ts",
  "apps/web/bun.lock",
  "backends/Cargo.lock",
  "backends/core/src/generated.rs",
  "bun.lock",
]);

// Exact files that name a system only as a reference, not an integration, each with its reason.
const referencePaths = new Map([
  [".dockerignore", "keeps the CI configuration directory out of container images"],
  ["apps/web/src/fonts/LICENSE-plus-jakarta-sans.txt", "a third-party licence text"],
  ["apps/web/src/lib/release-source.ts", "the address of this repository's published Terraform module"],
  ["backends/agentcore/Cargo.toml", "a dependency's source repository address"],
]);

function isReferencePath(path) {
  return referencePaths.has(path);
}

function generatedOrGuardPath(path) {
  return guardPaths.has(path) || generatedPaths.has(path);
}

// A flow file is this deployment's own configuration, like a system adapter or recipe, and necessarily names the
// systems it uses. Keep the exemption to YAML files directly in the one directory HyperShell reads flows from.
const flowConfig = /^\.hypershell\/flows\/[A-Za-z0-9._-]+\.yaml$/u;

function isFlowConfig(path) {
  return flowConfig.test(path);
}

function belongsToSystem(path, system) {
  return (systemOwnedPaths[system] ?? []).some((root) => path === root || path.startsWith(`${root}/`));
}

function occurrences(value, literal) {
  const source = value.toLocaleLowerCase("en-US");
  const needle = literal.toLocaleLowerCase("en-US");
  let count = 0;
  let offset = 0;
  while (offset < source.length) {
    const found = source.indexOf(needle, offset);
    if (found < 0) break;
    count += 1;
    offset = found + needle.length;
  }
  return count;
}

function countSystemNames(path, content) {
  const counts = {};
  for (const system of systems) {
    if (belongsToSystem(path, system)) continue;
    const count = occurrences(path, system) + occurrences(content, system);
    if (count > 0) counts[system] = count;
  }
  return counts;
}

function emptyBaseline() {
  return Object.fromEntries(systems.map((system) => [system, {}]));
}

function repositoryFiles() {
  return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
    cwd: repository,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  }).split("\0").filter(Boolean).sort();
}

function scanSharedCode(files = repositoryFiles()) {
  const counts = emptyBaseline();
  for (const path of files) {
    if (generatedOrGuardPath(path) || isReferencePath(path) || isFlowConfig(path)) continue;
    const absolutePath = join(repository, path);
    if (!existsSync(absolutePath) || !lstatSync(absolutePath).isFile()) continue;
    const content = readFileSync(absolutePath);
    if (content.includes(0)) continue;
    for (const [system, count] of Object.entries(countSystemNames(path, content.toString("utf8")))) {
      counts[system][path] = count;
    }
  }
  return counts;
}

function increases(current, ceiling) {
  return Object.entries(current).flatMap(([system, paths]) => Object.entries(paths).flatMap(([path, count]) => {
    const limit = ceiling[system]?.[path] ?? 0;
    return count > limit ? [`${path}: ${system} ${limit} -> ${count}`] : [];
  }));
}

function drift(current, expected) {
  return systems.flatMap((system) => {
    const paths = new Set([...Object.keys(current[system] ?? {}), ...Object.keys(expected[system] ?? {})]);
    return [...paths].sort().flatMap((path) => {
      const before = expected[system]?.[path] ?? 0;
      const after = current[system]?.[path] ?? 0;
      return before === after ? [] : [`${path}: ${system} ${before} -> ${after}`];
    });
  });
}

function gitObjectExists(specification) {
  return spawnSync("git", ["cat-file", "-e", specification], { cwd: repository, stdio: "ignore" }).status === 0;
}

function comparisonBase() {
  const configured = process.env.BASE_SHA?.trim();
  const revision = configured || execFileSync("git", ["merge-base", "HEAD", "origin/main"], {
    cwd: repository,
    encoding: "utf8",
  }).trim();
  assert.ok(revision && gitObjectExists(`${revision}^{commit}`),
    "The system-name ratchet needs the base commit; check out full Git history.");
  return revision;
}

function baselineAt(revision) {
  const specification = `${revision}:${baselinePath}`;
  if (!gitObjectExists(specification)) return undefined;
  return parseBaseline(execFileSync("git", ["show", specification], {
    cwd: repository,
    encoding: "utf8",
  }), `${baselinePath} at ${revision}`);
}

test("only exact generated artifacts are exempt", () => {
  assert.equal(generatedOrGuardPath("apps/api/src/generated/governor.ts"), true);
  assert.equal(generatedOrGuardPath("backends/core/src/generated.rs"), true);
  assert.equal(generatedOrGuardPath("apps/api/src/generated/jira.ts"), false);
  assert.equal(generatedOrGuardPath("contract/governor/v0/openapi.json"), false);
});

test("only exact files that name a system as a reference, not an integration, are exempt, each with a reason", () => {
  for (const [path, reason] of referencePaths) {
    assert.ok(existsSync(join(repository, path)), `${path} does not exist`);
    assert.match(reason, /\S{3,}/u, `${path} has no reason`);
  }
  assert.equal(isReferencePath("apps/web/src/lib/onboarding.ts"), false);
  assert.equal(isReferencePath("backends/agentcore/src/Cargo.toml"), false);
  assert.equal(isReferencePath("apps/web/src/fonts"), false);
});

test("only direct .hypershell/flows YAML files are exempt, while shared code is still counted", () => {
  for (const path of [".hypershell/flows/cve-fix.yaml", ".hypershell/flows/pr-iteration.yaml"]) {
    assert.equal(isFlowConfig(path), true, path);
  }
  for (const path of [
    ".hypershell/flows/sub/cve-fix.yaml",
    ".hypershell/flows/cve-fix.yml",
    ".hypershell/flows/cve-fix.yaml.bak",
    ".hypershell/flows/cve-fix.ts",
    ".hypershell/tools.yaml",
    "src/flows/cve-fix.yaml",
    "apps/api/.hypershell/flows/cve-fix.yaml",
  ]) assert.equal(isFlowConfig(path), false, path);

  assert.deepEqual(scanSharedCode([".hypershell/flows/cve-fix.yaml"]), emptyBaseline());
  assert.deepEqual(countSystemNames("src/flows/cve-fix.yaml", "github.issue_read"), { github: 1 });
  assert.deepEqual(countSystemNames("apps/api/src/flow.ts", "github.issue_read"), { github: 1 });
});

test("the guarded systems are the ownership map's systems, and the baseline names no other", () => {
  assert.deepEqual(systems, Object.keys(systemOwnedPaths).sort());
  assert.deepEqual(Object.keys(baseline).filter((system) => !systems.includes(system)), []);
  assert.ok(systems.length > 0);
});

test("shared paths and names are counted outside exact system-owned paths", () => {
  assert.deepEqual(countSystemNames("src/shared.ts", "jiraClient createJiraIssue JiraSettings"), { jira: 3 });
  assert.deepEqual(countSystemNames("src/jira-client.ts", "export const client = {};"), { jira: 1 });
  assert.deepEqual(countSystemNames("backends/agentcore/src/connection_recipe.rs", "const provider = 'jira';"), {});
  assert.deepEqual(countSystemNames("backends/agentcore/src/connection_recipe.rs", "const provider = 'slack';"), { slack: 1 });
});

test("a reduction cannot offset an increase or a new shared path", () => {
  const current = emptyBaseline();
  current.jira = { "src/one.ts": 2, "src/reduced.ts": 1, "src/two.ts": 1 };
  const ceiling = emptyBaseline();
  ceiling.jira = { "src/one.ts": 1, "src/reduced.ts": 2 };
  assert.deepEqual(increases(current, ceiling), [
    "src/one.ts: jira 1 -> 2",
    "src/two.ts: jira 0 -> 1",
  ]);
});

test("editing the baseline cannot raise its merge-base ceiling", () => {
  const previous = emptyBaseline();
  previous.jira = { "src/shared.ts": 1 };
  const edited = emptyBaseline();
  edited.jira = { "src/new.ts": 1, "src/shared.ts": 2 };
  assert.deepEqual(increases(edited, previous), [
    "src/new.ts: jira 0 -> 1",
    "src/shared.ts: jira 1 -> 2",
  ]);
});

test("the checked-in ceiling cannot rise from the merge base", () => {
  const previous = baselineAt(comparisonBase());
  if (!previous) return;
  assert.deepEqual(Object.keys(previous).filter((system) => !systems.includes(system)), [],
    "A guarded system cannot be removed from the catalog");
  assert.deepEqual(increases(baseline, previous), []);
});

test("the checked-in ceiling is exact so reductions create no future headroom", () => {
  const current = scanSharedCode();
  assert.deepEqual(drift(current, baseline), []);
});
