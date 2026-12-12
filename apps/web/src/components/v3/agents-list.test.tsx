import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import type { AgentRow } from "@/lib/onboarding.ts";
import { AgentsList } from "./agents-list";

const now = Date.parse("2026-12-12T12:00:00Z");
const rows: AgentRow[] = [{
  id: "agent-one",
  name: "Support agent",
  kind: "Runtime",
  backend: { id: "backend-one", type: "cloud", name: "Production" },
  assurance: "Attested",
  identityNote: "Identity reported by the backend.",
  status: "READY",
  instances: { status: "supported", count: 2 },
  governanceState: "enforced",
  governance: "Enforced",
  findingCount: 0,
  lastSeenAt: "2026-12-12T11:55:00Z",
}, {
  id: "review-agent",
  name: "Review agent",
  kind: "Registered agent",
  backend: { id: "backend-two", type: "workstation", name: "Development" },
  assurance: "Vouched",
  identityNote: "Shares a launcher identity.",
  status: undefined,
  instances: undefined,
  governanceState: "bypass",
  governance: "Bypass",
  findingCount: 2,
  lastSeenAt: undefined,
}];

describe("AgentsList", () => {
  it("shows the approved columns with backend-reported facts", () => {
    render(<AgentsList rows={rows} now={now} />);
    expect(screen.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Agent", "Backend", "Identity", "Instances", "Governance", "Findings", "Last seen",
    ]);
    const support = screen.getAllByRole("row").find((row) => within(row).queryByRole("link", { name: "Support agent" }));
    expect(support).toBeDefined();
    expect(within(support!).getByText("Runtime · Ready")).toBeVisible();
    expect(within(support!).getByText("Production")).toBeVisible();
    expect(within(support!).getByText("cloud")).toBeVisible();
    expect(within(support!).getByText("Attested")).toBeVisible();
    expect(within(support!).getByText("2 active")).toBeVisible();
    expect(within(support!).getByText("Enforced")).toBeVisible();
    expect(within(support!).getByText("None")).toBeVisible();
    expect(within(support!).getByText("5 min ago")).toBeVisible();
    const review = screen.getAllByRole("row").find((row) => within(row).queryByRole("link", { name: "Review agent" }));
    expect(review).toBeDefined();
    expect(within(review!).getByText("Not reported")).toBeVisible();
    expect(within(review!).getByText("Never seen")).toBeVisible();
  });

  it("searches names, IDs and backends and filters by reported backend and governance values", async () => {
    const user = userEvent.setup();
    render(<AgentsList rows={rows} now={now} />);
    await user.type(screen.getByRole("searchbox", { name: "Search agents" }), "backend-two");
    expect(screen.queryByRole("link", { name: "Support agent" })).toBeNull();
    expect(screen.getByRole("link", { name: "Review agent" })).toBeVisible();

    await user.clear(screen.getByRole("searchbox", { name: "Search agents" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Backend" }), "cloud");
    expect(screen.getByRole("link", { name: "Support agent" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Review agent" })).toBeNull();

    await user.selectOptions(screen.getByRole("combobox", { name: "Backend" }), "all");
    await user.selectOptions(screen.getByRole("combobox", { name: "Governance" }), "bypass");
    expect(screen.queryByRole("link", { name: "Support agent" })).toBeNull();
    expect(screen.getByRole("link", { name: "Review agent" })).toBeVisible();
  });
});
