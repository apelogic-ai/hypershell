"use server";

import { redirect } from "next/navigation";

import { readWebConfig } from "../../src/lib/config.ts";
import type { EnrollmentCreated } from "../../src/lib/onboarding.ts";
import { UserApiError, userApiRequest, UserSignInRequired } from "../../src/lib/user-api.ts";
import { currentUserSession, redirectForExpiredUserToken, userSession } from "../../src/lib/user-session.ts";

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
    if (error instanceof UserApiError && error.status === 403) {
      return {
        kind: "refused",
        message: "Only the owner of this HyperShell organization can connect an account. The owner is the first person who signed in.",
      };
    }
    throw error;
  }
}

export async function runDiscovery(formData: FormData): Promise<void> {
  const backendId = formData.get("backendId");
  if (typeof backendId !== "string" || backendId.length === 0) throw new Error("The account is missing.");
  const returnPath = `/backends/${encodeURIComponent(backendId)}`;
  const session = await userSession(returnPath);
  let requestId: string;
  try {
    ({ requestId } = await userApiRequest<{ requestId: string }>(
      readWebConfig(),
      session,
      `/api/v1/backends/${encodeURIComponent(backendId)}/discovery-requests`,
      { method: "POST" },
    ));
  } catch (error) {
    redirectForExpiredUserToken(error, returnPath);
  }
  redirect(`${returnPath}?discovery=${encodeURIComponent(requestId)}`);
}
