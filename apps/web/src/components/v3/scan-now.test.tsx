import { act, fireEvent, render as renderView, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationsProvider } from "@/components/notifications.tsx";

import { ScanNow } from "./scan-now";

const refresh = vi.fn();
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push, replace: push }) }));
const render = (view: ReactNode) => renderView(view, { wrapper: NotificationsProvider });
const notifications = () => within(screen.getByRole("region", { name: "Notifications" }));

const queued = { kind: "progress", status: "pending" } as const;
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const tick = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(1_000); }); };

describe("Scan now", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    refresh.mockClear();
    push.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it("stays on the page: disabled and scanning while the scan is queued or running, then back with fresh data", async () => {
    const start = vi.fn().mockResolvedValue({ kind: "started", requestId: "disc-1" });
    const progress = vi.fn()
      .mockResolvedValueOnce(queued)
      .mockResolvedValueOnce({ kind: "progress", status: "running" })
      .mockResolvedValueOnce({ kind: "progress", status: "done" });
    render(<ScanNow backendId="backend-1" start={start} progress={progress} pollMs={1_000} />);
    expect(screen.queryByTestId("scan-progress")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Scan now" }));
    // Disabled at once, before the request has even been accepted.
    expect(screen.getByRole("button", { name: "Scanning…" })).toBeDisabled();
    await flush();
    expect(start).toHaveBeenCalledWith("backend-1");
    const button = screen.getByRole("button", { name: "Scanning…" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(screen.getByTestId("scan-progress")).toBeInTheDocument();

    await tick();
    await tick();
    expect(progress).toHaveBeenLastCalledWith("backend-1", "disc-1");
    expect(screen.getByRole("button", { name: "Scanning…" })).toBeDisabled();
    expect(refresh).not.toHaveBeenCalled();

    await tick();
    expect(screen.getByRole("button", { name: "Scan now" })).toBeEnabled();
    expect(screen.queryByTestId("scan-progress")).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(notifications().getByText("Scan finished.")).toBeVisible();
    // Nothing ever navigates.
    expect(push).not.toHaveBeenCalled();
    await tick();
    expect(progress).toHaveBeenCalledTimes(3);
  });

  it("follows a scan that was already in progress when the page loaded", async () => {
    const start = vi.fn();
    const progress = vi.fn().mockResolvedValueOnce(queued).mockResolvedValueOnce({ kind: "progress", status: "done" });
    const { rerender } = render(
      <ScanNow backendId="backend-1" activeRequestId="disc-9" start={start} progress={progress} pollMs={1_000} />,
    );
    expect(screen.getByRole("button", { name: "Scanning…" })).toBeDisabled();
    await tick();
    await tick();
    expect(screen.getByRole("button", { name: "Scan now" })).toBeEnabled();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
    // A refreshed page that still lists the finished scan as in progress does not restart the wait.
    rerender(<ScanNow backendId="backend-1" activeRequestId="disc-9" start={start} progress={progress} pollMs={1_000} />);
    expect(screen.getByRole("button", { name: "Scan now" })).toBeEnabled();
  });

  it("says in plain words when the scan fails, on the same page, and refreshes the page data", async () => {
    const start = vi.fn().mockResolvedValue({ kind: "started", requestId: "disc-2" });
    const progress = vi.fn().mockResolvedValue({
      kind: "progress", status: "failed", failureReason: "The account's agents could not be read.",
    });
    render(<ScanNow backendId="backend-1" start={start} progress={progress} pollMs={1_000} />);
    fireEvent.click(screen.getByRole("button", { name: "Scan now" }));
    await flush();
    await tick();
    expect(notifications().getByRole("alert")).toHaveTextContent("The scan failed. The account's agents could not be read.");
    expect(screen.queryByText("The scan failed. The account's agents could not be read.", { selector: "p" })).toBeNull();
    expect(screen.getByRole("button", { name: "Scan now" })).toBeEnabled();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
  });

  it("says so when the scan cannot be started, and can be tried again", async () => {
    const start = vi.fn()
      .mockResolvedValueOnce({ kind: "refused", message: "The scan could not be started. Try again shortly." })
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ kind: "started", requestId: "disc-3" });
    const progress = vi.fn().mockResolvedValue(queued);
    render(<ScanNow backendId="backend-1" start={start} progress={progress} pollMs={1_000} />);
    for (const _attempt of [1, 2]) {
      fireEvent.click(screen.getByRole("button", { name: "Scan now" }));
      await flush();
      expect(notifications().getByRole("alert")).toHaveTextContent("The scan could not be started. Try again shortly.");
      expect(screen.getByRole("button", { name: "Scan now" })).toBeEnabled();
    }
    expect(progress).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Scan now" }));
    await flush();
    expect(notifications().queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Scanning…" })).toBeDisabled();
  });

  it("stops waiting when progress cannot be read three times in a row, and says where the result will be", async () => {
    const start = vi.fn().mockResolvedValue({ kind: "started", requestId: "disc-4" });
    const progress = vi.fn()
      .mockResolvedValueOnce({ kind: "unavailable" })
      .mockResolvedValueOnce(queued)
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ kind: "unavailable" })
      .mockResolvedValueOnce({ kind: "unavailable" });
    render(<ScanNow backendId="backend-1" start={start} progress={progress} pollMs={1_000} />);
    fireEvent.click(screen.getByRole("button", { name: "Scan now" }));
    await flush();
    for (const _read of [1, 2, 3, 4]) await tick();
    expect(screen.getByRole("button", { name: "Scanning…" })).toBeDisabled();
    await tick();
    expect(notifications().getByText(/The scan's progress could not be read/u)).toBeVisible();
    expect(screen.getByRole("button", { name: "Scan now" })).toBeEnabled();
  });

  it("shows only the button when bare, for use inside a sentence", async () => {
    const start = vi.fn().mockResolvedValue({ kind: "started", requestId: "disc-1" });
    const progress = vi.fn().mockResolvedValue(queued);
    render(<ScanNow bare backendId="backend-1" start={start} progress={progress} />);

    expect(screen.queryByTestId("last-scanned")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Scan now" }));
    await flush();
    expect(start).toHaveBeenCalledWith("backend-1");
    expect(screen.getByRole("button", { name: "Scanning…" })).toBeDisabled();
  });

  it("says quietly when the backend was last scanned, with the exact time on hover and for assistive technology", () => {
    const lastScanned = { at: "2026-12-09T12:00:00Z", ago: "12 min ago", exact: "Dec 9 12:00 UTC" };
    const { rerender } = render(
      <ScanNow backendId="backend-1" lastScanned={lastScanned} start={vi.fn()} progress={vi.fn()} />,
    );
    const line = screen.getByTestId("last-scanned");
    const button = screen.getByRole("button", { name: "Scan now" });
    expect(line.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(line).toHaveTextContent("Last scanned 12 min ago");
    expect(line).toHaveTextContent("(Dec 9 12:00 UTC)");
    expect(line.querySelector("time")).toHaveAttribute("datetime", "2026-12-09T12:00:00Z");
    expect(line.querySelector("time")).toHaveAttribute("title", "Dec 9 12:00 UTC");
    expect(line.querySelector(".sr-only")).toHaveTextContent("(Dec 9 12:00 UTC)");
    // Rendered again after a refresh, it shows the new time.
    rerender(
      <ScanNow backendId="backend-1" lastScanned={{ ...lastScanned, ago: "3 s ago" }} start={vi.fn()} progress={vi.fn()} />,
    );
    expect(screen.getByTestId("last-scanned")).toHaveTextContent("Last scanned 3 s ago");
    rerender(<ScanNow backendId="backend-1" lastScanned="never" start={vi.fn()} progress={vi.fn()} />);
    expect(screen.getByTestId("last-scanned")).toHaveTextContent("Never scanned");
    // A report that could not be read is not a backend that never reported.
    rerender(<ScanNow backendId="backend-1" start={vi.fn()} progress={vi.fn()} />);
    expect(screen.getByTestId("last-scanned")).toHaveTextContent("Last scan time unavailable");
  });

  it("ages the last scan's words while the page stays open", async () => {
    vi.setSystemTime(new Date("2026-12-09T12:05:00Z"));
    const lastScanned = { at: "2026-12-09T12:00:00Z", ago: "5 min ago", exact: "Dec 9 12:00 UTC" };
    const { rerender } = render(
      <ScanNow backendId="backend-1" lastScanned={lastScanned} start={vi.fn()} progress={vi.fn()} />,
    );
    expect(screen.getByTestId("last-scanned")).toHaveTextContent("Last scanned 5 min ago");
    await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60_000); });
    expect(screen.getByTestId("last-scanned")).toHaveTextContent("Last scanned 8 min ago");
    // A refresh with a newer scan shows the page's words for it at once, not the aged words of the old one.
    rerender(
      <ScanNow
        backendId="backend-1"
        lastScanned={{ at: "2026-12-09T12:08:00Z", ago: "2 s ago", exact: "Dec 9 12:08 UTC" }}
        start={vi.fn()}
        progress={vi.fn()}
      />,
    );
    expect(screen.getByTestId("last-scanned")).toHaveTextContent("Last scanned 2 s ago");
  });

  it("does not start another progress check while one is still unanswered", async () => {
    let answer: (value: { kind: "progress"; status: string }) => void = () => undefined;
    const progress = vi.fn(() => new Promise<{ kind: "progress"; status: string }>((resolve) => { answer = resolve; }));
    render(<ScanNow backendId="backend-1" activeRequestId="request-1" start={vi.fn()} progress={progress} pollMs={1_000} />);
    await tick();
    await tick();
    await tick();
    expect(progress).toHaveBeenCalledTimes(1);
    await act(async () => { answer({ kind: "progress", status: "running" }); });
    await tick();
    expect(progress).toHaveBeenCalledTimes(2);
  });

  it("lets the page ask for sign-in when the session has ended", async () => {
    const start = vi.fn().mockResolvedValue({ kind: "sign-in" });
    render(<ScanNow backendId="backend-1" start={start} progress={vi.fn()} pollMs={1_000} />);
    fireEvent.click(screen.getByRole("button", { name: "Scan now" }));
    await flush();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Scan now" })).toBeEnabled();
    expect(push).not.toHaveBeenCalled();
  });
});
