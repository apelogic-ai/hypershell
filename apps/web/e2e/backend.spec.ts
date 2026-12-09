import { expect, test, type Locator, type Page } from "@playwright/test";

import { setFixture, signIn } from "./session.ts";

// A backend's page, read-only, against the production image and the fixture API (dev/fixture-api.mjs).
const PRODUCTION = "/backends/7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01";

test.beforeEach(async ({ context, baseURL }) => {
  await signIn(context, baseURL);
  await setFixture("backends=one&inventory=reported&scans=reset");
});

const rowTexts = async (table: Locator) =>
  (await table.getByRole("row").all()).slice(1).map((row) => row.getByRole("cell").allInnerTexts());

async function expectReadOnly(page: Page) {
  await expect(page.locator("main").getByRole("textbox")).toHaveCount(0);
  // The only action is Scan now; the gateway toggles only show what's listed.
  const buttons = page.locator("main").getByRole("button");
  await expect(buttons.filter({ hasText: "Scan now" })).toHaveCount(1);
  for (const label of await buttons.evaluateAll((items) => items.map((item) => item.textContent?.trim() || item.getAttribute("aria-label")))) {
    expect(label).toMatch(/^(Scan now|(Show|Hide) the targets of .+)$/u);
  }
}

test("the backend opens on its Map: gateways, agents and tool targets as cards with their status", async ({ page }) => {
  await page.goto(PRODUCTION);
  // The kind and the profile its Governor reports, beside the name.
  const heading = page.getByRole("heading", { name: "Production", level: 1 });
  await expect(heading.locator("..")).toContainText("Amazon Bedrock AgentCore");
  await expect(heading.locator("..")).toContainText("Discovery and governance");
  const tabs = page.getByRole("navigation", { name: "Backend sections" });
  await expect(tabs.getByRole("link")).toHaveText(["Map", "Inventory 9", "Findings 4", "Governor"]);
  await expect(tabs.getByRole("link", { name: "Map" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("region", { name: "Callers" })).toHaveCount(0);

  const gateways = page.getByRole("region", { name: "Gateways" });
  await expect(gateways.getByRole("listitem")).toHaveCount(3);
  const agents = page.getByRole("region", { name: "Agents" });
  await expect(agents.getByRole("listitem")).toHaveCount(2);
  await expect(agents.getByRole("link", { name: "Customer support agent" })).toHaveAttribute("href", "/agents/support-agent-x1y2");
  const targets = page.getByRole("region", { name: "Tool targets" });
  await expect(targets.getByRole("listitem")).toHaveCount(4);
  // Only triage-entry runs an approved interceptor; support-entry and ticket-tools report none.
  for (const name of ["support-runtime", "tickets", "knowledge-search"]) {
    await expect(targets.getByRole("listitem").filter({ hasText: name })).toContainText("Unchecked");
  }
  await expect(targets.getByRole("listitem").filter({ hasText: "triage-runtime" })).toContainText(/(?<!Un)checked/iu);
  // A count shows only for the target whose tool definitions are inline.
  await expect(targets.getByRole("listitem").filter({ hasText: "tickets" })).toContainText("behind ticket-tools · 5 tools");
  await expect(targets.getByRole("listitem").filter({ hasText: "knowledge-search" })).not.toContainText(/\d+ tools?/u);
  await expectReadOnly(page);
});

test("the Findings tab lists each finding with a plain title, its resource and its topic", async ({ page }) => {
  await page.goto(`${PRODUCTION}?tab=findings`);
  const findings = page.getByRole("table", { name: "Findings" });
  await expect(findings.getByRole("row")).toHaveCount(5);
  const rows = await Promise.all(await rowTexts(findings));
  expect(rows).toEqual([
    ["Agent can be started outside the governed entry point", "Customer support agent", "Agent runtime"],
    ["Gateway has no approved HyperShell interceptor", "support-entry", "Updates"],
    ["Gateway accepts calls with no sign-in check", "ticket-tools", "Entry point"],
    ["Gateway has no approved HyperShell interceptor", "ticket-tools", "Updates"],
  ]);
  await expectReadOnly(page);
});

test("the Inventory tab names the backend by its registered identity and lists what it reported", async ({ page }) => {
  await page.goto(`${PRODUCTION}?tab=inventory`);
  await expect(page.getByRole("heading", { level: 1, name: "Production" })).toBeVisible();
  await expect(page.getByText("Backend ID 7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01")).toBeVisible();
  const tabs = page.getByRole("navigation", { name: "Backend sections" });
  await expect(tabs.getByRole("link", { name: "Inventory 9" })).toHaveAttribute("aria-current", "page");

  const agents = page.getByRole("table", { name: "Agents" });
  await expect(agents.getByRole("row")).toHaveCount(3);
  const agentRows = await Promise.all(await rowTexts(agents));
  expect(agentRows.map((cells) => cells.slice(1))).toEqual([
    // The runtime's own finding, and the missing interceptor on the entry gateway that reaches it.
    ["Production", "Not governed\n1 gap", "2"],
    ["Production", "Governed", "0"],
  ]);
  await expect(agents.getByRole("link", { name: "Customer support agent" })).toHaveAttribute("href", "/agents/support-agent-x1y2");

  const inference = page.getByRole("table", { name: "Inference" });
  await expect(inference.getByRole("row")).toHaveCount(3);
  const inferenceRows = await Promise.all(await rowTexts(inference));
  expect(inferenceRows.map((cells) => cells.slice(1))).toEqual([
    ["HyperShell LiteLLM", "litellm.example.test", "None"],
    ["Amazon Bedrock (direct)", "None", "2 models · 1 profile"],
  ]);

  const gateways = page.getByRole("table", { name: "Gateways" });
  await expect(gateways.getByRole("row")).toHaveCount(4);
  const gatewayRows = await Promise.all(await rowTexts(gateways));
  expect(gatewayRows.map((cells) => cells[1])).toEqual(["Entry", "Entry", "Tools"]);
  expect(gatewayRows.map((cells) => cells[2])).toEqual([
    "Token sign-in · 1 target · no interceptor",
    "Token sign-in · 1 target · 1 interceptor",
    "No sign-in check · 2 targets · no interceptor",
  ]);
  // Targets are listed inside their gateway, collapsed until asked for.
  await expect(page.getByRole("table", { name: "Tool targets" })).toHaveCount(0);
  const toggle = gateways.getByRole("button", { name: "Show the targets of ticket-tools" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(gateways.getByRole("button", { name: "Hide the targets of ticket-tools" }))
    .toHaveAttribute("aria-expanded", "true");
  const targets = page.getByRole("rowgroup", { name: "Targets of ticket-tools" });
  const targetRows = await Promise.all((await targets.getByRole("row").all()).map((row) => row.getByRole("cell").allInnerTexts()));
  expect(targetRows).toEqual([["tickets", "", "OpenAPI · 5 tools", "Ready"], ["knowledge-search", "", "Lambda function", "Ready"]]);
  // The state badges stand in one lane: each target's lines up with its gateway's.
  const left = async (row: import("@playwright/test").Locator) =>
    (await row.getByRole("cell").nth(3).getByText("Ready").boundingBox())!.x;
  const gatewayLeft = await left(gateways.getByRole("row").filter({ hasText: "ticket-tools-m7" }));
  for (const row of await targets.getByRole("row").all()) expect(await left(row)).toBe(gatewayLeft);
  await expectReadOnly(page);
});

test("the Governor tab summarizes the Governor and lists its scans, and Scan now adds one", async ({ page }) => {
  await page.goto(`${PRODUCTION}?tab=governor`);
  await expect(page.getByRole("navigation", { name: "Backend sections" }).getByRole("link", { name: "Governor" }))
    .toHaveAttribute("aria-current", "page");
  const fact = (label: string) => page.getByText(label, { exact: true }).locator("+ *");
  await expect(fact("Governor")).toHaveText("v0.1.4");
  await expect(fact("Contract")).toHaveText("governor/v0");
  await expect(page.getByText("Profile", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Connection", { exact: true })).toHaveCount(0);
  await expect(fact("Heartbeat")).toHaveText(/s ago$/u);
  const scans = page.getByRole("table", { name: "Scans" });
  // Each recent report, scheduled ones too, and the requested discovery.
  await expect(scans.getByRole("row")).toHaveCount(5);
  const before = await Promise.all(await rowTexts(scans));
  expect(before.map((cells) => cells.slice(1))).toEqual([
    ["Schedule", "Completed", "2 runtimes, 3 gateways"],
    ["Schedule", "Completed", "2 runtimes, 3 gateways"],
    ["Schedule", "Completed", "2 runtimes, 2 gateways"],
    ["Requested", "Failed", "The account's agents could not be read."],
  ]);
  await expectReadOnly(page);

  await page.getByRole("button", { name: "Scan now" }).click();
  await expect(page).toHaveURL(/\?tab=governor&discovery=disc-/u);
  await expect(page.getByText("Discovery is queued.")).toBeVisible();
  await expect(scans.getByRole("row").nth(1).getByRole("cell").nth(2)).toHaveText("Queued");
});

test("a backend that has not reported yet says so, and one outside the organization shows nothing", async ({ page }) => {
  await setFixture("inventory=none");
  await page.goto(PRODUCTION);
  await expect(page.getByText("This backend hasn't reported its inventory yet. Use Scan now to ask for it.")).toBeVisible();
  await page.goto(`${PRODUCTION}?tab=governor`);
  const scans = page.getByRole("table", { name: "Scans" });
  await expect(scans.getByRole("row")).toHaveCount(2);
  await expect(scans).not.toContainText("Schedule");

  await setFixture("backends=empty");
  await page.goto(PRODUCTION);
  await expect(page.getByText("This backend is not connected to your organization.")).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Backend sections" }).getByRole("link", { name: "Inventory", exact: true }))
    .toBeVisible();
  await expect(page.getByRole("button", { name: "Scan now" })).toHaveCount(0);
});

test.describe("at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the Map's columns stack without making the page scroll sideways", async ({ page }) => {
    await page.goto(PRODUCTION);
    await expect(page.getByRole("region", { name: "Tool targets" }).getByRole("listitem")).toHaveCount(4);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  // An expanded gateway's targets scroll inside the card, like every table on the page; the page doesn't.
  test("a gateway's targets open without making the page scroll sideways", async ({ page }) => {
    await page.goto(`${PRODUCTION}?tab=inventory`);
    const gateways = page.getByRole("table", { name: "Gateways" });
    await gateways.getByRole("button", { name: "Show the targets of ticket-tools" }).click();
    await expect(page.getByRole("rowgroup", { name: "Targets of ticket-tools" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});
