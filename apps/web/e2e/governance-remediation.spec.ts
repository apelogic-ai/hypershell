import { expect, test } from "@playwright/test";

import { setFixture, signIn } from "./session.ts";

const PRODUCTION = "/backends/7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01";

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

  const gateway = findings.getByRole("row").filter({ hasText: "support-entry" });
  await gateway.locator("summary").click();
  await expect(gateway).toContainText("support-entry-k2");
  await expect(gateway).toContainText("did not report the expected HyperShell interceptor ARN");
  await expect(gateway).toContainText("Scan now");
});
