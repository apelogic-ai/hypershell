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
  const rowCells = table.locator('[data-row-kind="data"]').first().getByRole("cell");
  const cellsDoNotOverlap = await rowCells.evaluateAll((cells) => cells.every((cell, index) => {
    const next = cells[index + 1];
    return next === undefined || cell.getBoundingClientRect().right <= next.getBoundingClientRect().left;
  }));
  expect(cellsDoNotOverlap).toBe(true);
  for (const index of [1, 2, 3]) {
    const clipsLongText = await rowCells.nth(index).locator("span").first().evaluate((element) => {
      const style = getComputedStyle(element);
      return style.display === "block" && style.overflowX === "hidden" && style.textOverflow === "ellipsis";
    });
    expect(clipsLongText).toBe(true);
  }
  if (screenshotDirectory !== undefined) {
    await page.screenshot({ path: join(screenshotDirectory, "desktop-runs.png"), fullPage: true });
  }
  await page.getByRole("link", { name: "run-5c2e9a" }).click();
  await expect(page).toHaveURL(/\/runs\/run-5c2e9a$/u);
  await expect(page.getByRole("heading", { level: 1, name: "run-5c2e9a" })).toBeVisible();
  await expect(page.getByText("Needs approval", { exact: true })).toBeVisible();
  await expect(page.getByText("This call needs approval.")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Held" })).toBeVisible();
  // Nothing unrecorded is spelled out; the rest is under Details.
  await expect(page.getByText("Not recorded")).toHaveCount(0);
  await page.getByText("Details", { exact: true }).click();
  await expect(page.getByRole("heading", { name: "Admission" })).toBeVisible();
  if (screenshotDirectory !== undefined) {
    await page.screenshot({ path: join(screenshotDirectory, "desktop-run.png"), fullPage: true });
  }
});

test("the run page fits a phone without hiding its verdict", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 860 });
  await page.goto("/runs/run-5c2e9a");
  await expect(page.getByText("Needs approval", { exact: true })).toBeVisible();
  await expect(page.getByText("Not recorded")).toHaveCount(0);
  const width = await page.evaluate(() => ({ body: document.body.scrollWidth, viewport: window.innerWidth }));
  expect(width.body).toBeLessThanOrEqual(width.viewport);
  if (screenshotDirectory !== undefined) {
    await page.screenshot({ path: join(screenshotDirectory, "phone-run.png"), fullPage: true });
    await page.goto("/runs");
    await page.screenshot({ path: join(screenshotDirectory, "phone-runs.png"), fullPage: true });
  }
});
