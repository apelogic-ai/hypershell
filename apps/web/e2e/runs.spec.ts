import { expect, test } from "@playwright/test";
import { join } from "node:path";

import { signIn } from "./session.ts";

const screenshotDirectory = process.env.LANE_SCREENSHOT_DIR;

test.beforeEach(async ({ context, baseURL }) => {
  await signIn(context, baseURL);
});

test("lists runs with filters and opens a recorded run", async ({ page }) => {
  await page.goto("/runs");
  await expect(page.getByRole("heading", { name: "Runs" })).toBeVisible();
  const table = page.getByRole("table", { name: "Runs" });
  await expect(table.getByRole("columnheader", { name: "Result" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Role" })).toBeVisible();
  if (screenshotDirectory !== undefined) {
    await page.screenshot({ path: join(screenshotDirectory, "desktop-runs.png"), fullPage: true });
  }
  await page.getByRole("link", { name: "run-5c2e9a" }).click();
  await expect(page).toHaveURL(/\/runs\/run-5c2e9a$/u);
  await expect(page.getByRole("heading", { name: "Admission" })).toBeVisible();
  await expect(page.getByText("This call needs approval.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Held" })).toBeVisible();
  await expect(page.getByText("No artifact access requests recorded.")).toBeVisible();
  if (screenshotDirectory !== undefined) {
    await page.screenshot({ path: join(screenshotDirectory, "desktop-run.png"), fullPage: true });
  }
});

test("the run page fits a phone without hiding its verdict", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 860 });
  await page.goto("/runs/run-5c2e9a");
  await expect(page.getByText("Held", { exact: true }).last()).toBeVisible();
  await expect(page.getByRole("region", { name: "Run token" }).getByText("Not recorded").first()).toBeVisible();
  const width = await page.evaluate(() => ({ body: document.body.scrollWidth, viewport: window.innerWidth }));
  expect(width.body).toBeLessThanOrEqual(width.viewport);
  if (screenshotDirectory !== undefined) {
    await page.screenshot({ path: join(screenshotDirectory, "phone-run.png"), fullPage: true });
    await page.goto("/runs");
    await page.screenshot({ path: join(screenshotDirectory, "phone-runs.png"), fullPage: true });
  }
});
