"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { useNotifications } from "@/components/notifications.tsx";
import { RegistrationStatusRow, type RegistrationStatus } from "@/components/v3/register-steps";
import { isSettledEnrollment, type EnrollmentView } from "@/lib/onboarding.ts";

const POLL_MS = 3000;

// Enrollment status is live: polled with no-store, never cached.
export function EnrollmentStatus({ enrollmentId }: { enrollmentId: string }) {
  const { notify } = useNotifications();
  const [status, setStatus] = useState<RegistrationStatus>({ kind: "loading" });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stopped = useRef(false);
  const lastViewState = useRef<string | undefined>(undefined);

  const poll = useCallback(async () => {
    if (timer.current !== undefined) clearTimeout(timer.current);
    let next: RegistrationStatus;
    try {
      const response = await fetch(`/backends/connect/status/${encodeURIComponent(enrollmentId)}`, { cache: "no-store" });
      next = response.status === 401
        ? { kind: "sign-in" }
        : response.ok ? { kind: "view", view: await response.json() as EnrollmentView } : { kind: "unavailable" };
    } catch {
      next = { kind: "unavailable" };
    }
    if (stopped.current) return;
    setStatus(next);
    if (next.kind === "view") {
      const previous = lastViewState.current;
      if (previous !== undefined && !isSettledEnrollment(previous) && isSettledEnrollment(next.view.state)) {
        notify({
          id: `enrollment:${enrollmentId}:${next.view.state}`,
          tone: next.view.state === "expired" ? "warning" : "success",
          title: next.view.state === "expired" ? "Enrollment expired." : "Backend registered.",
        });
      }
      lastViewState.current = next.view.state;
    }
    const settled = next.kind === "sign-in" || (next.kind === "view" && isSettledEnrollment(next.view.state));
    if (!settled) timer.current = setTimeout(() => void poll(), POLL_MS);
  }, [enrollmentId, notify]);

  useEffect(() => {
    stopped.current = false;
    void poll();
    return () => {
      stopped.current = true;
      if (timer.current !== undefined) clearTimeout(timer.current);
    };
  }, [poll]);

  return <RegistrationStatusRow status={status} onCheck={() => void poll()} />;
}
