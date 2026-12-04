"use client";

import Link from "next/link";
import { useActionState } from "react";

import { bootstrapSnippet, secretCommand } from "../../../src/lib/onboarding.ts";
import { startEnrollment, type StartEnrollmentResult } from "../actions.ts";
import { EnrollmentStatus } from "./enrollment-status.tsx";

const IDLE: StartEnrollmentResult = { kind: "idle" };

export function ConnectFlow({ apiUrl }: { apiUrl: string }) {
  const [result, start, pending] = useActionState(startEnrollment, IDLE);

  if (result.kind === "created") {
    const { enrollment } = result;
    return (
      <>
        <section className="steps">
          <h2>Your code</h2>
          <p className="notice">Copy it now. It is shown only once and expires {new Date(enrollment.expiresAt).toLocaleString()}.</p>
          <pre><code>{enrollment.code}</code></pre>

          <h2>1. Store the code in your AWS account</h2>
          <p className="notice">Create a secret with the code, in the region where you will install HyperShell:</p>
          <pre><code>{secretCommand(enrollment.code)}</code></pre>

          <h2>2. Register the account</h2>
          <p className="notice">
            Apply the HyperShell registration module (<code>deploy/agentcore-bootstrap</code>) with these values. It
            reads the code from the secret, registers once, and replaces the code with the account's own credential.
          </p>
          <pre><code>{bootstrapSnippet(apiUrl)}</code></pre>

          <h2>3. Install HyperShell</h2>
          <p className="notice">
            Apply the HyperShell AgentCore module (<code>deploy/agentcore</code>) with the same secret and API URL.
            It sends heartbeats and reports the agents in the account.
          </p>
        </section>
        <EnrollmentStatus enrollmentId={enrollment.enrollmentId} />
      </>
    );
  }

  return (
    <form action={start} className="steps">
      {result.kind === "refused" ? <p className="notice" role="alert">{result.message}</p> : null}
      {result.kind === "sign-in"
        ? <p className="notice" role="alert">Your sign-in expired. <Link href="/sign-in?next=%2Fbackends%2Fconnect&reauth=1">Sign in again</Link>.</p>
        : null}
      <button type="submit" disabled={pending}>{pending ? "Creating a code…" : "Create a connection code"}</button>
    </form>
  );
}
