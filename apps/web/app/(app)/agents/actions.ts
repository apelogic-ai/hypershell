"use server";

import { readWebConfig } from "@/lib/config.ts";
import type { AgentRemoveResult, AgentSaveResult, RegisterAgentInput } from "@/lib/agent-registration.ts";
import { UserApiError, userApiRequest, userApiRequestVoid, UserSignInRequired } from "@/lib/user-api.ts";
import { currentUserSession } from "@/lib/user-session.ts";

const OWNER_REFUSAL = {
  kind: "refused",
  message: "Only the organization owner can manage agents.",
} as const;

function refusal(error: unknown, action: string): { kind: "refused"; message: string } {
  if (error instanceof UserSignInRequired) {
    return { kind: "refused", message: `Sign in again, then try ${action}.` };
  }
  if (error instanceof UserApiError && error.status === 403) return OWNER_REFUSAL;
  if (error instanceof UserApiError && error.status === 404) {
    return { kind: "refused", message: "That agent or launcher was not found." };
  }
  if (error instanceof UserApiError && error.status === 409) {
    return { kind: "refused", message: "That agent ID is already in use." };
  }
  return { kind: "refused", message: `The agent could not be ${action}. Try again.` };
}

async function ownerSession() {
  const session = await currentUserSession();
  return session?.role === "admin" ? session : undefined;
}

export async function registerAgent(input: RegisterAgentInput): Promise<AgentSaveResult> {
  const session = await ownerSession();
  if (session === undefined) return OWNER_REFUSAL;
  try {
    const saved = await userApiRequest<{ agentId: string }>(readWebConfig(), session, "/api/v1/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agentId: input.agentId,
        displayName: input.displayName,
        launcherArn: input.launcherArn,
        owner: input.owner,
        tools: input.tools,
      }),
    });
    return { kind: "saved", agentId: saved.agentId };
  } catch (error) {
    return refusal(error, "registered");
  }
}

export async function editAgentEnvelope(agentId: string, tools: string[]): Promise<AgentSaveResult> {
  const session = await ownerSession();
  if (session === undefined) return OWNER_REFUSAL;
  try {
    const saved = await userApiRequest<{ agentId: string }>(
      readWebConfig(),
      session,
      `/api/v1/agents/${encodeURIComponent(agentId)}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tools }),
      },
    );
    return { kind: "saved", agentId: saved.agentId };
  } catch (error) {
    return refusal(error, "updated");
  }
}

export async function unregisterAgent(agentId: string): Promise<AgentRemoveResult> {
  const session = await ownerSession();
  if (session === undefined) return OWNER_REFUSAL;
  try {
    await userApiRequestVoid(
      readWebConfig(),
      session,
      `/api/v1/agents/${encodeURIComponent(agentId)}`,
      { method: "DELETE" },
    );
    return { kind: "removed" };
  } catch (error) {
    return refusal(error, "unregistered");
  }
}
