import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NotificationsProvider } from "@/components/notifications.tsx";

import { RunStop } from "./run-stop.tsx";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

describe("RunStop", () => {
  beforeEach(() => refresh.mockClear());

  it("records the reason, announces the request, and refreshes", async () => {
    const stop = vi.fn().mockResolvedValue({ kind: "accepted" });
    render(<NotificationsProvider><RunStop runId="run-one" stop={stop} /></NotificationsProvider>);
    fireEvent.change(screen.getByRole("textbox", { name: "Reason" }), {
      target: { value: "No longer needed." },
    });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop" })); });

    expect(stop).toHaveBeenCalledTimes(1);
    expect(stop.mock.calls[0]![0].get("runId")).toBe("run-one");
    expect(stop.mock.calls[0]![0].get("reason")).toBe("No longer needed.");
    expect(within(screen.getByRole("region", { name: "Notifications" })).getByText("Run stopping.")).toBeVisible();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps a refused stop visible and does not refresh", async () => {
    const stop = vi.fn().mockResolvedValue({ kind: "refused", message: "Only an owner or admin can stop runs." });
    render(<NotificationsProvider><RunStop runId="run-one" stop={stop} /></NotificationsProvider>);
    fireEvent.change(screen.getByRole("textbox", { name: "Reason" }), { target: { value: "Stop now." } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop" })); });

    expect(screen.getByRole("alert")).toHaveTextContent("Only an owner or admin can stop runs.");
    expect(refresh).not.toHaveBeenCalled();
  });
});
