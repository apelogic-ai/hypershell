import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const webRoot = new URL("../../", import.meta.url);

function lines(url: URL): string[] {
  return readFileSync(url, "utf8").split("\n").map((line) => line.trim());
}

// Read the ignore files directly: the image build runs these tests without git or the repository root.
test("local secrets and development certificates are never committed", () => {
  const ignored = lines(new URL(".gitignore", webRoot));
  // AGENTS.md is the agent text next dev generates; owner decision 2026-12-03 keeps it out of the repo.
  for (const pattern of [".env*.local", "certificates/", "AGENTS.md"]) {
    assert.ok(ignored.includes(pattern), `apps/web/.gitignore ignores ${pattern}`);
  }
});

const dockerIgnore = new URL("../.dockerignore", new URL("../", webRoot));
test(
  "local secrets and development certificates never enter a web image",
  { skip: !existsSync(dockerIgnore) && "the repository root is not present (image build)" },
  () => {
    const ignored = lines(dockerIgnore);
    for (const pattern of ["apps/web/.env*.local", "apps/web/certificates"]) {
      assert.ok(ignored.includes(pattern), `.dockerignore excludes ${pattern}`);
    }
  },
);

test("the local example names only settings the web app reads, with placeholders only", () => {
  const example = readFileSync(new URL(".env.local.example", webRoot), "utf8");
  const read = new Set(
    ["src/lib/config.ts", "src/lib/startup.ts"]
      .flatMap((file) => readFileSync(new URL(file, webRoot), "utf8").match(/WEB_[A-Z_]+/g) ?? []),
  );
  const assignments = example.split("\n").filter((line) => /^[A-Z_]+=/.test(line));
  assert.ok(assignments.length > 0);
  for (const line of assignments) {
    const [name, ...rest] = line.split("=");
    assert.ok(read.has(name!), `${name} is read by the web app`);
    const value = rest.join("=");
    assert.ok(value === "" || /<[^>]+>/.test(value) || value.startsWith("https://localhost"),
      `${name} holds a placeholder, not a real value`);
  }
});
