"use server";

import { redirect } from "next/navigation";

import { readWebConfig } from "@/lib/config.ts";
import { heldRunSession, redirectForExpiredUserToken } from "@/lib/held-run-session.ts";
import { heldRunRequest } from "@/lib/held-runs.ts";

export async function decideHeldRun(formData: FormData): Promise<void> {
  const runId = formData.get("runId");
  const decision = formData.get("decision");
  if (typeof runId !== "string" || !runId || (decision !== "approved" && decision !== "denied")) {
    throw new Error("The held-run decision is invalid.");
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
    redirectForExpiredUserToken(error, returnPath);
  }
  redirect(returnPath);
}
