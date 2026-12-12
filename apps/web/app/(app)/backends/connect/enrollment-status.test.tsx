import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NotificationsProvider } from "@/components/notifications.tsx";

import { EnrollmentStatus } from "./enrollment-status.tsx";

const pending = { enrollmentId: "enr_1", state: "pending", expiresAt: "2026-12-12T02:00:00Z" };
const response = (body: unknown) => ({ status: 200, ok: true, json: async () => body }) as Response;
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const notifications = () => within(screen.getByRole("region", { name: "Notifications" }));

describe("enrollment status notifications", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("announces a watched registration once when it becomes ready", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(response(pending))
      .mockResolvedValueOnce(response({ ...pending, state: "discovered", backend: { id: "b1", registeredAt: "2026-12-12T01:00:00Z" } }));
    vi.stubGlobal("fetch", fetch);
    render(<NotificationsProvider><EnrollmentStatus enrollmentId="enr_1" /></NotificationsProvider>);
    await flush();
    expect(notifications().queryByText("Backend registered.")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(notifications().getByText("Backend registered.")).toBeVisible();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not announce a terminal state found on the initial load", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response({
      ...pending,
      state: "discovered",
      backend: { id: "b1", registeredAt: "2026-12-12T01:00:00Z" },
    })));
    render(<NotificationsProvider><EnrollmentStatus enrollmentId="enr_1" /></NotificationsProvider>);
    await flush();
    expect(screen.getByRole("link", { name: "Open backend" })).toBeVisible();
    expect(notifications().queryByText("Backend registered.")).toBeNull();
  });

  it("warns once when a watched enrollment expires", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(response(pending))
      .mockResolvedValueOnce(response({ ...pending, state: "expired" }));
    vi.stubGlobal("fetch", fetch);
    render(<NotificationsProvider><EnrollmentStatus enrollmentId="enr_1" /></NotificationsProvider>);
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(notifications().getByText("Enrollment expired.")).toBeVisible();
  });
});
