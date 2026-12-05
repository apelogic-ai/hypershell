import { expect, test } from "@playwright/test";

import { seal } from "../src/lib/sealed.ts";

// The register journey against the production image and the fixture API (e2e/fixture-api.mjs).
// WEB_SESSION_SECRET must match the image's; FIXTURE_API_URL is the fixture as this runner reaches it.
const secret = process.env.WEB_SESSION_SECRET;
const fixture = process.env.FIXTURE_API_URL ?? "https://127.0.0.1:8443";

async function setFixture(query: string) {
  const response = await fetch(`${fixture}/__state?${query}`, { method: "POST" });
  expect(response.ok).toBe(true);
}

test.beforeEach(async ({ context, baseURL }) => {
  if (!secret) throw new Error("WEB_SESSION_SECRET is required");
  const now = Math.floor(Date.now() / 1000);
  const value = seal("session", {
    userId: "3b2a1c0d-0000-4000-8000-000000000001",
    tenantId: "example-tenant",
    providerId: "smoke",
    name: "Alex Example",
    email: "alex@example.test",
    userAccessToken: "fixture-user-token",
    userAccessTokenExpiresAt: now + 3000,
    expiresAt: now + 3600,
  }, Buffer.from(secret, "base64"));
  await context.addCookies([{
    name: "__Host-hs_web_session", value, domain: new URL(baseURL!).hostname, path: "/", secure: true, httpOnly: true, sameSite: "Lax",
  }]);
});

test("a tenant owner registers their first backend and opens it", async ({ page }) => {
  await setFixture("backends=empty&enrollment=pending");

  await page.goto("/backends");
  await expect(page.getByRole("heading", { name: "Backends" })).toBeVisible();
  await expect(page.getByText("No backends registered. Register one to start discovery.")).toBeVisible();

  await page.getByRole("link", { name: "Register backend" }).click();
  await expect(page.getByRole("heading", { name: "Register backend" })).toBeVisible();
  await page.getByRole("button", { name: "Create enrollment" }).click();

  await expect(page.getByText("Enrollment token")).toBeVisible();
  await expect(page.getByText("Outbound from the backend only")).toBeVisible();
  await expect(page.getByText(/aws secretsmanager create-secret/)).toContainText("Zml4dHVyZS1jb2RlLW9ubHk");
  await expect(page.getByRole("status")).toHaveText("Waiting for your account to register with this code.");

  await setFixture("backends=one&enrollment=discovered");
  await page.getByRole("button", { name: "Check now" }).click();
  const open = page.getByRole("link", { name: "Open backend" });
  await expect(open).toHaveAttribute("href", "/backends/7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01");

  await page.getByRole("link", { name: "← Backends" }).click();
  const row = page.getByRole("row").filter({ hasText: "Production" });
  await expect(row.getByRole("link", { name: "Production" })).toBeVisible();
  await expect(row.getByRole("cell").nth(1)).toHaveText(/s ago$/);
});
