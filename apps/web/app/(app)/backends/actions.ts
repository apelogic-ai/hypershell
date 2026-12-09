"use server";

import { readWebConfig } from "@/lib/config.ts";
import { startFailureMessage, type EnrollmentCreated } from "@/lib/onboarding.ts";
import { UserApiError, userApiRequest, UserSignInRequired } from "@/lib/user-api.ts";
import { currentUserSession } from "@/lib/user-session.ts";

export type StartEnrollmentResult =
  | { kind: "idle" }
  | { kind: "created"; enrollment: EnrollmentCreated }
  | { kind: "refused"; message: string }
  | { kind: "sign-in" };

export async function startEnrollment(
  _previous: StartEnrollmentResult,
  _form: FormData,
): Promise<StartEnrollmentResult> {
  const session = await currentUserSession();
  if (session === undefined) return { kind: "sign-in" };
  try {
    const enrollment = await userApiRequest<EnrollmentCreated>(
      readWebConfig(), session, "/api/v1/enrollments", { method: "POST" },
    );
    return { kind: "created", enrollment };
  } catch (error) {
    if (error instanceof UserSignInRequired) return { kind: "sign-in" };
    if (error instanceof UserApiError) return { kind: "refused", message: startFailureMessage(error.status) };
    return { kind: "refused", message: startFailureMessage(0) };
  }
}

// Scan now, without leaving the page: the result comes back to the button that asked.
export type ScanStart =
  | { kind: "started"; requestId: string }
  | { kind: "refused"; message: string }
  | { kind: "sign-in" };

export async function startScan(backendId: string): Promise<ScanStart> {
  const session = await currentUserSession();
  if (session === undefined) return { kind: "sign-in" };
  try {
    const { requestId } = await userApiRequest<{ requestId: string }>(
      readWebConfig(),
      session,
      `/api/v1/backends/${encodeURIComponent(backendId)}/discovery-requests`,
      { method: "POST" },
    );
    return { kind: "started", requestId };
  } catch (error) {
    if (error instanceof UserSignInRequired) return { kind: "sign-in" };
    if (error instanceof UserApiError && error.status === 403) {
      return { kind: "refused", message: "You are not allowed to start a scan on this backend." };
    }
    return { kind: "refused", message: "The scan could not be started. Try again shortly." };
  }
}

// One read of a requested scan's progress, for the button that is waiting on it.
export type ScanProgress =
  | { kind: "progress"; status: string; failureReason?: string }
  | { kind: "unavailable" }
  | { kind: "sign-in" };

export async function scanProgress(backendId: string, requestId: string): Promise<ScanProgress> {
  const session = await currentUserSession();
  if (session === undefined) return { kind: "sign-in" };
  try {
    const view = await userApiRequest<{ status: string; failureReason?: string }>(
      readWebConfig(),
      session,
      `/api/v1/backends/${encodeURIComponent(backendId)}/discovery-requests/${encodeURIComponent(requestId)}`,
    );
    return {
      kind: "progress",
      status: view.status,
      ...(view.failureReason === undefined ? {} : { failureReason: view.failureReason }),
    };
  } catch (error) {
    if (error instanceof UserSignInRequired) return { kind: "sign-in" };
    return { kind: "unavailable" };
  }
}
