"use server";

import { readWebConfig } from "@/lib/config.ts";
import { heldRunSession, redirectForExpiredUserToken } from "@/lib/held-run-session.ts";
import { heldRunRequest, UserSignInRequired } from "@/lib/held-runs.ts";

export type HeldRunDecisionResult =
  | { kind: "decided"; decision: "approved" | "denied" }
  | { kind: "refused"; message: string };

export async function decideHeldRun(formData: FormData): Promise<HeldRunDecisionResult> {
  const runId = formData.get("runId");
  const decision = formData.get("decision");
  if (typeof runId !== "string" || !runId || (decision !== "approved" && decision !== "denied")) {
    return { kind: "refused", message: "The run decision is invalid." };
  }
  const returnPath = `/held-runs/${encodeURIComponent(runId)}`;
  const session = await heldRunSession(returnPath);
  try {
    await heldRunRequest(
      readWebConfig(),
      session,
      `/api/v1/held-runs/${encodeURIComponent(runId)}/decision`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision }),
      },
    );
  } catch (error) {
    if (error instanceof UserSignInRequired) redirectForExpiredUserToken(error, returnPath);
    return {
      kind: "refused",
      message: decision === "approved"
        ? "The run could not be approved. Try again."
        : "The run could not be denied. Try again.",
    };
  }
  return { kind: "decided", decision };
}
