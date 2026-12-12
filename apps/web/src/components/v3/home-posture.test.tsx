import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { FleetPosture, RunAttention } from "@/lib/home-posture.ts";

import { FleetPostureView, RecentRunAttention } from "./home-posture.tsx";

const now = Date.parse("2026-12-12T10:00:00Z");
const posture: FleetPosture = {
  backends: [
    {
      id: "backend-a",
      name: "Production",
      type: "agentcore",
      lastHeartbeatAt: "2026-12-12T09:59:48Z",
      lastScanAt: "2026-12-12T09:58:00Z",
      paths: { governed: 4, gaps: 2, unknown: 1 },
    },
    {
      id: "backend-b",
      name: "Private cluster",
      type: "openshell",
      graphMessage: "Graph not reported. This Governor has not reported a neutral graph yet.",
    },
  ],
  openFindings: [
    { backendId: "backend-a", summary: "Tool calls are audit only.", severity: "high", state: "open", resource: "Support agent", href: "/agents/support" },
    { backendId: "backend-a", summary: "A setting no longer matches.", severity: "unknown", state: "open", resource: "Production", href: "/backends/backend-a?tab=findings" },
  ],
  findingSeverityCounts: [{ severity: "high", count: 1 }, { severity: "unknown", count: 1 }],
  unknownStateFindings: [
    { backendId: "backend-a", summary: "Lifecycle state was not reported.", severity: "critical", resource: "Triage agent", href: "/agents/triage" },
    { backendId: "backend-a", summary: "A future lifecycle state was reported.", severity: "low", state: "needsReview", resource: "Triage agent", href: "/agents/triage" },
  ],
  agentsWithGaps: [
    { backendId: "backend-a", id: "agent:support", name: "Support agent", href: "/agents/support", findingCount: 2, severity: "high" },
  ],
};

describe("Home posture", () => {
  it("shows backend reporting facts and never turns a missing graph into zero gaps", () => {
    render(<FleetPostureView posture={posture} now={now} />);

    const table = screen.getByRole("table", { name: "Backend posture" });
    const production = within(table).getByRole("row", { name: /Production/u });
    expect(within(production).getByRole("link", { name: "Production" })).toHaveAttribute("href", "/backends/backend-a");
    expect(production).toHaveTextContent("12 s ago");
    expect(production).toHaveTextContent("4 governed · 2 gaps · 1 unknown");

    const absent = within(table).getByRole("row", { name: /Private cluster/u });
    expect(absent).toHaveTextContent("Never reported");
    expect(absent).toHaveTextContent("Not yet");
    expect(absent).toHaveTextContent("Graph not reported");
    expect(absent).not.toHaveTextContent("0 gaps");
  });

  it("lists only open findings by severity and keeps missing lifecycle state separate", () => {
    render(<FleetPostureView posture={posture} now={now} />);

    const open = screen.getByRole("table", { name: "Open findings" });
    expect(screen.getByLabelText("Open findings by severity")).toHaveTextContent("High 1Unknown 1");
    expect(within(open).getByRole("link", { name: "Support agent" })).toHaveAttribute("href", "/agents/support");
    expect(within(open).getByRole("link", { name: "Production" })).toHaveAttribute("href", "/backends/backend-a?tab=findings");
    expect(within(open).getByText("High")).toHaveClass("bg-red-50");
    expect(within(open).getByText("Unknown")).toHaveClass("bg-mute");
    expect(within(open).queryByText("Lifecycle state was not reported.")).toBeNull();

    const unknown = screen.getByRole("table", { name: "Findings with state not reported" });
    expect(within(unknown).getByText("Lifecycle state was not reported.")).toBeVisible();
    expect(within(unknown).getByText("State not reported")).toBeVisible();
    expect(within(unknown).getByText("Needs review")).toBeVisible();
  });

  it("shows the top agents named by open findings with a route to the full list", () => {
    render(<FleetPostureView posture={posture} now={now} />);

    const table = screen.getByRole("table", { name: "Agents with gaps" });
    expect(within(table).getByRole("link", { name: "Support agent" })).toHaveAttribute("href", "/agents/support");
    expect(within(table).getByText("2 open findings")).toBeVisible();
    expect(screen.getByRole("link", { name: "View all agents" })).toHaveAttribute("href", "/agents");
  });

  it("shows honest empty states", () => {
    render(<FleetPostureView posture={{ backends: [], openFindings: [], findingSeverityCounts: [], unknownStateFindings: [], agentsWithGaps: [] }} now={now} />);

    expect(screen.getByText("No backends registered.")).toBeVisible();
    expect(screen.getByText("No open findings reported.")).toBeVisible();
    expect(screen.getByText("No agents with open findings reported.")).toBeVisible();
  });
});

describe("RecentRunAttention", () => {
  it("links held runs to approval and refused runs to their detail", () => {
    const items: RunAttention[] = [
      { runId: "run-held", agentId: "agent-one", backendId: "backend-a", startedAt: "2026-12-12T09:58:00Z", kind: "held", href: "/held-runs/run-held" },
      { runId: "run-refused", agentId: "agent-two", backendId: "backend-a", startedAt: "2026-12-12T09:57:00Z", kind: "refused", href: "/runs/run-refused" },
    ];
    render(<RecentRunAttention items={items} />);

    expect(screen.getByRole("link", { name: "run-held" })).toHaveAttribute("href", "/held-runs/run-held");
    expect(screen.getByRole("link", { name: "run-refused" })).toHaveAttribute("href", "/runs/run-refused");
    expect(screen.getByText("Held")).toBeVisible();
    expect(screen.getByText("Refused")).toBeVisible();
    expect(screen.getByRole("link", { name: "View all runs" })).toHaveAttribute("href", "/runs");
  });

  it("says when there are no recent refusals or held runs", () => {
    render(<RecentRunAttention items={[]} />);
    expect(screen.getByText("No recent refusals or held runs.")).toBeVisible();
  });
});
