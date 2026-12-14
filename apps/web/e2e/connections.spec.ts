import { expect, test, type Page } from "@playwright/test";

import {
  DELEGATED_AUTHORIZATION_STORAGE_KEY,
  serializeDelegatedAuthorizationState,
} from "../src/lib/delegated-authorization.ts";
import { connectionRequest, setFixture, signIn } from "./session.ts";

const delegatedState = serializeDelegatedAuthorizationState({
  backendId: "7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01",
  connectionId: "5f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b",
  authorizationRequestId: "6f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b",
});

const expectNoPageOverflow = async (page: Page) => {
  const layout = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    offenders: [...document.querySelectorAll<HTMLElement>("body *")]
      .map((element) => ({
        tag: element.tagName,
        className: element.className,
        right: Math.round(element.getBoundingClientRect().right),
        width: Math.round(element.getBoundingClientRect().width),
      }))
      .filter(({ right }) => right > window.innerWidth)
      .slice(-8),
  }));
  expect(layout, JSON.stringify(layout)).toMatchObject({
    document: layout.viewport,
  });
};

test.beforeEach(async ({ context, baseURL }) => {
  await signIn(context, baseURL);
  await setFixture("backends=one&connections=reset");
});

async function openForm(page: Page) {
  await page.goto("/connections");
  await expect(page.getByRole("heading", { level: 1, name: "Connections" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Backend" })).toHaveText("Production");
  await page.getByRole("region", { name: "Service accounts" }).getByRole("button", { name: "Add account" }).click();
  await page.getByRole("dialog", { name: "Add a service account" }).getByRole("button", { name: "Jira" }).click();
  await expect(page).toHaveURL(/\/connections$/u);
  await expect(page.getByLabel("Client secret")).toHaveAttribute("type", "password");
}

async function addConnection(page: Page) {
  await openForm(page);
  await page.getByLabel("Name").fill("Work items");
  await page.getByLabel("The Jira site's cloud ID.").fill("3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b");
  await page.getByLabel("Client ID").fill("browser-client-id");
  await page.getByLabel("Client secret").fill("browser-client-secret");
  // The backend's suggestion fills the scopes in, and the admin narrows them.
  await expect(page.getByLabel("Scopes")).toHaveValue("read:jira-work write:jira-work");
  await page.getByLabel("Scopes").fill("read:jira-work");
  await page.getByRole("dialog", { name: "Add Jira account" }).getByRole("button", { name: "Add account" }).click();
  await expect(page.getByRole("dialog", { name: "Add Jira account" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Notifications" }).getByText("Work items added.")).toBeVisible();
  await expect(page.locator("p").getByText(/Work items added/u)).toHaveCount(0);
  await expect(page).toHaveURL(/\/connections$/u);

  const request = await connectionRequest();
  expect(request).toMatchObject({
    backendId: "7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01",
    connectionKind: "jira",
    name: "work-items",
    displayName: "Work items",
    parameters: { cloudId: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b" },
    authorization: { mode: "service", requestedScopes: ["read:jira-work"] },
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

async function setUpDelegatedConnection(page: Page) {
  await page.goto("/connections");
  const users = page.getByRole("region", { name: "User accounts" });
  await users.getByRole("button", { name: "Set up Jira OAuth app" }).click();
  const dialog = page.getByRole("dialog", { name: "Set up Jira OAuth app" });
  await expect(dialog).toBeVisible();
  await page.evaluate(async () => {
    await Promise.all(document.getAnimations().map(async (animation) => {
      try { await animation.finished; } catch { /* A cancelled animation is already finished for evidence. */ }
    }));
  });
  await expect(dialog).toHaveCSS("opacity", "1");
  if (process.env.WEB_E2E_SCREENSHOTS === "1") {
    const size = page.viewportSize()?.width === 400 ? "phone" : "desktop";
    await page.screenshot({
      path: `e2e/screenshots/connections-oauth-app-form-${size}.png`,
      animations: "disabled",
      fullPage: true,
    });
  }
  await expect(page.getByText("A label for this OAuth app on the Connections page.")).toBeVisible();
  await expect(page.getByLabel("Client secret")).toHaveAttribute("type", "password");
  await expect(page.getByLabel("Client secret")).toHaveAttribute("autocomplete", "off");
  await page.getByLabel("Name").fill("Jira OAuth app");
  await page.getByLabel("Jira cloud ID").fill("3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b");
  await page.getByLabel("Client ID").fill("browser-client-id");
  await page.getByLabel("Client secret").fill("browser-client-secret");
  await page.getByRole("button", { name: "Save OAuth app" }).click();
  await expect(page.getByText(/Jira OAuth app saved/u)).toHaveCount(0);
  await expect(users.getByRole("button", { name: "Connect Jira OAuth app", exact: true })).toBeEnabled();
  await expect(users.getByText("https://identity.example.test/oauth/callback/provider-1")).toBeVisible();
  await expect(users.getByRole("button", { name: "Copy Jira OAuth app callback URL" })).toBeVisible();
  await expect(users.getByRole("button", { name: "Disconnect Jira OAuth app" })).toBeVisible();
  const request = await connectionRequest();
  expect(request).toMatchObject({
    backendId: "7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01",
    connectionKind: "jira",
    authorization: {
      mode: "delegated",
      subjectRef: "3b2a1c0d-0000-4000-8000-000000000001",
      requestedScopes: ["read:jira-work", "write:jira-work", "read:jira-user", "offline_access"],
    },
  });
  expect(JSON.stringify(request)).not.toContain("browser-client-id");
  expect(JSON.stringify(request)).not.toContain("browser-client-secret");
}

async function openAuthorizationResult(page: Page, outcome: "success" | "different") {
  await setFixture(`connections=delegated&authorization=${outcome}`);
  await page.goto("/connections");
  await page.evaluate(
    ({ key, value }) => sessionStorage.setItem(key, value),
    { key: DELEGATED_AUTHORIZATION_STORAGE_KEY, value: delegatedState },
  );
  await page.goto("/connections/result?session_id=urn%3Aexample%3Areturned");
}

async function deleteConnection(page: Page) {
  await setFixture("connections=existing");
  await page.goto("/connections");
  const deletable = page.getByRole("row", { name: /Work items/u });
  const bound = page.getByRole("row", { name: /Release notes/u });
  await expect(bound.getByRole("button", { name: "Delete" })).toBeDisabled();
  await expect(bound.getByText("Agents are using this connection.")).toBeVisible();
  await deletable.getByRole("button", { name: "Delete" }).click();
  await expect(deletable.getByText("Delete Work items?")).toBeVisible();
  await deletable.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("region", { name: "Notifications" }).getByText("Deleting Work items.")).toBeVisible();
  await expect(deletable.getByText("Deleting")).toBeVisible();
  await expect(deletable.getByRole("button", { name: "Delete" })).toHaveCount(0);
  await expect(page).toHaveURL(/\/connections$/u);
  await expectNoPageOverflow(page);
  if (process.env.WEB_E2E_SCREENSHOTS === "1") {
    const size = page.viewportSize()?.width === 400 ? "phone" : "desktop";
    await page.screenshot({
      path: `e2e/screenshots/connection-delete-${size}.png`,
      fullPage: true,
    });
  }
}

test.describe("at desktop width", () => {
  test.use({ viewport: { width: 1280, height: 900 } });
  test("a declared service account is added without leaving the page or sending plaintext", async ({ page }) => {
    await addConnection(page);
  });

  test("an unbound connection is deleted after one confirmation", async ({ page }) => {
    await deleteConnection(page);
  });

  test("an admin sets up a write-only OAuth app and starts Connect", async ({ page }) => {
    await setUpDelegatedConnection(page);
    await page.getByRole("button", { name: "Connect Jira OAuth app", exact: true }).click();
    await expect(page).toHaveURL(/\/connections\/authorize$/u);
    await expect(page.getByText("Preparing the secure sign-in link…")).toBeVisible();
    if (process.env.WEB_E2E_SCREENSHOTS === "1") {
      await page.screenshot({ path: "e2e/screenshots/connections-authorization-waiting-desktop.png", fullPage: true });
      await page.goto("/connections");
      await expect(page.getByRole("region", { name: "User accounts" })
        .getByText("https://identity.example.test/oauth/callback/provider-1")).toBeVisible();
      await page.screenshot({ path: "e2e/screenshots/connections-delegated-desktop.png", fullPage: true });
    }
  });
});

test.describe("at phone width", () => {
  test.use({ viewport: { width: 400, height: 860 } });
  test("a declared service account is added in the same compact form", async ({ page }) => {
    await addConnection(page);
  });

  test("connection deletion stays compact and in place", async ({ page }) => {
    await deleteConnection(page);
  });

  test("delegated OAuth setup stays compact", async ({ page }) => {
    await setUpDelegatedConnection(page);
    await expectNoPageOverflow(page);
    if (process.env.WEB_E2E_SCREENSHOTS === "1") {
      await page.screenshot({ path: "e2e/screenshots/connections-delegated-phone.png", fullPage: true });
    }
    await page.getByRole("button", { name: "Connect Jira OAuth app", exact: true }).click();
    await expect(page).toHaveURL(/\/connections\/authorize$/u);
    await expect(page.getByText("Preparing the secure sign-in link…")).toBeVisible();
    await expectNoPageOverflow(page);
    if (process.env.WEB_E2E_SCREENSHOTS === "1") {
      await page.screenshot({ path: "e2e/screenshots/connections-authorization-waiting-phone.png", fullPage: true });
    }
  });
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "phone", width: 400, height: 860 },
]) {
  test.describe(`evidence at ${viewport.name} width`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });
    test("shows the selected backend's empty state", async ({ page }) => {
      await setFixture("backends=two&connections=reset");
      await page.goto("/connections?backend=c4d5e6f7-1a2b-4c3d-8e9f-0a1b2c3d4e5f");
      await expect(page.getByText("This backend has not declared any connection systems.")).toBeVisible();
      if (process.env.WEB_E2E_SCREENSHOTS === "1")
        await page.screenshot({
          path: `e2e/screenshots/connections-empty-${viewport.name}.png`,
          fullPage: true,
        });
    });
    test("shows a Failed connection and its reason", async ({ page }) => {
      await setFixture("backends=one&connections=failed");
      await page.goto("/connections");
      const users = page.getByRole("region", { name: "User accounts" });
      await expect(users.getByRole("button", { name: "Reconnect Jira OAuth app" })).toBeEnabled();
      await expect(users.getByRole("button", { name: "Disconnect Jira OAuth app" })).toBeEnabled();
      if (viewport.name === "desktop") {
        await expect(users.getByRole("columnheader", { name: "Signed in as" })).toBeVisible();
      }
      const failed = page.getByText("Failed (account refused)");
      await expect(failed).toBeVisible();
      await expect(page.getByText("The account was refused.")).toHaveCount(0);
      if (viewport.name === "desktop") {
        const [statusBox, callbackBox] = await Promise.all([
          failed.boundingBox(),
          users.locator('td[data-label="OAuth callback"]').boundingBox(),
        ]);
        expect(statusBox).not.toBeNull();
        expect(callbackBox).not.toBeNull();
        expect(statusBox!.x + statusBox!.width).toBeLessThanOrEqual(callbackBox!.x);
      }
      await expect(users.getByText("Waiting for setup")).toHaveCount(0);
      await users.getByRole("button", { name: "Disconnect Jira OAuth app" }).click();
      await expect(users.getByText("Disconnect Jira OAuth app?")).toHaveCount(0);
      await expect(users.getByRole("button", { name: "Confirm disconnect Jira OAuth app" })).toBeEnabled();
      const cancelDisconnect = users.getByRole("button", { name: "Cancel disconnect Jira OAuth app" });
      await expect(cancelDisconnect).toBeEnabled();
      if (viewport.name === "desktop") {
        const [cancelBox, usersBox] = await Promise.all([cancelDisconnect.boundingBox(), users.boundingBox()]);
        expect(cancelBox).not.toBeNull();
        expect(usersBox).not.toBeNull();
        expect(cancelBox!.x + cancelBox!.width).toBeLessThanOrEqual(usersBox!.x + usersBox!.width);
      }
      await expectNoPageOverflow(page);
      if (process.env.WEB_E2E_SCREENSHOTS === "1")
        await page.screenshot({
          path: `e2e/screenshots/connections-failed-${viewport.name}.png`,
          fullPage: true,
        });
      await users.getByRole("button", { name: "Reconnect Jira OAuth app" }).click();
      const reconnect = page.getByRole("dialog", { name: "Set up Jira OAuth app" });
      await expect(reconnect.getByLabel("Name")).toHaveValue("Jira OAuth app");
      await expect(reconnect.getByLabel("Jira cloud ID")).toHaveValue("3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b");
      await expect(reconnect.getByLabel("Client secret")).toHaveValue("");
    });
    test("shows a Ready service connection without a message line", async ({ page }) => {
      await setFixture("backends=one&connections=existing");
      await page.goto("/connections");
      const row = page.getByRole("row", { name: /Release notes/u });
      const status = row.locator('td[data-label="Status"]');
      await expect(status).toHaveText("Ready");
      await expect(page.getByText("The connection is set up.")).toHaveCount(0);
      await expect(status.locator(".text-red-700")).toHaveCount(0);
      await expectNoPageOverflow(page);
      if (process.env.WEB_E2E_SCREENSHOTS === "1")
        await page.screenshot({
          path: `e2e/screenshots/connections-ready-${viewport.name}.png`,
          fullPage: true,
        });
    });
    test("explains a Pending connection while its backend catches up", async ({ page }) => {
      await setFixture("backends=one&connections=pending");
      await page.goto("/connections");
      const row = page.getByRole("row", { name: /Work items/u });
      await expect(row.getByText(/Pending \((?:\d+s|\d+ min) ago\)/u)).toBeVisible();
      await expect(row.getByText(/Waiting for the backend/u)).toHaveCount(0);
      await expectNoPageOverflow(page);
      if (process.env.WEB_E2E_SCREENSHOTS === "1")
        await page.screenshot({
          path: `e2e/screenshots/connections-pending-${viewport.name}.png`,
          fullPage: true,
        });
    });
    test("shows a successful delegated authorization result", async ({ page }) => {
      await openAuthorizationResult(page, "success");
      await expect(page.getByRole("region", { name: "Notifications" }).getByText("Account connected.")).toBeVisible();
      await expect(page.getByText("Returning to Connections…")).toBeVisible();
      await expect(page.locator("p").getByText(/Account connected/u)).toHaveCount(0);
      await expectNoPageOverflow(page);
      if (process.env.WEB_E2E_SCREENSHOTS === "1") {
        await page.screenshot({
          path: `e2e/screenshots/connections-authorization-success-${viewport.name}.png`,
          fullPage: true,
        });
      }
    });
    test("shows the different-account authorization result", async ({ page }) => {
      await openAuthorizationResult(page, "different");
      await expect(page.getByText(
        "You approved with a different account than the one you signed in with. Sign in to Jira with the same work email you use for HyperShell, then try again.",
      )).toBeVisible();
      await expect(page.getByRole("link", { name: "Return to Connections" })).toBeVisible();
      await expectNoPageOverflow(page);
      if (process.env.WEB_E2E_SCREENSHOTS === "1") {
        await page.screenshot({
          path: `e2e/screenshots/connections-authorization-different-account-${viewport.name}.png`,
          fullPage: true,
        });
      }
    });
    test("keeps notifications fixed in the bottom-right without moving the page", async ({ page }) => {
      await setFixture("connections=delegated");
      await addConnection(page);
      const region = page.getByRole("region", { name: "Notifications" });
      await region.hover();
      const main = page.getByRole("main");
      const before = await main.boundingBox();
      expect(before).not.toBeNull();
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: async () => undefined },
        });
      });
      const copy = page.getByRole("button", { name: "Copy Jira OAuth app callback URL" });
      await copy.click();
      // A copy confirms on the button, not in the notification corner.
      await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
      const success = region.locator('[data-tone="success"]');
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: async () => { throw new Error("blocked"); } },
        });
      });
      await expect(copy).toBeVisible();
      await copy.click();
      const copyErrors = region.locator('[data-tone="error"]').filter({ hasText: "Press Ctrl+C or ⌘C to copy." });
      const error = copyErrors.first();
      await expect(error).toBeVisible();
      expect(await page.evaluate(() => window.getSelection()?.toString())).toContain("/callback");
      const users = page.getByRole("region", { name: "User accounts" });
      await users.getByRole("button", { name: "Disconnect Jira OAuth app" }).click();
      await users.getByRole("button", { name: "Confirm disconnect Jira OAuth app" }).click();
      await expect(region.getByText("That connection could not be deleted. Try again.")).toBeVisible();
      // A second refused copy fills the stack past its three visible notifications.
      await copy.click();
      await expect(region.locator("[data-tone]")).toHaveCount(3);
      await expect(region.getByRole("button", { name: "+1 more" })).toBeVisible();
      await expect(region.getByRole("button", { name: "Clear all" })).toBeVisible();

      const layout = await region.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const toasts = [...element.querySelectorAll<HTMLElement>("[data-tone]")].map((toast) => ({
          fontSize: Number.parseFloat(getComputedStyle(toast).fontSize),
          tint: getComputedStyle(toast).getPropertyValue("--toast-tint").trim(),
          tone: toast.dataset.tone,
        }));
        return {
          bottom: window.innerHeight - box.bottom,
          position: getComputedStyle(element).position,
          right: window.innerWidth - box.right,
          toasts,
        };
      });
      expect(layout.position).toBe("fixed");
      expect(layout.right).toBeLessThanOrEqual(24);
      expect(layout.bottom).toBeLessThanOrEqual(24);
      expect(layout.toasts.every(({ fontSize }) => fontSize >= 10.67)).toBe(true);
      expect(layout.toasts.find(({ tone }) => tone === "error")?.tint).toBe("#b91c1c");
      expect(layout.toasts.filter(({ tone }) => tone !== "error").every(({ tint }) => tint !== "#b91c1c")).toBe(true);
      const after = await main.boundingBox();
      expect(after).not.toBeNull();
      expect({ x: after!.x, y: after!.y, width: after!.width })
        .toEqual({ x: before!.x, y: before!.y, width: before!.width });
      await expectNoPageOverflow(page);
      if (process.env.WEB_E2E_SCREENSHOTS === "1") {
        await page.screenshot({
          path: `e2e/screenshots/notifications-${viewport.name}.png`,
          animations: "disabled",
          fullPage: true,
        });
      }

      await page.mouse.move(0, 0);
      await page.waitForTimeout(6_100);
      await expect(success).toHaveCount(0);
      await expect(error).toBeVisible();
      const openCopyErrors = await copyErrors.count();
      await error.getByRole("button", { name: "Close notification" }).focus();
      await page.keyboard.press("Escape");
      await expect(copyErrors).toHaveCount(openCopyErrors - 1);
    });
  });
}
