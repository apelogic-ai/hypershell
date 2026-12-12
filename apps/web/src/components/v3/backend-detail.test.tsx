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
    graphStatus: { status: "reported" },
    graph: {
      backend: { type: "example", name: "Example backend" },
      capabilities: [
        { name: "admission", status: "supported", note: "Start requests can be checked." },
        { name: "network", status: "notReported" },
      ],
      nodes: [
        { id: "caller:users", role: "caller", displayName: "Users", nativeKind: "Caller set" },
        { id: "entry:main", role: "entry", displayName: "Main entry", nativeKind: "Ingress" },
        {
          id: "agent:review",
          role: "agent",
          displayName: "Review agent",
          nativeKind: "Agent template",
          nativeRef: runtimeArn,
          status: "ready",
          identity: { mode: "workload", note: "Uses its workload identity." },
          nativeDetail: { version: "4", replicas: 2 },
        },
        {
          id: "control:admission",
          role: "control",
          displayName: "Admission",
          nativeKind: "Policy",
          control: { state: "enforced", note: "Refused starts stop here." },
        },
        {
          id: "control:gateway:tools:request",
          role: "control",
          displayName: "Request check",
          nativeKind: "Gateway interceptor",
          control: { state: "enforced", note: "The verified request check enforces this path." },
        },
        {
          id: "control:gateway:tools:response",
          role: "control",
          displayName: "Response check",
          nativeKind: "Gateway interceptor",
          nativeRef: "arn:example:function/response-check",
          control: { state: "bypass", note: "Another function occupies this slot." },
        },
        { id: "gateway:tools", role: "toolGateway", displayName: "Tool gateway", nativeKind: "Proxy" },
        { id: "target:tickets", role: "toolTarget", displayName: "Tickets", nativeKind: "MCP server" },
      ],
      edges: [
        { id: "edge:caller", sourceNodeId: "caller:users", targetNodeId: "entry:main", relation: "starts", governance: { state: "enforced", checkNodeId: "control:admission" } },
        { id: "edge:start", sourceNodeId: "entry:main", targetNodeId: "agent:review", relation: "starts", governance: { state: "enforced", checkNodeId: "control:admission" } },
        { id: "edge:direct", sourceNodeId: "caller:users", targetNodeId: "agent:review", relation: "starts", governance: { state: "bypass" } },
        { id: "edge:tools", sourceNodeId: "agent:review", targetNodeId: "gateway:tools", relation: "reachesToolsVia", governance: { state: "auditOnly", checkNodeId: "control:admission" } },
        { id: "edge:request-control", sourceNodeId: "control:gateway:tools:request", targetNodeId: "gateway:tools", relation: "controls", governance: { state: "enforced", checkNodeId: "control:gateway:tools:request" }, detail: { slot: "request" } },
        { id: "edge:response-control", sourceNodeId: "control:gateway:tools:response", targetNodeId: "gateway:tools", relation: "controls", governance: { state: "bypass" }, detail: { slot: "response" } },
        { id: "edge:target", sourceNodeId: "gateway:tools", targetNodeId: "target:tickets", relation: "targets", governance: { state: "notApplicable" } },
      ],
      findings: [{
        code: "tool_policy_audit_only",
        severity: "high",
        summary: "Tool requests are recorded but cannot be refused.",
        capability: "admission",
        nodeIds: ["agent:review", "gateway:tools"],
        fix: "Make the policy enforce decisions.",
        evidence: {},
      }],
    },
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

  it("shows every reported neutral role and ignores the provider compatibility arrays", () => {
    render(<BackendMap view={view} />);
    const mobile = screen.getByTestId("backend-map-mobile");
    const columns = within(mobile).getAllByRole("region");
    expect(columns.map((column) => within(column).getByRole("heading").textContent)).toEqual([
      "Callers1", "Entry gateways1", "Agents1", "Dependencies and controls3", "Tool gateways1", "Tool targets1",
    ]);
    expect(within(mobile).queryByText("Support agent")).toBeNull();

    const agent = within(mobile).getByRole("button", { name: "Agent Review agent" });
    expect(agent).toHaveTextContent("Agent template");
    expect(within(agent).getByText("Ready")).toBeInTheDocument();
    expect(within(agent).getByText("1 gap")).toHaveClass("bg-red-50", "text-red-700");
    expect(agent).toHaveAttribute("data-tone", "bad");
    expect(within(mobile).getByRole("button", { name: "Dependency Admission" })).toHaveTextContent("Policy");
    const gateway = within(mobile).getByRole("button", { name: "Tool gateway Tool gateway" });
    expect(gateway).toHaveTextContent("Proxy");
    expect(within(gateway).getByText("request")).toBeInTheDocument();
    expect(within(gateway).getByText("HyperShell check")).toBeInTheDocument();
    expect(within(gateway).getByText("response")).toBeInTheDocument();
    expect(within(gateway).getByText("Your function")).toBeInTheDocument();
    expect(gateway).toHaveAttribute("data-governance", "unchecked");
    expect(agent).toHaveAttribute("data-governance", "unchecked");
    expect(screen.getByTestId("backend-map-canvas")).toBeInTheDocument();
    expect(screen.queryByTestId("backend-map-column-labels")).toBeNull();
    const legend = screen.getByLabelText("Map legend");
    for (const label of ["Caller", "Entry gateway", "Agent", "Dependency", "Tool gateway", "Tool target"]) {
      expect(within(legend).getByText(label)).toBeInTheDocument();
    }
    expect(within(legend).getByText("Audit only / fails open")).toBeInTheDocument();
    expect(within(legend).getByText("Not checked / bypass")).toBeInTheDocument();
    expect(within(legend).queryByText("Error")).toBeNull();
  });

  it("filters neutral findings and shows native facts in a selected node's panel", async () => {
    const user = userEvent.setup();
    render(<BackendMap view={view} />);
    const shell = screen.getByTestId("backend-map-desktop");
    const legend = screen.getByLabelText("Map legend");
    expect(within(legend).getByText("Enforced")).toBeInTheDocument();
    expect(within(legend).getByText("Audit only / fails open")).toBeInTheDocument();
    expect(within(legend).getByText("Not checked / bypass")).toBeInTheDocument();
    expect(within(legend).getByText("Not applicable")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Gaps only" }));
    expect(shell).toHaveAttribute("data-map-filter", "gaps");
    const mobile = screen.getByTestId("backend-map-mobile");
    expect(within(mobile).getByRole("button", { name: "Entry gateway Main entry" })).toHaveAttribute("data-dimmed", "true");
    expect(within(mobile).getByRole("button", { name: "Agent Review agent" })).toHaveAttribute("data-dimmed", "false");

    await user.click(within(mobile).getByRole("button", { name: "Agent Review agent" }));
    expect(shell).toHaveAttribute("data-panel-open", "true");
    const panel = screen.getByRole("complementary", { name: "Review agent details" });
    expect(within(panel).getByText("Role").nextSibling).toHaveTextContent("Agent");
    expect(within(panel).getByText("Native kind").nextSibling).toHaveTextContent("Agent template");
    expect(within(panel).getByText("Identity evidence").nextSibling).toHaveTextContent("Uses its workload identity.");
    expect(within(panel).getByText("Version").nextSibling).toHaveTextContent("4");
    expect(panel).toHaveTextContent("Tool requests are recorded but cannot be refused.");
    expect(within(panel).getByRole("link", { name: "Open agent" })).toHaveAttribute(
      "href", "/agents/arn%3Aexample%3Aruntime%2Fsupport",
    );
    expect(within(panel).getByRole("link", { name: "View findings" })).toHaveAttribute("href", "/backends/b1?tab=findings");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("complementary", { name: "Review agent details" })).toBeNull();
    expect(shell).toHaveAttribute("data-panel-open", "false");

    await user.click(within(mobile).getByRole("button", { name: "Agent Review agent" }));
    const reopened = screen.getByRole("complementary", { name: "Review agent details" });
    await user.click(within(reopened).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("complementary", { name: "Review agent details" })).toBeNull();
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

  it("lists neutral resources, capabilities and native detail without provider-specific columns", () => {
    render(<BackendInventoryTables view={view} />);
    const resources = screen.getByRole("table", { name: "Resources" });
    expect(within(resources).getAllByRole("columnheader").map((cell) => cell.textContent))
      .toEqual(["Resource", "Role", "Native kind", "Status", "Findings"]);
    expect(within(resources).getAllByRole("row")).toHaveLength(9);
    const agent = within(resources).getByRole("link", { name: "Review agent" }).closest<HTMLElement>('[role="row"]');
    expect(agent).not.toBeNull();
    expect(cells(agent!)).toEqual(["RAReview agentagent:review", "Agent", "Agent template", "Ready", "1"]);
    expect(within(resources).getByRole("link", { name: "Review agent" })).toHaveAttribute(
      "href", "/agents/arn%3Aexample%3Aruntime%2Fsupport",
    );
    expect(within(resources).queryByText("Support agent")).toBeNull();

    const capabilities = screen.getByRole("table", { name: "Capabilities" });
    expect(within(capabilities).getAllByRole("columnheader").map((cell) => cell.textContent))
      .toEqual(["Capability", "Status", "Note"]);
    expect(within(capabilities).getAllByRole("row").slice(1).map(cells)).toEqual([
      ["Admission", "Supported", "Start requests can be checked."],
      ["Network", "Not reported", ""],
    ]);

    const detail = screen.getByRole("table", { name: "Native detail" });
    expect(within(detail).getAllByRole("columnheader").map((cell) => cell.textContent))
      .toEqual(["Resource", "Field", "Value"]);
    expect(within(detail).getAllByRole("row").slice(1).map(cells)).toEqual([
      ["Review agent", "Version", "4"],
      ["Review agent", "Replicas", "2"],
    ]);
  });

  it("says plainly when the neutral inventory was not reported or was withheld", () => {
    const notReported = structuredClone(view);
    notReported.inventory.graphStatus = { status: "notReported" };
    const { unmount } = render(<BackendInventoryTables view={notReported} />);
    expect(screen.getByText("Graph not reported. This Governor has not reported a neutral graph yet.")).toBeInTheDocument();
    unmount();

    const withheld = structuredClone(view);
    withheld.inventory.graphStatus = { status: "withheld", reason: "The relationship references a missing resource." };
    render(<BackendInventoryTables view={withheld} />);
    expect(screen.getByText("Graph not reported. The relationship references a missing resource.")).toBeInTheDocument();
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
      ["Dec 7 21:10", "Schedule", "Completed", "1 runtime, 2 gateways"],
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

});
