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

  const runtime = findings.getByRole("row", { name: /^Customer support agent Agent/ });
  const runtimePlan = runtime.locator("+ [role='row'][data-row-kind='detail']");
  await runtimePlan.locator("summary").click();
  await expect(runtimePlan.getByText("What HyperShell does")).toBeVisible();
  await expect(runtimePlan.getByText("What you do")).toBeVisible();
  await expect(runtimePlan.getByText("How to check")).toBeVisible();
  await expect(runtimePlan).toContainText("support-agent-x1y2");
  await expect(runtimePlan).toContainText("arn:aws:bedrock-agentcore:us-east-1:000000000000:runtime/support-agent-x1y2");
  await expect(runtimePlan).toContainText("support-entry-k2");
  await expect(runtimePlan.getByTestId("code-fragment")).toContainText("terraform plan");
  await expect(runtimePlan).not.toContainText('module "runtime_closure"');

  const gateway = findings.getByRole("row", { name: /^support-entry Gateway/ });
  const gatewayPlan = gateway.locator("+ [role='row'][data-row-kind='detail']");
  await gatewayPlan.locator("summary").click();
  await expect(gatewayPlan).toContainText("support-entry-k2");
  await expect(gatewayPlan).toContainText("arn:aws:lambda:us-east-1:000000000000:function:hypershell-admission:live");
  await expect(gatewayPlan).toContainText("Scan now");

  const unsignedGateway = findings.getByRole("row", { name: /^ticket-tools Gateway Gateway accepts calls with no sign-in check/ });
  const unsignedGatewayPlan = unsignedGateway.locator("+ [role='row'][data-row-kind='detail']");
  await unsignedGatewayPlan.locator("summary").click();
  await expect(unsignedGatewayPlan).toContainText("ticket-tools-m7");
  await expect(unsignedGatewayPlan).toContainText("arn:aws:lambda:us-east-1:000000000000:function:hypershell-tools:live");
  await expect(unsignedGatewayPlan).toContainText("sign-in type is not None");

  if (screenshotDirectory !== undefined) {
    await page.screenshot({ path: join(screenshotDirectory, "desktop-govern-this.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(screenshotDirectory, "phone-govern-this.png"), fullPage: true });
  }

  await runtime.getByRole("link", { name: "Customer support agent" }).click();
  await expect(page).toHaveURL(/\/agents\/arn%3Aaws%3Abedrock-agentcore/u);
  await expect(page.getByRole("heading", { name: "What keeps it from being governed" })).toBeVisible();
  await expect(page.getByText("The gateway does not have an enforced request check.", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Instances" })).toBeVisible();
});

test("a managed harness governs its tools while starts stay ungoverned", async ({ page }) => {
  await setFixture("backends=one&inventory=harness&scans=reset");
  await page.goto(`${PRODUCTION}?tab=findings`);

  const findings = page.getByRole("table", { name: "Findings" });
  const harness = findings.getByRole("row", { name: /^Managed ticket triage Managed harness/ });
  const panel = harness.locator("+ [role='row'][data-row-kind='detail']");
  await panel.locator("summary").click();

  await expect(panel.getByText("What HyperShell does")).toBeVisible();
  await expect(panel).toContainText("starts stay ungoverned");
  await expect(panel).toContainText("managed-triage-h3");
  await expect(panel).toContainText("ticket-tools-m7");
  await expect(panel).toContainText("Choose Scan now and confirm the tool path is checked while starts stay ungoverned.");
});
