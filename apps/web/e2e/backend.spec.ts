import { expect, test, type Locator, type Page } from "@playwright/test";

import { setFixture, signIn } from "./session.ts";

const PRODUCTION = "/backends/7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01";

test.beforeEach(async ({ context, baseURL }) => {
  await signIn(context, baseURL);
  await setFixture("backends=one&inventory=reported&scans=reset");
});

const rowTexts = async (table: Locator) =>
  (await table.getByRole("row").all()).slice(1).map((row) => row.getByRole("cell").allInnerTexts());

async function expectReadOnly(page: Page) {
  await expect(page.locator("main").getByRole("textbox")).toHaveCount(0);
  const buttons = page.locator("main").getByRole("button");
  await expect(buttons.filter({ hasText: "Scan now" })).toHaveCount(1);
  for (const label of await buttons.evaluateAll((items) => items.map((item) => item.getAttribute("aria-label") || item.textContent?.trim()))) {
    expect(label).toMatch(/^(Scan now|Scanning…|All paths|Gaps only|Zoom ([Ii]n|[Oo]ut)|Reset layout|Close|(Caller|Entry gateway|Agent|Dependency|Tool gateway|Tool target) .+)$/u);
  }
}

test("the backend opens on the complete neutral relationship map", async ({ page }) => {
  await page.goto(PRODUCTION);

  const heading = page.getByRole("heading", { name: "Production", level: 1 });
  await expect(heading).toBeVisible();
  const metadata = page.getByTestId("backend-metadata");
  await expect(metadata.getByText("Backend ID", { exact: true }).locator("+ dd"))
    .toHaveText("7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01");
  await expect(metadata.getByText("Type", { exact: true }).locator("+ dd")).toHaveText("Amazon Bedrock AgentCore");
  await expect(metadata.getByText("Mode", { exact: true }).locator("+ dd")).toHaveText("Discovery and governance");

  const tabs = page.getByRole("navigation", { name: "Backend sections" });
  await expect(tabs.getByRole("link")).toHaveText(["Map", "Inventory 21", "Findings 4", "Governor"]);
  await expect(tabs.getByRole("link", { name: "Map" })).toHaveAttribute("aria-current", "page");

  const canvas = page.getByTestId("backend-map-canvas");
  await expect(page.getByRole("application", { name: "Backend relationship map" })).toBeVisible();
  for (const column of [
    "Callers4",
    "Entry gateways2",
    "Agents2",
    "Dependencies and controls10",
    "Tool gateways1",
    "Tool targets2",
  ]) await expect(canvas).toContainText(column);
  await expect(canvas.locator(".react-flow__node")).toHaveCount(21);
  await expect(canvas.locator(".react-flow__edge")).toHaveCount(15);
  await expect(canvas.getByRole("button", { name: "Agent Customer support agent" })).toContainText("AgentCore runtime");
  await expect(canvas.getByRole("button", { name: "Dependency litellm.example.test" })).toContainText("Model endpoint");
  await expect(canvas.getByRole("button", { name: "Tool target tickets" })).toContainText("OPEN_API_SCHEMA");

  const legend = page.getByLabel("Path legend");
  await expect(legend).toHaveText(/Enforced.*Not enforced.*Bypass.*Descriptive/u);
  const controls = canvas.getByRole("group", { name: "Map controls" });
  await expect(controls.getByRole("button", { name: "Zoom out" })).toBeVisible();
  await expect(controls.getByRole("button", { name: "Zoom in" })).toBeVisible();
  await expect(controls.getByRole("button", { name: "Reset layout" })).toBeVisible();

  const support = canvas.getByRole("button", { name: "Agent Customer support agent" });
  await support.click();
  const panel = page.getByRole("complementary", { name: "Customer support agent details" });
  await expect(panel.getByText("Role", { exact: true }).locator("+ dd")).toHaveText("Agent");
  await expect(panel.getByText("Native kind", { exact: true }).locator("+ dd")).toHaveText("AgentCore runtime");
  await expect(panel).toContainText("The agent can be started outside an enforced entry path.");
  await expect(panel.getByRole("link", { name: "Open agent" })).toHaveAttribute(
    "href", "/agents/agent%3Aruntime%3Asupport-agent-x1y2",
  );
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  await page.getByRole("button", { name: "Gaps only" }).click();
  await expect(support).toHaveAttribute("data-dimmed", "false");
  await expect(canvas.getByRole("button", { name: "Agent Ticket triage agent" })).toHaveAttribute("data-dimmed", "true");
  await expectReadOnly(page);
});

test("the Inventory tab lists neutral resources, capabilities and native detail", async ({ page }) => {
  await page.goto(`${PRODUCTION}?tab=inventory`);
  const tabs = page.getByRole("navigation", { name: "Backend sections" });
  await expect(tabs.getByRole("link", { name: "Inventory 21" })).toHaveAttribute("aria-current", "page");

  const resources = page.getByRole("table", { name: "Resources" });
  await expect(resources.getByRole("columnheader")).toHaveText(["Resource", "Role", "Native kind", "Status", "Findings"]);
  await expect(resources.getByRole("row")).toHaveCount(22);
  const rows = await Promise.all(await rowTexts(resources));
  expect(rows.find((cells) => cells[0]?.includes("Customer support agent"))?.slice(1)).toEqual([
    "Agent", "AgentCore runtime", "Ready", "1",
  ]);
  expect(rows.find((cells) => cells[0]?.includes("ticket-tools"))?.slice(1)).toEqual([
    "Tool gateway", "AgentCore tool gateway", "Ready", "1",
  ]);
  await expect(resources.getByRole("link", { name: "Customer support agent" })).toHaveAttribute(
    "href", "/agents/agent%3Aruntime%3Asupport-agent-x1y2",
  );

  const capabilities = page.getByRole("table", { name: "Capabilities" });
  await expect(capabilities.getByRole("row")).toHaveCount(7);
  await expect(capabilities).toContainText("Instance inventoryNot reported");
  await expect(capabilities).toContainText("AdmissionSupported");

  const nativeDetail = page.getByRole("table", { name: "Native detail" });
  await expect(nativeDetail).toContainText("Customer support agentExecution role ARN");
  await expect(nativeDetail).toContainText("ticketsTool count5");
  for (const providerTable of ["Agents", "Inference", "Gateways", "Tool targets"]) {
    await expect(page.getByRole("table", { name: providerTable })).toHaveCount(0);
  }
  await expectReadOnly(page);
});

test("the Governor tab lists scans and Scan now refreshes it in place", async ({ page }) => {
  await page.goto(`${PRODUCTION}?tab=governor`);
  const scans = page.getByRole("table", { name: "Scans" });
  await expect(scans.getByRole("row")).toHaveCount(5);
  const before = await Promise.all(await rowTexts(scans));
  expect(before.map((cells) => cells.slice(1))).toEqual([
    ["Schedule", "Completed", "2 runtimes, 3 gateways"],
    ["Schedule", "Completed", "2 runtimes, 3 gateways"],
    ["Schedule", "Completed", "2 runtimes, 2 gateways"],
    ["Requested", "Failed", "The account's agents could not be read."],
  ]);

  const address = page.url();
  await page.getByRole("button", { name: "Scan now" }).click();
  await expect(page.getByRole("button", { name: "Scanning…" })).toBeDisabled();
  await setFixture("scan=done");
  await expect(page.getByRole("button", { name: "Scan now" })).toBeEnabled({ timeout: 15_000 });
  await expect(scans.getByRole("row")).toHaveCount(6);
  expect(page.url()).toBe(address);
});

test("Scan now keeps the current neutral tab and refreshes its count", async ({ page }) => {
  await page.goto(`${PRODUCTION}?tab=inventory`);
  const address = page.url();
  await page.getByRole("button", { name: "Scan now" }).click();
  await expect(page.getByRole("button", { name: "Scanning…" })).toBeDisabled();
  await setFixture("scan=done&inventory=callers");
  await expect(page.getByRole("button", { name: "Scan now" })).toBeEnabled({ timeout: 15_000 });
  await expect(page.getByRole("navigation", { name: "Backend sections" }).getByRole("link", { name: "Inventory 25" }))
    .toHaveAttribute("aria-current", "page");
  expect(page.url()).toBe(address);
});

test("a failed scan and an unreadable report remain distinct", async ({ page }) => {
  await page.goto(`${PRODUCTION}?tab=inventory`);
  await page.getByRole("button", { name: "Scan now" }).click();
  await expect(page.getByRole("button", { name: "Scanning…" })).toHaveAttribute("data-scan", "waiting");
  await setFixture("scan=failed");
  await expect(page.getByRole("alert").filter({ hasText: "The scan failed. The account's agents could not be read." }))
    .toBeVisible({ timeout: 15_000 });

  await setFixture("inventory=unreadable");
  await page.goto(PRODUCTION);
  await expect(page.getByText("The inventory could not be loaded. Try again shortly.")).toBeVisible();
  await expect(page.getByTestId("last-scanned")).toHaveText("Last scan time unavailable");
});

test("a backend without a report says so without inventing a graph", async ({ page }) => {
  await setFixture("inventory=none");
  await page.goto(PRODUCTION);
  await expect(page.getByText("This backend hasn't reported its inventory yet. Use Scan now to ask for it.")).toBeVisible();
  await expect(page.getByTestId("last-scanned")).toHaveText("Never scanned");
  await expect(page.getByTestId("backend-map-canvas")).toHaveCount(0);
});

test.describe("at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the neutral Map stays readable without horizontal page scrolling", async ({ page }) => {
    await page.goto(PRODUCTION);
    await expect(page.getByTestId("backend-map-canvas")).toBeHidden();
    const mobile = page.getByTestId("backend-map-mobile");
    await expect(mobile.getByRole("region", { name: "Callers" }).getByRole("button")).toHaveCount(4);
    await expect(mobile.getByRole("region", { name: "Agents" }).getByRole("button")).toHaveCount(2);
    await expect(mobile.getByRole("region", { name: "Dependencies and controls" }).getByRole("button")).toHaveCount(10);
    await mobile.getByRole("button", { name: "Agent Customer support agent" }).click();
    await expect(page.getByRole("complementary", { name: "Customer support agent details" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test("the neutral Inventory tables stay inside the phone viewport", async ({ page }) => {
    await page.goto(`${PRODUCTION}?tab=inventory`);
    await expect(page.getByRole("table", { name: "Resources" })).toBeVisible();
    await expect(page.getByRole("table", { name: "Capabilities" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});
