"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { shortDateTime } from "@/lib/format.ts";
import {
  bootstrapSnippet,
  enrollmentText,
  maskCode,
  secretCommand,
  type EnrollmentCreated,
  type EnrollmentView,
} from "@/lib/onboarding.ts";

import { CodeFragment } from "./code-fragment";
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

function StepHeading({ children }: { children: string }) {
  return <h2 className="m-0 mt-2 text-[15px] font-semibold text-hunter">{children}</h2>;
}

function StepText({ children }: { children: ReactNode }) {
  return <p className="m-0 text-[13px] leading-normal text-muted-foreground">{children}</p>;
}

// Step two: one fragment per step, as on the earlier connect page, in the prototype's styling. The code is
// masked until the reader shows it; the summary always shows it masked.
export function RegisterStepTwo({ enrollment, apiUrl }: { enrollment: EnrollmentCreated; apiUrl: string }) {
  const [shown, setShown] = useState(false);
  const secret = { shown, onToggle: () => setShown((value) => !value) };
  const visible = shown ? enrollment.code : maskCode(enrollment.code);
  return (
    <div className="flex flex-col gap-3">
      <Facts>
        <Fact label="Enrollment token" mono>{maskCode(enrollment.code)}</Fact>
        <Fact label="Expires">{shortDateTime(enrollment.expiresAt)} UTC · single use</Fact>
        <Fact label="Connection">Outbound from the backend only</Fact>
      </Facts>

      <StepHeading>Your code</StepHeading>
      <StepText>Copy it now. It is shown only once.</StepText>
      <CodeFragment text={visible} copyText={enrollment.code} secret={secret} />

      <StepHeading>1. Store the code in your AWS account</StepHeading>
      <StepText>Create a secret with the code, in the region where you will install HyperShell:</StepText>
      <CodeFragment text={secretCommand(visible)} copyText={secretCommand(enrollment.code)} secret={secret} />

      <StepHeading>2. Register the account</StepHeading>
      <StepText>
        Apply the HyperShell registration module (<code>deploy/agentcore-bootstrap</code>) with these values. It reads
        the code from the secret, registers once, and replaces the code with the account&apos;s own credential.
      </StepText>
      <CodeFragment text={bootstrapSnippet(apiUrl)} />

      <StepHeading>3. Install HyperShell</StepHeading>
      <StepText>
        Apply the HyperShell AgentCore module (<code>deploy/agentcore</code>) with the same secret and API URL. It sends
        heartbeats and reports the agents in the account.
      </StepText>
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
