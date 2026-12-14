import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PendingTestRunView, RunDetailView, RunListView } from "./runs";

const run = {
  runId: "run-one",
  agentId: "agent-one",
  backendId: "backend-one",
  roleRef: "service-one",
  status: "Running",
  startedAt: "2026-12-12T04:00:00.000Z",
};

describe("RunListView", () => {
  it("shows every requested column and the four filters", () => {
    render(<RunListView items={[run]} filters={{ agent: "agent-one" }} nextCursor="next-page" />);
    const table = screen.getByRole("table", { name: "Runs" });
    for (const heading of ["Run", "Agent", "Backend", "Started by", "Harness", "Status", "Result", "Started"]) {
      expect(within(table).getByRole("columnheader", { name: heading })).toBeVisible();
    }
    for (const label of ["Agent", "Backend", "Status", "Role"]) {
      expect(screen.getByRole("textbox", { name: label })).toBeVisible();
    }
    expect(screen.getByRole("link", { name: "run-one" })).toHaveAttribute("href", "/runs/run-one");
    expect(screen.getByText("Role: service-one")).toBeVisible();
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute("href", expect.stringContaining("cursor=next-page"));
    expect(screen.getAllByText("Not recorded")).toHaveLength(3);
  });

  it("shows a person-started run without inventing a role", () => {
    render(<RunListView items={[{
      ...run,
      roleRef: undefined,
      startedBy: { kind: "person", id: "person-one" },
    }]} filters={{}} />);

    expect(screen.getByText("Role: Not recorded")).toBeVisible();
    expect(screen.getByText("person-one")).toBeVisible();
  });
});

describe("RunDetailView", () => {
  it("shows the admission, recorded token fields and per-tool verdicts in plain language", () => {
    render(<RunDetailView detail={{
      ...run,
      canStop: false,
      connections: [],
      admission: { decision: "allowed" },
      runToken: { tools: ["issues.read"] },
      approvals: [{ state: "held", runId: "run-one" }],
      outputs: [],
      artifactAccessRequests: [],
    }} events={[{
      eventId: "event-one",
      sequence: 1,
      eventType: "toolCall",
      occurredAt: "2026-12-12T04:00:01.000Z",
      toolCall: {
        toolName: "issues.read",
        decision: { effect: "allow", reason: "The tool is in the run envelope." },
        outcome: { status: "succeeded" },
      },
    }]} requestStop={vi.fn()} />);
    const admission = screen.getByRole("heading", { name: "Admission" }).closest("section")!;
    expect(within(admission).getByText("Allowed")).toBeVisible();
    const token = screen.getByRole("region", { name: "Run token" });
    expect(within(token).getByText("issues.read")).toBeVisible();
    expect(within(token).getAllByText("Not recorded").length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText("issues.read", { selector: "strong" })).toBeVisible();
    expect(screen.getByText("Allowed", { selector: "span" })).toBeVisible();
    expect(screen.getByText("The tool is in the run envelope.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Held" })).toHaveAttribute("href", "/held-runs/run-one");
    expect(screen.getByText("No outputs recorded.")).toBeVisible();
    expect(screen.getByText("No artifact access requests recorded.")).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Stop run" })).toBeNull();
  });

  it("shows held tool calls once in plain language and omits private output references", () => {
    render(<RunDetailView detail={{
      ...run,
      canStop: false,
      connections: [],
      result: "notExecuted",
      admission: { decision: "held" },
      runToken: {},
      approvals: [],
      outputs: [{ name: "summary", mediaType: "text/plain" }],
      artifactAccessRequests: [],
    }} events={[{
      eventId: "event-held",
      sequence: 1,
      eventType: "toolCall",
      occurredAt: "2026-12-12T04:00:01.000Z",
      toolCall: {
        toolName: "issues.read",
        decision: { effect: "ask", reason: "This call needs approval." },
        outcome: { status: "notExecuted" },
      },
    }]} />);

    expect(screen.getAllByText("Needs approval")).toHaveLength(1);
    expect(screen.queryByText("This call needs approval.")).toBeNull();
    expect(screen.getAllByText(/Not executed/u)).toHaveLength(2);
    expect(screen.getByText("summary")).toBeVisible();
    expect(screen.getByText("text/plain")).toBeVisible();
    expect(document.body.textContent).not.toContain("artifact://");
  });

  it("shows stopping and revoked only from the neutral stop record, with usable links", () => {
    const detail = {
      ...run,
      canStop: false,
      connections: [{ id: "connection-one" }],
      stop: {
        state: "stopping",
        requestedBy: { id: "person-one" },
        reason: "No longer needed.",
        requestedAt: "2026-12-12T10:01:00.000Z",
      },
      admission: { decision: "allowed" },
      runToken: {},
      approvals: [],
      outputs: [],
      artifactAccessRequests: [],
    };
    const { rerender } = render(<RunDetailView detail={detail} events={[]} />);

    expect(screen.getByText("Stopping")).toBeVisible();
    expect(screen.queryByText("Revoked")).toBeNull();
    expect(screen.getByText("person-one")).toBeVisible();
    expect(screen.getByText("No longer needed.")).toBeVisible();
    expect(screen.getByRole("link", { name: "agent-one" })).toHaveAttribute("href", "/agents/agent-one");
    expect(screen.getByRole("link", { name: "backend-one" })).toHaveAttribute("href", "/backends/backend-one");
    expect(screen.getByRole("link", { name: "connection-one" })).toHaveAttribute(
      "href",
      "/connections?backend=backend-one",
    );

    rerender(<RunDetailView detail={{ ...detail, stop: { ...detail.stop, state: "revoked" } }} events={[]} />);
    expect(screen.getByText("Revoked")).toBeVisible();
  });
});

describe("RunDetailView, as the Run page a test run opens", () => {
  const detail = {
    ...run,
    status: "running",
    canStop: true,
    connections: [],
    admission: { decision: "allowed" },
    runToken: { tools: ["getIssue"], expiresAt: "2026-12-12T10:15:00.000Z" },
    approvals: [],
    outputs: [],
    artifactAccessRequests: [],
  };
  const usage = (eventId: string, amount: number) => ({
    eventId,
    sequence: 1,
    eventType: "modelUsage",
    occurredAt: "2026-12-12T10:00:01.000Z",
    modelUsage: { model: "example-model", cost: { amount, currency: "USD" } },
  });
  const call = (eventId: string, toolName: string, effect: string, reason: string) => ({
    eventId,
    sequence: 2,
    eventType: "toolCall",
    occurredAt: "2026-12-12T10:00:02.000Z",
    toolCall: { toolName, decision: { effect, reason }, outcome: { status: effect === "allow" ? "succeeded" : "notExecuted" } },
  });

  it("shows the status as a chip, the grant, the spend and each tool call's result", () => {
    render(<RunDetailView detail={detail} events={[
      usage("usage-one", 0.01),
      usage("usage-two", 0.02),
      call("call-one", "getIssue", "allow", "The tool is in the run envelope."),
      call("call-two", "searchIssues", "deny", "Not in this run's tools."),
    ]} />);

    expect(screen.getByTestId("run-status")).toHaveTextContent("Running");
    const facts = screen.getByRole("group", { name: "Run facts" });
    expect(within(facts).getByText(/^Tools: getIssue · expires /u)).toBeVisible();
    expect(within(facts).getByText("0.03 USD")).toBeVisible();
    const calls = screen.getByRole("table", { name: "Tool calls" });
    expect(within(calls).getByText("getIssue")).toBeVisible();
    expect(within(calls).getByText("Allowed")).toBeVisible();
    expect(within(calls).getByText("searchIssues")).toBeVisible();
    expect(within(calls).getByText("Refused")).toBeVisible();
    expect(within(calls).getByText("Not in this run's tools.")).toBeVisible();
  });

  it("names a finished run Done and says plainly when nothing was spent or granted", () => {
    render(<RunDetailView detail={{ ...detail, status: "completed", canStop: false, runToken: { tools: [] } }} events={[]} />);
    expect(screen.getByTestId("run-status")).toHaveTextContent("Done");
    const facts = screen.getByRole("group", { name: "Run facts" });
    expect(within(facts).getByText("No tools")).toBeVisible();
    expect(within(facts).getByText("No spend recorded")).toBeVisible();
    expect(screen.getByText("No tool calls yet")).toBeVisible();
  });
});

describe("PendingTestRunView", () => {
  it("shows the safe request status while the same-ID run is not materialized", () => {
    render(<PendingTestRunView request={{
      requestId: "run-request-1",
      agentId: "agent-one",
      phase: "Pending",
      expiresAt: "2026-12-12T04:01:00.000Z",
    }} />);

    expect(screen.getByRole("heading", { name: "Run" })).toBeVisible();
    expect(screen.getByText("Waiting for the backend…")).toBeVisible();
    expect(screen.getByText("Pending")).toBeVisible();
    expect(screen.getByText("run-request-1")).toBeVisible();
  });
});
