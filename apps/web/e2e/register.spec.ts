import { expect, test } from "@playwright/test";

import { setFixture, signIn } from "./session.ts";

// The register journey against the production image and the fixture API (dev/fixture-api.mjs).
test.beforeEach(async ({ context, baseURL }) => {
  await signIn(context, baseURL);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL! });
});

test("a tenant owner registers their first backend and opens it", async ({ page }) => {
  await setFixture("backends=empty&enrollment=pending");

  await page.goto("/backends");
  await expect(page.getByRole("heading", { name: "Backends" })).toBeVisible();
  await expect(page.getByText("No backends registered. Register one to start discovery.")).toBeVisible();

  await page.getByRole("link", { name: "Register backend" }).click();
  await expect(page.getByRole("heading", { name: "Register backend" })).toBeVisible();
  await page.getByRole("button", { name: "Create enrollment" }).click();

  await expect(page.getByTestId("code-expiry")).toHaveText(/^Expires in (1 hour|\d+ minutes) · single use$/);
  await expect(page.getByText("Enrollment token")).toHaveCount(0);
  // The image runs with a published Governor release configured, so the install is one ready root module.
  await expect(page.getByRole("heading", { name: "2. Install HyperShell" })).toBeVisible();
  const install = page.getByTestId("code-fragment").filter({ hasText: "module \"hypershell\"" });
  await expect(install).toContainText('aws_region = "<your AWS region>"');
  await expect(install).toContainText("ref=v0.1.3");
  await expect(page.getByText(/agentcore-bootstrap/u)).toHaveCount(0);
  const command = page.getByTestId("code-fragment").filter({ hasText: "aws secretsmanager create-secret" });
  await expect(command).toContainText("--name hypershell/governor-credential");
  await expect(command).toContainText("--secret-string 'enr_••••••••••••••••'");
  await expect(command).not.toContainText("Zml4dHVyZS1jb2RlLW9ubHk");
  await command.getByRole("button", { name: "Copy" }).click();
  await expect(command.getByRole("button", { name: "Copy" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Notifications" }).getByText("Copied to clipboard.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("Zml4dHVyZS1jb2RlLW9ubHk");
  await command.getByRole("button", { name: "Show code" }).click();
  await expect(command).toContainText("Zml4dHVyZS1jb2RlLW9ubHk");
  await expect(page.getByRole("status").filter({ hasText: "Waiting for your account to register with this code." }))
    .toHaveText("Waiting for your account to register with this code.");

  await setFixture("enrollment=discovered");
  await page.getByRole("button", { name: "Check now" }).click();
  const open = page.getByRole("link", { name: "Open backend" });
  await expect(open).toHaveAttribute("href", "/backends/c4d5e6f7-1a2b-4c3d-8e9f-0a1b2c3d4e5f");
  await expect(page.getByRole("region", { name: "Notifications" }).getByText("Backend registered.")).toBeVisible();

  await page.getByRole("link", { name: "← Backends" }).click();
  const row = page.getByRole("row").filter({ hasText: "Staging" });
  await expect(row.getByRole("link", { name: "Staging" })).toBeVisible();
  await expect(row.getByRole("cell").nth(1)).toHaveText(/s ago$/);
});
