import { join } from "node:path";
import { expect, test } from "@playwright/test";

import { setFixture, signIn } from "./session.ts";

const screenshotDirectory = process.env.LANE_SCREENSHOT_DIR;
const agentStateScreenshotDirectory = process.env.AGENT_STATE_SCREENSHOT_DIR ?? screenshotDirectory;
const agentPath = (kind: "runtime" | "harness", id: string) => `/agents/${encodeURIComponent(`arn:aws:bedrock-agentcore:us-east-1:000000000000:${kind}/${id}`)}`;
const RUNTIME_AGENT = agentPath("runtime", "triage-agent-a9b8");
const LAUNCHER_AGENT = agentPath("runtime", "support-agent-x1y2");
const MANAGED_HARNESS = agentPath("harness", "managed-triage-h3");

async function screenshot(page: import("@playwright/test").Page, name: string) {
  if (agentStateScreenshotDirectory !== undefined) {
    await page.screenshot({ path: join(agentStateScreenshotDirectory, name), fullPage: true });
  }
}

// The desktop main pane scrolls on its own, so a full-page capture stops at the viewport; a card is captured whole.
async function cardScreenshot(page: import("@playwright/test").Page, card: import("@playwright/test").Locator, name: string) {
  if (agentStateScreenshotDirectory === undefined) return;
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: viewport?.width ?? 1280, height: 3200 });
  await card.screenshot({ path: join(agentStateScreenshotDirectory, name) });
  if (viewport !== null) await page.setViewportSize(viewport);
}

test.beforeEach(async ({ context, baseURL }) => {
  await signIn(context, baseURL);
  await setFixture("backends=one&inventory=reported&agents=reset");
});

test.describe("at desktop width", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("renders each agent kind with only its actions", async ({ page }) => {
    await page.goto(RUNTIME_AGENT);
    await expect(page.getByRole("heading", { name: "Ticket triage agent", level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: "Add agent to this launcher" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Test run" })).toBeVisible();
    await screenshot(page, "agent-runtime-desktop.png");

    await page.goto(LAUNCHER_AGENT);
    await expect(page.getByRole("heading", { name: "Customer support agent", level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: "Add agent to this launcher" })).toBeVisible();
    await screenshot(page, "agent-launcher-desktop.png");

    await page.goto("/agents/deployment-reviewer");
    await expect(page.getByRole("link", { name: "Edit tools" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Unregister" })).toBeVisible();
    await screenshot(page, "agent-page-desktop.png");

    await setFixture("backends=one&inventory=harness&agents=reset");
    await page.goto(MANAGED_HARNESS);
    await expect(page.getByRole("heading", { name: "Managed ticket triage", level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: "Add agent to this launcher" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Edit tools" })).toHaveCount(0);
    await screenshot(page, "agent-managed-harness-desktop.png");
  });

  test("shows each finding's playbook with copy buttons, a check, an undo and Scan now", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto(`${LAUNCHER_AGENT}?tab=findings`);
    const runtimeCard = page.getByRole("article", { name: "The agent can be started outside an enforced entry path." });
    await expect(runtimeCard).toContainText("Needs a change in AWS account 000000000000");
    await expect(runtimeCard.getByText("Before you start")).toBeVisible();
    const steps = runtimeCard.getByRole("list", { name: "Steps" });
    await expect(steps.getByRole("listitem")).toHaveCount(2);
    expect(await steps.evaluate((list) => getComputedStyle(list).listStyleType)).toBe("decimal");
    expect(await steps.getByRole("listitem").first().evaluate((item) => getComputedStyle(item).display)).toBe("list-item");
    const close = steps.getByRole("listitem").nth(1);
    await expect(close.getByRole("tab")).toHaveText(["Terraform", "Policy", "CLI"]);
    await close.getByRole("tab", { name: "Policy" }).click();
    await expect(close).toContainText("bedrock-agentcore:InvokeAgentRuntime*");
    await close.getByRole("button", { name: "Copy policy" }).click();
    await expect(close.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("\"Effect\": \"Deny\"");
    await expect(runtimeCard.getByText("Check")).toBeVisible();
    await expect(runtimeCard.locator("details")).not.toHaveAttribute("open");
    await expect(runtimeCard.getByRole("button", { name: "Scan now" })).toBeVisible();
    await screenshot(page, "finding-runtime-start-desktop.png");
    await cardScreenshot(page, runtimeCard, "finding-runtime-start-card-desktop.png");

    await setFixture("backends=one&inventory=harness&agents=reset");
    await page.goto(`${MANAGED_HARNESS}?tab=findings`);
    const harnessCard = page.getByRole("article", { name: "Managed harness starts are not checked by an enforced entry boundary." });
    await expect(harnessCard).toContainText("Needs an IAM change in AWS account 000000000000");
    await expect(harnessCard.getByRole("list", { name: "Steps" }).getByRole("listitem")).toHaveCount(3);
    await expect(harnessCard).toContainText("bedrock-agentcore:InvokeHarness");
    await screenshot(page, "finding-harness-start-desktop.png");
    await cardScreenshot(page, harnessCard, "finding-harness-start-card-desktop.png");
  });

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

  test("starts a test run from its dialog and lands on the run page", async ({ page }) => {
    await setFixture("agents=reset");
    await page.goto("/agents/deployment-reviewer");
    // Nothing runs on the agent page itself.
    await expect(page.getByLabel("Prompt")).toHaveCount(0);
    await page.getByRole("button", { name: "Test run" }).click();
    const dialog = page.getByRole("dialog", { name: "Test run" });
    await dialog.getByLabel("Prompt").fill("Summarize the open issues assigned to me.");
    await dialog.getByRole("checkbox", { name: "getIssue" }).check();
    await dialog.getByLabel("Spend cap").fill("1.00");
    await dialog.getByLabel("Currency").selectOption("USD");
    await screenshot(page, "agent-test-run-dialog-desktop.png");

    // Refused in the dialog: a spend cap of 0.
    await dialog.getByLabel("Spend cap").fill("0");
    await dialog.getByRole("button", { name: "Run" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("Enter a spend cap above 0.");
    // Escape closes it without running; the entries are kept.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: "Test run" }).click();
    await dialog.getByLabel("Spend cap").fill("1.00");
    await dialog.getByRole("button", { name: "Run" }).click();

    await expect(page).toHaveURL(/\/runs\/test-run-1$/u);
    await expect(page.getByRole("group", { name: "Run facts" })).toContainText("Pending");
    await setFixture("testRun=done");
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "test-run-1" })).toBeVisible();
    await expect(page.getByRole("link", { name: "← deployment-reviewer" })).toHaveAttribute("href", "/agents/deployment-reviewer");
    await expect(page.getByRole("group", { name: "Run facts" })).toContainText("Alex Example · test run");
    await expect(page.getByTestId("run-status")).toHaveText("Done");
    const facts = page.getByRole("group", { name: "Run facts" });
    await expect(facts).toContainText("Tools: getIssue · expires");
    await expect(facts).toContainText("0.03 of 1.00 USD");
    await expect(page.getByRole("region", { name: "Prompt" })).toContainText("Summarize the open issues assigned to me.");
    await expect(page.getByRole("region", { name: "Answer" })).toContainText("You have 2 open items:");
    await expect(page.getByRole("region", { name: "Answer" })).toContainText("• Example item two");
    const calls = page.getByRole("table", { name: "Tool calls" });
    await expect(calls).toContainText("getIssue");
    await expect(calls).toContainText("Allowed");
    await expect(calls).toContainText("searchIssues");
    await expect(calls).toContainText("Refused");
    await screenshot(page, "run-page-desktop.png");

    // The run is listed on the agent's Runs tab.
    await page.goto("/agents/deployment-reviewer?tab=runs");
    await expect(page.getByRole("link", { name: "test-run-1" }).first()).toBeVisible();
  });

  test("runs with the dialog's defaults once a prompt is typed", async ({ page }) => {
    await setFixture("agents=reset");
    await page.goto("/agents/deployment-reviewer");
    await page.getByRole("button", { name: "Test run" }).click();
    const dialog = page.getByRole("dialog", { name: "Test run" });
    // The spend cap and currency start filled in, so the prompt is all a run needs.
    await expect(dialog.getByLabel("Spend cap")).toHaveValue("1.00");
    await expect(dialog.getByLabel("Currency")).toHaveValue("USD");
    await dialog.getByLabel("Prompt").fill("Say hello.");
    await dialog.getByRole("button", { name: "Run" }).click();
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await expect(page).toHaveURL(/\/runs\/test-run-1$/u);
  });

  test("test-runs a harness agent and opens its run page", async ({ page }) => {
    await setFixture("backends=one&inventory=harness&agents=reset");
    await page.goto(MANAGED_HARNESS);
    await page.getByRole("button", { name: "Test run" }).click();
    const dialog = page.getByRole("dialog", { name: "Test run" });
    await dialog.getByLabel("Prompt").fill("Say hello.");
    // The dialog fades in; the screenshot waits until it is fully shown.
    await expect.poll(() => dialog.evaluate((element) => getComputedStyle(element).opacity)).toBe("1");
    await screenshot(page, "agent-test-run-harness-desktop.png");
    await dialog.getByRole("button", { name: "Run" }).click();
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await expect(page).toHaveURL(/\/runs\/test-run-1$/u);
    await screenshot(page, "agent-test-run-harness-run-page-desktop.png");
  });

  test("hides test runs from members", async ({ context, page, baseURL }) => {
    await signIn(context, baseURL, "member");
    await page.goto("/agents/deployment-reviewer");
    await expect(page.getByRole("button", { name: "Test run" })).toHaveCount(0);
  });
});

test.describe("at phone width", () => {
  test.use({ viewport: { width: 400, height: 860 } });

  test("test-runs a harness agent and opens its run page on a phone", async ({ page }) => {
    await setFixture("backends=one&inventory=harness&agents=reset");
    await page.goto(MANAGED_HARNESS);
    await page.getByRole("button", { name: "Test run" }).click();
    const dialog = page.getByRole("dialog", { name: "Test run" });
    await dialog.getByLabel("Prompt").fill("Say hello.");
    // The dialog fades in; the screenshot waits until it is fully shown.
    await expect.poll(() => dialog.evaluate((element) => getComputedStyle(element).opacity)).toBe("1");
    await screenshot(page, "agent-test-run-harness-phone.png");
    await dialog.getByRole("button", { name: "Run" }).click();
    await expect(page).toHaveURL(/\/runs\/test-run-1$/u);
    await expect(page.getByRole("group", { name: "Run facts" })).toContainText("Pending");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await screenshot(page, "agent-test-run-harness-run-page-phone.png");
  });

  test("renders each agent kind without cutting the page", async ({ page }) => {
    for (const [path, heading, screenshotName] of [
      [RUNTIME_AGENT, "Ticket triage agent", "agent-runtime-phone.png"],
      [LAUNCHER_AGENT, "Customer support agent", "agent-launcher-phone.png"],
      ["/agents/deployment-reviewer", "deployment-reviewer", "agent-page-phone.png"],
    ] as const) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: heading, level: 1 })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
      await screenshot(page, screenshotName);
    }

    await setFixture("backends=one&inventory=harness&agents=reset");
    await page.goto(MANAGED_HARNESS);
    await expect(page.getByRole("heading", { name: "Managed ticket triage", level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: "Add agent to this launcher" })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
    await screenshot(page, "agent-managed-harness-phone.png");
  });

  test("fits each finding's playbook on a phone", async ({ page }) => {
    await page.goto(`${LAUNCHER_AGENT}?tab=findings`);
    await expect(page.getByRole("list", { name: "Steps" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
    await screenshot(page, "finding-runtime-start-phone.png");

    await setFixture("backends=one&inventory=harness&agents=reset");
    await page.goto(`${MANAGED_HARNESS}?tab=findings`);
    const harnessCard = page.getByRole("article", { name: "Managed harness starts are not checked by an enforced entry boundary." });
    await expect(harnessCard.getByRole("list", { name: "Steps" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
    await screenshot(page, "finding-harness-start-phone.png");
  });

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

  test("starts a test run from a full-screen dialog on a phone", async ({ page }) => {
    await setFixture("agents=reset");
    await page.goto("/agents/deployment-reviewer");
    await page.getByRole("button", { name: "Test run" }).click();
    const dialog = page.getByRole("dialog", { name: "Test run" });
    await dialog.getByLabel("Prompt").fill("Summarize the open issues assigned to me.");
    await dialog.getByRole("checkbox", { name: "getIssue" }).check();
    await dialog.getByLabel("Spend cap").fill("1.00");
    const box = await dialog.boundingBox();
    expect(box?.width).toBe(400);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
    const fontSizes = await dialog.locator("h2, p, legend, label, input, textarea, select, button").evaluateAll((elements) =>
      elements.map((element) => Number.parseFloat(getComputedStyle(element).fontSize)));
    expect(Math.min(...fontSizes)).toBeGreaterThanOrEqual(10.67);
    // The dialog fills the phone's screen, so this one is the screen, not the whole page behind it.
    if (agentStateScreenshotDirectory !== undefined) {
      await page.screenshot({ path: join(agentStateScreenshotDirectory, "agent-test-run-dialog-phone.png") });
    }
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: "Test run" }).click();
    await dialog.getByRole("button", { name: "Run" }).click();

    await expect(page).toHaveURL(/\/runs\/test-run-1$/u);
    await setFixture("testRun=done");
    await page.reload();
    await expect(page.getByTestId("run-status")).toHaveText("Done");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
    await screenshot(page, "run-page-phone.png");
  });
});
