import Link from "next/link";

import { Button } from "@/components/ui/button";
import { shortDateTime } from "@/lib/format.ts";
import {
  enrollmentText,
  registerSnippet,
  tokenPreview,
  type EnrollmentCreated,
  type EnrollmentView,
} from "@/lib/onboarding.ts";

import { Fact, Facts, Spinner } from "./facts";

export type RegistrationStatus =
  | { kind: "loading" }
  | { kind: "view"; view: EnrollmentView }
  | { kind: "sign-in" }
  | { kind: "unavailable" };

// Step one. The enrollment API takes no input, so the prototype's platform, name, location and profile
// fields are not shown; they arrive when the API stores them.
export function RegisterStepOne({ pending, message }: { pending: boolean; message?: string }) {
  return (
    <div className="flex flex-col gap-[18px]">
      <div className="rounded-card border border-custard bg-table-head px-3.5 py-3 text-[13px] leading-normal text-info-foreground">
        HyperShell issues a one-time enrollment code. You store it in your own AWS account and install the
        HyperShell Governor there. The Governor connects out to HyperShell; nothing connects into your account.
      </div>
      {message ? (
        <div role="alert" className="rounded-card border border-warn bg-warn px-3.5 py-3 text-[13px] text-warn-foreground">
          {message}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2 border-t border-border pt-4">
        <Button type="submit" disabled={pending}>{pending ? "Creating…" : "Create enrollment"}</Button>
        <Button asChild variant="outline"><Link href="/backends">Cancel</Link></Button>
      </div>
    </div>
  );
}

export function RegisterStepTwo({ enrollment, apiUrl }: { enrollment: EnrollmentCreated; apiUrl: string }) {
  return (
    <div className="flex flex-col gap-4">
      <Facts>
        <Fact label="Enrollment token" mono>{tokenPreview(enrollment.code)}</Fact>
        <Fact label="Expires">{shortDateTime(enrollment.expiresAt)} · single use</Fact>
        <Fact label="Connection">Outbound from the backend only</Fact>
      </Facts>
      <pre className="m-0 overflow-x-auto rounded-card bg-code px-4 py-3.5 font-mono text-[12.5px] leading-[1.6] whitespace-pre-wrap text-code-foreground [overflow-wrap:anywhere]">
        {registerSnippet(enrollment.code, apiUrl)}
      </pre>
    </div>
  );
}

export function RegistrationStatusRow({ status, onCheck }: { status: RegistrationStatus; onCheck: () => void }) {
  const view = status.kind === "view" ? status.view : undefined;
  const backendId = view?.backend?.id;
  const waiting = status.kind === "loading" || (view !== undefined && view.state !== "expired" && backendId === undefined);
  const text = status.kind === "loading"
    ? "Checking…"
    : status.kind === "unavailable"
      ? "Progress is not available right now. Retrying…"
      : status.kind === "sign-in"
        ? undefined
        : enrollmentText(status.view);
  return (
    <div className="overflow-hidden rounded-card border border-border bg-card">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-4 py-[11px]">
        <span role="status" aria-live="polite" className="flex items-center gap-2.5 text-[13px]">
          {waiting ? <Spinner /> : null}
          {status.kind === "sign-in" ? (
            <span>
              Your sign-in expired.{" "}
              <Link href="/sign-in?next=%2Fbackends&reauth=1">Sign in again</Link> and open Backends.
            </span>
          ) : text}
        </span>
        {backendId !== undefined ? (
          <Button asChild variant="outline" size="sm">
            <Link href={`/backends/${encodeURIComponent(backendId)}`}>Open backend</Link>
          </Button>
        ) : status.kind === "sign-in" ? null : (
          <Button type="button" variant="outline" size="sm" onClick={onCheck}>Check now</Button>
        )}
      </div>
    </div>
  );
}
