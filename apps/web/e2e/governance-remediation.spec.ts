import { expect, test } from "@playwright/test";
import { join } from "node:path";

import { setFixture, signIn } from "./session.ts";

const PRODUCTION = "/backends/7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01";
const screenshotDirectory = process.env.LANE_SCREENSHOT_DIR;

test.beforeEach(async ({ context, baseURL }) => {
  await signIn(context, baseURL);
  await setFixture("backends=one&inventory=reported&scans=reset");
});
test("Findings expands definitive steps using only discovered resource values", async ({ page }) => {
  await page.goto(`${PRODUCTION}?tab=findings`);
  const findings = page.getByRole("table", { name: "Findings" });

  const runtime = findings.getByRole("row").filter({ hasText: "Customer support agent" });
  await runtime.locator("summary").click();
  await expect(runtime.getByText("Control-plane steps")).toBeVisible();
  await expect(runtime.getByText("Customer steps")).toBeVisible();
  await expect(runtime.getByText("Test steps")).toBeVisible();
  await expect(runtime).toContainText("support-agent-x1y2");
  await expect(runtime).toContainText("arn:aws:bedrock-agentcore:us-east-1:000000000000:runtime/support-agent-x1y2");
  await expect(runtime).toContainText("support-entry-k2");
  await expect(runtime.getByTestId("code-fragment")).toContainText("terraform plan");
  await expect(runtime).not.toContainText('module "runtime_closure"');

  const gateway = findings.getByRole("row", { name: /^support-entry Gateway/ });
  await gateway.locator("summary").click();
  await expect(gateway).toContainText("support-entry-k2");
  await expect(gateway).toContainText("arn:aws:lambda:us-east-1:000000000000:function:hypershell-admission:live");
  await expect(gateway).toContainText("Scan now");

  if (screenshotDirectory !== undefined) {
    await page.screenshot({ path: join(screenshotDirectory, "desktop-govern-this.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(screenshotDirectory, "phone-govern-this.png"), fullPage: true });
  }
});

test("a managed harness governs its tools while starts stay ungoverned", async ({ page }) => {
  await setFixture("backends=one&inventory=harness&scans=reset");
  await page.goto(PRODUCTION);

  await page.getByTestId("backend-map-canvas").getByRole("button", { name: "Agent Managed ticket triage" }).click();
  const panel = page.getByRole("complementary", { name: "Managed ticket triage details" });
  await panel.locator("summary").click();

  await expect(panel.getByText("Control-plane steps")).toBeVisible();
  await expect(panel).toContainText("starts stay ungoverned");
  await expect(panel).toContainText("managed-triage-h3");
  await expect(panel).toContainText("ticket-tools-m7");
  await expect(panel).toContainText("Choose Scan now and confirm the tool path is checked while starts stay ungoverned.");
});
