import { render as renderView, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { NotificationsProvider } from "@/components/notifications.tsx";
import type { BackendInventoryView } from "@/lib/backend-detail.ts";

import { BackendFindings } from "./backend-findings";
import { BackendGovernorFacts, BackendInventoryTables, BackendMetadata, BackendScans, BackendTabs } from "./backend-detail";
import { BackendMap } from "./backend-map";

const render = (view: ReactNode) => renderView(view, { wrapper: NotificationsProvider });

const runtimeArn = "arn:example:runtime/support";
const view: BackendInventoryView = {
  backendId: "b1",
  reportedAt: "2026-12-07T21:10:00Z",
  source: "scheduled",
  inventory: {
    runtimes: [{
      agentRuntimeArn: runtimeArn,
      agentRuntimeId: "support-a1",
      agentRuntimeName: "Support agent",
      status: "READY",
      endpoints: [],
      governanceState: "ungoverned",
      governanceGaps: [{ kind: "entry-boundary", summary: "One." }, { summary: "Two." }],
    }],
    gateways: [{
      gatewayArn: "arn:example:gateway/entry",
      gatewayId: "entry-1",
      name: "entry",
      status: "READY",
      authorizerType: "CUSTOM_JWT",
      targets: [{ targetId: "t1", name: "support", status: "READY", targetType: "AGENTCORE_RUNTIME", detail: { kind: "AGENTCORE_RUNTIME", runtimeArn } }],
      interceptors: [],
    }],
    findings: [{ topic: "entry", code: "runtime-public", resourceRef: runtimeArn, evidence: {} }],
  },
};

const cells = (row: HTMLElement) => within(row).getAllByRole("cell").map((cell) => cell.textContent);

describe("backend detail", () => {
  it("links the Map, Inventory, Findings and Governor tabs in order, marking the current one, with their counts", () => {
    render(<BackendTabs backendId="b 1" current="governor" inventoryCount={3} findingCount={2} />);
    const tabs = screen.getByRole("navigation", { name: "Backend sections" });
    expect(within(tabs).getAllByRole("link").map((link) => link.textContent)).toEqual(["Map", "Inventory 3", "Findings 2", "Governor"]);
    expect(within(tabs).getByRole("link", { name: "Map" })).toHaveAttribute("href", "/backends/b%201?tab=map");
    expect(within(tabs).getByRole("link", { name: "Inventory 3" })).toHaveAttribute("href", "/backends/b%201?tab=inventory");
    expect(within(tabs).getByRole("link", { name: "Findings 2" })).toHaveAttribute("href", "/backends/b%201?tab=findings");
    expect(within(tabs).getByRole("link", { name: "Governor" })).toHaveAttribute("aria-current", "page");
  });

  it("keeps truthful card columns for phone widths and leaves out callers and runtime targets", () => {
    render(<BackendMap view={view} />);
    const mobile = screen.getByTestId("backend-map-mobile");
    const columns = within(mobile).getAllByRole("region");
    expect(columns.map((column) => within(column).getByRole("heading").textContent)).toEqual([
      "Entry gateways1", "Agents1", "Tool gateways0", "Tool targets0",
    ]);
    expect(within(mobile).queryByText(/Callers/u)).toBeNull();

    const [gateways, agents, toolGateways, targets] = columns;
    const gateway = within(gateways!).getByRole("button", { name: /entry/u });
    expect(gateway).toHaveTextContent("entry");
    expect(gateway).toHaveTextContent("Token sign-in · 1 target · no interceptor");
    expect(within(gateway).getByText("Ready")).toBeInTheDocument();

    const agent = within(agents!).getByRole("button", { name: /Support agent/u });
    expect(agent).toHaveTextContent("support-a1");
    expect(within(agent).getByText("Not governed")).toBeInTheDocument();
    expect(within(agent).getByText("2 gaps")).toHaveClass("bg-red-50", "text-red-700");
    expect(agent).toHaveAttribute("data-tone", "bad");
    expect(within(toolGateways!).getByText("None reported.")).toBeInTheDocument();
    expect(within(targets!).getByText("None reported.")).toBeInTheDocument();
    expect(screen.getByTestId("backend-map-canvas")).toBeInTheDocument();
  });

  it("shows both interceptor slots on the gateway card and their full evidence in the selected details", async () => {
    const user = userEvent.setup();
    const withSlots = structuredClone(view);
    withSlots.inventory.gateways[0]!.interceptorSlots = {
      request: {
        classification: "customer",
        functionName: "custom-audit",
        lambdaArn: "arn:example:lambda/custom-audit:live",
      },
      response: {
        classification: "unknown",
        reason: "The interceptor function is outside this gateway's account.",
      },
    };
    withSlots.inventory.findings.push({
      code: "gateway.interceptor.unapproved",
      resourceRef: withSlots.inventory.gateways[0]!.gatewayArn,
      evidence: { expectedInterceptorArn: "arn:example:lambda/admission:live" },
    });
    render(<BackendMap view={withSlots} />);

    const gateway = within(screen.getByTestId("backend-map-mobile")).getByRole("button", { name: /entry/u });
    expect(gateway).toHaveTextContent("Request check: Your own function · custom-audit");
    expect(gateway).toHaveTextContent("Response check: Unknown");
    await user.click(gateway);

    const details = screen.getByRole("complementary", { name: "entry details" });
    expect(details).toHaveTextContent("Request checkYour own function · custom-audit");
    expect(details).not.toHaveTextContent("Request check function");
    expect(details).toHaveTextContent("Request check ARNarn:example:lambda/custom-audit:live");
    expect(details).toHaveTextContent("Response checkUnknown");
    expect(details).toHaveTextContent("Response check evidenceThe interceptor function is outside this gateway's account.");
    expect(within(details).getByText("Govern this")).toBeInTheDocument();
    expect(details).toHaveTextContent("entry-1");
    expect(details).toHaveTextContent("arn:example:lambda/admission:live");
  });

  it("opens a managed harness with its runtime and dependency details", async () => {
    const managed = structuredClone(view);
    managed.inventory.harnesses = [{
      harnessArn: "arn:example:harness/managed",
      harnessId: "managed",
      harnessName: "Managed support",
      harnessVersion: "4",
      status: "READY",
      executionRoleArn: "arn:example:role/harness",
      model: { provider: "BEDROCK", modelId: "model-public" },
      environment: { type: "AGENTCORE_RUNTIME", runtimeArn, runtimeId: "support-a1", runtimeName: "Support runtime" },
      endpoints: [{ harnessEndpointArn: "arn:example:harness-endpoint/live", name: "live", status: "READY", liveVersion: "3", targetVersion: "4" }],
      versions: [{ harnessVersion: "3", status: "READY" }, { harnessVersion: "4", status: "READY" }],
      tools: [{ type: "AGENTCORE_BROWSER", name: "browser", resourceArn: "arn:example:browser/managed" }],
      memory: { type: "AGENTCORE_MEMORY", memoryArn: "arn:example:memory/managed" },
      hooks: [{ event: "AFTER_INVOCATION", name: "audit", targetType: "SNS", targetArn: "arn:example:sns/audit" }],
    }];

    render(<BackendMap view={managed} />);
    const mobile = screen.getByTestId("backend-map-mobile");
    expect(within(within(mobile).getByRole("region", { name: "Agents" })).queryByText("Support agent")).toBeNull();
    await userEvent.setup().click(within(mobile).getByRole("button", { name: "Agent Managed support" }));

    const panel = screen.getByRole("complementary", { name: "Managed support details" });
    expect(within(panel).getByText("Agent type").nextSibling).toHaveTextContent("Managed harness");
    expect(within(panel).getByText("Environment runtime").nextSibling).toHaveTextContent("Support runtime · support-a1");
    expect(within(panel).getByText("Endpoints").nextSibling).toHaveTextContent("live: 3 → 4");
    expect(within(panel).getByText("Memory").nextSibling).toHaveTextContent("AgentCore memory · arn:example:memory/managed");
    expect(within(panel).queryByRole("link", { name: "Open agent" })).toBeNull();
    expect(within(panel).getByText("Govern this")).toBeInTheDocument();
    expect(panel).toHaveTextContent("starts stay ungoverned");
    expect(panel).toHaveTextContent("no HyperShell tool gateway");
  });

  it("filters gaps and closes a selected node's fact panel with Escape or its close button", async () => {
    const user = userEvent.setup();
    render(<BackendMap view={view} />);
    const shell = screen.getByTestId("backend-map-desktop");
    expect(shell).toHaveAttribute("data-panel-open", "false");
    expect(screen.getByText("Checked by HyperShell")).toBeInTheDocument();
    expect(screen.getByText("Not checked")).toBeInTheDocument();
    expect(screen.getByText("Bypasses admission")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Gaps only" }));
    expect(shell).toHaveAttribute("data-map-filter", "gaps");
    const mobile = screen.getByTestId("backend-map-mobile");
    expect(within(mobile).getByRole("button", { name: /entry/u })).toHaveAttribute("data-dimmed", "true");
    expect(within(mobile).getByRole("button", { name: /Support agent/u })).toHaveAttribute("data-dimmed", "false");

    await user.click(within(mobile).getByRole("button", { name: /Support agent/u }));
    expect(shell).toHaveAttribute("data-panel-open", "true");
    const panel = screen.getByRole("complementary", { name: "Support agent details" });
    expect(within(panel).getByText("Runtime").nextSibling).toHaveTextContent("support-a1");
    expect(within(panel).getByText("Reached through").nextSibling).toHaveTextContent("entry");
    expect(panel).toHaveTextContent("One.");
    expect(panel).toHaveTextContent("Two.");
    expect(within(panel).getByText("Govern this")).toBeInTheDocument();
    expect(panel).toHaveTextContent("support-a1");
    expect(panel).toHaveTextContent("entry (entry-1, arn:example:gateway/entry)");
    expect(within(panel).getByRole("link", { name: "Open agent" })).toHaveAttribute(
      "href", "/agents/arn%3Aexample%3Aruntime%2Fsupport",
    );
    expect(within(panel).getByRole("link", { name: "View findings" })).toHaveAttribute("href", "/backends/b1?tab=findings");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("complementary", { name: "Support agent details" })).toBeNull();
    expect(shell).toHaveAttribute("data-panel-open", "false");

    await user.click(within(mobile).getByRole("button", { name: /Support agent/u }));
    const reopened = screen.getByRole("complementary", { name: "Support agent details" });
    await user.click(within(reopened).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("complementary", { name: "Support agent details" })).toBeNull();
    expect(shell).toHaveAttribute("data-panel-open", "false");
  });

  it("keeps backend map controls on the app's light-only theme", () => {
    render(<BackendMap view={view} />);

    for (const button of screen.getAllByRole("button")) {
      expect(button.className.split(/\s+/u).some((className) => className.startsWith("dark:"))).toBe(false);
    }
  });

  it("orders findings by resource, explains why each matters and says what to do", () => {
    render(<BackendFindings view={{
      ...view,
      inventory: {
        ...view.inventory,
        findings: [
          { topic: "runtime", code: "runtime.resource-policy.unrestricted", resourceRef: runtimeArn },
          { topic: "future-topic", code: "future.finding.code", resourceRef: "inventory" },
        ],
      },
    }} />);
    const table = screen.getByRole("table", { name: "Findings" });
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent))
      .toEqual(["Resource", "Finding", "Severity", "What to do"]);
    const rows = within(table).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell").map((cell) => cell.textContent));
    expect(rows[0]?.slice(0, 3)).toEqual([
      "Support agentAgent",
      "Agent can be started outside the governed entry pointWhy it matters: Callers can start this agent without going through the governed entry point.",
      "High",
    ]);
    expect(rows[0]?.[3]).toBe("Restrict the agent's resource policy to the governed entry gateway.");
    expect(rows[1]).toHaveLength(1);
    expect(rows[1]?.[0]).toContain("Govern this");
    expect(rows[1]?.[0]).toContain("What HyperShell does");
    expect(rows[1]?.[0]).toContain("What you do");
    expect(rows[1]?.[0]).toContain("How to check");
    expect(rows[1]?.[0]).toContain("Scan now");
    expect(rows[2]).toEqual([
      "Whole backendBackend",
      "future.finding.codeWhy it matters: This finding is not described by this version of HyperShell.",
      "Needs review",
      "Review the resource and update HyperShell for the latest guidance.",
    ]);
    expect(within(table).getByRole("link", { name: "Support agent" })).toHaveAttribute(
      "href", "/agents/arn%3Aexample%3Aruntime%2Fsupport",
    );
    expect(within(table).queryByText("future-topic")).toBeNull();
  });

  it("selects definitive governance steps for gateway, runtime and managed-harness findings", () => {
    const governed = structuredClone(view);
    const harnessRuntimeArn = "arn:example:runtime/managed";
    governed.inventory.runtimes.push({
      agentRuntimeArn: harnessRuntimeArn,
      agentRuntimeId: "managed-runtime",
      agentRuntimeName: "Managed runtime",
      governanceState: "ungoverned",
      governanceGaps: [{ kind: "entry-boundary", summary: "The harness can be started directly." }],
    });
    governed.inventory.harnesses = [{
      harnessArn: "arn:example:harness/managed",
      harnessId: "managed",
      harnessName: "Managed support",
      executionRoleArn: "arn:example:role/harness",
      environment: { type: "AGENTCORE_RUNTIME", runtimeArn: harnessRuntimeArn, runtimeId: "managed-runtime" },
      endpoints: [],
      versions: [],
      tools: [{ type: "AGENTCORE_GATEWAY", name: "tools", resourceArn: "arn:example:gateway/tools" }],
      hooks: [],
    }];
    governed.inventory.gateways.push({
      gatewayArn: "arn:example:gateway/tools",
      gatewayId: "tools-1",
      name: "tools",
      targets: [],
      interceptors: [{}],
    });
    governed.inventory.findings = [
      { code: "gateway.interceptor.unapproved", resourceRef: governed.inventory.gateways[0]!.gatewayArn },
      { code: "runtime.resource-policy.unrestricted", resourceRef: runtimeArn },
      { code: "runtime.resource-policy.unrestricted", resourceRef: harnessRuntimeArn },
    ];

    render(<BackendFindings view={governed} profile="governance" />);

    const plans = screen.getAllByText("Govern this");
    expect(plans).toHaveLength(3);
    expect(plans[0]?.closest("details")).toHaveClass("[overflow-wrap:anywhere]");
    expect(screen.getByText("Managed support")).toBeInTheDocument();
    expect(screen.getAllByText("What HyperShell does")).toHaveLength(3);
    expect(screen.getAllByText("What you do")).toHaveLength(3);
    expect(screen.getAllByText("How to check")).toHaveLength(3);
    expect(screen.getAllByText(/starts stay ungoverned/u)).toHaveLength(2);
    expect(screen.getByText(/tools-1/u)).toBeInTheDocument();
    expect(screen.queryByText(/module "runtime_closure"/u)).toBeNull();
  });

  it("says plainly when there are no findings", () => {
    render(<BackendFindings view={{ ...view, inventory: { ...view.inventory, findings: [] } }} />);
    expect(screen.getByText("No findings. Last scanned Dec 7 21:10 UTC.")).toBeInTheDocument();
  });

  it("uses red for high severity, orange for medium and neutral for low and review", () => {
    render(<BackendFindings view={{
      ...view,
      inventory: {
        ...view.inventory,
        findings: [
          { code: "gateway.authorizer.none", resourceRef: "inventory" },
          { code: "gateway.interceptor.unapproved", resourceRef: "inventory" },
          { code: "runtime.network.evidence-missing", resourceRef: "inventory" },
          { code: "future.finding.code", resourceRef: "inventory" },
        ],
      },
    }} />);

    expect(screen.getByText("High")).toHaveClass("bg-red-50", "text-red-700");
    expect(screen.getByText("Medium")).toHaveClass("bg-warn", "text-warn-foreground");
    expect(screen.getByText("Low")).toHaveClass("bg-mute", "text-mute-foreground");
    expect(screen.getByText("Needs review")).toHaveClass("bg-mute", "text-mute-foreground");
  });

  it("shows where each agent's model calls go: the route, the endpoint and the Bedrock models its role may call", () => {
    const roleArn = "arn:example:role/support";
    const runtime = view.inventory.runtimes[0]!;
    const withInference: BackendInventoryView = {
      ...view,
      inventory: {
        ...view.inventory,
        runtimes: [
          {
            ...runtime,
            executionRoleArn: roleArn,
            inference: { endpoints: [{ variableName: "MODEL_URL", host: "litellm.example.test" }], route: "HyperShell LiteLLM" },
          },
          { ...runtime, agentRuntimeId: "older-a1", agentRuntimeName: "Older agent" },
        ],
        inferenceAccess: [{
          executionRoleArn: roleArn,
          resources: [{ effect: "ALLOW", resourceType: "FOUNDATION_MODEL", resourceId: "model-a", resourceArn: "arn:example:model-a" }],
        }],
      },
    };
    render(<BackendInventoryTables view={withInference} backendName="example-account" />);
    const table = screen.getByRole("table", { name: "Inference" });
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent))
      .toEqual(["Agent", "Route", "Model endpoint", "Bedrock access"]);
    const [current, older] = within(table).getAllByRole("row").slice(1);
    expect(cells(current!)).toEqual(["SASupport agentsupport-a1", "HyperShell LiteLLM", "litellm.example.test", "1 model"]);
    expect(within(current!).getByText("1 model")).toHaveAttribute("title", "model-a");
    expect(cells(older!)).toEqual(["OAOlder agentolder-a1", "Not reported", "Not reported", "None"]);
  });

  it("lists agents and gateways with only the columns the inventory reports", () => {
    render(<BackendInventoryTables view={view} backendName="example-account" />);
    const agents = screen.getByRole("table", { name: "Agents" });
    expect(within(agents).getAllByRole("columnheader").map((cell) => cell.textContent))
      .toEqual(["Agent", "Backend", "Coverage", "Open findings"]);
    const agent = within(agents).getAllByRole("row")[1]!;
    expect(within(agent).getByRole("link", { name: "Support agent" })).toHaveAttribute(
      "href", "/agents/arn%3Aexample%3Aruntime%2Fsupport",
    );
    expect(cells(agent)).toEqual(["SASupport agentsupport-a1", "example-account", "Not governed2 gaps", "1"]);

    const gateways = screen.getByRole("table", { name: "Gateways" });
    expect(within(gateways).getAllByRole("columnheader").map((cell) => cell.textContent))
      .toEqual(["Gateway", "Role", "Configuration", "State"]);
    expect(cells(within(gateways).getAllByRole("row")[1]!))
      .toEqual(["Eentryentry-1", "Entry", "Token sign-in · 1 target · no interceptor", "Ready"]);
    expect(within(gateways).getByText("Token sign-in · 1 target · no interceptor"))
      .toHaveAttribute("title", "Authorizer type: CUSTOM_JWT");

    // Tool targets are listed inside their gateway, not in a table of their own.
    expect(screen.queryByRole("table", { name: "Tool targets" })).toBeNull();
    for (const absent of ["Owner", "Envelope", "Tools"]) expect(screen.queryByRole("columnheader", { name: absent })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getAllByRole("button").map((button) => button.getAttribute("aria-label")))
      .toEqual(["Show the targets of entry"]);
  });

  // A gateway row expands to list its targets: name, type in plain words and state. Collapsed by default.
  it("expands a gateway row to list its targets, by mouse or keyboard", async () => {
    const user = userEvent.setup();
    render(<BackendInventoryTables view={view} backendName="example-account" />);
    const toggle = screen.getByRole("button", { name: "Show the targets of entry" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("table", { name: "Targets of entry" })).toBeNull();

    // A plain chevron, outside the page's boxed button style, pointing right while closed.
    expect(toggle).toHaveAttribute("data-slot", "disclosure");
    expect(toggle.querySelector("svg")).not.toHaveClass("rotate-90");

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveAccessibleName("Hide the targets of entry");
    expect(toggle.querySelector("svg")).toHaveClass("rotate-90");
    // Owner hand test: the targets are plain rows of the same table, right under their gateway: no second table, no
    // header row, no initials badges, and on the gateway rows' own grid so the columns line up.
    // Agents, Inference and Gateways: the targets open inside the Gateways table, not as a table of their own.
    expect(screen.queryAllByRole("table")).toHaveLength(3);
    const targets = screen.getByRole("rowgroup", { name: "Targets of entry" });
    expect(toggle).toHaveAttribute("aria-controls", targets.id);
    expect(within(targets).queryAllByRole("columnheader")).toHaveLength(0);
    const [targetRow] = within(targets).getAllByRole("row");
    expect(cells(targetRow!)).toEqual(["support", "", "Agent runtime", "Ready"]);
    expect(within(targetRow!).queryByText("S")).toBeNull();
    const gatewayRow = within(screen.getByRole("table", { name: "Gateways" })).getAllByRole("row")[1]!;
    expect(targetRow!.style.gridTemplateColumns).toBe(gatewayRow.style.gridTemplateColumns);

    toggle.focus();
    await user.keyboard("{Enter}");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("rowgroup", { name: "Targets of entry" })).toBeNull();
    await user.keyboard(" ");
    expect(screen.getByRole("rowgroup", { name: "Targets of entry" })).toBeInTheDocument();
  });

  it("offers no toggle for a gateway without targets", () => {
    const empty = structuredClone(view);
    empty.inventory.gateways[0]!.targets = [];
    render(<BackendInventoryTables view={empty} backendName="example-account" />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Token sign-in · 0 targets · no interceptor")).toBeInTheDocument();
  });

  it("says plainly when a section has nothing to list", () => {
    render(<BackendInventoryTables view={{ ...view, inventory: { runtimes: [], gateways: [], findings: [] } }} backendName="example-account" />);
    expect(screen.getByText("No agents were found in this backend.")).toBeInTheDocument();
    expect(screen.getByText("No agents, so no model calls to show.")).toBeInTheDocument();
    expect(screen.getByText("No gateways were found in this backend.")).toBeInTheDocument();
  });

  it("summarizes the Governor with only the facts the control plane has", () => {
    render(<BackendGovernorFacts
      now={Date.parse("2026-12-07T21:10:12Z")}
      apiVersion="v0"
      lastHeartbeatAt="2026-12-07T21:10:00Z"
      registeredAt="2026-12-04T09:00:00Z"
    />);
    expect(screen.getByText("Contract").nextSibling).toHaveTextContent("governor/v0");
    expect(screen.getByText("Heartbeat").nextSibling).toHaveTextContent("12 s ago");
    expect(screen.getByText("Enrolled").nextSibling).toHaveTextContent("Dec 4");
    for (const absent of ["Governor", "Profile", "Connection"]) {
      expect(screen.queryByText(absent, { exact: true })).toBeNull();
    }
  });

  it("lists scans newest first, and says when there are none", () => {
    render(<BackendScans latest={view} requests={[{ requestId: "r1", status: "failed", createdAt: "2026-12-07T22:00:00Z", failureReason: "The account could not be read." }]} />);
    const scans = screen.getByRole("table", { name: "Scans" });
    expect(within(scans).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["When", "Trigger", "Result", "Detail"]);
    const rows = within(scans).getAllByRole("row").slice(1).map(cells);
    expect(rows).toEqual([
      ["Dec 7 22:00", "Requested", "Failed", "The account could not be read."],
      ["Dec 7 21:10", "Schedule", "Completed", "1 runtime, 1 gateway"],
    ]);
  });

  it("says plainly when there are no scans yet", () => {
    render(<BackendScans latest={undefined} requests={[]} />);
    expect(screen.getByText("No scans yet. Use Scan now to ask the Governor for one.")).toBeInTheDocument();
  });

  it("lists the backend ID, type and mode, without a profile badge beside the title", () => {
    render(<BackendMetadata backendId="backend-1" kind="agentcore" profile="discovery" heard />);
    const metadata = screen.getByTestId("backend-metadata");
    expect(within(metadata).getAllByRole("term").map((term) => term.textContent)).toEqual(["Backend ID", "Type", "Mode"]);
    expect(within(metadata).getAllByRole("definition").map((definition) => definition.textContent))
      .toEqual(["backend-1", "Amazon Bedrock AgentCore", "Discovery only"]);
  });

  it("names the Governor version without repeating the profile badge or a constant connection fact", () => {
    render(<BackendGovernorFacts
      now={Date.parse("2026-12-07T21:10:12Z")}
      apiVersion="v0"
      lastHeartbeatAt="2026-12-07T21:10:00Z"
      registeredAt="2026-12-04T09:00:00Z"
      governorVersion="v0.1.4"
    />);
    expect(screen.getByText("Governor").nextSibling).toHaveTextContent("v0.1.4");
    const labels = screen.getAllByText(/^(Governor|Contract|Heartbeat|Enrolled)$/u).map((label) => label.textContent);
    expect(labels).toEqual(["Governor", "Contract", "Heartbeat", "Enrolled"]);
    for (const absent of ["Profile", "Connection"]) expect(screen.queryByText(absent, { exact: true })).toBeNull();
  });

  it("shows how many tools a target defines, on the map and in its gateway's row, only when it was counted", async () => {
    const counted = structuredClone(view);
    counted.inventory.gateways.push({
      gatewayArn: "arn:example:gateway/tools",
      gatewayId: "tools-1",
      name: "tools",
      status: "READY",
      authorizerType: "CUSTOM_JWT",
      interceptors: [{}],
      targets: [{ targetId: "tools-target", name: "support-tools", status: "READY", targetType: "LAMBDA", toolCount: 6 }],
    });
    const { unmount } = render(<BackendMap view={counted} />);
    const mobile = screen.getByTestId("backend-map-mobile");
    const target = within(within(mobile).getByRole("region", { name: "Tool targets" })).getByRole("button", { name: /support-tools/u });
    expect(target).toHaveTextContent("Lambda function · 6 tools");
    unmount();

    render(<BackendInventoryTables view={counted} backendName="example-account" />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Show the targets of tools" }));
    const [row] = within(screen.getByRole("rowgroup", { name: "Targets of tools" })).getAllByRole("row");
    expect(within(row!).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["support-tools", "", "Lambda function · 6 tools", "Ready"]);
  });
});
