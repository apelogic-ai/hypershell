import { join } from "node:path";
import { expect, test } from "@playwright/test";

import { setFixture, signIn } from "./session.ts";

const screenshotDirectory = process.env.LANE_SCREENSHOT_DIR;

test.beforeEach(async ({ context, baseURL }) => {
  await signIn(context, baseURL);
  await setFixture("backends=one&inventory=reported&agents=reset");
});

test.describe("at desktop width", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("lists discovered and registered agents with assurance", async ({ page }) => {
    await page.goto("/agents");
    const main = page.locator("main");
    const discovered = main.getByRole("link", { name: "Customer support agent" });
    await expect(discovered).toBeVisible();
    await expect(main.getByRole("listitem").filter({ hasText: "Customer support agent" })).toContainText("Attested");
    await expect(main.getByRole("link", { name: "deployment-reviewer" })).toBeVisible();
    await expect(main.getByRole("listitem").filter({ hasText: "deployment-reviewer" })).toContainText("Vouched");
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "desktop-agents.png"), fullPage: true });
    }
    await discovered.click();
    await expect(page.getByRole("heading", { name: "Instances" })).toBeVisible();
    await expect(page.getByText("Not reported. The backend does not list runtime sessions.")).toBeVisible();

    await page.goto("/agents/deployment-reviewer");
    await expect(page.getByRole("heading", { name: "High-privilege tools on a shared runtime" })).toBeVisible();
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "desktop-agent-high-privilege.png"), fullPage: true });
    }
  });

  test("registers, edits and unregisters an agent from a discovered launcher", async ({ page }) => {
    await page.goto("/agents");
    await page.getByRole("link", { name: "Register agent" }).click();
    await expect(page.getByRole("heading", { name: "Register agent" })).toBeVisible();
    await page.getByLabel("Agent ID").fill("release-reviewer");
    await page.getByLabel("Name").fill("Release reviewer");
    await page.getByLabel("Owner").fill("Release team");
    await page.getByRole("checkbox", { name: "getIssue" }).check();
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "desktop-register-agent.png"), fullPage: true });
    }
    await page.getByRole("button", { name: "Register agent" }).click();
    await expect(page).toHaveURL(/\/agents\/release-reviewer$/u);
    await expect(page.getByText("Release reviewer", { exact: true })).toBeVisible();
    await expect(page.getByRole("definition").filter({ hasText: "getIssue" })).toBeVisible();

    await page.getByRole("checkbox", { name: "getIssue" }).uncheck();
    await page.getByRole("checkbox", { name: "editIssue" }).check();
    await page.getByRole("button", { name: "Save envelope" }).click();
    await expect(page.getByText("Envelope saved.")).toBeVisible();
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "desktop-manage-agent.png"), fullPage: true });
    }
    await page.getByRole("button", { name: "Unregister" }).click();
    await expect(page.getByText("Unregister this agent?")).toBeVisible();
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "desktop-unregister-agent.png"), fullPage: true });
    }
    await page.getByRole("button", { name: "Unregister agent" }).click();
    await expect(page).toHaveURL(/\/agents$/u);
    await expect(page.getByRole("link", { name: "Release reviewer" })).not.toBeVisible();
  });
});

test.describe("at phone width", () => {
  test.use({ viewport: { width: 400, height: 860 } });

  test("shows a registered agent's vouch and launcher without cutting the page", async ({ page }) => {
    await page.goto("/agents/deployment-reviewer");
    const main = page.locator("main");
    await expect(main.getByText("Vouched", { exact: true })).toBeVisible();
    await expect(main.locator("dd.font-mono").filter({ hasText: "deployment-reviewer" })).toBeVisible();
    await expect(main.getByText("shared-launcher", { exact: false })).toBeVisible();
    await expect(main.getByText("Platform team", { exact: true })).toBeVisible();
    await expect(main.getByRole("heading", { name: "High-privilege tools on a shared runtime" })).toBeVisible();
    await expect(main.getByText("createDeployment", { exact: false })).toBeVisible();
    await expect(main.getByText("legacyAdminTool", { exact: false })).toBeVisible();
    await expect(main.getByText("Move this agent to its own runtime", { exact: false })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "phone-agent.png"), fullPage: true });
      await page.screenshot({ path: join(screenshotDirectory, "phone-manage-agent.png"), fullPage: true });
    }
    await main.getByRole("button", { name: "Unregister" }).click();
    await expect(main.getByText("Unregister this agent?")).toBeVisible();
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "phone-unregister-agent.png"), fullPage: true });
    }
  });

  test("fits agent registration on a phone", async ({ page }) => {
    await page.goto("/agents/register");
    await expect(page.getByRole("heading", { name: "Register agent" })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "editIssue" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "phone-register-agent.png"), fullPage: true });
    }
  });
});
