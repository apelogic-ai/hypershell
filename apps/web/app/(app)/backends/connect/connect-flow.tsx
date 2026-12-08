"use client";

import { useActionState } from "react";

import { RegisterStepOne, RegisterStepTwo } from "@/components/v3/register-steps";

import { startEnrollment, type StartEnrollmentResult } from "../actions.ts";
import { EnrollmentStatus } from "./enrollment-status.tsx";

const IDLE: StartEnrollmentResult = { kind: "idle" };
const SIGN_IN_MESSAGE = "Your sign-in expired. Sign in again to create an enrollment.";

export function ConnectFlow({ apiUrl, governorPackage }: {
  apiUrl: string;
  governorPackage?: { version: string; sha256: string } | undefined;
}) {
  const [result, start, pending] = useActionState(startEnrollment, IDLE);

  if (result.kind === "created") {
    return (
      <div className="flex flex-col gap-4">
        <RegisterStepTwo enrollment={result.enrollment} apiUrl={apiUrl} governorPackage={governorPackage} />
        <EnrollmentStatus enrollmentId={result.enrollment.enrollmentId} />
      </div>
    );
  }

  const message = result.kind === "refused" ? result.message : result.kind === "sign-in" ? SIGN_IN_MESSAGE : undefined;
  return (
    <form action={start}>
      <RegisterStepOne pending={pending} message={message} />
    </form>
  );
}
