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
  // Scan is the only backend mutation; the rest only reveal, filter or move what was reported.
  const buttons = page.locator("main").getByRole("button");
  await expect(buttons.filter({ hasText: "Scan now" })).toHaveCount(1);
  for (const label of await buttons.evaluateAll((items) => items.map((item) => item.getAttribute("aria-label") || item.textContent?.trim()))) {
    expect(label).toMatch(/^(Scan now|Scanning…|(Show|Hide) the targets of .+|All paths|Gaps only|Zoom ([Ii]n|[Oo]ut)|Reset layout|Close|(Caller|Entry gateway|Agent|Dependency|Tool gateway|Tool target|Missing entry gateway) .+)$/u);
  }
}

test("the backend opens on an interactive factual map", async ({ page }) => {
  await page.goto(PRODUCTION);
  // The header keeps the primary action beside the name and lists the backend identity below it.
  const heading = page.getByRole("heading", { name: "Production", level: 1 });
  await expect(heading.locator("..").locator("..")).toContainText("Connections");
  await expect(heading.locator("..")).not.toContainText("Discovery and governance");
  const metadata = page.getByTestId("backend-metadata");
  await expect(metadata.getByText("Backend ID", { exact: true }).locator("+ dd"))
    .toHaveText("7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01");
  await expect(metadata.getByText("Type", { exact: true }).locator("+ dd")).toHaveText("Amazon Bedrock AgentCore");
  await expect(metadata.getByText("Mode", { exact: true }).locator("+ dd")).toHaveText("Discovery and governance");

  // Scan status and its action share the tab row, after the tabs and in that order.
  const tabsRow = page.getByTestId("backend-tabs-row");
  const tabs = page.getByRole("navigation", { name: "Backend sections" });
  await expect(tabsRow.getByTestId("last-scanned")).toContainText("Last scanned");
  await expect(tabsRow.getByRole("button", { name: "Scan now" })).toBeVisible();
  await expect(tabsRow.getByRole("link", { name: "Connections" })).toHaveCount(0);
  const scanOrder = await tabsRow.locator("[data-testid='last-scanned'], button").allInnerTexts();
  expect(scanOrder).toHaveLength(2);
  expect(scanOrder[0]).toMatch(/^Last scanned 5 min ago/u);
  expect(scanOrder[1]).toBe("Scan now");
  await expect(tabs.getByRole("link")).toHaveText(["Map", "Inventory 9", "Findings 4", "Governor"]);
  await expect(tabs.getByRole("link", { name: "Map" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("region", { name: "Callers" })).toHaveCount(0);

  const canvas = page.getByTestId("backend-map-canvas");
  await expect(page.getByRole("application", { name: "Backend relationship map" })).toBeVisible();
  await expect(canvas).toContainText("Entry gateways2");
  await expect(canvas).toContainText("Agents2");
  await expect(canvas).toContainText("Tool gateways1");
  await expect(canvas).toContainText("Tool targets2");
  await expect(canvas.locator(".react-flow__node")).toHaveCount(7);
  await expect(canvas.locator(".react-flow__edge")).toHaveCount(4);
  await expect(canvas.locator(".react-flow__edge.map-edge-animated")).toHaveCount(3);
  await expect(canvas.locator(".react-flow__edge:not(.map-edge-animated) path.react-flow__edge-path")).toHaveCSS("stroke", "rgb(73, 95, 65)");
  await expect(canvas.locator(".react-flow__edge.map-edge-animated path.react-flow__edge-path").first()).toHaveCSS("stroke-dasharray", "8px, 6px");
  // Runtime targets are represented as Entry gateway → Agent edges, not duplicated as tool targets.
  await expect(canvas.getByRole("button", { name: /support-runtime|triage-runtime/u })).toHaveCount(0);

  const semanticNodes = await Promise.all([
    canvas.getByRole("button", { name: "Entry gateway support-entry" }).boundingBox(),
    canvas.getByRole("button", { name: "Agent Customer support agent" }).boundingBox(),
    canvas.getByRole("button", { name: "Tool gateway ticket-tools" }).boundingBox(),
    canvas.getByRole("button", { name: "Tool target tickets" }).boundingBox(),
  ]);
  const semanticCenters = semanticNodes.map((box) => box!.x + box!.width / 2);
  expect(semanticCenters).toEqual([...semanticCenters].sort((left, right) => left - right));
  const agentColumnOffset = async () => {
    const [label, agent] = await Promise.all([
      canvas.locator('[data-column-id="agents"]').boundingBox(),
      canvas.getByRole("button", { name: "Agent Customer support agent" }).boundingBox(),
    ]);
    return Math.abs(label!.x - agent!.x);
  };
  await expect.poll(agentColumnOffset).toBeLessThanOrEqual(1);
  const canvasBox = (await canvas.boundingBox())!;
  const graphTopGap = async () => {
    const box = (await canvas.boundingBox())!;
    const nodeBoxes = await Promise.all((await canvas.locator(".react-flow__node").all()).map((node) => node.boundingBox()));
    return Math.min(...nodeBoxes.map((node) => node!.y)) - box.y;
  };
  expect(semanticCenters.at(-1)! - semanticCenters[0]!).toBeGreaterThan(canvasBox.width * 0.65);
  await expect.poll(graphTopGap).toBeLessThan(70);
  const initialViewport = page.viewportSize()!;
  expect(initialViewport.height - canvasBox.y - canvasBox.height).toBeGreaterThanOrEqual(16);
  expect(initialViewport.height - canvasBox.y - canvasBox.height).toBeLessThanOrEqual(32);
  await page.setViewportSize({ ...initialViewport, height: initialViewport.height + 500 });
  await expect.poll(async () => (await canvas.boundingBox())!.height).toBeGreaterThan(canvasBox.height + 480);
  await expect.poll(graphTopGap).toBeLessThan(70);
  await page.setViewportSize(initialViewport);
  for (const box of semanticNodes) expect(box!.height).toBeLessThan(90);
  for (const box of semanticNodes.slice(0, 2)) {
    expect(box!.x).toBeGreaterThanOrEqual(canvasBox.x + 12);
    expect(box!.x + box!.width).toBeLessThanOrEqual(canvasBox.x + canvasBox.width - 12);
  }
  expect(semanticNodes.at(-1)!.x + semanticNodes.at(-1)!.width).toBeGreaterThan(canvasBox.x + canvasBox.width);
  for (const label of ["Customer support agent", "Token sign-in · 1 target · no interceptor"]) {
    const text = canvas.getByText(label, { exact: true });
    expect(await text.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
  const mapControls = canvas.getByRole("group", { name: "Map controls" });
  await expect(mapControls.getByRole("button", { name: "Zoom out" })).toBeVisible();
  await expect(mapControls.getByText(/%$/u)).toHaveText(/\d+%/u);
  await expect(mapControls.getByRole("button", { name: "Zoom in" })).toBeVisible();
  await expect(mapControls.getByRole("button", { name: "Reset layout" })).toBeVisible();
  await expect(canvas.locator(".react-flow__controls")).toHaveCount(0);
  const readableText = async () => {
    const card = canvas.getByRole("button", { name: "Agent Customer support agent" });
    const [title, detail, viewport] = await Promise.all([
      card.getByText("Customer support agent", { exact: true }).evaluate((element) => parseFloat(getComputedStyle(element).fontSize)),
      card.getByText("support-agent-x1y2", { exact: true }).evaluate((element) => parseFloat(getComputedStyle(element).fontSize)),
      canvas.locator(".react-flow__viewport").evaluate((element) => new DOMMatrixReadOnly(getComputedStyle(element).transform).a),
    ]);
    return { detail: detail * viewport, title: title * viewport, zoom: viewport };
  };
  await expect(async () => {
    const text = await readableText();
    expect(text.detail).toBeGreaterThanOrEqual(11);
    expect(text.zoom).toBeGreaterThanOrEqual(1);
    expect(text.title).toBeGreaterThan(text.detail);
  }).toPass();

  const movableAgent = canvas.getByRole("button", { name: "Agent Ticket triage agent" });
  const originalAgentBox = (await movableAgent.boundingBox())!;
  const dragStart = { x: originalAgentBox.x + originalAgentBox.width / 2, y: originalAgentBox.y + originalAgentBox.height / 2 };
  await page.mouse.move(dragStart.x, dragStart.y);
  await page.mouse.down();
  await page.mouse.move(dragStart.x + 50, dragStart.y + 25, { steps: 5 });
  await page.mouse.up();
  expect(Math.abs((await movableAgent.boundingBox())!.x - originalAgentBox.x)).toBeGreaterThan(20);
  await mapControls.getByRole("button", { name: "Reset layout" }).click();
  await expect.poll(graphTopGap).toBeLessThan(70);

  const before = (await canvas.boundingBox())!;
  const selectedAgent = canvas.getByRole("button", { name: "Agent Customer support agent" });
  await selectedAgent.click();
  const panel = page.getByRole("complementary", { name: "Customer support agent details" });
  await expect(panel).toContainText("The resource policy admits callers outside the governed entry path.");
    await expect(panel.getByRole("link", { name: "Open agent" })).toHaveAttribute(
      "href", "/agents/arn%3Aaws%3Abedrock-agentcore%3Aus-east-1%3A000000000000%3Aruntime%2Fsupport-agent-x1y2",
    );
  const after = (await canvas.boundingBox())!;
  const panelBox = (await panel.boundingBox())!;
  const selectedAgentBox = (await selectedAgent.boundingBox())!;
  expect(after).toEqual(before);
  expect(panelBox.x).toBeGreaterThanOrEqual(selectedAgentBox.x + selectedAgentBox.width);
  expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(after.x + after.width);
  await expect(selectedAgent).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  const target = canvas.getByRole("button", { name: "Tool target tickets" });
  const targetPane = (await canvas.locator(".react-flow__pane").boundingBox())!;
  const hiddenTargetBox = (await target.boundingBox())!;
  const targetOverhang = hiddenTargetBox.x + hiddenTargetBox.width - (canvasBox.x + canvasBox.width - 12);
  const panStartX = targetPane.x + targetPane.width - 80;
  await page.mouse.move(panStartX, targetPane.y + targetPane.height - 80);
  await page.mouse.down();
  await page.mouse.move(panStartX - targetOverhang, targetPane.y + targetPane.height - 80, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await target.boundingBox())!.x + (await target.boundingBox())!.width)
    .toBeLessThanOrEqual(canvasBox.x + canvasBox.width);
  await expect.poll(agentColumnOffset).toBeLessThanOrEqual(1);
  await target.click();
  const targetPanel = page.getByRole("complementary", { name: "tickets details" });
  const targetPanelPosition = page.getByTestId("backend-map-detail-position");
  const [targetBox, targetPanelBox] = [(await target.boundingBox())!, (await targetPanelPosition.boundingBox())!];
  expect((await canvas.boundingBox())!).toEqual(before);
  expect(targetPanelBox.x + targetPanelBox.width).toBeLessThanOrEqual(targetBox.x);
  expect(targetPanelBox.y).toBeGreaterThanOrEqual(after.y + 12);
  expect(targetPanelBox.y + targetPanelBox.height).toBeLessThanOrEqual(after.y + after.height - 12);
  expect(await targetPanelPosition.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await expect(target).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(targetPanel).toHaveCount(0);
  await mapControls.getByRole("button", { name: "Reset layout" }).click();

  await selectedAgent.click();
  await mapControls.getByRole("button", { name: "Zoom in" }).click();
  await expect(panel).toHaveCount(0);

  await selectedAgent.click();
  const panningPanel = page.getByRole("complementary", { name: "Customer support agent details" });
  const pane = canvas.locator(".react-flow__pane");
  // A pane gesture closes the card before React Flow starts moving the viewport.
  await pane.dispatchEvent("pointerdown", { button: 0, pointerType: "mouse" });
  await expect(panningPanel).toHaveCount(0);
  await mapControls.getByRole("button", { name: "Reset layout" }).click();

  await page.getByRole("button", { name: "Gaps only" }).click();
  await expect(canvas.getByRole("button", { name: "Agent Ticket triage agent" })).toHaveAttribute("data-dimmed", "true");
  await expect(canvas.getByRole("button", { name: "Agent Customer support agent" })).toHaveAttribute("data-dimmed", "false");

  const viewport = canvas.locator(".react-flow__viewport");
  const beforeZoom = await viewport.getAttribute("style");
  await mapControls.getByRole("button", { name: "Zoom in" }).click();
  await expect(viewport).not.toHaveAttribute("style", beforeZoom ?? "");
  await expect.poll(agentColumnOffset).toBeLessThanOrEqual(1);
  await mapControls.getByRole("button", { name: "Reset layout" }).click();
  await expectReadOnly(page);
});

test("a managed harness replaces its environment runtime as the agent and shows every reported dependency", async ({ page }) => {
  await setFixture("backends=one&inventory=harness&scans=reset");
  await page.goto(PRODUCTION);

  const canvas = page.getByTestId("backend-map-canvas");
  await expect(canvas).toContainText("Agents2");
  await expect(canvas).toContainText("Dependencies7");
  await expect(canvas).toContainText("Callers1");
  await expect(canvas.getByRole("button", { name: "Agent Managed ticket triage" })).toBeVisible();
  await expect(canvas.getByRole("button", { name: "Caller Harness starters" })).toContainText("Managed ticket triage");
  await expect(canvas.getByRole("button", { name: "Agent Ticket triage agent" })).toHaveCount(0);
  for (const dependency of [
    "Dependency example.model-large",
    "Dependency managed-triage-harness",
    "Dependency Ticket triage agent",
    "Dependency browser",
    "Dependency code",
    "Dependency managed-triage-memory-m6",
    "Dependency audit",
  ]) await expect(canvas.getByRole("button", { name: dependency })).toBeVisible();
  await expect(canvas.getByRole("group", { name: /Edge from harness-caller:.*managed-triage-h3 to .*harness\/managed-triage-h3/u })).toHaveCount(1);
  await expect(canvas.getByRole("group", { name: /Edge from .*gateway\/triage-entry-p4 to .*harness\/managed-triage-h3/u })).toHaveCount(0);
  const toolPath = canvas.getByRole("group", { name: /Edge from .*harness\/managed-triage-h3 to .*gateway\/ticket-tools-m7/u })
    .locator("path.react-flow__edge-path");
  const modelBox = (await canvas.getByRole("button", { name: "Dependency example.model-large" }).boundingBox())!;
  expect(await toolPath.evaluate((element, box) => {
    const path = element as SVGPathElement;
    const matrix = path.getScreenCTM();
    if (matrix === null) return false;
    const length = path.getTotalLength();
    return Array.from({ length: 201 }, (_, index) => path.getPointAtLength(length * index / 200))
      .map((point) => new DOMPoint(point.x, point.y).matrixTransform(matrix))
      .every((point) => point.x < box.x || point.x > box.x + box.width || point.y < box.y || point.y > box.y + box.height);
  }, modelBox)).toBe(true);

  await canvas.getByRole("button", { name: "Agent Managed ticket triage" }).click();
  const panel = page.getByRole("complementary", { name: "Managed ticket triage details" });
  await expect(panel).toContainText("Amazon Bedrock · example.model-large");
  await expect(panel).toContainText("AgentCore gateway ticket tools");
  await expect(panel).toContainText("AgentCore browser browser");
  await expect(panel).toContainText("AgentCore code interpreter code");
  await expect(panel).toContainText("AgentCore memory");
  await panel.getByRole("button", { name: "Close" }).click();
  const [pane, canvasBox, toolBox] = await Promise.all([
    canvas.locator(".react-flow__pane").boundingBox(),
    canvas.boundingBox(),
    canvas.getByRole("button", { name: "Tool gateway ticket-tools" }).boundingBox(),
  ]);
  const toolOverhang = Math.max(0, toolBox!.x + toolBox!.width - (canvasBox!.x + canvasBox!.width - 12));
  if (toolOverhang > 0) {
    // The harness has enough rows that the pane's bottom is below the browser viewport.
    // Start on the exposed right edge that is actually on screen.
    const panY = Math.min(pane!.y + pane!.height - 80, page.viewportSize()!.height - 80);
    await page.mouse.move(pane!.x + pane!.width - 80, panY);
    await page.mouse.down();
    await page.mouse.move(pane!.x + pane!.width - 80 - toolOverhang, panY, { steps: 5 });
    await page.mouse.up();
  }
  for (const node of [
    canvas.getByRole("button", { name: "Agent Managed ticket triage" }),
    canvas.getByRole("button", { name: "Dependency example.model-large" }),
    canvas.getByRole("button", { name: "Tool gateway ticket-tools" }),
  ]) {
    const box = (await node.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(canvasBox!.x);
    expect(box.x + box.width).toBeLessThanOrEqual(canvasBox!.x + canvasBox!.width);
  }
  await page.screenshot({ path: "e2e/screenshots/harness-map-desktop.png", fullPage: true });
  await canvas.getByRole("group", { name: "Map controls" }).getByRole("button", { name: "Reset layout" }).click();

  const gateway = canvas.getByRole("button", { name: "Entry gateway triage-entry" });
  await expect(gateway).toContainText("Request check: Your own function · custom-admission-check");
  await expect(gateway).toContainText("Response check: Empty");
  await gateway.click();
  const gatewayPanel = page.getByRole("complementary", { name: "triage-entry details" });
  await expect(gatewayPanel).toContainText("Request checkYour own function · custom-admission-check");
  await expect(gatewayPanel).toContainText("Request check ARNarn:aws:lambda:us-east-1:000000000000:function:custom-admission-check:live");
  await expect(gatewayPanel).toContainText("Response checkEmpty");
  await expect(gatewayPanel).toContainText("Gateway has no approved HyperShell request check");
  await page.screenshot({ path: "e2e/screenshots/interceptor-slots-desktop.png", fullPage: true });
});

// A Governor that reports callers and each agent's tool gateway: direct callers get their own column and a
// "bypasses admission" path; open callers are one card, never a list; agents connect to their tool gateway.
test("the map shows who can call each agent directly and which tool gateway it uses", async ({ page }) => {
  await setFixture("backends=one&inventory=callers&scans=reset");
  await page.goto(PRODUCTION);
  const canvas = page.getByTestId("backend-map-canvas");
  await expect(canvas).toContainText("Callers5");
  await expect(canvas).toContainText("Entry gateways3");
  await expect(canvas.locator(".react-flow__node")).toHaveCount(13);
  // Four as before, two direct callers, three entry-gateway caller cards, and the one agent-to-tool-gateway path.
  await expect(canvas.locator(".react-flow__edge")).toHaveCount(11);
  const anyone = canvas.getByRole("button", { name: "Caller Any IAM-allowed principal; access may extend beyond this account" });
  const operator = canvas.getByRole("button", { name: "Caller on-call-operator" });
  const jwt = canvas.getByRole("button", { name: "Caller Accepted JWT" });
  const gatewayOperator = canvas.getByRole("button", { name: "Caller gateway-operator" });
  const unknown = canvas.getByRole("button", { name: "Caller Unknown" });
  await expect(anyone).toBeVisible();
  await expect(operator).toBeVisible();
  await expect(jwt).toContainText("Audience support-portal · Client support-console");
  await expect(gatewayOperator).toContainText("arn:aws:iam::000000000000:role/gateway-operator");
  await expect(unknown).toContainText("Who may enter triage-entry");
  // The stand-in's whole sentence is readable on the card: it wraps instead of being cut off.
  const anyoneTitle = anyone.getByText("Any IAM-allowed principal; access may extend beyond this account", { exact: true });
  await expect(anyoneTitle).toBeVisible();
  expect(await anyoneTitle.evaluate((element) =>
    element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight)).toBe(true);
  // The entry gateway's own role is the gateway's path, not a caller.
  await expect(canvas.getByRole("button", { name: /Caller triage-entry/u })).toHaveCount(0);
  await canvas.getByRole("button", { name: "Entry gateway support-entry" }).click();
  await expect(page.getByRole("complementary", { name: "support-entry details" })).toContainText("Who can callsupport-portal, support-console");
  await page.screenshot({ path: "e2e/screenshots/entry-gateway-callers-desktop.png", fullPage: true });
  await page.getByRole("complementary", { name: "support-entry details" }).getByRole("button", { name: "Close" }).click();
  await canvas.getByRole("button", { name: "Entry gateway triage-entry" }).click();
  await expect(page.getByRole("complementary", { name: "triage-entry details" })).toContainText("Who can callUnknown");
  await page.getByRole("complementary", { name: "triage-entry details" }).getByRole("button", { name: "Close" }).click();
  // The layout settles after load (placement, then fit), so these are retried until it has.
  await expect(async () => {
    const centers = await Promise.all([
      anyone,
      canvas.getByRole("button", { name: "Entry gateway support-entry" }),
      canvas.getByRole("button", { name: "Agent Customer support agent" }),
      canvas.getByRole("button", { name: "Tool gateway ticket-tools" }),
      canvas.getByRole("button", { name: "Tool target tickets" }),
    ].map(async (node) => { const box = (await node.boundingBox())!; return box.x + box.width / 2; }));
    expect(centers).toEqual([...centers].sort((left, right) => left - right));
    const canvasBox = (await canvas.boundingBox())!;
    const first = (await anyone.boundingBox())!;
    const last = (await canvas.getByRole("button", { name: "Tool target tickets" }).boundingBox())!;
    expect(first.x).toBeGreaterThanOrEqual(canvasBox.x);
    expect(last.x + last.width).toBeGreaterThan(canvasBox.x + canvasBox.width);
  }).toPass({ timeout: 5000 });
  await expect(canvas.locator('.react-flow__edge path.react-flow__edge-path[style*="rgb(0, 0, 0)"]')).toHaveCount(2);
  // A direct caller's path runs through the gap above the row, never behind an entry gateway's card.
  await expect(async () => {
    const supportEntry = (await canvas.getByRole("button", { name: "Entry gateway support-entry" }).boundingBox())!;
    const lane = (await canvas.locator('.react-flow__edge[data-id^="caller:any-iam-principal"] path.react-flow__edge-path').boundingBox())!;
    expect(lane.y).toBeLessThan(supportEntry.y);
  }).toPass({ timeout: 5000 });

  await canvas.getByRole("button", { name: "Agent Ticket triage agent" }).click();
  const panel = page.getByRole("complementary", { name: "Ticket triage agent details" });
  await expect(panel).toContainText("Who can call");
  await expect(panel).toContainText("Only on-call-operator, triage-entry");
  await expect(panel).toContainText("Calls tools through");
  await expect(panel).toContainText("ticket-tools");
  await panel.getByRole("button", { name: "Close" }).click();

  // An agent whose configuration names no tool gateway says so, instead of showing nothing.
  await canvas.getByRole("button", { name: "Agent Customer support agent" }).click();
  const supportPanel = page.getByRole("complementary", { name: "Customer support agent details" });
  await expect(supportPanel).toContainText("Calls tools through");
  await expect(supportPanel).toContainText("None stated in its configuration");
  // Each fact is one row across the panel: the label beside its value, the value on a line or two.
  const toolRow = supportPanel.getByText("None stated in its configuration", { exact: true });
  const toolLabel = supportPanel.getByText("Calls tools through", { exact: true });
  const [valueBox, labelBox, panelBox] = [(await toolRow.boundingBox())!, (await toolLabel.boundingBox())!, (await supportPanel.boundingBox())!];
  expect(valueBox.height).toBeLessThan(40);
  expect(labelBox.height).toBeLessThan(40);
  expect(valueBox.x + valueBox.width - labelBox.x).toBeGreaterThan(panelBox.width * 0.7);
  await supportPanel.getByRole("button", { name: "Close" }).click();
  await anyone.click();
  const anyonePanel = page.getByRole("complementary", { name: "Any IAM-allowed principal; access may extend beyond this account details" });
  await expect(anyonePanel).toContainText("Named in the report");
  await anyonePanel.getByRole("button", { name: "Close" }).click();

  await operator.click();
  const callerPanel = page.getByRole("complementary", { name: "on-call-operator details" });
  await expect(callerPanel).toContainText("Calls the agent directly, without passing an entry gateway");
  await expectReadOnly(page);
});

test.describe("in a tall window", () => {
  test.use({ viewport: { width: 1280, height: 1300 } });

  test("the map starts under its column headers on load and after Reset", async ({ page }) => {
    await page.goto(PRODUCTION);
    const canvas = page.getByTestId("backend-map-canvas");
    await expect(canvas.locator(".react-flow__node")).toHaveCount(7);
    const graphTopGap = async () => {
      const box = (await canvas.boundingBox())!;
      const nodeBoxes = await Promise.all((await canvas.locator(".react-flow__node").all()).map((node) => node.boundingBox()));
      return Math.min(...nodeBoxes.map((node) => node!.y)) - box.y;
    };
    expect((await canvas.boundingBox())!.height).toBeGreaterThan(900);
    await expect.poll(graphTopGap).toBeLessThan(70);
    await page.getByRole("group", { name: "Map controls" }).getByRole("button", { name: "Zoom out" }).click();
    await page.getByRole("button", { name: "Reset layout" }).click();
    await expect.poll(graphTopGap).toBeLessThan(70);
    await expect.poll(graphTopGap).toBeGreaterThan(30);
  });
});

test.describe("with the five-node governed shape", () => {
  test.use({ viewport: { width: 2000, height: 900 } });

  test("the default desktop view keeps every node readable without shrinking", async ({ page }) => {
    await setFixture("backends=one&inventory=governed&scans=reset");
    await page.goto(PRODUCTION);
    const canvas = page.getByTestId("backend-map-canvas");
    await expect(canvas.locator(".react-flow__node")).toHaveCount(5);
    await expect(canvas.getByRole("group", { name: "Map controls" }).getByText(/%$/u)).toHaveText(/^(100|10[1-9]|11[0-5])%$/u);
    await expect(canvas.getByRole("button", { name: "Caller approved-caller" })).toBeInViewport();
    await expect(canvas.getByRole("button", { name: "Tool target work-items" })).not.toBeInViewport();
    await page.screenshot({ path: "e2e/screenshots/governed-map-desktop.png", fullPage: true });
    const pane = (await canvas.locator(".react-flow__pane").boundingBox())!;
    await page.mouse.move(pane.x + pane.width - 80, pane.y + pane.height - 80);
    await page.mouse.down();
    await page.mouse.move(pane.x + 80, pane.y + pane.height - 80, { steps: 5 });
    await page.mouse.up();
    await expect(canvas.getByRole("button", { name: "Tool target work-items" })).toBeInViewport();
  });
});

test.describe("with a dark operating-system appearance", () => {
  test.use({ colorScheme: "dark" });

  test("the map keeps the application's light canvas", async ({ page }) => {
    await page.goto(PRODUCTION);
    const canvas = page.getByTestId("backend-map-canvas");
    await expect(canvas).toHaveCSS("background-color", "rgb(247, 251, 241)");
    await expect(canvas.locator(".react-flow")).toHaveClass(/\blight\b/u);
  });
});

test("the Findings tab orders resources first and says why each finding matters and what to do", async ({ page }) => {
  await page.goto(`${PRODUCTION}?tab=findings`);
  const findings = page.getByRole("table", { name: "Findings" });
  await expect(findings.locator('[role="row"][data-row-kind="data"]')).toHaveCount(4);
  await expect(findings.locator('[role="row"][data-row-kind="detail"]')).toHaveCount(4);
  await expect(findings.getByRole("columnheader")).toHaveText(["Resource", "Finding", "Severity", "What to do"]);
  await expect(findings.getByText("Why it matters:")).toHaveCount(4);
  await expect(findings.getByText("Add the approved HyperShell request check to this gateway.")).toHaveCount(2);
  await expect(findings.getByRole("link", { name: "Customer support agent" }))
    .toHaveAttribute("href", "/agents/arn%3Aaws%3Abedrock-agentcore%3Aus-east-1%3A000000000000%3Aruntime%2Fsupport-agent-x1y2");
  await expect(findings).not.toContainText("Updates");
  await expectReadOnly(page);
});

test("the Inventory tab names the backend by its registered identity and lists what it reported", async ({ page }) => {
  await page.goto(`${PRODUCTION}?tab=inventory`);
  await expect(page.getByRole("heading", { level: 1, name: "Production" })).toBeVisible();
  await expect(page.getByTestId("backend-metadata").getByText("Backend ID", { exact: true }).locator("+ dd"))
    .toHaveText("7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01");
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
  await expect(agents.getByRole("link", { name: "Customer support agent" })).toHaveAttribute(
    "href", "/agents/arn%3Aaws%3Abedrock-agentcore%3Aus-east-1%3A000000000000%3Aruntime%2Fsupport-agent-x1y2",
  );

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

  // Scan now keeps the person here: same address, same tab, the button busy until the scan ends.
  const address = page.url();
  await page.getByRole("button", { name: "Scan now" }).click();
  const scanning = page.getByRole("button", { name: "Scanning…" });
  await expect(scanning).toBeDisabled();
  await expect(scanning.getByTestId("scan-progress")).toBeVisible();
  expect(page.url()).toBe(address);
  await expect(page.locator("p.notice[role='alert']")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  // The request has been accepted and the page is waiting for the scan itself.
  await expect(scanning).toHaveAttribute("data-scan", "waiting");
  await setFixture("scan=done");
  await expect(page.getByRole("button", { name: "Scan now" })).toBeEnabled({ timeout: 15_000 });
  // The Scans table was refreshed in place: the new request is listed, and no longer as queued.
  await expect(scans.getByRole("row")).toHaveCount(6);
  await expect(scans.getByRole("row").nth(1).getByRole("cell").nth(1)).toHaveText("Requested");
  await expect(scans.getByRole("row").nth(1).getByRole("cell").nth(2)).not.toHaveText("Queued");
  expect(page.url()).toBe(address);
  await expect(page.getByRole("navigation", { name: "Backend sections" }).getByRole("link", { name: "Governor" }))
    .toHaveAttribute("aria-current", "page");
});

// Scan now never takes the person to another page or tab, whichever tab they are on.
for (const [tab, label] of [["map", "Map"], ["inventory", /^Inventory/u], ["findings", /^Findings/u], ["governor", "Governor"]] as const) {
  test(`Scan now from the ${tab} tab stays on that tab at the same place and refreshes it when the scan ends`, async ({ page }) => {
    await page.goto(tab === "map" ? PRODUCTION : `${PRODUCTION}?tab=${tab}`);
    const tabs = page.getByRole("navigation", { name: "Backend sections" });
    await expect(tabs.getByRole("link", { name: label })).toHaveAttribute("aria-current", "page");
    await expect(tabs.getByRole("link", { name: /^Findings/u })).toHaveText("Findings 4");
    // Under the button, quietly: when the backend last completed a scan, with the exact time on hover.
    const lastScanned = page.getByTestId("last-scanned");
    await expect(lastScanned).toContainText("Last scanned 5 min ago");
    await expect(lastScanned.locator("time")).toHaveAttribute("title", /^[A-Z][a-z]{2} \d{1,2} \d{2}:\d{2} UTC$/u);
    await expect(lastScanned.locator("time")).toHaveAttribute("datetime", /^\d{4}-\d{2}-\d{2}T/u);
    expect(Number.parseFloat(await lastScanned.evaluate((element) => getComputedStyle(element).fontSize))).toBeLessThanOrEqual(12);
    const address = page.url();
    // A mark on this document: leaving the page or loading it again, in this tab, would lose it.
    await page.evaluate(() => { (window as unknown as { stayed?: boolean }).stayed = true; });
    // Somewhere down the page, where a jump back to the top would show.
    await page.setViewportSize({ width: 1280, height: 420 });
    await page.evaluate(() => window.scrollTo(0, 160));
    const scrolled = await page.evaluate(() => window.scrollY);
    expect(scrolled).toBeGreaterThan(0);

    // Pressed where the page is, as from the keyboard: the test tool's own click would first scroll the button
    // into view, and that scroll is not the page's doing.
    await page.getByRole("button", { name: "Scan now" }).evaluate((button) => (button as HTMLButtonElement).click());
    const scanning = page.getByRole("button", { name: "Scanning…" });
    await expect(scanning).toBeDisabled();
    await expect(scanning).toHaveAttribute("aria-busy", "true");
    await expect(scanning.getByTestId("scan-progress")).toBeVisible();
    // Still busy after the first check of the scan's progress.
    await page.waitForTimeout(3_500);
    await expect(scanning).toBeDisabled();
    expect(page.url()).toBe(address);

    // The scan ends and the backend now reports more: the page shows it without being left or reloaded.
    await setFixture("scan=done&inventory=callers");
    await expect(page.getByRole("button", { name: "Scan now" })).toBeEnabled({ timeout: 15_000 });
    // The line under the button now tells of the scan that just finished.
    await expect(lastScanned).toContainText(/Last scanned (just now|\d+ s ago)/u);
    if (tab === "map") await expect(page.getByTestId("backend-map-canvas")).toContainText("Callers5");
    if (tab === "governor") await expect(page.getByRole("table", { name: "Scans" }).getByRole("row")).toHaveCount(6);
    expect(page.url()).toBe(address);
    expect(await page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed)).toBe(true);
    await expect(tabs.getByRole("link", { name: label })).toHaveAttribute("aria-current", "page");
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
    await expect(page.getByRole("alert").filter({ hasText: /scan/iu })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Refresh" })).toHaveCount(0);
  });
}

test("a scan already in progress shows as scanning when the page loads, and an old address still opens the page", async ({ page }) => {
  await page.goto(`${PRODUCTION}?tab=findings`);
  await page.getByRole("button", { name: "Scan now" }).click();
  await expect(page.getByRole("button", { name: "Scanning…" })).toHaveAttribute("data-scan", "waiting");
  await setFixture("scan=running");

  // Opened afresh, on another tab: the button is busy from the start, without a click.
  await page.goto(`${PRODUCTION}?tab=inventory`);
  const scanning = page.getByRole("button", { name: "Scanning…" });
  await expect(scanning).toBeDisabled();
  await expect(scanning.getByTestId("scan-progress")).toBeVisible();
  await expect(page.getByRole("button", { name: "Scan now" })).toHaveCount(0);
  await setFixture("scan=done");
  await expect(page.getByRole("button", { name: "Scan now" })).toBeEnabled({ timeout: 15_000 });
  await expect(page).toHaveURL(/\?tab=inventory$/u);

  // An address from before this change, which named a scan, opens the page as usual.
  await page.goto(`${PRODUCTION}?tab=governor&discovery=disc-1f2e3d4c`);
  await expect(page.getByRole("table", { name: "Scans" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Scan now" })).toBeEnabled();
});

test("a scan that fails, or cannot be started, says so in plain words on the same page", async ({ page }) => {
  await page.goto(`${PRODUCTION}?tab=inventory`);
  const address = page.url();
  await page.getByRole("button", { name: "Scan now" }).click();
  await expect(page.getByRole("button", { name: "Scanning…" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Scanning…" })).toHaveAttribute("data-scan", "waiting");
  await setFixture("scan=failed");
  const failed = page.getByRole("alert").filter({ hasText: "The scan failed. The account's agents could not be read." });
  await expect(failed).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Scan now" })).toBeEnabled();
  expect(page.url()).toBe(address);
  await expect(page.getByRole("table", { name: "Agents" })).toBeVisible();

  await setFixture("scanStart=refused");
  await page.getByRole("button", { name: "Scan now" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The scan could not be started. Try again shortly." })).toBeVisible();
  await expect(failed).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Scan now" })).toBeEnabled();
  expect(page.url()).toBe(address);
  await setFixture("scanStart=accepted");
});

test("a report that cannot be read just now is not a backend that never reported", async ({ page }) => {
  await setFixture("inventory=unreadable");
  await page.goto(PRODUCTION);
  await expect(page.getByText("The inventory could not be loaded. Try again shortly.")).toBeVisible();
  await expect(page.getByTestId("last-scanned")).toHaveText("Last scan time unavailable");
  await expect(page.getByRole("button", { name: "Scan now" })).toBeEnabled();
});

test("a backend that has not reported yet says so, and one outside the organization shows nothing", async ({ page }) => {
  await setFixture("inventory=none");
  await page.goto(PRODUCTION);
  await expect(page.getByText("This backend hasn't reported its inventory yet. Use Scan now to ask for it.")).toBeVisible();
  await expect(page.getByTestId("last-scanned")).toHaveText("Never scanned");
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

  test("the Map falls back to card columns without making the page scroll sideways", async ({ page }) => {
    await page.goto(PRODUCTION);
    await expect(page.getByTestId("backend-map-canvas")).toBeHidden();
    const mobile = page.getByTestId("backend-map-mobile");
    await expect(mobile.getByRole("region", { name: "Entry gateways" }).getByRole("button")).toHaveCount(2);
    await expect(mobile.getByRole("region", { name: "Agents" }).getByRole("button")).toHaveCount(2);
    await expect(mobile.getByRole("region", { name: "Tool gateways" }).getByRole("button")).toHaveCount(1);
    await expect(mobile.getByRole("region", { name: "Tool targets" }).getByRole("button")).toHaveCount(2);
    for (const card of await mobile.getByRole("button").all()) {
      expect((await card.boundingBox())!.height).toBeLessThan(90);
    }
    await mobile.getByRole("button", { name: "Agent Customer support agent" }).click();
    await expect(page.getByRole("complementary", { name: "Customer support agent details" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test("the five-node governed shape remains readable as phone cards", async ({ page }) => {
    await setFixture("backends=one&inventory=governed&scans=reset");
    await page.goto(PRODUCTION);
    const mobile = page.getByTestId("backend-map-mobile");
    await expect(mobile.getByRole("button")).toHaveCount(5);
    await expect(mobile.getByRole("button", { name: "Caller approved-caller" })).toBeVisible();
    await expect(mobile.getByRole("button", { name: "Tool target work-items" })).toBeVisible();
    await page.screenshot({ path: "e2e/screenshots/governed-map-phone.png", fullPage: true });
  });

  test("reported callers get their own card column at phone width", async ({ page }) => {
    await setFixture("backends=one&inventory=callers&scans=reset");
    await page.goto(PRODUCTION);
    const mobile = page.getByTestId("backend-map-mobile");
    await expect(mobile.getByRole("region").first()).toHaveAccessibleName("Callers");
    await expect(mobile.getByRole("region", { name: "Callers" }).getByRole("button")).toHaveCount(5);
    await expect(mobile.getByRole("button", { name: "Caller Accepted JWT" })).toContainText("Audience support-portal · Client support-console");
    await expect(mobile.getByRole("button", { name: "Caller gateway-operator" })).toContainText("arn:aws:iam::000000000000:role/gateway-operator");
    await expect(mobile.getByRole("button", { name: "Caller Unknown" })).toContainText("Who may enter triage-entry");
    const sentence = mobile.getByText("Any IAM-allowed principal; access may extend beyond this account", { exact: true });
    expect(await sentence.evaluate((element) =>
      element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight)).toBe(true);
    for (const card of await mobile.getByRole("button").all()) {
      expect((await card.boundingBox())!.height).toBeLessThan(90);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await mobile.getByRole("button", { name: "Entry gateway support-entry" }).click();
    await expect(page.getByRole("complementary", { name: "support-entry details" })).toContainText("Who can callsupport-portal, support-console");
    await page.screenshot({ path: "e2e/screenshots/entry-gateway-callers-phone.png", fullPage: true });
  });

  test("a managed harness and its dependencies stay readable at phone width", async ({ page }) => {
    await setFixture("backends=one&inventory=harness&scans=reset");
    await page.goto(PRODUCTION);
    const mobile = page.getByTestId("backend-map-mobile");
    await expect(mobile.getByRole("region", { name: "Agents" }).getByRole("button")).toHaveCount(2);
    await expect(mobile.getByRole("region", { name: "Dependencies" }).getByRole("button")).toHaveCount(7);
    await mobile.getByRole("button", { name: "Agent Managed ticket triage" }).click();
    await expect(page.getByRole("complementary", { name: "Managed ticket triage details" })).toContainText("Ticket triage agent · triage-agent-a9b8");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: "e2e/screenshots/harness-map-phone.png", fullPage: true });

    const gateway = mobile.getByRole("button", { name: "Entry gateway triage-entry" });
    await expect(gateway).toContainText("Request check: Your own function · custom-admission-check");
    await expect(gateway).toContainText("Response check: Empty");
    await gateway.click();
    await expect(page.getByRole("complementary", { name: "triage-entry details" })).toContainText("Response checkEmpty");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: "e2e/screenshots/interceptor-slots-phone.png", fullPage: true });
  });

  test("Scan now stays on the page at phone width, busy until the scan ends", async ({ page }) => {
    await page.goto(`${PRODUCTION}?tab=findings`);
    const address = page.url();
    await page.getByRole("button", { name: "Scan now" }).click();
    const scanning = page.getByRole("button", { name: "Scanning…" });
    await expect(scanning).toBeDisabled();
    await expect(scanning.getByTestId("scan-progress")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(scanning).toHaveAttribute("data-scan", "waiting");
    await setFixture("scan=failed");
    await expect(page.getByRole("alert").filter({ hasText: "The scan failed." })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Scan now" })).toBeEnabled();
    expect(page.url()).toBe(address);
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
