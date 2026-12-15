"use client";

import { formatDistanceStrict } from "date-fns";
import Link from "@/components/link.tsx";
import { useEffect, useState, type ReactNode } from "react";

import { useNotifications } from "@/components/notifications.tsx";
import { Button } from "@/components/ui/button";
import { shortDateTime } from "@/lib/format.ts";
import {
  bootstrapSnippet,
  governorSecretCommand,
  enrollmentText,
  maskCode,
  regionOnlySnippet,
  secretCommand,
  type EnrollmentCreated,
  type EnrollmentView,
} from "@/lib/onboarding.ts";

import { CodeFragment } from "./code-fragment";
import { Spinner } from "./facts";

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

// Live countdown to the code's expiry, re-rendered every second on its own so the steps around it stay put.
// Rounded down, so it never claims more time than is left. The exact UTC time stays on hover. Once past, the
// link loads a fresh page (a plain <a>, so the flow resets to step one) to create a new code.
function CodeExpiry({ expiresAt }: { expiresAt: string }) {
  const [now, setNow] = useState(() => Date.now());
  const expires = new Date(expiresAt);
  const expired = now >= expires.getTime();
  useEffect(() => {
    if (expired) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [expired]);
  return (
    <p className="m-0 flex flex-wrap items-center gap-2 text-[13px] leading-normal text-muted-foreground">
      <time data-testid="code-expiry" dateTime={expiresAt} title={`${shortDateTime(expiresAt)} UTC`}>
        {expired ? "Expired" : `Expires ${formatDistanceStrict(expires, now, { addSuffix: true, roundingMethod: "floor" })} · single use`}
      </time>
      {expired ? (
        <a
          href="/backends/connect"
          className="font-medium text-hunter underline decoration-link-underline underline-offset-[3px] hover:bg-link-hover hover:decoration-tangerine"
        >
          Get a new code
        </a>
      ) : null}
    </p>
  );
}

// Step two: one fragment per step, as on the earlier connect page, in the prototype's styling. The code is
// masked until the reader shows it.
export function RegisterStepTwo({ enrollment, apiUrl, governorPackage }: {
  enrollment: EnrollmentCreated;
  apiUrl: string;
  governorPackage?: { version: string; sha256: string } | undefined;
}) {
  const { notify } = useNotifications();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    notify({ id: `enrollment:${enrollment.enrollmentId}:created`, tone: "success", title: "Enrollment created." });
  }, [enrollment.enrollmentId, notify]);
  const secret = { shown, onToggle: () => setShown((value) => !value) };
  const visible = shown ? enrollment.code : maskCode(enrollment.code);
  const code = (
    <>
      <StepHeading>Your code</StepHeading>
      <StepText>Copy it now. It is shown only once.</StepText>
      <CodeExpiry expiresAt={enrollment.expiresAt} />
      <CodeFragment label="Copy code" text={visible} copyText={enrollment.code} secret={secret} />
    </>
  );
  // With a published Governor release configured, the install is one ready Terraform root: the AWS region is the
  // only value to fill in.
  if (governorPackage !== undefined) {
    const install = regionOnlySnippet(apiUrl, governorPackage);
    return (
      <div className="flex flex-col gap-3">
        {code}

        <StepHeading>1. Store the code in your AWS account</StepHeading>
        <StepText>Create the secret HyperShell reads, in the AWS region where you will install it:</StepText>
        <CodeFragment label="Copy command" text={governorSecretCommand(visible)} copyText={governorSecretCommand(enrollment.code)} secret={secret} />

        <StepHeading>2. Install HyperShell</StepHeading>
        <StepText>
          Save this as <code>main.tf</code> in an empty folder and put in the same AWS region. Then run Terraform. Applying
          registers this account with the code, replaces the code with the account&apos;s own credential, and installs
          the HyperShell Governor. It reads your agents and changes nothing in them.
        </StepText>
        <CodeFragment label="Copy Terraform" text={install} />
        <CodeFragment label="Copy commands" text={"terraform init\nterraform apply"} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {code}

      <StepHeading>1. Store the code in your AWS account</StepHeading>
      <StepText>Create a secret with the code, in the region where you will install HyperShell:</StepText>
      <CodeFragment label="Copy command" text={secretCommand(visible)} copyText={secretCommand(enrollment.code)} secret={secret} />

      <StepHeading>2. Register the account</StepHeading>
      <StepText>
        Apply the HyperShell registration module (<code>deploy/agentcore-bootstrap</code>) with these values. It reads
        the code from the secret, registers once, and replaces the code with the account&apos;s own credential.
      </StepText>
      <CodeFragment label="Copy Terraform" text={bootstrapSnippet(apiUrl)} />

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
