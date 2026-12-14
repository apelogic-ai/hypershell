import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import { AgentTestRun } from "./agent-test-run.tsx";

function renderTestRun(overrides: Partial<ComponentProps<typeof AgentTestRun>> = {}) {
  const props: ComponentProps<typeof AgentTestRun> = {
    agentId: "review-agent",
    agentName: "Review agent",
    entries: ["Example entry"],
    toolSources: ["Example tools"],
    tools: ["readItem", "editItem"],
    start: vi.fn(async () => ({ kind: "started" as const, requestId: "run-request-1", status: "Pending" as const })),
    ...overrides,
  };
  render(<AgentTestRun {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Test run" }));
  return { props, dialog: screen.getByRole("dialog", { name: "Test run" }) };
}

function fill(dialog: HTMLElement, { prompt = "Read the open item.", amount = "1.00", currency = "USD" } = {}) {
  fireEvent.change(within(dialog).getByLabelText("Prompt"), { target: { value: prompt } });
  fireEvent.change(within(dialog).getByLabelText("Spend cap"), { target: { value: amount } });
  fireEvent.change(within(dialog).getByLabelText("Currency"), { target: { value: currency } });
}

describe("agent test run", () => {
  beforeEach(() => router.push.mockReset());

  it("opens a dialog naming the agent, its entry and where its tools come from", () => {
    const { dialog } = renderTestRun();

    expect(within(dialog).getByText("Review agent · through Example entry")).toBeVisible();
    expect(within(dialog).getAllByRole("checkbox").map((item) => item.getAttribute("aria-label")))
      .toEqual(["readItem", "editItem"]);
    expect(within(dialog).getByText("From Example tools.")).toBeVisible();
  });

  it("shows no hint text the owner didn't ask for", () => {
    const { dialog } = renderTestRun();

    expect(dialog).not.toHaveTextContent(/Run opens the run page|With none chosen|every tool call is refused/u);
  });

  it("says No tools for an agent with none", () => {
    const { dialog } = renderTestRun({ tools: [], toolSources: [] });

    expect(within(dialog).queryAllByRole("checkbox")).toHaveLength(0);
    expect(within(dialog).getByText("No tools")).toBeVisible();
  });

  it("refuses to run without a prompt or a spend cap above 0, and says why", async () => {
    const { dialog, props } = renderTestRun();
    const run = within(dialog).getByRole("button", { name: "Run" });

    for (const [input, message] of [
      [{ prompt: "   " }, "Enter a prompt."],
      [{ amount: "" }, "Enter a spend cap above 0."],
      [{ amount: "0" }, "Enter a spend cap above 0."],
      [{ amount: "one" }, "Enter a spend cap above 0."],
      [{ amount: "-1" }, "Enter a spend cap above 0."],
    ] as const) {
      fill(dialog, input);
      fireEvent.click(run);
      await waitFor(() => expect(within(dialog).getByRole("alert")).toHaveTextContent(message));
    }
    expect(props.start).not.toHaveBeenCalled();
  });

  it("closes on Cancel and on Escape without starting a run", () => {
    const { dialog, props } = renderTestRun();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Test run" }));
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Test run" }), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(props.start).not.toHaveBeenCalled();
  });

  it("starts with a spend cap of 1.00 USD, so typing a prompt is enough to run", async () => {
    const { dialog, props } = renderTestRun();
    expect(within(dialog).getByLabelText("Spend cap")).toHaveValue("1.00");
    expect(within(dialog).getByLabelText("Currency")).toHaveValue("USD");
    fireEvent.change(within(dialog).getByLabelText("Prompt"), { target: { value: "Say hello." } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Run" }));

    await waitFor(() => expect(props.start).toHaveBeenCalledWith("review-agent", {
      tools: [],
      prompt: "Say hello.",
      spendCap: { amount: "1.00", currency: "USD" },
    }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/runs/run-request-1"));
  });

  it("starts a prompt-only run and opens its run page", async () => {
    const { dialog, props } = renderTestRun();
    fill(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "Run" }));

    await waitFor(() => expect(props.start).toHaveBeenCalledWith("review-agent", {
      tools: [],
      prompt: "Read the open item.",
      spendCap: { amount: "1.00", currency: "USD" },
    }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/runs/run-request-1"));
  });

  it("sends only the chosen tools", async () => {
    const { dialog, props } = renderTestRun();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "editItem" }));
    fill(dialog, { amount: "2.50", currency: "EUR" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Run" }));

    await waitFor(() => expect(props.start).toHaveBeenCalledWith("review-agent", {
      tools: ["editItem"],
      prompt: "Read the open item.",
      spendCap: { amount: "2.50", currency: "EUR" },
    }));
  });

  it("links an ungoverned agent's refusal to its findings", async () => {
    const { dialog } = renderTestRun({
      start: vi.fn(async () => ({ kind: "refused" as const, findings: true as const,
        message: "This agent can't be test-run until its starts go through a checked entry." })),
    });
    fill(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "Run" }));

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("This agent can't be test-run until its starts go through a checked entry.");
    expect(within(alert).getByRole("link", { name: "Findings" })).toHaveAttribute("href", "/agents/review-agent?tab=findings");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("keeps the dialog open with the reason when the run is refused", async () => {
    const { dialog } = renderTestRun({
      start: vi.fn(async () => ({ kind: "refused" as const, message: "Choose tools from this agent's tools, then try again." })),
    });
    fill(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "Run" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Choose tools from this agent's tools, then try again.");
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Test run" })).toBeVisible();
  });
});
