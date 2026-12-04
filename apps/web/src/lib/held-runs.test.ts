import assert from "node:assert/strict";
import { test } from "node:test";

import type { WebConfig } from "./config.ts";
import { heldRunRequest, UserSignInRequired } from "./held-runs.ts";
import type { Session } from "./session.ts";

const config = { apiBaseUrl: "https://api.example.test" } as WebConfig;
const session: Session = {
  userId: "user-one",
  tenantId: "tenant-one",
  providerId: "provider-one",
  userAccessToken: "user-token",
  userAccessTokenExpiresAt: 1_300,
  expiresAt: 2_000,
};

test("held-run calls use only the signed-in user's unexpired token", async () => {
  const calls: Array<{ input: string; init?: RequestInit }> = [];
  const result = await heldRunRequest<{ items: unknown[] }>(
    config,
    session,
    "/api/v1/held-runs",
    undefined,
    1_000,
    async (input, init) => {
      calls.push({ input: String(input), init });
      return Response.json({ items: [] });
    },
  );

  assert.deepEqual(result, { items: [] });
  assert.equal(calls[0]?.input, "https://api.example.test/api/v1/held-runs");
  assert.equal(new Headers(calls[0]?.init?.headers).get("authorization"), "Bearer user-token");
  assert.equal(new Headers(calls[0]?.init?.headers).get("x-acting-user"), "user-one");
});

test("held-run calls require sign-in after only the user token expires", async () => {
  let requests = 0;
  await assert.rejects(
    heldRunRequest(config, session, "/api/v1/held-runs", undefined, 1_300, async () => {
      requests += 1;
      return Response.json({});
    }),
    UserSignInRequired,
  );
  assert.equal(requests, 0);
  assert.ok(session.expiresAt > 1_300);
});

test("an API authentication refusal requires sign-in without exposing its response", async () => {
  await assert.rejects(
    heldRunRequest(config, session, "/api/v1/held-runs", undefined, 1_000, async () =>
      Response.json({ message: "internal detail" }, { status: 401 })),
    UserSignInRequired,
  );
});
