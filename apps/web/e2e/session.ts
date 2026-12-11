import { expect, type BrowserContext } from "@playwright/test";

import { seal } from "../src/lib/sealed.ts";

// WEB_SESSION_SECRET must match the image's; FIXTURE_API_URL is the fixture as this runner reaches it.
const secret = process.env.WEB_SESSION_SECRET;
const fixture = process.env.FIXTURE_API_URL ?? "https://127.0.0.1:8443";

export async function setFixture(query: string) {
  const response = await fetch(`${fixture}/__state?${query}`, { method: "POST" });
  expect(response.ok).toBe(true);
}

export async function connectionRequest(): Promise<Record<string, unknown>> {
  const response = await fetch(`${fixture}/__connection-request`);
  expect(response.ok).toBe(true);
  return response.json() as Promise<Record<string, unknown>>;
}

// A sealed session for the fixture's example user, as the sign-in flow would set it.
export async function signIn(context: BrowserContext, baseURL: string | undefined, role: "admin" | "member" = "admin") {
  if (!secret) throw new Error("WEB_SESSION_SECRET is required");
  const now = Math.floor(Date.now() / 1000);
  const value = seal("session", {
    userId: "3b2a1c0d-0000-4000-8000-000000000001",
    tenantId: "example-tenant",
    providerId: "smoke",
    name: "Alex Example",
    email: "alex@example.test",
    role,
    userAccessToken: "fixture-user-token",
    userAccessTokenExpiresAt: now + 3000,
    expiresAt: now + 3600,
  }, Buffer.from(secret, "base64"));
  await context.addCookies([{
    name: "__Host-hs_web_session", value, domain: new URL(baseURL!).hostname, path: "/", secure: true, httpOnly: true, sameSite: "Lax",
  }]);
}
