import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

import { setFixture, signIn } from "./session.ts";

const PRODUCTION = "/backends/7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01";
const SUPPORT_AGENT = "/agents/arn%3Aaws%3Abedrock-agentcore%3Aus-east-1%3A000000000000%3Aruntime%2Fsupport-agent-x1y2";
const screenshotDirectory = process.env.MAP_SCREENSHOT_DIR;

test.beforeEach(async ({ context, baseURL }) => {
  await signIn(context, baseURL);
  await setFixture("backends=one&inventory=reported&scans=reset");
});

const rowTexts = async (table: Locator) =>
  (await table.getByRole("row").all()).slice(1).map((row) => row.getByRole("cell").allInnerTexts());

// 8pt, the smallest text the map may show on screen.
const MIN_TEXT_PX = 11;

// Every visible text inside the root that shows smaller than 8pt on screen, scaled by the transforms above it (the map's
// zoom). Empty when all of it is readable.
async function textBelow8pt(root: Locator) {
  return root.evaluate((element, minimum) => {
    const scaleOf = (start: Element) => {
      let scale = 1;
      for (let item: Element | null = start; item !== null; item = item.parentElement) {
        const transform = getComputedStyle(item).transform;
        if (transform !== "none") scale *= new DOMMatrix(transform).a;
      }
      return scale;
    };
    const small: string[] = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = node.textContent?.trim() ?? "";
      const parent = node.parentElement;
      if (text === "" || parent === null || parent.getClientRects().length === 0) continue;
      const style = getComputedStyle(parent);
      if (style.visibility === "hidden") continue;
      const px = Number.parseFloat(style.fontSize) * scaleOf(parent);
      if (px < minimum - 0.01) small.push(`${px.toFixed(1)}px "${text.slice(0, 40)}"`);
    }
    return small;
  }, MIN_TEXT_PX);
}

async function expectReadOnly(page: Page) {
  await expect(page.locator("main").getByRole("textbox")).toHaveCount(0);
  const buttons = page.locator("main").getByRole("button");
  await expect(buttons.filter({ hasText: "Scan now" })).toHaveCount(1);
  for (const label of await buttons.evaluateAll((items) => items.map((item) => item.getAttribute("aria-label") || item.textContent?.trim()))) {
    expect(label).toMatch(/^(Scan now|Scanning…|All paths|Gaps only|Zoom ([Ii]n|[Oo]ut)|Reset layout|Close|(Caller|Entry gateway|Agent|Dependency|Resource|Tool gateway|Tool target|Model or tool) .+)$/u);
  }
}

// One smooth edge style: every drawn connector is a move plus cubic curves, never a straight run, a step or a
// corner, and no edge uses a step or straight type.
async function expectSmoothEdges(canvas: import("@playwright/test").Locator) {
  const edges = await canvas.locator(".react-flow__edge").evaluateAll((items) => items.map((item) => ({
    className: item.getAttribute("class") ?? "",
    path: item.querySelector("path.react-flow__edge-path")?.getAttribute("d") ?? "",
  })));
  expect(edges.length).toBeGreaterThan(0);
  for (const { className, path } of edges) {
    expect(className).not.toMatch(/react-flow__edge-(smoothstep|step|straight)\b/u);
    expect(path).toMatch(/^M[^A-Za-z]+(?:C[^A-Za-z]+)+$/u);
  }
  // The lane-routed paths (a direct start, a tool path) exist to clear cards: no point along them lies inside one.
  const crossings = await canvas.evaluate((element) => {
    const cards = [...element.querySelectorAll<HTMLElement>(".react-flow__node")].map((node) => node.getBoundingClientRect());
    return [...element.querySelectorAll<SVGPathElement>(".react-flow__edge-bypass path.react-flow__edge-path, .react-flow__edge-tool-path path.react-flow__edge-path")]
      .flatMap((path) => {
        const matrix = path.getScreenCTM();
        if (matrix === null) return [];
        const length = path.getTotalLength();
        return Array.from({ length: 101 }, (_, step) => path.getPointAtLength((length * step) / 100))
          .map((point) => new DOMPoint(point.x, point.y).matrixTransform(matrix))
          .filter((point) => cards.some((card) =>
            point.x > card.left + 2 && point.x < card.right - 2 && point.y > card.top + 2 && point.y < card.bottom - 2))
          .map((point) => `${Math.round(point.x)},${Math.round(point.y)}`);
      });
  });
  expect(crossings).toEqual([]);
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
  await expect(tabs.getByRole("link")).toHaveText(["Map", "Inventory 29", "Findings 6", "Governor"]);
  await expect(tabs.getByRole("link", { name: "Map" })).toHaveAttribute("aria-current", "page");

  const canvas = page.getByTestId("backend-map-canvas");
  await expect(page.getByRole("application", { name: "Backend relationship map" })).toBeVisible();
  await expect(canvas.locator(".react-flow__node")).toHaveCount(13);
  await expect(canvas.locator(".react-flow__edge")).toHaveCount(9);
  await expect(canvas.getByRole("button", { name: "Agent Customer support agent" })).toContainText("AgentCore runtime");
  // A model is a sink after the tool targets; the agent's call to it is not checked.
  await expect(canvas.getByRole("button", { name: "Model or tool litellm.example.test" })).toContainText("Model endpoint");
  // An identity that belongs to one resource is a row in its details, not a box; one no resource uses sits on its own.
  await expect(canvas.getByRole("button", { name: /support-agent-identity|ticket-tools-identity/u })).toHaveCount(0);
  await expect(canvas.getByRole("button", { name: "Dependency retired-agent-identity" })).toBeVisible();
  await expect(canvas.getByRole("button", { name: /Inventory evidence|Runtime start boundary/u })).toHaveCount(0);
  const centerY = async (locator: Locator) => {
    const box = await locator.boundingBox();
    expect(box).not.toBeNull();
    return box!.y + box!.height / 2;
  };
  const supportEntryY = await centerY(canvas.getByRole("button", { name: "Entry gateway support-entry" }));
  const triageEntryY = await centerY(canvas.getByRole("button", { name: "Entry gateway triage-entry" }));
  const supportAgentY = await centerY(canvas.getByRole("button", { name: "Agent Customer support agent" }));
  const triageAgentY = await centerY(canvas.getByRole("button", { name: "Agent Ticket triage agent" }));
  expect(Math.abs(supportEntryY - supportAgentY) + Math.abs(triageEntryY - triageAgentY))
    .toBeLessThanOrEqual(Math.abs(supportEntryY - triageAgentY) + Math.abs(triageEntryY - supportAgentY));
  await expect(canvas.getByRole("button", { name: "Tool target tickets" })).toContainText("OPEN_API_SCHEMA");

  const legend = page.getByLabel("Map legend");
  await expect(legend).toHaveText(/Caller4.*Entry gateway2.*Agent2.*Dependency1.*Tool gateway1.*Tool target2.*Model or tool1/u);
  await expect(legend).toHaveText(/Enforced.*Audit only \/ fails open.*Not checked \/ bypass.*Not applicable/u);
  await expect(page.getByTestId("backend-map-column-labels")).toHaveCount(0);
  const freeEntry = canvas.getByRole("button", { name: "Entry gateway support-entry" });
  await expect(freeEntry.getByLabel("Request: Free")).toHaveText("request○");
  await expect(freeEntry.getByLabel("Response: Free")).toHaveText("response○");
  const checkedEntry = canvas.getByRole("button", { name: "Entry gateway triage-entry" });
  await expect(checkedEntry.getByLabel("Request: HyperShell check")).toHaveText("request✓");
  await expect(checkedEntry.getByLabel("Response: Free")).toHaveText("response○");
  const unknownGateway = canvas.getByRole("button", { name: "Tool gateway ticket-tools" });
  await expect(unknownGateway.getByLabel("Request: Unknown")).toHaveText("request!");
  await expect(unknownGateway.getByLabel("Response: Unknown")).toHaveText("response!");
  const controls = canvas.getByRole("group", { name: "Map controls" });
  await expect(controls.getByRole("button", { name: "Zoom out" })).toBeVisible();
  await expect(controls.getByRole("button", { name: "Zoom in" })).toBeVisible();
  await expect(controls.getByRole("button", { name: "Reset layout" })).toBeVisible();
  await expectSmoothEdges(canvas);

  const support = canvas.getByRole("button", { name: "Agent Customer support agent" });
  await support.click();
  const panel = page.getByRole("complementary", { name: "Customer support agent details" });
  await expect(panel.getByText("Role", { exact: true }).locator("+ dd")).toHaveText("Agent");
  await expect(panel.getByText("Type", { exact: true }).locator("+ dd")).toHaveText("AgentCore runtime");
  await expect(panel).toContainText("The agent can be started outside an enforced entry path.");
  await expect(panel.getByRole("link", { name: "Open agent" })).toHaveAttribute(
    "href", SUPPORT_AGENT,
  );
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  await page.getByRole("button", { name: "Gaps only" }).click();
  await expect(support).toHaveAttribute("data-dimmed", "false");
  // A gateway whose request slot isn't HyperShell's check stays lit; one with the check dims when nothing else is wrong.
  await expect(unknownGateway).toHaveAttribute("data-dimmed", "false");
  await expect(canvas.getByRole("button", { name: "Entry gateway triage-entry" })).toHaveAttribute("data-dimmed", "true");
  // The agent's model call isn't checked: its model stays lit with the call, though it has no finding of its own.
  await expect(canvas.getByRole("button", { name: "Model or tool litellm.example.test" })).toHaveAttribute("data-dimmed", "false");
  if (screenshotDirectory !== undefined) {
    await page.screenshot({ path: join(screenshotDirectory, "map-gaps-only-desktop.png"), fullPage: true });
  }
  await expect(canvas.getByRole("button", { name: "Agent Ticket triage agent" })).toHaveAttribute("data-dimmed", "true");
  await expectReadOnly(page);
});

for (const inventory of ["reported", "harness"]) {
  test(`no text on the ${inventory} map is smaller than 8pt at the default view`, async ({ page }) => {
    await setFixture(`backends=one&inventory=${inventory}&scans=reset`);
    await page.goto(PRODUCTION);
    const canvas = page.getByTestId("backend-map-canvas");
    await expect(canvas.locator(".react-flow__node").first()).toBeVisible();
    expect(await textBelow8pt(page.locator("main"))).toEqual([]);
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, `text-size-${inventory}-desktop.png`), fullPage: true });
    }
  });
}

test("the Inventory tab lists resources, coverage and details", async ({ page }) => {
  await page.goto(`${PRODUCTION}?tab=inventory`);
  const tabs = page.getByRole("navigation", { name: "Backend sections" });
  await expect(tabs.getByRole("link", { name: "Inventory 29" })).toHaveAttribute("aria-current", "page");

  const resources = page.getByRole("table", { name: "Resources" });
  await expect(resources.getByRole("columnheader")).toHaveText(["Resource", "Role", "Type", "Status", "Findings"]);
  await expect(resources.getByRole("row")).toHaveCount(30);
  const rows = await Promise.all(await rowTexts(resources));
  expect(rows.find((cells) => cells[0]?.includes("Customer support agent"))?.slice(1)).toEqual([
    "Agent", "AgentCore runtime", "Ready", "1",
  ]);
  expect(rows.find((cells) => cells[0]?.includes("ticket-tools"))?.slice(1)).toEqual([
    "Tool gateway", "AgentCore tool gateway", "Ready", "1",
  ]);
  await expect(resources.getByRole("link", { name: "Customer support agent" })).toHaveAttribute(
    "href", SUPPORT_AGENT,
  );

  const coverage = page.getByRole("table", { name: "Coverage" });
  await expect(coverage.getByRole("row")).toHaveCount(7);
  await expect(coverage).toContainText("Instance inventoryNot reported");
  await expect(coverage).toContainText("AdmissionSupported");

  const details = page.getByRole("table", { name: "Details" });
  await expect(details).toContainText("Customer support agentExecution role ARN");
  await expect(details).toContainText("ticketsTool count5");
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
  await expect(page.getByRole("button", { name: "Scanning…" })).toHaveAttribute("data-scan", "waiting");
  await setFixture("scan=done");
  await expect(page.getByRole("button", { name: "Scan now" })).toBeEnabled({ timeout: 15_000 });
  await expect(scans.getByRole("row")).toHaveCount(6);
  expect(page.url()).toBe(address);
});

test("Scan now keeps the current neutral tab and refreshes its count", async ({ page }) => {
  await page.goto(`${PRODUCTION}?tab=inventory`);
  const address = page.url();
  await page.getByRole("button", { name: "Scan now" }).click();
  await expect(page.getByRole("button", { name: "Scanning…" })).toHaveAttribute("data-scan", "waiting");
  await setFixture("scan=done&inventory=callers");
  await expect(page.getByRole("button", { name: "Scan now" })).toBeEnabled({ timeout: 15_000 });
  await expect(page.getByRole("navigation", { name: "Backend sections" }).getByRole("link", { name: "Inventory 34" }))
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
  await expect(page.getByText("No data", { exact: true })).toBeVisible();
  await expect(page.getByTestId("last-scanned")).toHaveText("Never scanned");
  await expect(page.getByTestId("backend-map-canvas")).toHaveCount(0);
  if (screenshotDirectory !== undefined) {
    await page.screenshot({ path: join(screenshotDirectory, "no-data-desktop.png"), fullPage: true });
  }
});

for (const inventory of ["graph-absent", "graph-withheld"] as const) {
  test(`${inventory} stays unknown on every graph surface`, async ({ page }) => {
    await setFixture(`backends=one&inventory=${inventory}&scans=reset`);
    for (const tab of ["map", "inventory", "findings"] as const) {
      await page.goto(`${PRODUCTION}?tab=${tab}`);
      await expect(page.getByRole("navigation", { name: "Backend sections" }).getByRole("link"))
        .toHaveText(["Map", "Inventory 5", "Findings 4", "Governor"]);
      await expect(page.getByText("No data", { exact: true })).toBeVisible();
      await expect(page.getByText(/No findings/u)).toHaveCount(0);
      await expect(page.getByText(/Graph|withheld|reported graph/iu)).toHaveCount(0);
    }
    await page.goto(`${PRODUCTION}?tab=governor`);
    const scans = page.getByRole("table", { name: "Scans" });
    await expect(scans.getByRole("row").nth(1)).toContainText("No data");
  });
}

test("the managed-harness map keeps bypass, type and gateway-slot cues readable after moving", async ({ page }) => {
  await setFixture("backends=one&inventory=harness&scans=reset");
  await page.goto(PRODUCTION);
  const canvas = page.getByTestId("backend-map-canvas");
  const harness = canvas.getByRole("button", { name: "Agent Managed ticket triage" });
  const caller = canvas.getByRole("button", { name: "Caller Starts Managed ticket triage" });
  await expect(harness).toBeVisible();
  await expect(caller).toBeVisible();

  const bypass = canvas.locator('[data-testid="rf__edge-edge:caller:harness:managed-triage-h3:agent:harness:managed-triage-h3:starts"]');
  await expect(bypass).toHaveClass(/map-edge-animated/u);
  await expect(bypass.locator("path.react-flow__edge-path")).toHaveCSS("stroke-dasharray", "8px, 6px");
  await expectSmoothEdges(canvas);
  const toolPath = canvas.locator('[data-testid="rf__edge-edge:agent:harness:managed-triage-h3:gateway:ticket-tools-m7:tools"]');
  await expect(toolPath).toBeVisible();
  // Built-in tools the harness calls are sinks; its own memory and identity, and the tool target's only credential
  // provider, are rows on them; nothing unreferenced is drawn.
  for (const [name, kind] of [
    ["Research browser", "Browser"],
    ["Analysis sandbox", "Code interpreter"],
  ] as const) {
    await expect(canvas.getByRole("button", { name: `Model or tool ${name}` })).toContainText(kind);
  }
  await expect(canvas.getByRole("button", { name: /Triage memory|tickets-oauth|unused-key|triage-agent-identity/u })).toHaveCount(0);
  await harness.click();
  const harnessPanel = page.getByRole("complementary", { name: "Managed ticket triage details" });
  for (const [label, value] of [["Memory", "Triage memory"], ["Workload identity", "triage-agent-identity"]] as const) {
    await expect(harnessPanel.getByText(label, { exact: true }).locator("+ dd")).toHaveText(value);
  }
  await page.keyboard.press("Escape");
  const entry = canvas.getByRole("button", { name: "Entry gateway triage-entry" });
  await expect(entry).toContainText("request◆");
  await expect(entry).toContainText("response○");
  await expect(entry.getByLabel("Request: Your function")).toHaveAttribute(
    "title",
    "Request: Your function\ncustom-admission-check\narn:aws:lambda:us-east-1:000000000000:function:custom-admission-check:live",
  );
  await expect(entry.getByLabel("Response: Free")).toHaveAttribute("title", "Response: Free");
  await expect(entry).toHaveAttribute("data-governance", "unchecked");
  await entry.click();
  const entryPanel = page.getByRole("complementary", { name: "triage-entry details" });
  await expect(entryPanel).toContainText("custom-admission-check");
  await expect(entryPanel).toContainText("arn:aws:lambda:us-east-1:000000000000:function:custom-admission-check:live");
  await page.keyboard.press("Escape");

  const scaledText = await harness.evaluate((button) => {
    const viewport = document.querySelector<HTMLElement>(".react-flow__viewport");
    const zoom = viewport === null ? 0 : new DOMMatrix(getComputedStyle(viewport).transform).a;
    return Array.from(button.querySelectorAll<HTMLElement>("span"))
      .filter((item) => item.textContent?.trim() !== "")
      .map((item) => Number.parseFloat(getComputedStyle(item).fontSize) * zoom);
  });
  expect(Math.min(...scaledText)).toBeGreaterThanOrEqual(10.5);

  if (screenshotDirectory !== undefined) {
    await page.screenshot({ path: join(screenshotDirectory, "harness-map-desktop.png"), fullPage: true });
  }

  await expect(page.getByLabel("Map legend")).toContainText("Agent2");
  await expect(harness).toContainText("Agent");
  await canvas.getByRole("button", { name: "Zoom in" }).click();
  const pane = canvas.locator(".react-flow__pane");
  const box = await pane.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width / 2 + 80, box!.y + box!.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(harness).toContainText("Agent");
  await expect(page.getByLabel("Map legend")).toContainText("Agent2");
  await canvas.getByRole("button", { name: "Reset layout" }).click();
  for (let step = 0; step < 12; step += 1) {
    await canvas.getByRole("button", { name: "Zoom out" }).click();
    await page.waitForTimeout(180);
  }
  await expect(canvas.getByRole("group", { name: "Map controls" })).toContainText("25%");
  if (screenshotDirectory !== undefined) {
    await page.screenshot({ path: join(screenshotDirectory, "harness-map-desktop-zoomed-out.png"), fullPage: true });
  }
  await canvas.getByRole("button", { name: "Reset layout" }).click();
});

test.describe("at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the neutral Map stays readable without horizontal page scrolling", async ({ page }) => {
    await page.goto(PRODUCTION);
    await expect(page.getByTestId("backend-map-canvas")).toBeHidden();
    const mobile = page.getByTestId("backend-map-mobile");
    await expect(mobile.getByRole("region", { name: "Callers" }).getByRole("button")).toHaveCount(4);
    await expect(mobile.getByRole("region", { name: "Agents" }).getByRole("button")).toHaveCount(2);
    // The model is a sink; the identity no resource uses has its own section; the rest are rows on their owners.
    await expect(mobile.getByRole("region", { name: "Models and tools" }).getByRole("button")).toHaveCount(1);
    await expect(mobile.getByRole("region", { name: "Not on any path" }).getByRole("button")).toHaveCount(1);
    await expect(mobile.getByRole("region", { name: "Dependencies" })).toHaveCount(0);
    await mobile.getByRole("button", { name: "Agent Customer support agent" }).click();
    await expect(page.getByRole("complementary", { name: "Customer support agent details" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  for (const inventory of ["reported", "harness"]) {
    test(`no text on the ${inventory} map is smaller than 8pt on a phone`, async ({ page }) => {
      await setFixture(`backends=one&inventory=${inventory}&scans=reset`);
      await page.goto(PRODUCTION);
      await expect(page.getByTestId("backend-map-mobile").getByRole("button").first()).toBeVisible();
      expect(await textBelow8pt(page.locator("main"))).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      if (screenshotDirectory !== undefined) {
        await page.screenshot({ path: join(screenshotDirectory, `text-size-${inventory}-phone.png`), fullPage: true });
      }
    });
  }

  test("the neutral Inventory tables stay inside the phone viewport", async ({ page }) => {
    await page.goto(`${PRODUCTION}?tab=inventory`);
    await expect(page.getByRole("table", { name: "Resources" })).toBeVisible();
    await expect(page.getByRole("table", { name: "Coverage" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test("missing map data uses the same plain fallback on a phone", async ({ page }) => {
    await setFixture("inventory=graph-withheld");
    await page.goto(PRODUCTION);
    await expect(page.getByText("No data", { exact: true })).toBeVisible();
    await expect(page.getByText(/Graph|withheld|reported graph/iu)).toHaveCount(0);
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "no-data-phone.png"), fullPage: true });
    }
  });

  test("the managed-harness bypass path remains legible on a phone", async ({ page }) => {
    await setFixture("backends=one&inventory=harness&scans=reset");
    await page.goto(PRODUCTION);
    const mobile = page.getByTestId("backend-map-mobile");
    await expect(mobile.getByRole("button", { name: "Caller Starts Managed ticket triage" })).toBeVisible();
    await expect(mobile.getByRole("button", { name: "Agent Managed ticket triage" })).toContainText("Managed harness");
    await expect(mobile.getByRole("button", { name: "Entry gateway triage-entry" })).toContainText("request◆");
    await expect(page.getByLabel("Map legend")).toContainText("Not checked / bypass");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "harness-map-phone.png"), fullPage: true });
    }
    await page.getByRole("button", { name: "Gaps only" }).click();
    await expect(mobile.getByRole("button", { name: "Entry gateway triage-entry" })).toHaveAttribute("data-dimmed", "false");
    await expect(mobile.getByRole("button", { name: "Model or tool litellm.example.test" })).toHaveAttribute("data-dimmed", "false");
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "map-gaps-only-phone.png"), fullPage: true });
    }
  });
});
