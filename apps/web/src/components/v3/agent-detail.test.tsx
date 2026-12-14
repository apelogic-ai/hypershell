import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { NotificationsProvider } from "@/components/notifications.tsx";
import type { GovernanceGraph } from "@/lib/backend-detail.ts";
import type { AgentReadItem } from "@/lib/onboarding.ts";
import type { RunDetail } from "@/lib/runs.ts";

import { AgentDetailView } from "./agent-detail.tsx";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

const agent: AgentReadItem = {
  agentId: "review-agent",
  displayName: "Review agent",
  assurance: "vouched",
  backend: { id: "backend-one", type: "Shared runtime", name: "Primary backend" },
  kind: "Registered agent",
  identityNote: "Shares the launcher's reported identity.",
  governanceState: "auditOnly",
  instances: { status: "notReported", note: "This backend does not list runtime sessions." },
  lastSeenAt: "2026-12-12T12:00:00.000Z",
  launcherArn: "launcher-one",
  owner: "Review team",
  tools: ["issues.read"],
  findingCount: 1,
};

const graph: GovernanceGraph = {
  backend: { type: "Shared runtime", name: "Primary backend" },
  capabilities: [
    { name: "instanceInventory", status: "notReported", note: "This backend does not list runtime sessions." },
    { name: "admission", status: "supported", note: "Start paths are reported." },
    { name: "toolRequests", status: "supported", note: "Tool paths are reported." },
    { name: "identityAttribution", status: "supported", note: "Identity is reported." },
  ],
  nodes: [
    { id: "caller", role: "caller", displayName: "Portal callers", nativeKind: "Caller" },
    {
      id: "agent",
      role: "agent",
      displayName: "Review launcher",
      nativeKind: "Runtime",
      nativeRef: "launcher-one",
      identity: { mode: "attested", note: "The backend reported this identity." },
      nativeDetail: { runtimeVersion: "3" },
    },
    {
      id: "start-control",
      role: "control",
      displayName: "Start boundary",
      nativeKind: "Policy",
      control: { state: "auditOnly", note: "Starts are recorded." },
    },
    { id: "tool-gateway", role: "toolGateway", displayName: "Checked tools", nativeKind: "Tool gateway" },
    {
      id: "tool-control",
      role: "control",
      displayName: "Tool check",
      nativeKind: "Request check",
      control: { state: "enforced", note: "Tool calls are checked." },
    },
    { id: "identity", role: "identity", displayName: "Runtime identity", nativeKind: "Principal" },
  ],
  edges: [
    {
      id: "start",
      sourceNodeId: "caller",
      targetNodeId: "agent",
      relation: "starts",
      governance: { state: "auditOnly", checkNodeId: "start-control", note: "Starts are recorded." },
    },
    {
      id: "identity-edge",
      sourceNodeId: "agent",
      targetNodeId: "identity",
      relation: "runsAsIdentity",
      governance: { state: "notApplicable" },
    },
    {
      id: "tools-edge",
      sourceNodeId: "agent",
      targetNodeId: "tool-gateway",
      relation: "reachesToolsVia",
      governance: { state: "enforced", checkNodeId: "tool-control", note: "Tool calls are checked." },
    },
  ],
  findings: [{
    code: "runtime.start.audit-only",
    severity: "medium",
    state: "open",
    summary: "Starts are recorded but not enforced.",
    capability: "admission",
    nodeIds: ["agent", "start-control"],
    fix: "Enforce the start boundary.",
    evidence: {},
  }],
};

const run: RunDetail = {
  runId: "run-one",
  agentId: agent.agentId,
  backendId: "backend-one",
  startedBy: { kind: "user", id: "operator-one" },
  harness: "review-harness",
  status: "Running",
  startedAt: "2026-12-12T12:05:00.000Z",
  canStop: true,
  connections: [],
  admission: { decision: "allowed" },
  runToken: {},
  approvals: [],
  outputs: [],
  artifactAccessRequests: [],
};

const actions = {
  edit: vi.fn(),
  remove: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  scan: { start: vi.fn(), progress: vi.fn() },
};

function view(
  tab: "overview" | "instances" | "findings" | "runs",
  canManage = true,
  options: { shownAgent?: AgentReadItem; shownGraph?: GovernanceGraph; isLauncher?: boolean } = {},
) {
  return render(
    <NotificationsProvider>
      <AgentDetailView
        detail={{ agent: options.shownAgent ?? agent, graph: options.shownGraph ?? graph, graphStatus: { status: "reported" }, findings: [] }}
        launcher={{ launcherArn: "launcher-one", name: "Review launcher", backendName: "Primary backend", tools: [
          { name: "issues.read", action: "read" },
          { name: "issues.write", action: "write" },
        ] }}
        runs={[run]}
        tab={tab}
        canManage={canManage}
        isLauncher={options.isLauncher ?? false}
        now={Date.parse("2026-12-12T12:10:00.000Z")}
        actions={actions}
      />
    </NotificationsProvider>,
  );
}

describe("AgentDetailView", () => {
  it("uses the neutral empty state when the backend reports no map", () => {
    const rendered = render(
      <NotificationsProvider>
        <AgentDetailView
          detail={{ agent, graphStatus: { status: "notReported" }, findings: [] }}
          runs={[]}
          tab="overview"
          canManage={false}
          isLauncher={false}
          now={Date.parse("2026-12-12T12:10:00.000Z")}
          actions={actions}
        />
      </NotificationsProvider>,
    );

    expect(screen.getAllByText("No data").length).toBeGreaterThan(0);
    expect(screen.getByRole("navigation", { name: "Agent sections" })).toHaveTextContent("OverviewFindingsRuns");
    expect(screen.getByRole("navigation", { name: "Agent sections" })).not.toHaveTextContent("Instances");

    rendered.rerender(
      <NotificationsProvider>
        <AgentDetailView
          detail={{ agent, graphStatus: { status: "notReported" }, findings: [] }}
          runs={[]}
          tab="findings"
          canManage={false}
          isLauncher={false}
          now={Date.parse("2026-12-12T12:10:00.000Z")}
          actions={actions}
        />
      </NotificationsProvider>,
    );
    expect(screen.getByText("No data")).toBeVisible();
  });

  it("shows label/value facts, short signals, a score, and only the approved tabs", () => {
    view("overview");

    expect(screen.getByRole("heading", { name: "Review agent" })).toBeVisible();
    expect(screen.getByText("1 of 3 checks", { exact: true })).toBeVisible();
    expect(screen.getByText("Primary backend", { exact: true })).toBeVisible();
    expect(screen.getAllByText("Shared with Review launcher", { exact: true })).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Copy ID" })).toBeVisible();
    expect(screen.getByRole("navigation", { name: "Agent sections" })).toHaveTextContent("OverviewFindings 1Runs");
    expect(screen.getByRole("navigation", { name: "Agent sections" })).not.toHaveTextContent("Instances");
    expect(screen.getByRole("navigation", { name: "Agent sections" })).not.toHaveTextContent("Envelope");

    const signals = screen.getByRole("list", { name: "Agent checks" });
    expect(within(signals).getByText("Admission")).toBeVisible();
    expect(within(signals).getByText("Tools")).toBeVisible();
    expect(within(signals).getByText("Identity")).toBeVisible();
    expect(within(signals).getByText("Checked tools", { exact: false })).toBeVisible();
    expect(within(signals).getByText("Last run")).toBeVisible();
    expect(within(signals).getByRole("link", { name: "Findings" })).toHaveAttribute("href", "/agents/review-agent?tab=findings");
    expect(within(signals).getByRole("link", { name: "Runs" })).toHaveAttribute("href", "/agents/review-agent?tab=runs");
    expect(screen.getByText("Details")).toBeVisible();

    for (const removed of ["How it's reached", "What keeps it from being governed", "Controls", "Depends on"]) {
      expect(screen.queryByRole("heading", { name: removed })).toBeNull();
    }
    expect(screen.queryByText("Register agent", { exact: true })).toBeNull();
    expect(screen.getByRole("button", { name: "Test run" })).toBeVisible();
    // Nothing runs on the agent page: the prompt and spend cap live only in the Test run dialog.
    expect(screen.queryByLabelText("Prompt")).toBeNull();
    expect(screen.queryByLabelText("Spend cap")).toBeNull();
    expect(screen.getByRole("link", { name: "Edit tools" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Unregister" })).toBeVisible();
  });

  it("shows Instances only when the backend reports instance inventory", () => {
    const supportedAgent = { ...agent, instances: { status: "supported", count: 1 } };
    const supportedGraph: GovernanceGraph = {
      ...graph,
      capabilities: graph.capabilities.map((capability) => capability.name === "instanceInventory"
        ? { ...capability, status: "supported", note: "One instance is reported." }
        : capability),
      nodes: [...graph.nodes, { id: "instance-one", role: "instance", displayName: "Instance one", nativeKind: "Session" }],
      edges: [...graph.edges, {
        id: "instance-edge",
        sourceNodeId: "instance-one",
        targetNodeId: "agent",
        relation: "instanceOf",
        governance: { state: "notApplicable" },
      }],
    };
    view("instances", true, { shownAgent: supportedAgent, shownGraph: supportedGraph });

    expect(screen.getByRole("navigation", { name: "Agent sections" })).toHaveTextContent("OverviewInstances 1Findings 1Runs");
    expect(screen.getByRole("table", { name: "Instances" })).toHaveTextContent("Instance one");
  });

  it("shows each finding's playbook with Scan now for admins only", () => {
    const playbookGraph: GovernanceGraph = {
      ...graph,
      findings: [{
        ...graph.findings[0]!,
        fixDetail: {
          actor: { kind: "customer", text: "Needs a change in the account that owns the launcher." },
          playbook: [{ kind: "cli", title: "Enforce starts", text: "tool enforce --agent review-agent" }],
          verify: { kind: "cli", text: "tool show --agent review-agent" },
        },
      }],
    };
    const rendered = view("findings", true, { shownGraph: playbookGraph });

    const card = screen.getByRole("article", { name: "Starts are recorded but not enforced." });
    expect(within(card).getByText("Needs a change in the account that owns the launcher.")).toBeVisible();
    expect(within(card).getByText("tool enforce --agent review-agent")).toBeVisible();
    expect(within(card).getByRole("button", { name: "Scan now" })).toBeVisible();
    expect(screen.queryByRole("table", { name: "Findings" })).toBeNull();

    rendered.unmount();
    view("findings", false, { shownGraph: playbookGraph });
    const memberCard = screen.getByRole("article", { name: "Starts are recorded but not enforced." });
    expect(within(memberCard).getByText("tool enforce --agent review-agent")).toBeVisible();
    expect(within(memberCard).queryByRole("button", { name: "Scan now" })).toBeNull();
    expect(memberCard).toHaveTextContent("Then scan the backend again.");
  });

  it("shows findings and recent runs while keeping controls hidden from members", () => {
    const rendered = view("findings", false);
    expect(screen.getByText("Starts are recorded but not enforced.")).toBeVisible();
    expect(screen.getByText("Enforce the start boundary.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Test run" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Unregister" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Edit tools" })).toBeNull();

    rendered.rerender(
      <NotificationsProvider>
        <AgentDetailView
          detail={{ agent, graph, graphStatus: { status: "reported" }, findings: [] }}
          launcher={{ launcherArn: "launcher-one", name: "Review launcher", backendName: "Primary backend", tools: [] }}
          runs={[
            run,
            { ...run, runId: "run-two", startedBy: { kind: "person", id: "person-two", name: "Sam Example" } },
            { ...run, runId: "run-three", startedBy: { kind: "person", id: "person-three" } },
          ]}
          tab="runs"
          canManage={false}
          isLauncher={false}
          now={Date.parse("2026-12-12T12:10:00.000Z")}
          actions={actions}
        />
      </NotificationsProvider>,
    );
    expect(screen.getByRole("link", { name: "run-one" })).toHaveAttribute("href", "/runs/run-one");
    expect(screen.getByText("operator-one")).toBeVisible();
    expect(screen.getByText("Sam Example")).toBeVisible();
    expect(screen.getByText("Another person")).toBeVisible();
    expect(screen.queryByText("person-two")).toBeNull();
    expect(screen.queryByText("person-three")).toBeNull();
    expect(screen.queryByText("Harness", { exact: true })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Stop run" })).toBeNull();
  });

  it("offers Add agent only on launchers and never shows the generic Register agent action", () => {
    const runtime = { ...agent, assurance: "attested", launcherArn: undefined, tools: undefined };
    const rendered = view("overview", true, { shownAgent: runtime, isLauncher: true });
    expect(screen.getByRole("link", { name: "Add agent to this launcher" })).toHaveAttribute(
      "href",
      "/agents/register?launcher=review-agent",
    );
    expect(screen.queryByText("Register agent", { exact: true })).toBeNull();
    expect(screen.queryByRole("link", { name: "Edit tools" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Unregister" })).toBeNull();

    rendered.rerender(
      <NotificationsProvider>
        <AgentDetailView
          detail={{ agent: runtime, graph, graphStatus: { status: "reported" }, findings: [] }}
          runs={[run]}
          tab="overview"
          canManage
          isLauncher={false}
          now={Date.parse("2026-12-12T12:10:00.000Z")}
          actions={actions}
        />
      </NotificationsProvider>,
    );
    expect(screen.queryByRole("link", { name: "Add agent to this launcher" })).toBeNull();
  });
});
