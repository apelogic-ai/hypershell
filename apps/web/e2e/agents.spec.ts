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

  test("lists and filters backend-reported agents", async ({ page }) => {
    await page.goto("/agents");
    const main = page.locator("main");
    const table = main.getByRole("table", { name: "Agents" });
    await expect(table.getByRole("columnheader")).toHaveText([
      "Agent", "Backend", "Identity", "Instances", "Governance", "Findings", "Last seen",
    ]);
    const discovered = main.getByRole("link", { name: "Customer support agent" });
    await expect(discovered).toBeVisible();
    const discoveredRow = table.getByRole("row").filter({ hasText: "Customer support agent" });
    await expect(discoveredRow).toContainText("AgentCore runtime");
    await expect(discoveredRow).toContainText("AgentCore");
    await expect(discoveredRow).toContainText("agentcore");
    await expect(discoveredRow).toContainText("Attested");
    await expect(discoveredRow).toContainText("Not reported");
    const registered = main.getByRole("link", { name: "deployment-reviewer" });
    await expect(table.getByRole("row").filter({ hasText: "deployment-reviewer" })).toContainText("Vouched");
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "agents-list-desktop.png"), fullPage: true });
    }

    await main.getByRole("searchbox", { name: "Search agents" }).fill("deployment");
    await expect(discovered).not.toBeVisible();
    await expect(registered).toBeVisible();
    await main.getByRole("searchbox", { name: "Search agents" }).fill("");
    await main.getByRole("combobox", { name: "Backend" }).selectOption("agentcore");
    await expect(discovered).toBeVisible();
    await expect(registered).toBeVisible();

    await discovered.click();
    const signals = page.getByRole("list", { name: "Agent checks" });
    await expect(signals.getByText("Admission")).toBeVisible();
    await expect(signals.getByText("Tools")).toBeVisible();
    await expect(signals.getByText("Network")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Agent sections" }).getByRole("link", { name: "Instances" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Add agent to this launcher" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Register agent" })).toHaveCount(0);
    await page.getByRole("navigation", { name: "Agent sections" }).getByRole("link", { name: "Runs" }).click();
    await expect(page.getByRole("link", { name: "run-7d3b1e" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Stop run" })).toBeVisible();

    await page.goto("/agents/deployment-reviewer");
    await expect(page.getByRole("list", { name: "Agent checks" }).getByText("Write access shares the launcher's identity.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Edit tools" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Unregister" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Add agent to this launcher" })).toHaveCount(0);
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "agent-page-desktop.png"), fullPage: true });
    }
    await page.getByRole("navigation", { name: "Agent sections" }).getByRole("link", { name: /Findings/u }).click();
    await expect(page.getByRole("heading", { name: "Write access uses a shared identity" })).toBeVisible();
    await expect(page.getByText("Move this agent to its own runtime", { exact: false })).toBeVisible();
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
    await expect(page.getByRole("heading", { name: "Release reviewer", level: 1 })).toBeVisible();

    const management = page.getByRole("heading", { name: "Manage agent" }).locator("..");
    await expect(management.getByRole("checkbox", { name: "getIssue" })).toBeChecked();
    await management.getByRole("checkbox", { name: "getIssue" }).uncheck();
    await management.getByRole("checkbox", { name: "editIssue" }).check();
    await management.getByRole("button", { name: "Save tools" }).click();
    await expect(page.getByText("Tools saved.")).toBeVisible();
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "desktop-manage-agent.png"), fullPage: true });
    }
    await management.getByRole("button", { name: "Unregister" }).click();
    await expect(page.getByText("Unregister this agent?")).toBeVisible();
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "desktop-unregister-agent.png"), fullPage: true });
    }
    await management.getByRole("button", { name: "Unregister agent" }).click();
    await expect(page).toHaveURL(/\/agents$/u);
    await expect(page.getByRole("link", { name: "Release reviewer" })).not.toBeVisible();
  });

  test("starts a test run from the agent envelope", async ({ page }) => {
    await page.goto("/agents/deployment-reviewer");
    const form = page.getByRole("heading", { name: "Test run" }).locator("..");
    await form.getByRole("checkbox", { name: "getIssue" }).check();
    await form.getByLabel("Prompt").fill("Summarize the open issues.");
    await form.getByLabel("Spend cap").fill("1.00");
    await form.getByLabel("Currency").fill("USD");
    await form.getByRole("button", { name: "Run" }).click();

    await expect(page.getByText("Waiting for the backend…")).toBeVisible();
    await expect(page.getByText("Status: Pending.")).toBeVisible();
    const link = page.getByRole("link", { name: "View run" });
    await expect(link).toHaveAttribute("href", "/runs/test-run-1");
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "agent-test-run-desktop.png"), fullPage: true });
    }
    await link.click();
    await expect(page).toHaveURL(/\/runs\/test-run-1$/u);
    await expect(page.getByText("Waiting for the backend…")).toBeVisible();
    await expect(page.getByText("Pending", { exact: true })).toBeVisible();
    await expect(page.getByText("This page could not be found.")).not.toBeVisible();
    await setFixture("testRun=materialized");
    await page.reload();
    await expect(page.getByRole("heading", { name: "Run", exact: true })).toBeVisible();
    await expect(page.getByText("Running", { exact: true })).toBeVisible();
  });

  test("hides test runs from members", async ({ context, page, baseURL }) => {
    await signIn(context, baseURL, "member");
    await page.goto("/agents/deployment-reviewer");
    await expect(page.getByRole("heading", { name: "Test run" })).not.toBeVisible();
  });
});

test.describe("at phone width", () => {
  test.use({ viewport: { width: 400, height: 860 } });

  test("stacks the agent list without cutting the page", async ({ page }) => {
    await page.goto("/agents");
    const main = page.locator("main");
    const support = main.getByRole("link", { name: "Customer support agent" });
    await expect(support).toBeVisible();
    const supportRow = main.getByRole("table", { name: "Agents" }).getByRole("row").filter({ hasText: "Customer support agent" });
    await expect(supportRow.getByRole("cell").last()).toHaveAttribute("data-label", "Last seen");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
    const fontSizes = await main.locator("input, select, [role=cell]").evaluateAll((elements) =>
      elements.map((element) => Number.parseFloat(getComputedStyle(element).fontSize)));
    expect(Math.min(...fontSizes)).toBeGreaterThanOrEqual(10.67);
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "agents-list-phone.png"), fullPage: true });
    }
  });

  test("shows a registered agent's identity and actions without cutting the page", async ({ page }) => {
    await page.goto("/agents/deployment-reviewer");
    const main = page.locator("main");
    await expect(main.getByText("Shared with Customer support agent", { exact: true })).toBeVisible();
    await expect(main.getByText("deployment-reviewer", { exact: true }).first()).toBeVisible();
    await expect(main.getByRole("link", { name: "Edit tools" })).toBeVisible();
    await expect(main.getByRole("link", { name: "Unregister" })).toBeVisible();
    await expect(main.getByRole("list", { name: "Agent checks" }).getByText("Identity", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
    const fontSizes = await main.locator("h1, h2, p, dt, dd, li, label, input, textarea, button").evaluateAll((elements) =>
      elements.map((element) => Number.parseFloat(getComputedStyle(element).fontSize)));
    expect(Math.min(...fontSizes)).toBeGreaterThanOrEqual(10.67);
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "agent-page-phone.png"), fullPage: true });
    }
    await main.getByRole("navigation", { name: "Agent sections" }).getByRole("link", { name: /Findings/u }).click();
    await expect(main.getByRole("heading", { name: "Write access uses a shared identity" })).toBeVisible();
    await expect(main.getByText("createDeployment", { exact: false })).toBeVisible();
    await expect(main.getByText("legacyAdminTool", { exact: false })).toBeVisible();
    await expect(main.getByText("Move this agent to its own runtime", { exact: false })).toBeVisible();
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

  test("starts a test run without cutting the phone page", async ({ page }) => {
    await page.goto("/agents/deployment-reviewer");
    const form = page.getByRole("heading", { name: "Test run" }).locator("..");
    await form.getByRole("checkbox", { name: "editIssue" }).check();
    await form.getByLabel("Prompt").fill("Check the release issue.");
    await form.getByLabel("Spend cap").fill("2.50");
    await form.getByLabel("Currency").fill("USD");
    await form.getByRole("button", { name: "Run" }).click();

    await expect(page.getByText("Waiting for the backend…")).toBeVisible();
    await expect(page.getByText("Status: Pending.")).toBeVisible();
    await expect(page.getByRole("link", { name: "View run" })).toHaveAttribute("href", "/runs/test-run-1");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
    const fontSizes = await form.locator("h2, p, legend, label, input, textarea, button").evaluateAll((elements) =>
      elements.map((element) => Number.parseFloat(getComputedStyle(element).fontSize)));
    expect(Math.min(...fontSizes)).toBeGreaterThanOrEqual(10.67);
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "agent-test-run-phone.png"), fullPage: true });
    }
  });
});
