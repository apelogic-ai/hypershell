import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const webRoot = new URL("../../", import.meta.url);

test("local secrets and development certificates are never committed", () => {
  for (const path of [".env.local", ".env.development.local", "certificates/localhost-key.pem"]) {
    // git check-ignore exits 0 only when the path is ignored.
    execFileSync("git", ["check-ignore", "--quiet", path], { cwd: webRoot });
  }
});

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
