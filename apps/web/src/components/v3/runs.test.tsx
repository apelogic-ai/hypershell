import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { RunDetailView, RunListView } from "./runs";

const run = {
  runId: "run-one",
  agentId: "agent-one",
  backendId: "backend-one",
  startedBy: { kind: "service", id: "service-one" },
  status: "Running",
  startedAt: "2026-12-12T04:00:00.000Z",
};

describe("RunListView", () => {
  it("shows every requested column and the four filters", () => {
    render(<RunListView items={[run]} filters={{ agent: "agent-one" }} />);
    const table = screen.getByRole("table", { name: "Runs" });
    for (const heading of ["Run", "Agent", "Backend", "Started by", "Harness", "Status", "Result", "Started"]) {
      expect(within(table).getByRole("columnheader", { name: heading })).toBeVisible();
    }
    for (const label of ["Agent", "Backend", "Status", "Person or service"]) {
      expect(screen.getByRole("textbox", { name: label })).toBeVisible();
    }
    expect(screen.getByRole("link", { name: "run-one" })).toHaveAttribute("href", "/runs/run-one");
    expect(screen.getAllByText("Not recorded")).toHaveLength(2);
  });
});

describe("RunDetailView", () => {
  it("shows the admission, recorded token fields and per-tool verdicts in plain language", () => {
    render(<RunDetailView detail={{
      ...run,
      admission: { decision: "allowed" },
      runToken: { runId: "run-one", envelope: "service-one", tools: ["issues.read"] },
      approvals: [{ state: "held", href: "/held-runs/run-one" }],
      outputs: [],
      artifactAccessRequests: [],
    }} events={[{
      apiVersion: "v0",
      kind: "RunEvent",
      eventId: "event-one",
      sequence: 1,
      eventType: "toolCall",
      runRef: { id: "run-one" },
      attemptId: "attempt-one",
      occurredAt: "2026-12-12T04:00:01.000Z",
      payload: {
        callId: "call-one",
        toolName: "issues.read",
        decision: { effect: "allow", reason: "The tool is in the run envelope." },
        outcome: { status: "succeeded" },
      },
    }]} />);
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
  });
});
