"use server";

import { readWebConfig } from "@/lib/config.ts";
import {
  connectionRequestBody,
  isConnectionId,
  type ConnectionsBackendList,
  type CreateConnectionInput,
} from "@/lib/connections.ts";
import { UserApiError, userApiRequest, UserSignInRequired } from "@/lib/user-api.ts";
import { currentUserSession } from "@/lib/user-session.ts";

import type {
  CreateConnectionResult,
  DeleteConnectionResult,
} from "@/components/v3/connections";

export async function deleteConnection(connectionId: string): Promise<DeleteConnectionResult> {
  const session = await currentUserSession();
  if (session === undefined) return { kind: "refused", message: "Sign in again, then try deleting the connection." };
  if (!isConnectionId(connectionId)) return { kind: "refused", message: "That connection could not be deleted." };
  try {
    const connection = await userApiRequest<{ status: { phase?: string } }>(
      readWebConfig(),
      session,
      `/api/v1/connections/${encodeURIComponent(connectionId)}`,
      { method: "DELETE" },
    );
    return { kind: "accepted", phase: connection.status.phase };
  } catch (error) {
    if (error instanceof UserSignInRequired) {
      return { kind: "refused", message: "Sign in again, then try deleting the connection." };
    }
    if (error instanceof UserApiError && error.status === 403) {
      return { kind: "refused", message: "Only the organization owner can delete a connection." };
    }
    if (error instanceof UserApiError && error.status === 409) {
      return { kind: "refused", message: "Agents are using this connection." };
    }
    return { kind: "refused", message: "That connection could not be deleted. Try again." };
  }
}

export async function createConnection(input: CreateConnectionInput): Promise<CreateConnectionResult> {
  const session = await currentUserSession();
  if (session === undefined) return { kind: "refused", message: "Sign in again, then try adding the connection." };
  let backends: ConnectionsBackendList;
  try {
    backends = await userApiRequest<ConnectionsBackendList>(readWebConfig(), session, "/api/v1/backends");
  } catch {
    return { kind: "refused", message: "The backend could not be checked. Try again." };
  }
  const requestBody = connectionRequestBody(input, backends);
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
      return { kind: "refused", message: "An account with this name already exists for that system." };
    }
    return { kind: "refused", message: "The account could not be added. Check the details and try again." };
  }
}
