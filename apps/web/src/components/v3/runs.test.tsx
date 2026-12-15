import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PENDING_REFRESH_MS, PendingTestRunView, RunDetailView, RunListView } from "./runs";

const navigation = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));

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
    expect(screen.getByText("Another person")).toBeVisible();
    expect(screen.queryByText("person-one")).toBeNull();
  });

  it("names who started each run, the viewer included, and never shows a person's identifier", () => {
    const { container } = render(<RunListView
      items={[
        { ...run, runId: "run-named", startedBy: { kind: "person", id: "person-two", name: "Sam Example" } },
        { ...run, runId: "run-unnamed", startedBy: { kind: "person", id: "person-three" } },
        { ...run, runId: "run-mine", startedBy: { kind: "person", id: "person-one" } },
        { ...run, runId: "run-service", startedBy: { kind: "service", id: "release-bot" } },
      ]}
      filters={{}}
      viewer={{ id: "person-one", name: "Alex Example" }}
    />);

    for (const label of ["Sam Example", "Another person", "Alex Example", "release-bot"]) {
      expect(screen.getByText(label)).toBeVisible();
    }
    for (const id of ["person-one", "person-two", "person-three"]) {
      expect(container.innerHTML).not.toContain(id);
    }
  });
});

const detailOf = (overrides: Record<string, unknown> = {}) => ({
  ...run,
  canStop: false,
  connections: [],
  admission: { decision: "allowed" },
  runToken: {},
  approvals: [],
  outputs: [],
  artifactAccessRequests: [],
  ...overrides,
}) as Parameters<typeof RunDetailView>[0]["detail"];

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

describe("RunDetailView", () => {
  it("titles the page with the run and its status, and shows compact facts, the grant, the spend and the tool calls", () => {
    render(<RunDetailView
      detail={detailOf({ status: "running", runToken: { tools: ["getIssue"], expiresAt: "2026-12-12T10:15:00.000Z" } })}
      events={[
        usage("usage-one", 0.01),
        usage("usage-two", 0.02),
        call("call-one", "getIssue", "allow", "The tool is in the run envelope."),
        call("call-two", "searchIssues", "deny", "Not in this run's tools."),
      ]}
    />);

    expect(screen.getByRole("heading", { level: 1, name: "run-one" })).toBeVisible();
    expect(screen.getByTestId("run-status")).toHaveTextContent("Running");
    expect(screen.getByRole("link", { name: "← Runs" })).toHaveAttribute("href", "/runs");
    const facts = screen.getByRole("group", { name: "Run facts" });
    expect(within(facts).getByRole("link", { name: "agent-one" })).toHaveAttribute("href", "/agents/agent-one");
    expect(within(facts).getByText(/^Tools: getIssue · expires /u)).toBeVisible();
    expect(within(facts).getByText("0.03 USD")).toBeVisible();
    const calls = screen.getByRole("table", { name: "Tool calls" });
    expect(within(calls).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["Tool call", "Result"]);
    expect(within(calls).getByText("Allowed")).toBeVisible();
    expect(within(calls).getByText("Refused")).toBeVisible();
    expect(within(calls).getByText("Not in this run's tools.")).toBeVisible();
  });

  it("leaves out what wasn't recorded and keeps the rest under Details", () => {
    render(<RunDetailView detail={detailOf({ status: "completed", roleRef: undefined, runToken: {} })} events={[]} />);

    expect(screen.getByTestId("run-status")).toHaveTextContent("Done");
    expect(screen.queryByText("Not recorded")).toBeNull();
    const facts = screen.getByRole("group", { name: "Run facts" });
    for (const missing of ["Role", "Grant", "Result"]) expect(within(facts).queryByText(missing)).toBeNull();
    expect(within(facts).getByText("No spend recorded")).toBeVisible();
    expect(screen.getByText("No tool calls yet")).toBeVisible();
    for (const empty of ["Approvals", "Outputs", "Connections", "Artifact access requests"]) {
      expect(screen.queryByRole("heading", { name: empty })).toBeNull();
    }
    const details = screen.getByText("Details").closest("details")!;
    expect(details.open).toBe(false);
    expect(within(details).getByRole("heading", { name: "Admission" })).toBeInTheDocument();
    expect(within(details).queryByRole("region", { name: "Run token" })).toBeNull();
  });

  it("names the viewer and leads back to the agent when the run came from its test run", () => {
    render(<RunDetailView
      detail={detailOf({ startedBy: { kind: "person", id: "person-one" } })}
      events={[]}
      context={{
        viewer: { id: "person-one", name: "Alex Example" },
        testRun: { agentName: "Review agent", entries: ["Example entry"] },
      }}
    />);

    expect(screen.getByRole("link", { name: "← Review agent" })).toHaveAttribute("href", "/agents/agent-one");
    const facts = screen.getByRole("group", { name: "Run facts" });
    expect(within(facts).getByRole("link", { name: "Review agent" })).toBeVisible();
    expect(within(facts).getByText("Alex Example · test run")).toBeVisible();
    expect(within(facts).getByText("Example entry")).toBeVisible();
    expect(screen.queryByText("person-one")).toBeNull();
  });

  it("never shows another person's raw identifier as who started a run", () => {
    render(<RunDetailView
      detail={detailOf({ startedBy: { kind: "person", id: "person-two" } })}
      events={[]}
      context={{ viewer: { id: "person-one", name: "Alex Example" } }}
    />);
    expect(within(screen.getByRole("group", { name: "Run facts" })).getByText("Another person")).toBeVisible();
    expect(screen.queryByText("person-two")).toBeNull();
  });

  it("names another person who started a run by their recorded name", () => {
    render(<RunDetailView
      detail={detailOf({ startedBy: { kind: "person", id: "person-two", name: "Sam Example" } })}
      events={[]}
      context={{ viewer: { id: "person-one", name: "Alex Example" } }}
    />);
    expect(within(screen.getByRole("group", { name: "Run facts" })).getByText("Sam Example")).toBeVisible();
    expect(screen.queryByText("person-two")).toBeNull();
  });

  it("shows held tool calls once in plain language and omits private output references", () => {
    render(<RunDetailView
      detail={detailOf({ result: "notExecuted", admission: { decision: "held" }, outputs: [{ name: "summary", mediaType: "text/plain" }] })}
      events={[{
        eventId: "event-held",
        sequence: 1,
        eventType: "toolCall",
        occurredAt: "2026-12-12T04:00:01.000Z",
        toolCall: {
          toolName: "issues.read",
          decision: { effect: "ask", reason: "This call needs approval." },
          outcome: { status: "notExecuted" },
        },
      }]}
    />);

    expect(screen.getAllByText("Needs approval")).toHaveLength(1);
    expect(screen.queryByText("This call needs approval.")).toBeNull();
    expect(screen.getAllByText(/Not executed/u)).toHaveLength(2);
    // Output names alone read as an empty answer, so they sit under Details until the answer itself is shown.
    const details = screen.getByText("Details").closest("details")!;
    expect(within(details).getByText("summary")).toBeInTheDocument();
    expect(within(details).getByText("text/plain")).toBeInTheDocument();
    expect(screen.getByText("summary")).not.toBeVisible();
    expect(document.body.textContent).not.toContain("artifact://");
  });

  it("shows stopping and revoked only from the neutral stop record, with usable links", () => {
    const detail = detailOf({
      connections: [{ id: "connection-one" }],
      approvals: [{ state: "held", runId: "run-one" }],
      stop: {
        state: "stopping",
        requestedBy: { id: "person-one" },
        reason: "No longer needed.",
        requestedAt: "2026-12-12T10:01:00.000Z",
      },
    });
    const { rerender } = render(<RunDetailView detail={detail} events={[]} />);

    expect(screen.getByTestId("run-status")).toHaveTextContent("Stopping");
    expect(screen.queryByText("Revoked")).toBeNull();
    expect(screen.getByText("No longer needed.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Held" })).toHaveAttribute("href", "/held-runs/run-one");
    const details = screen.getByText("Details").closest("details")!;
    expect(within(details).getByRole("link", { name: "backend-one" })).toHaveAttribute("href", "/backends/backend-one");
    expect(within(details).getByRole("link", { name: "connection-one" })).toHaveAttribute(
      "href",
      "/connections?backend=backend-one",
    );

    rerender(<RunDetailView detail={{ ...detail, stop: { ...detail.stop!, state: "revoked" } }} events={[]} />);
    expect(screen.getByTestId("run-status")).toHaveTextContent("Revoked");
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

describe("RunDetailView, for a run that came from a test run", () => {
  it("shows the prompt, the spend against its cap and the tools it was granted", () => {
    render(<RunDetailView detail={{
      ...run,
      status: "completed",
      canStop: false,
      connections: [],
      admission: { decision: "allowed" },
      runToken: {},
      testRun: {
        prompt: "Summarize the open issues assigned to me.",
        tools: ["getIssue"],
        spendCap: { amount: "1.00", currency: "USD" },
        expiresAt: "2026-12-12T10:15:00.000Z",
      },
      approvals: [],
      outputs: [],
      artifactAccessRequests: [],
    }} events={[{
      eventId: "usage-one",
      sequence: 1,
      eventType: "modelUsage",
      occurredAt: "2026-12-12T10:00:01.000Z",
      modelUsage: { model: "example-model", cost: { amount: 0.03, currency: "USD" } },
    }]} />);

    expect(screen.getByRole("region", { name: "Prompt" })).toHaveTextContent("Summarize the open issues assigned to me.");
    const facts = screen.getByRole("group", { name: "Run facts" });
    expect(within(facts).getByText("0.03 of 1.00 USD")).toBeVisible();
    expect(within(facts).getByText(/^Tools: getIssue · expires /u)).toBeVisible();
  });

  it("says when a prompt-only test run was granted no tools and nothing was spent", () => {
    render(<RunDetailView detail={{
      ...run,
      canStop: false,
      connections: [],
      admission: { decision: "allowed" },
      runToken: {},
      testRun: { prompt: "Say hello.", tools: [], spendCap: { amount: "0.50", currency: "EUR" } },
      approvals: [],
      outputs: [],
      artifactAccessRequests: [],
    }} events={[]} />);
    const facts = screen.getByRole("group", { name: "Run facts" });
    expect(within(facts).getByText("No tools")).toBeVisible();
    expect(within(facts).getByText("0 of 0.50 EUR")).toBeVisible();
  });
});

describe("the answer on a test run's page", () => {
  const testRun = { prompt: "Summarize.", tools: [], spendCap: { amount: "1.00", currency: "USD" } };
  const part = (sequence: number, text: string, partNumber: number, parts: number) => ({
    eventId: `answer-${sequence}`,
    sequence,
    eventType: "answer",
    occurredAt: "2026-12-12T10:00:03.000Z",
    answer: { text, part: partNumber, parts },
  });
  const answerCard = () => screen.getByRole("region", { name: "Answer" });

  it("joins the parts in order and shows the answer exactly", () => {
    render(<RunDetailView detail={detailOf({ status: "completed", testRun })} events={[
      part(2, "  • two", 2, 2),
      part(1, "You have 2 items:\n", 1, 2),
    ]} />);
    expect(answerCard().querySelector("p")!.textContent).toBe("You have 2 items:\n  • two");
  });

  it("says the answer is incomplete when a part is missing or repeated, never joining a guess", () => {
    for (const events of [
      [part(1, "first", 1, 2)],
      [part(1, "first", 1, 2), part(2, "again", 1, 2)],
      [part(1, "first", 1, 2), part(2, "other count", 2, 3)],
    ]) {
      const { unmount } = render(<RunDetailView detail={detailOf({ status: "completed", testRun })} events={events} />);
      expect(answerCard()).toHaveTextContent("The answer is incomplete.");
      expect(answerCard()).not.toHaveTextContent("first");
      unmount();
    }
  });

  it("says plainly what happened when there is no answer yet", () => {
    for (const [overrides, text] of [
      [{ status: "running" }, "Waiting for the agent…"],
      [{ status: "running", stop: { state: "stopping", requestedBy: { id: "p" }, reason: "r", requestedAt: "2026-12-12T10:01:00.000Z" } }, "Stopping: waiting for the backend to confirm…"],
      [{ status: "running", stop: { state: "revoked", requestedBy: { id: "p" }, reason: "r", requestedAt: "2026-12-12T10:01:00.000Z" } }, "Stopped before an answer. Later tool calls are refused."],
      [{ status: "completed" }, "No answer recorded."],
    ] as const) {
      const { unmount } = render(<RunDetailView detail={detailOf({ ...overrides, testRun })} events={[]} />);
      expect(answerCard()).toHaveTextContent(text);
      unmount();
    }
  });

  it("shows no answer card for a run that is not a test run", () => {
    render(<RunDetailView detail={detailOf({ status: "completed" })} events={[]} />);
    expect(screen.queryByRole("region", { name: "Answer" })).toBeNull();
  });
});

describe("tool calls the gateway reported", () => {
  const gatewayCall = (sequence: number, toolName: string, effect: string, status: string) => ({
    eventId: `gateway-call-${sequence}`,
    sequence,
    eventType: "toolCall",
    occurredAt: "2026-12-12T10:00:02.000Z",
    toolCall: {
      toolName,
      source: "gateway",
      decision: { effect, reason: effect === "allow" ? "The tool is in the run's tools." : "Not in this run's tools." },
      outcome: { status },
    },
  });

  it("lists the gateway's verdicts once, in place of the agent's own reports of the same calls", () => {
    render(<RunDetailView detail={detailOf({ status: "completed" })} events={[
      call("runtime-call", "getIssue", "allow", "The tool is in the run envelope."),
      gatewayCall(3, "getIssue", "allow", "forwarded"),
      gatewayCall(4, "deleteIssue", "deny", "notExecuted"),
    ]} />);

    const calls = screen.getByRole("table", { name: "Tool calls" });
    expect(within(calls).getAllByRole("row")).toHaveLength(3);
    expect(within(calls).queryByText("The tool is in the run envelope.")).toBeNull();
    expect(within(calls).getByText(/Outcome: Forwarded/u)).toBeVisible();
    expect(within(calls).getByText("deleteIssue")).toBeVisible();
    expect(within(calls).getByText("Refused")).toBeVisible();
  });

  it("keeps the agent's own reports when the gateway reported none", () => {
    render(<RunDetailView detail={detailOf({ status: "completed" })} events={[
      call("runtime-call", "getIssue", "allow", "The tool is in the run envelope."),
    ]} />);
    expect(within(screen.getByRole("table", { name: "Tool calls" })).getByText("The tool is in the run envelope.")).toBeVisible();
  });
});

describe("a run's live status", () => {
  it("refreshes a running run's page until it ends", () => {
    vi.useFakeTimers();
    try {
      const running = detailOf({ status: "Running" });
      const { rerender } = render(<RunDetailView detail={running} events={[]} />);
      vi.advanceTimersByTime(PENDING_REFRESH_MS * 2);
      expect(navigation.refresh).toHaveBeenCalledTimes(2);
      navigation.refresh.mockClear();
      for (const status of ["Completed", "Failed", "Refused", "Lost"]) {
        rerender(<RunDetailView detail={detailOf({ status })} events={[]} />);
        vi.advanceTimersByTime(PENDING_REFRESH_MS * 2);
      }
      expect(navigation.refresh).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the run list's live status", () => {
  it("refreshes while any listed run hasn't ended, and not once all have", () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(<RunListView items={[run, { ...run, runId: "request-two", status: "Pending" }]} filters={{}} />);
      vi.advanceTimersByTime(PENDING_REFRESH_MS);
      expect(navigation.refresh).toHaveBeenCalledTimes(1);
      navigation.refresh.mockClear();
      rerender(<RunListView items={[{ ...run, status: "Completed" }, { ...run, runId: "request-two", status: "Failed" },
        { ...run, runId: "run-three", status: "Lost" }]} filters={{}} />);
      vi.advanceTimersByTime(PENDING_REFRESH_MS * 2);
      expect(navigation.refresh).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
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

    // The same form as a started run's page: one fact per row, never a grid of cells.
    expect(screen.getByRole("heading", { name: "run-request-1" })).toBeVisible();
    const facts = screen.getByRole("group", { name: "Run facts" });
    expect(facts.tagName).toBe("DL");
    expect([...facts.querySelectorAll("dt")].map((term) => term.textContent)).toEqual(["Agent", "Status", "Expires"]);
    expect(within(facts).getByText("Pending")).toBeVisible();
    expect(document.body).not.toHaveTextContent(/Refresh this page|Waiting for the backend/u);
  });

  it("refreshes itself while the run hasn't started, and stops once it fails", () => {
    vi.useFakeTimers();
    try {
      const request = { requestId: "run-request-1", agentId: "agent-one", phase: "Pending", expiresAt: "2026-12-12T04:01:00.000Z" };
      const { rerender } = render(<PendingTestRunView request={request} />);
      vi.advanceTimersByTime(PENDING_REFRESH_MS * 2);
      expect(navigation.refresh).toHaveBeenCalledTimes(2);
      navigation.refresh.mockClear();
      rerender(<PendingTestRunView request={{ ...request, phase: "Failed", failureReason: "The backend could not prepare this run." }} />);
      vi.advanceTimersByTime(PENDING_REFRESH_MS * 2);
      expect(navigation.refresh).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
