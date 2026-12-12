import { join } from "node:path";
import { expect, test } from "@playwright/test";

import { setFixture, signIn } from "./session.ts";

const screenshotDirectory = process.env.HOME_SCREENSHOT_DIR;

test.beforeEach(async ({ context, baseURL }) => {
  await signIn(context, baseURL);
  await setFixture("backends=two&inventory=reported&scans=reset");
});

test("Home shows fleet posture from neutral backend, finding and run data", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();

  const backends = page.getByRole("table", { name: "Backend posture" });
  const production = backends.getByRole("row").filter({ hasText: "Production" });
  await expect(production).toContainText(/\d+ governed/u);
  await expect(production).toContainText(/\d+ gaps/u);
  const staging = backends.getByRole("row").filter({ hasText: "Staging" });
  await expect(staging).toContainText("Openshell");
  await expect(staging).toContainText("Graph not reported");
  await expect(staging).not.toContainText("0 gaps");

  const findings = page.getByRole("table", { name: "Open findings" });
  await expect(findings.getByText("A reported setting no longer matches the setting the Governor wrote.")).toBeVisible();
  await expect(findings.getByText("High").first()).toBeVisible();
  await expect(findings.getByRole("link", { name: "Customer support agent" }).first()).toHaveAttribute("href", /\/agents\//u);
  const unknown = page.getByRole("table", { name: "Findings with state not reported" });
  await expect(unknown.getByText("Lifecycle state was not reported by an older Governor.")).toBeVisible();
  await expect(unknown.getByText("State not reported")).toBeVisible();

  const agents = page.getByRole("table", { name: "Agents with gaps" });
  await expect(agents.getByRole("link", { name: "Customer support agent" })).toBeVisible();
  await expect(agents).toContainText("1 open finding");

  const runs = page.getByRole("table", { name: "Recent refusals and held runs" });
  await expect(runs.getByRole("link", { name: "run-5c2e9a" })).toHaveAttribute("href", "/held-runs/run-5c2e9a");
  await expect(runs.getByRole("link", { name: "run-7a3d1f" })).toHaveAttribute("href", "/runs/run-7a3d1f");
  await expect(runs).toContainText("Held");
  await expect(runs).toContainText("Refused");

  if (screenshotDirectory !== undefined) {
    await page.screenshot({ path: join(screenshotDirectory, "home-posture-desktop.png"), fullPage: true });
  }
});

test("Home keeps the complete fleet posture readable on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  await expect(page.getByText("Graph not reported", { exact: false })).toBeVisible();
  await expect(page.getByRole("table", { name: "Open findings" })).toBeVisible();
  await expect(page.getByRole("table", { name: "Recent refusals and held runs" })).toBeVisible();
  const width = await page.evaluate(() => ({ body: document.body.scrollWidth, viewport: window.innerWidth }));
  expect(width.body).toBeLessThanOrEqual(width.viewport);

  if (screenshotDirectory !== undefined) {
    await page.screenshot({ path: join(screenshotDirectory, "home-posture-phone.png"), fullPage: true });
  }
});
