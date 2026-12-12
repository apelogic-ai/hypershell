import { expect, test } from "@playwright/test";
import { join } from "node:path";

import { setFixture, signIn } from "./session.ts";

const PRODUCTION = "/backends/7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01";
const screenshotDirectory = process.env.LANE_SCREENSHOT_DIR;

test.beforeEach(async ({ context, baseURL }) => {
  await signIn(context, baseURL);
  await setFixture("backends=one&inventory=reported&scans=reset");
});
test("Findings shows driver-reported severity, state and remediation", async ({ page }) => {
  await page.goto(`${PRODUCTION}?tab=findings`);
  const findings = page.getByRole("table", { name: "Findings" });

  const headers = findings.getByRole("columnheader");
  await expect(headers).toHaveCount(5);
  expect(await headers.allTextContents()).toEqual([
    "Resource", "Finding", "Severity", "State", "What to do",
  ]);
  const runtime = findings.getByRole("row").filter({ hasText: "The agent can be started outside an enforced entry path." });
  await expect(runtime).toContainText("Customer support agent");
  await expect(runtime).toContainText("Medium");
  await expect(runtime).toContainText("Open");
  await expect(runtime).toContainText("Review the reported boundary and make its check enforce decisions.");

  const unsignedGateway = findings.getByRole("row").filter({ hasText: "The gateway does not check caller identity." });
  await expect(unsignedGateway).toContainText("High");
  await expect(unsignedGateway).toContainText("Open");
  await expect(findings.getByText("Govern this")).toHaveCount(0);

  if (screenshotDirectory !== undefined) {
    await page.screenshot({ path: join(screenshotDirectory, "findings-severity-state-desktop.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(screenshotDirectory, "findings-severity-state-phone.png"), fullPage: true });
  }

  await runtime.getByRole("link", { name: "Customer support agent" }).click();
  await expect(page).toHaveURL(/\/agents\/arn%3Aaws%3Abedrock-agentcore/u);
  await expect(page.getByRole("heading", { name: "What keeps it from being governed" })).toBeVisible();
  await expect(page.getByText("The gateway does not have an enforced request check.", { exact: true })).toBeVisible();
  await page.getByRole("navigation", { name: "Agent sections" }).getByRole("link", { name: "Instances" }).click();
  await expect(page.getByRole("heading", { name: "Instances" })).toBeVisible();
});

test("a finding opens its exact report with resources, evidence and driver remediation", async ({ page }) => {
  await page.goto(`${PRODUCTION}?tab=findings`);
  await page.getByRole("link", { name: "The gateway does not have an enforced request check." }).first().click();

  await expect(page).toHaveURL(/\/backends\/7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01\/findings\/1\?report=/u);
  await expect(page.getByRole("heading", { level: 1, name: "The gateway does not have an enforced request check." })).toBeVisible();
  await expect(page.getByText("Medium")).toBeVisible();
  await expect(page.getByText("Open")).toBeVisible();
  await expect(page.getByText("gateway.interceptor.unapproved")).toBeVisible();
  await expect(page.getByText("Tool requests")).toBeVisible();
  await expect(page.getByRole("list", { name: "Affected resources" })).toContainText("Request check");
  const evidence = page.getByRole("table", { name: "Evidence" });
  await expect(evidence).toContainText("Expected interceptor ARN");
  await expect(evidence).toContainText("hypershell-admission:live");
  await expect(page.getByRole("heading", { level: 2, name: "Proposed fix" })).toBeVisible();
  await expect(page.getByText("Review the reported boundary and make its check enforce decisions.")).toBeVisible();
  await expect(page.getByText("Enforce now")).toHaveCount(0);
  await expect(page.getByText("Observe first")).toHaveCount(0);

  if (screenshotDirectory !== undefined) {
    await page.screenshot({ path: join(screenshotDirectory, "finding-detail-desktop.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(evidence).toBeVisible();
    await page.screenshot({ path: join(screenshotDirectory, "finding-detail-phone.png"), fullPage: true });
  }
});

test("a managed harness reports its neutral finding without inventing a fix flow", async ({ page }) => {
  await setFixture("backends=one&inventory=harness&scans=reset");
  await page.goto(`${PRODUCTION}?tab=findings`);

  const findings = page.getByRole("table", { name: "Findings" });
  const harness = findings.getByRole("row").filter({ hasText: "Managed harness starts are not checked by an enforced entry boundary." });
  await expect(harness).toContainText("Managed ticket triage");
  await expect(harness).toContainText("Starts Managed ticket triage");
  await expect(harness).toContainText("Caller");
  await expect(harness).toContainText("Medium");
  await expect(harness).toContainText("Open");
  await expect(harness).toContainText("Keep tool checks enforced and add a governed start boundary when the backend supports one.");
  await expect(findings.getByText("Govern this")).toHaveCount(0);
});
