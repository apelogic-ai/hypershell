"use server";

import { readWebConfig } from "@/lib/config.ts";
import { jiraConnectionRequestBody, type CreateJiraConnectionInput } from "@/lib/connections.ts";
import { JiraSiteAddressError, resolveJiraCloudId } from "@/lib/jira-site.ts";
import { UserApiError, userApiRequest, UserSignInRequired } from "@/lib/user-api.ts";
import { currentUserSession } from "@/lib/user-session.ts";

import type { CreateJiraConnectionResult, ResolveJiraSiteResult } from "@/components/v3/connections";

export async function resolveJiraSiteAddress(address: string): Promise<ResolveJiraSiteResult> {
  if (await currentUserSession() === undefined) {
    return { kind: "refused", message: "Sign in again, then try adding the connection." };
  }
  try {
    return { kind: "resolved", cloudId: await resolveJiraCloudId(address) };
  } catch (error) {
    return {
      kind: "refused",
      message: error instanceof JiraSiteAddressError
        ? error.message
        : "That Jira site could not be found. Check the address and try again.",
    };
  }
}

export async function createJiraConnection(input: CreateJiraConnectionInput): Promise<CreateJiraConnectionResult> {
  const session = await currentUserSession();
  if (session === undefined) return { kind: "refused", message: "Sign in again, then try adding the connection." };
  const requestBody = jiraConnectionRequestBody(input);
  if (requestBody === undefined) return { kind: "refused", message: "Check the connection details and try again." };

  try {
    const connection = await userApiRequest<{
      spec: { displayName: string };
      status: { phase?: string };
    }>(readWebConfig(), session, "/api/v1/connections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(requestBody),
    });
    return { kind: "created", name: connection.spec.displayName, phase: connection.status.phase };
  } catch (error) {
    if (error instanceof UserSignInRequired) {
      return { kind: "refused", message: "Sign in again, then try adding the connection." };
    }
    if (error instanceof UserApiError && error.status === 403) {
      return { kind: "refused", message: "Only the organization owner can add a connection." };
    }
    if (error instanceof UserApiError && error.status === 409) {
      return { kind: "refused", message: "A Jira connection with this name already exists." };
    }
    return { kind: "refused", message: "Jira connection could not be added. Check the details and try again." };
  }
}
