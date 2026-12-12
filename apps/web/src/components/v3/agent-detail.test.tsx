import { fireEvent, render, screen, within } from "@testing-library/react";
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
  capabilities: [{ name: "instanceInventory", status: "notReported", note: "This backend does not list runtime sessions." }],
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
};

function view(tab: "overview" | "instances" | "envelope" | "findings" | "runs", canManage = true) {
  return render(
    <NotificationsProvider>
      <AgentDetailView
        detail={{ agent, graph, graphStatus: { status: "reported" }, findings: [] }}
        launcher={{ launcherArn: "launcher-one", name: "Review launcher", backendName: "Primary backend", tools: [
          { name: "issues.read", action: "read" },
          { name: "issues.write", action: "write" },
        ] }}
        runs={[run]}
        tab={tab}
        canManage={canManage}
        now={Date.parse("2026-12-12T12:10:00.000Z")}
        actions={actions}
      />
    </NotificationsProvider>,
  );
}

describe("AgentDetailView", () => {
  it("shows only No data in map-backed panels when the backend has no map", () => {
    const missing = { agent, graphStatus: { status: "notReported" }, findings: [] };
    const rendered = render(
      <NotificationsProvider>
        <AgentDetailView detail={missing} runs={[]} tab="overview" canManage={false} now={Date.parse("2026-12-12T12:10:00.000Z")} actions={actions} />
      </NotificationsProvider>,
    );
    expect(screen.getByText("No data")).toBeVisible();
    expect(screen.queryByText(/governance graph|neutral graph|graph not reported/iu)).toBeNull();
    expect(screen.getByRole("navigation", { name: "Agent sections" })).toHaveTextContent("FindingsRuns");
    expect(screen.queryByText("Findings 0")).toBeNull();

    for (const tab of ["instances", "findings"] as const) {
      rendered.rerender(
        <NotificationsProvider>
          <AgentDetailView detail={missing} runs={[]} tab={tab} canManage={false} now={Date.parse("2026-12-12T12:10:00.000Z")} actions={actions} />
        </NotificationsProvider>,
      );
      expect(screen.getByText("No data")).toBeVisible();
    }
  });

  it("shows the common header, facts and neutral overview without backend-specific parsing", () => {
    view("overview");

    expect(screen.getByRole("heading", { name: "Review agent" })).toBeVisible();
    expect(screen.getByText("Vouched", { exact: true })).toBeVisible();
    expect(screen.getAllByText("Audit only", { exact: true }).length).toBeGreaterThan(0);
    expect(screen.getByText("Primary backend", { exact: true })).toBeVisible();
    expect(screen.getByRole("navigation", { name: "Agent sections" })).toHaveTextContent("OverviewInstancesEnvelopeFindings 1Runs");
    expect(screen.getByRole("heading", { name: "How it's reached" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "What keeps it from being governed" })).toBeVisible();
    expect(screen.getByText("Starts are recorded but not enforced.")).toBeVisible();
    expect(screen.getByText("Portal callers")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Controls" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Depends on" })).toBeVisible();
    expect(screen.getByText("Runtime identity")).toBeVisible();
    fireEvent.click(screen.getByText("Backend details · Shared runtime"));
    expect(screen.getByText("runtimeVersion")).toBeVisible();
    expect(screen.getByText("3")).toBeVisible();
  });

  it("shows capability and envelope truth in plain language", () => {
    const rendered = view("instances");
    expect(screen.getByText("Not reported. This backend does not list runtime sessions.")).toBeVisible();

    rendered.rerender(
      <NotificationsProvider>
        <AgentDetailView
          detail={{ agent, graph, graphStatus: { status: "reported" }, findings: [] }}
          launcher={{ launcherArn: "launcher-one", name: "Review launcher", backendName: "Primary backend", tools: [
            { name: "issues.read", action: "read" },
            { name: "issues.write", action: "write" },
          ] }}
          runs={[run]}
          tab="envelope"
          canManage
          now={Date.parse("2026-12-12T12:10:00.000Z")}
          actions={actions}
        />
      </NotificationsProvider>,
    );
    const envelope = screen.getByRole("table", { name: "Envelope" });
    const rows = within(envelope).getAllByRole("row");
    expect(rows.find((row) => row.textContent?.includes("issues.read"))!).toHaveTextContent("ReadYesYesYes");
    expect(rows.find((row) => row.textContent?.includes("issues.write"))!).toHaveTextContent("WriteNoYesNo");
  });

  it("shows findings and recent runs while keeping controls hidden from members", () => {
    const rendered = view("findings", false);
    expect(screen.getByText("Starts are recorded but not enforced.")).toBeVisible();
    expect(screen.getByText("Enforce the start boundary.")).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Test run" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Unregister" })).toBeNull();

    rendered.rerender(
      <NotificationsProvider>
        <AgentDetailView
          detail={{ agent, graph, graphStatus: { status: "reported" }, findings: [] }}
          launcher={{ launcherArn: "launcher-one", name: "Review launcher", backendName: "Primary backend", tools: [] }}
          runs={[run]}
          tab="runs"
          canManage={false}
          now={Date.parse("2026-12-12T12:10:00.000Z")}
          actions={actions}
        />
      </NotificationsProvider>,
    );
    expect(screen.getByRole("link", { name: "run-one" })).toHaveAttribute("href", "/runs/run-one");
    expect(screen.getByText("operator-one")).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Stop run" })).toBeNull();
  });
});
