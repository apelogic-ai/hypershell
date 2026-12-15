import assert from "node:assert/strict";
import { test } from "node:test";

import type { WebConfig } from "./config.ts";
import { UserApiError, userApiRequest, userApiRequestVoid, UserSignInRequired } from "./user-api.ts";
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

test("API calls carry only the signed-in user's token and identity", async () => {
  const calls: Array<{ input: string; init?: RequestInit }> = [];
  await userApiRequest(config, session, "/api/v1/enrollments", { method: "POST" }, 1_000, async (input, init) => {
    calls.push({ input: String(input), init });
    return Response.json({ enrollmentId: "enr_1" }, { status: 201 });
  });

  assert.equal(calls[0]?.input, "https://api.example.test/api/v1/enrollments");
  assert.equal(calls[0]?.init?.method, "POST");
  assert.equal(calls[0]?.init?.cache, "no-store");
  const headers = new Headers(calls[0]?.init?.headers);
  assert.equal(headers.get("authorization"), "Bearer user-token");
  assert.equal(headers.get("x-acting-user"), "user-one");
});

test("an API refusal keeps its status and never exposes the response body", async () => {
  await assert.rejects(
    userApiRequest(config, session, "/api/v1/enrollments", undefined, 1_000, async () =>
      Response.json({ message: "internal detail" }, { status: 403 })),
    (error: unknown) => error instanceof UserApiError && error.status === 403 &&
      !error.message.includes("internal detail"),
  );
});

test("an API refusal carries the API's error code, never its reason text", async () => {
  await assert.rejects(
    userApiRequest(config, session, "/api/v1/agents/a/test-runs", undefined, 1_000, async () =>
      Response.json({ code: "BACKEND_UNAVAILABLE", reason: "internal detail" }, { status: 409 })),
    (error: unknown) => error instanceof UserApiError && error.status === 409 && error.code === "BACKEND_UNAVAILABLE" &&
      !JSON.stringify({ ...error, message: error.message }).includes("internal detail"),
  );
  await assert.rejects(
    userApiRequest(config, session, "/api/v1/agents", undefined, 1_000, async () =>
      new Response("not json", { status: 502 })),
    (error: unknown) => error instanceof UserApiError && error.status === 502 && error.code === undefined,
  );
});

test("an expired user token requires sign-in before any request", async () => {
  let requests = 0;
  await assert.rejects(
    userApiRequest(config, session, "/api/v1/agents", undefined, 1_300, async () => {
      requests += 1;
      return Response.json({});
    }),
    UserSignInRequired,
  );
  assert.equal(requests, 0);
});

test("a successful empty API response uses the same signed-in user boundary", async () => {
  let headers = new Headers();
  await userApiRequestVoid(config, session, "/api/v1/connections/id/authorization-requests/request:confirm", { method: "POST" }, 1_000, async (_input, init) => {
    headers = new Headers(init?.headers);
    return new Response(null, { status: 204 });
  });
  assert.equal(headers.get("authorization"), "Bearer user-token");
  assert.equal(headers.get("x-acting-user"), "user-one");
});
