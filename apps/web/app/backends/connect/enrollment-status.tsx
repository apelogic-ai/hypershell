"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import {
  enrollmentSteps,
  enrollmentText,
  isSettledEnrollment,
  type EnrollmentView,
} from "../../../src/lib/onboarding.ts";

const POLL_MS = 3000;

type Status =
  | { kind: "loading" }
  | { kind: "view"; view: EnrollmentView }
  | { kind: "sign-in" }
  | { kind: "unavailable" };

export function EnrollmentStatus({ enrollmentId }: { enrollmentId: string }) {
  const [status, setStatus] = useState<Status>({ kind: "loading" });

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      let next: Status;
      try {
        const response = await fetch(`/backends/connect/status/${encodeURIComponent(enrollmentId)}`, {
          cache: "no-store",
        });
        next = response.status === 401
          ? { kind: "sign-in" }
          : response.ok ? { kind: "view", view: await response.json() as EnrollmentView } : { kind: "unavailable" };
      } catch {
        next = { kind: "unavailable" };
      }
      if (stopped) return;
      setStatus(next);
      const settled = next.kind === "sign-in" || (next.kind === "view" && isSettledEnrollment(next.view.state));
      if (!settled) timer = setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [enrollmentId]);

  return (
    <section className="steps" aria-live="polite">
      <h2>Progress</h2>
      {status.kind === "loading" ? <p className="notice">Checking…</p> : null}
      {status.kind === "unavailable" ? <p className="notice">Progress is not available right now. Retrying…</p> : null}
      {status.kind === "sign-in"
        ? <p className="notice">Your sign-in expired. <Link href="/sign-in?next=%2Fbackends&reauth=1">Sign in again</Link> and open Connected accounts.</p>
        : null}
      {status.kind === "view" ? (
        <>
          <p className="notice">{enrollmentText(status.view)}</p>
          <ol className="progress">
            {enrollmentSteps(status.view).map((step) => (
              <li key={step.label} data-done={step.done}>{step.done ? "✓ " : ""}{step.label}</li>
            ))}
          </ol>
          {status.view.backend
            ? <Link className="button" href={`/backends/${encodeURIComponent(status.view.backend.id)}`}>Open the account</Link>
            : null}
        </>
      ) : null}
    </section>
  );
}
