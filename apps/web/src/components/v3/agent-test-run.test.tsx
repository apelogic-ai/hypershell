import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import { NotificationsProvider } from "@/components/notifications.tsx";
import { AgentTestRun } from "./agent-test-run.tsx";

function renderTestRun(props: ComponentProps<typeof AgentTestRun>) {
  return render(<NotificationsProvider><AgentTestRun {...props} /></NotificationsProvider>);
}

describe("agent test run", () => {
  it("uses plain text when the agent has no tools", () => {
    renderTestRun({
      agentId: "review-agent",
      envelopeTools: [],
      start: vi.fn(),
    });

    expect(screen.getByText("This agent has no tools.")).toBeVisible();
    expect(screen.queryByText(/envelope/iu)).toBeNull();
  });

  it("requires an envelope tool, prompt, amount, and currency before starting", async () => {
    const start = vi.fn(async () => ({ kind: "started" as const, requestId: "run-request-1", status: "Pending" as const }));
    renderTestRun({
      agentId: "review-agent",
      envelopeTools: ["readItem", "editItem"],
      start,
    });

    const run = screen.getByRole("button", { name: "Run" });
    expect(run).toBeDisabled();
    expect(screen.getAllByRole("checkbox").map((item) => item.getAttribute("aria-label")))
      .toEqual(["readItem", "editItem"]);

    fireEvent.click(screen.getByRole("checkbox", { name: "readItem" }));
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "Read the open item." } });
    fireEvent.change(screen.getByLabelText("Spend cap"), { target: { value: "1.00" } });
    fireEvent.change(screen.getByLabelText("Currency"), { target: { value: "usd" } });
    expect(run).toBeEnabled();
    fireEvent.click(run);

    await waitFor(() => expect(start).toHaveBeenCalledWith("review-agent", {
      tools: ["readItem"],
      prompt: "Read the open item.",
      spendCap: { amount: "1.00", currency: "USD" },
    }));
    const notifications = screen.getByRole("region", { name: "Notifications" });
    expect(notifications).toHaveTextContent("Waiting for the backend…");
    expect(notifications).toHaveTextContent("Status: Pending.");
    expect(screen.getByRole("link", { name: "View run" })).toHaveAttribute("href", "/runs/run-request-1");
  });

  it("shows a refusal without linking to a run", async () => {
    renderTestRun({
      agentId: "review-agent",
      envelopeTools: ["readItem"],
      start: vi.fn(async () => ({ kind: "refused" as const, message: "Only the organization owner can manage agents." })),
    });

    fireEvent.click(screen.getByRole("checkbox", { name: "readItem" }));
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "Read the open item." } });
    fireEvent.change(screen.getByLabelText("Spend cap"), { target: { value: "1.00" } });
    fireEvent.change(screen.getByLabelText("Currency"), { target: { value: "USD" } });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Only the organization owner can manage agents.");
    expect(screen.queryByRole("link", { name: "View run" })).not.toBeInTheDocument();
  });
});
