import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// One copy control in the portal: the shared icon button. This ratchet has no exceptions.
const web = fileURLToPath(new URL("../..", import.meta.url));
const SHARED = "src/components/v3/copy-button.tsx";

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(tsx?|mjs)$/u.test(name) && !/\.test\.tsx?$/u.test(name) ? [path] : [];
  });
}

const files = ["src", "app"].flatMap((root) => sources(join(web, root)))
  .map((path) => ({ path: relative(web, path), text: readFileSync(path, "utf8") }));

test("the scan covers the portal's components and pages", () => {
  assert.ok(files.some(({ path }) => path === SHARED));
  assert.ok(files.some(({ path }) => path.startsWith("app/")));
});

test("no button shows the word Copy as its text", () => {
  const offenders = files
    .filter(({ text }) => />\s*(?:\{\s*["'`])?Copy(?:["'`]\s*\})?\s*<\/(?:Button|button)>/u.test(text))
    .map(({ path }) => path);
  assert.deepEqual(offenders, []);
});

test("only the shared copy button writes to the clipboard", () => {
  const writers = files
    .filter(({ text }) => text.includes("clipboard.writeText"))
    .map(({ path }) => path);
  assert.deepEqual(writers, [SHARED]);
});
