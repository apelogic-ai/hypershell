import assert from "node:assert/strict";
import test from "node:test";

import { resolveJiraCloudId } from "./jira-site.ts";

const cloudId = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";

test("Jira site lookup uses only the fixed public discovery address", async () => {
  let requested: { input: string | URL | Request; init?: RequestInit } | undefined;
  const resolved = await resolveJiraCloudId(" https://example-team.atlassian.net/ ", async (input, init) => {
    requested = { input, init };
    return Response.json({ cloudId });
  });
  assert.equal(resolved, cloudId);
  assert.equal(String(requested?.input), "https://example-team.atlassian.net/_edge/tenant_info");
  assert.equal(requested?.init?.redirect, "manual");
  assert.equal(new Headers(requested?.init?.headers).get("authorization"), null);
});

test("Jira site lookup refuses addresses outside the fixed HTTPS boundary", async () => {
  const refused = [
    "http://example-team.atlassian.net",
    "https://example-team.atlassian.net.evil.test",
    "https://atlassian.net",
    "https://user:secret@example-team.atlassian.net",
    "https://example-team.atlassian.net:8443",
    "https://example-team.atlassian.net/jira",
    "https://example-team.atlassian.net?next=evil",
  ];
  for (const address of refused) {
    let called = false;
    await assert.rejects(resolveJiraCloudId(address, async () => {
      called = true;
      return Response.json({ cloudId });
    }), /Jira site address/i);
    assert.equal(called, false, address);
  }
});

test("Jira site lookup refuses redirects and malformed answers", async () => {
  await assert.rejects(
    resolveJiraCloudId("https://example-team.atlassian.net", async () => new Response(null, { status: 302 })),
    /could not be found/i,
  );
  await assert.rejects(
    resolveJiraCloudId("https://example-team.atlassian.net", async () => Response.json({ cloudId: "not-a-uuid" })),
    /could not be found/i,
  );
});
