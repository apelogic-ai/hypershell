import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { NotificationsProvider } from "@/components/notifications.tsx";
import type { NeutralFinding } from "@/lib/backend-detail.ts";

import { FindingFix } from "./finding-fix.tsx";

const finding: NeutralFinding = {
  code: "start_not_governed",
  severity: "medium",
  state: "open",
  summary: "Starts can't be restricted.",
  capability: "admission",
  nodeIds: ["agent"],
  fix: "Restrict starts.",
  evidence: {},
  fixDetail: {
    actor: { kind: "customer", text: "Needs an IAM change in account one. HyperShell can't make it." },
    before: "Changes who can start the agent.",
    playbook: [
      { kind: "cli", title: "See who can start it", text: "tool list-starters --agent one" },
      { kind: "console", title: "See who can start it", text: "Open the simulator and pick each role." },
      { kind: "policy", title: "Deny other starts", text: "{\"Effect\": \"Deny\"}" },
      { kind: "future-kind", title: "Deny other starts", text: "future text" },
    ],
    verify: { kind: "cli", text: "tool show-policy --agent one" },
    undo: { kind: "cli", text: "tool remove-policy --agent one" },
  },
};

function show(shown: NeutralFinding, scan?: React.ReactNode) {
  return render(<NotificationsProvider><FindingFix finding={shown} scan={scan} /></NotificationsProvider>);
}

describe("FindingFix", () => {
  it("says who acts, what to know first, each step with its forms, the check and a collapsed undo", () => {
    show(finding, <button type="button">Scan now</button>);

    const card = screen.getByRole("article", { name: "Starts can't be restricted." });
    expect(within(card).getByText("Medium")).toBeVisible();
    expect(within(card).getByText("Needs an IAM change in account one. HyperShell can't make it.")).toBeVisible();
    expect(within(card).getByText("Before you start")).toBeVisible();
    expect(within(card).getByText("Changes who can start the agent.")).toBeVisible();

    const steps = within(card).getByRole("list", { name: "Steps" });
    expect(steps.tagName).toBe("OL");
    expect(steps).toHaveClass("list-decimal");
    const items = within(steps).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByText("See who can start it")).toBeVisible();
    expect(within(items[0]!).getByRole("tab", { name: "CLI" })).toHaveAttribute("aria-selected", "true");
    expect(within(items[0]!).getByText("tool list-starters --agent one")).toBeVisible();
    expect(within(items[0]!).getByRole("button", { name: "Copy command" })).toBeVisible();

    fireEvent.click(within(items[0]!).getByRole("tab", { name: "Console" }));
    expect(within(items[0]!).getByText("Open the simulator and pick each role.")).toBeVisible();
    expect(within(items[0]!).queryByText("tool list-starters --agent one")).toBeNull();
    expect(within(items[0]!).queryByRole("button", { name: "Copy command" })).toBeNull();

    expect(within(items[1]!).getByRole("tab", { name: "Policy" })).toBeVisible();
    expect(within(items[1]!).getByRole("tab", { name: "future-kind" })).toBeVisible();

    expect(within(card).getByText("Check")).toBeVisible();
    expect(within(card).getByText("tool show-policy --agent one")).toBeVisible();
    const undo = within(card).getByText("Undo").closest("details");
    expect(undo).not.toHaveAttribute("open");
    expect(within(card).getByRole("button", { name: "Scan now" })).toBeVisible();
    expect(card).toHaveTextContent("Then Scan now. The finding closes when it's fixed.");
  });

  it("copies a step's text with an icon button that shows Copied", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    show(finding);

    const steps = screen.getByRole("list", { name: "Steps" });
    await act(async () => {
      fireEvent.click(within(steps).getAllByRole("button", { name: "Copy command" })[0]!);
    });

    expect(writeText).toHaveBeenCalledWith("tool list-starters --agent one");
    expect(within(steps).getByRole("button", { name: "Copied" })).toBeVisible();
  });

  it("shows only the one-line fix when the backend sends no playbook", () => {
    const { fixDetail: _unused, ...older } = finding;
    show(older);

    expect(screen.getByText("Restrict starts.")).toBeVisible();
    expect(screen.queryByRole("list", { name: "Steps" })).toBeNull();
    expect(screen.queryByText("Before you start")).toBeNull();
  });

  it("renders markup in a step as text, never as page content", () => {
    show({
      ...finding,
      fixDetail: {
        ...finding.fixDetail!,
        playbook: [{ kind: "cli", title: "<b>Bold</b>", text: "<script>window.hacked = true</script>" }],
      },
    });

    expect(screen.getByText("<script>window.hacked = true</script>")).toBeVisible();
    expect(screen.getByText("<b>Bold</b>")).toBeVisible();
    expect(document.querySelector("script")).toBeNull();
    expect(screen.getByRole("list", { name: "Steps" }).querySelector("b b")).toBeNull();
  });

  it("asks for another scan in words when no scan button is offered", () => {
    show(finding);

    expect(screen.queryByRole("button", { name: "Scan now" })).toBeNull();
    expect(screen.getByText("Then scan the backend again. The finding closes when it's fixed.")).toBeVisible();
  });
});
