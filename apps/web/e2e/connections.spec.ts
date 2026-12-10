import { expect, test, type Page } from "@playwright/test";

import { connectionRequest, setFixture, signIn } from "./session.ts";

test.beforeEach(async ({ context, baseURL }) => {
  await signIn(context, baseURL);
  await setFixture("backends=one&connections=reset");
});

async function openForm(page: Page) {
  await page.goto("/connections");
  await expect(page.getByRole("heading", { level: 1, name: "Connections" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Jira" })).toBeVisible();
  await page.getByRole("button", { name: "Add" }).click();
  await expect(page).toHaveURL(/\/connections$/u);
  await expect(page.getByLabel("Client secret")).toHaveAttribute("type", "password");
}

async function addConnection(page: Page) {
  await openForm(page);
  await page.getByLabel("Name").fill("Work items");
  await page.getByLabel("Jira site address").fill("https://example-team.atlassian.net");
  await page.getByLabel("Client ID").fill("browser-client-id");
  await page.getByLabel("Client secret").fill("browser-client-secret");
  await page.getByRole("button", { name: "Add connection" }).click();
  await expect(page.getByText("Jira connection added.")).toBeVisible();
  await expect(page.getByText("Work items · Setting up")).toBeVisible();
  await expect(page).toHaveURL(/\/connections$/u);

  const request = await connectionRequest();
  expect(request).toMatchObject({
    backendId: "7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01",
    connectionKind: "jira",
    name: "work-items",
    displayName: "Work items",
    parameters: { cloudId: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b" },
    authorization: { mode: "service" },
    encryptedValue: {
      format: "encrypted",
      version: 2,
      suite: "RSA-OAEP-256+A256GCM",
      recipients: [{ keyId: "test-only-key-4096", algorithm: "RSA-OAEP-256" }],
    },
  });
  expect(JSON.stringify(request)).not.toContain("browser-client-id");
  expect(JSON.stringify(request)).not.toContain("browser-client-secret");
}

async function deleteConnection(page: Page) {
  await setFixture("connections=existing");
  await page.goto("/connections");
  const deletable = page.getByText("Work items", { exact: true }).locator("xpath=ancestor::*[@data-slot='card']");
  const bound = page.getByText("Release notes", { exact: true }).locator("xpath=ancestor::*[@data-slot='card']");
  await expect(bound.getByRole("button", { name: "Delete" })).toBeDisabled();
  await expect(bound.getByText("Agents are using this connection.")).toBeVisible();
  await deletable.getByRole("button", { name: "Delete" }).click();
  await expect(deletable.getByText("Delete Work items?")).toBeVisible();
  await deletable.getByRole("button", { name: "Delete" }).click();
  await expect(deletable.getByText("Connection deletion started.")).toBeVisible();
  await expect(page).toHaveURL(/\/connections$/u);
  if (process.env.WEB_E2E_SCREENSHOTS === "1") {
    const size = page.viewportSize()?.width === 400 ? "phone" : "desktop";
    await page.screenshot({ path: `e2e/screenshots/connection-delete-${size}.png`, fullPage: true });
  }
}

test.describe("at desktop width", () => {
  test.use({ viewport: { width: 1280, height: 900 } });
  test("Jira is added without leaving the page or sending plaintext", async ({ page }) => {
    await addConnection(page);
  });

  test("an unbound connection is deleted after one confirmation", async ({ page }) => {
    await deleteConnection(page);
  });
});

test.describe("at phone width", () => {
  test.use({ viewport: { width: 400, height: 860 } });
  test("Jira is added in the same compact form", async ({ page }) => {
    await addConnection(page);
  });

  test("connection deletion stays compact and in place", async ({ page }) => {
    await deleteConnection(page);
  });

  test("an invalid site address stays in the form with a plain message", async ({ page }) => {
    await openForm(page);
    await page.getByLabel("Name").fill("Work items");
    await page.getByLabel("Jira site address").fill("https://wrong.example");
    await page.getByLabel("Client ID").fill("id");
    await page.getByLabel("Client secret").fill("secret");
    await page.getByRole("button", { name: "Add connection" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Enter a Jira site address" })).toBeVisible();
    await expect(page.getByLabel("Jira site address")).toHaveValue("https://wrong.example");
    await expect(page).toHaveURL(/\/connections$/u);
  });
});
