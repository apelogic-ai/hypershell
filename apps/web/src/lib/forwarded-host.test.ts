import assert from "node:assert/strict";
import { test } from "node:test";

import { publicHost } from "./forwarded-host.ts";

test("the public host comes from the configured HTTPS app origin, port included", () => {
  assert.equal(publicHost("https://portal.example.test"), "portal.example.test");
  assert.equal(publicHost("https://localhost:3000"), "localhost:3000");
});

test("a missing or unsafe app origin yields no host, so the request is left unchanged", () => {
  for (const value of [undefined, "", "not a url", "http://portal.example.test", "https://user:pass@portal.example.test"]) {
    assert.equal(publicHost(value), undefined, String(value));
  }
});
