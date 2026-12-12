import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NotificationsProvider } from "@/components/notifications.tsx";

import { HeldRunDecisions } from "./held-run-decisions.tsx";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
const notifications = () => within(screen.getByRole("region", { name: "Notifications" }));

describe("held-run decisions", () => {
  beforeEach(() => refresh.mockClear());

  it("announces an approval and refreshes the run", async () => {
    const decide = vi.fn().mockResolvedValue({ kind: "decided", decision: "approved" });
    render(<NotificationsProvider><HeldRunDecisions runId="run-1" decide={decide} /></NotificationsProvider>);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Approve" })); });
    expect(notifications().getByText("Run approved.")).toBeVisible();
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide.mock.calls[0]![0].get("runId")).toBe("run-1");
    expect(decide.mock.calls[0]![0].get("decision")).toBe("approved");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("announces a denial", async () => {
    const decide = vi.fn().mockResolvedValue({ kind: "decided", decision: "denied" });
    render(<NotificationsProvider><HeldRunDecisions runId="run-2" decide={decide} /></NotificationsProvider>);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Deny" })); });
    expect(notifications().getByText("Run denied.")).toBeVisible();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps a refused decision on the page as an error notification", async () => {
    const decide = vi.fn().mockResolvedValue({ kind: "refused", message: "The run could not be approved. Try again." });
    render(<NotificationsProvider><HeldRunDecisions runId="run-3" decide={decide} /></NotificationsProvider>);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Approve" })); });
    expect(notifications().getByRole("alert")).toHaveTextContent("The run could not be approved. Try again.");
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  });
});
