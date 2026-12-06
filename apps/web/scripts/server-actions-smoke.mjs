// Sends real Server Action requests to a running web image and checks Next's origin check.
// Usage: node server-actions-smoke.mjs <base URL> <server-reference-manifest.json> <public app origin>
// Reproduces the hosted case: a CDN forwards to the app under another host (for example a function
// URL), so x-forwarded-host differs from the browser's Origin.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const [baseUrl, manifestPath, appOrigin] = process.argv.slice(2);
if (!baseUrl || !manifestPath || !appOrigin) {
  throw new Error("usage: server-actions-smoke.mjs <base URL> <manifest> <public app origin>");
}
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const actionId = Object.entries(manifest.node ?? {})
  .find(([, entry]) => entry.exportedName === "startEnrollment")?.[0];
assert.ok(actionId, "the startEnrollment Server Action is in the manifest");

async function post(origin, forwardedHost) {
  const response = await fetch(`${baseUrl}/backends/connect`, {
    method: "POST",
    headers: {
      "next-action": actionId,
      "content-type": "text/plain;charset=UTF-8",
      accept: "text/x-component",
      origin,
      "x-forwarded-host": forwardedHost,
    },
    body: JSON.stringify(["$undefined", "$K1"]),
    redirect: "manual",
  });
  await response.arrayBuffer();
  return response.status;
}

const publicOrigin = new URL(appOrigin).origin;
const internalHost = "example-id.lambda-url.example-region.on.aws";
const cases = [
  ["the public origin reaching the app under an internal host is accepted", publicOrigin, internalHost, 200],
  ["the public origin with a matching host is accepted", publicOrigin, new URL(appOrigin).host, 200],
  ["a cross-site origin under the internal host is refused", "https://cross-site.example", internalHost, 500],
  ["a cross-site origin with a forged matching host is refused", "https://cross-site.example", new URL(appOrigin).host, 500],
];
let failed = 0;
for (const [name, origin, host, expected] of cases) {
  const status = await post(origin, host);
  const ok = status === expected;
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name}: ${status} (expected ${expected})`);
}
if (failed > 0) process.exit(1);
