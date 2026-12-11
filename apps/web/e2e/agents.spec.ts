import { join } from "node:path";
import { expect, test } from "@playwright/test";

import { setFixture, signIn } from "./session.ts";

const screenshotDirectory = process.env.LANE_SCREENSHOT_DIR;

test.beforeEach(async ({ context, baseURL }) => {
  await signIn(context, baseURL);
  await setFixture("backends=one&inventory=reported");
});

test.describe("at desktop width", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("lists discovered and registered agents with assurance", async ({ page }) => {
    await page.goto("/agents");
    const main = page.locator("main");
    await expect(main.getByRole("link", { name: "Customer support agent" })).toBeVisible();
    await expect(main.getByRole("listitem").filter({ hasText: "Customer support agent" })).toContainText("Attested");
    await expect(main.getByRole("link", { name: "deployment-reviewer" })).toBeVisible();
    await expect(main.getByRole("listitem").filter({ hasText: "deployment-reviewer" })).toContainText("Vouched");
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "desktop-agents.png"), fullPage: true });
    }
    await page.goto("/agents/deployment-reviewer");
    await expect(page.getByRole("heading", { name: "High-privilege tools on a shared runtime" })).toBeVisible();
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "desktop-agent-high-privilege.png"), fullPage: true });
    }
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
    }
  });
});
