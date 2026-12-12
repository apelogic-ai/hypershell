import { expect, test } from "@playwright/test";

import { signIn } from "./session.ts";

test.beforeEach(async ({ context, baseURL }) => {
  await signIn(context, baseURL);
});

test("account details, unavailable deletion and sign out live on Settings", async ({ baseURL, page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Account", exact: true })).toBeVisible();
  for (const value of [
    "Alex Example",
    "alex@example.test",
    "3b2a1c0d-0000-4000-8000-000000000001",
    "example-tenant",
    "Okta",
  ]) {
    await expect(page.getByRole("main").getByText(value)).toBeVisible();
  }
  await expect(page.getByRole("button", { name: "Delete account — Not available yet" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  const response = await page.request.post("/sign-out", {
    headers: { origin: `https://${new URL(baseURL!).host}` },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(303);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in to HyperShell" })).toBeVisible();
});

test("Home has no account metadata or sign-out action", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
  await expect(page.getByText("alex@example.test")).toHaveCount(0);
  await expect(page.getByText("3b2a1c0d-0000-4000-8000-000000000001")).toHaveCount(0);
  await expect(page.getByText("Example sign-in")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
});

test("the bottom user card labels only tenant admins", async ({ context, baseURL, page }) => {
  await page.goto("/");
  const sidebar = page.locator("aside");
  const account = sidebar.getByRole("link", { name: /Alex Example/u });
  await expect(account).toHaveAttribute("href", "/settings");
  await expect(account.getByText("Admin")).toBeVisible();
  const sidebarBox = await sidebar.boundingBox();
  const accountBox = await account.boundingBox();
  expect(sidebarBox!.y + sidebarBox!.height - (accountBox!.y + accountBox!.height)).toBeLessThan(30);

  await context.clearCookies();
  await signIn(context, baseURL, "member");
  await page.reload();
  await expect(sidebar.getByRole("link", { name: /Alex Example/u })).toBeVisible();
  await expect(sidebar.getByText("Admin")).toHaveCount(0);
});
