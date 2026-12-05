import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const root = new URL("../../../", import.meta.url);
const read = (path: string) => readFile(new URL(path, root), "utf8");

// CI and both image builds must install with the same bun, or their lockfile reads can differ.
test("CI and both Dockerfiles pin the same bun version", async () => {
  const versions = new Map<string, string[]>();
  for (const workflow of ["api", "contracts", "rust", "web"]) {
    const text = await read(`.github/workflows/${workflow}.yml`);
    versions.set(`${workflow}.yml`, [...text.matchAll(/bun-version: (\S+)/gu)].map((match) => match[1]!));
  }
  for (const dockerfile of ["Dockerfile.api", "Dockerfile.web"]) {
    const text = await read(dockerfile);
    versions.set(dockerfile, [...text.matchAll(/FROM oven\/bun:(\d+\.\d+\.\d+)-\S+@sha256:[0-9a-f]{64} AS bun/gu)].map((match) => match[1]!));
  }
  for (const [file, found] of versions) assert.equal(found.length, 1, `${file} pins bun exactly once`);
  const distinct = new Set([...versions.values()].flat());
  assert.equal(distinct.size, 1, `one bun version everywhere, found ${[...distinct].join(", ")}`);
});
