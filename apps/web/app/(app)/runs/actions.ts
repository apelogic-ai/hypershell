"use server";

import { readWebConfig } from "@/lib/config.ts";
import { UserApiError, UserSignInRequired, userApiRequestVoid } from "@/lib/user-api.ts";
import { currentUserSession } from "@/lib/user-session.ts";
import type { StopRunResult } from "@/components/v3/run-stop.tsx";

const PRIVILEGE_REFUSAL: StopRunResult = {
  kind: "refused",
  message: "Only an owner or admin can stop runs.",
};

export async function stopRun(formData: FormData): Promise<StopRunResult> {
  const runId = formData.get("runId");
  const reasonValue = formData.get("reason");
  const reason = typeof reasonValue === "string" ? reasonValue.trim() : "";
  if (typeof runId !== "string" || runId.length === 0) {
    return { kind: "refused", message: "The run is invalid." };
  }
  if (reason.length === 0) return { kind: "refused", message: "Enter a reason." };
  const session = await currentUserSession();
  if (session?.role !== "admin") return PRIVILEGE_REFUSAL;
  try {
    await userApiRequestVoid(
      readWebConfig(),
      session,
      `/api/v1/runs/${encodeURIComponent(runId)}/stop`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason }),
      },
    );
    return { kind: "accepted" };
  } catch (error) {
    if (error instanceof UserSignInRequired) {
      return { kind: "refused", message: "Sign in again, then try stopping the run." };
    }
    if (error instanceof UserApiError && error.status === 403) return PRIVILEGE_REFUSAL;
    if (error instanceof UserApiError && error.status === 404) {
      return { kind: "refused", message: "That run was not found." };
    }
    return { kind: "refused", message: "The run could not be stopped. Try again." };
  }
}
