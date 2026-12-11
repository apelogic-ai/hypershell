"use server";

import { randomUUID } from "node:crypto";

import { delegatedConnectionsEnabled, readWebConfig } from "@/lib/config.ts";
import { delegatedAuthorizationReadResult } from "@/lib/delegated-authorization.ts";
import {
  connectionRequestBody,
  isConnectionId,
  systemName,
  type ConnectionsBackendList,
  type CreateConnectionInput,
} from "@/lib/connections.ts";
import { UserApiError, userApiRequest, userApiRequestVoid, UserSignInRequired } from "@/lib/user-api.ts";
import { currentUserSession } from "@/lib/user-session.ts";

import type {
  CreateConnectionResult,
  DeleteConnectionResult,
  StartAuthorizationResult,
} from "@/components/v3/connections";

export type ReadAuthorizationResult =
  | { kind: "waiting" }
  | { kind: "redirect"; authorizationUrl: string }
  | { kind: "refused"; message: string };
export type ConfirmAuthorizationResult = { kind: "confirmed" } | { kind: "refused"; message: string };
export type ConnectionAuthorizationOutcome =
  | { kind: "waiting" }
  | { kind: "connected" }
  | { kind: "refused"; message: string; system?: string };

function connectEnabledFor(tenantId: string): boolean {
  return delegatedConnectionsEnabled(readWebConfig(), tenantId);
}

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
  if (input?.mode === "delegated" && !connectEnabledFor(session.tenantId)) {
    return { kind: "refused", message: "Connect is not enabled for this organization." };
  }
  if (input?.mode === "delegated" && session.role !== "admin") {
    return { kind: "refused", message: "Only an organization admin can set up an OAuth app." };
  }
  let backends: ConnectionsBackendList;
  try {
    backends = await userApiRequest<ConnectionsBackendList>(readWebConfig(), session, "/api/v1/backends");
  } catch {
    return { kind: "refused", message: "The backend could not be checked. Try again." };
  }
  const requestBody = connectionRequestBody(input, backends, session.userId);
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

export async function readConnectionAuthorizationOutcome(connectionId: string): Promise<ConnectionAuthorizationOutcome> {
  const session = await currentUserSession();
  if (session === undefined) return { kind: "refused", message: "Sign in again, then try connecting the account." };
  if (!connectEnabledFor(session.tenantId)) return { kind: "refused", message: "Connect is not enabled for this organization." };
  if (!isConnectionId(connectionId)) return { kind: "refused", message: "That account could not be checked." };
  try {
    const connection = await userApiRequest<{
      spec?: { connectionKind?: string };
      status?: { phase?: string; conditions?: Array<{ message?: string; reason?: string }> };
    }>(readWebConfig(), session, `/api/v1/connections/${encodeURIComponent(connectionId)}`);
    if (connection.status?.phase === "Active") return { kind: "connected" };
    if (connection.status?.phase === "Failed") {
      const conditions = connection.status.conditions ?? [];
      const terminal = [...conditions].reverse().find(({ message, reason }) => message || reason);
      return {
        kind: "refused",
        message: terminal?.message ?? terminal?.reason ?? "The account could not be connected. Try again.",
        ...(typeof connection.spec?.connectionKind === "string"
          ? { system: systemName(connection.spec.connectionKind) }
          : {}),
      };
    }
    return { kind: "waiting" };
  } catch (error) {
    if (error instanceof UserSignInRequired) return { kind: "refused", message: "Sign in again, then try connecting the account." };
    return { kind: "refused", message: "The connected account could not be checked. Try again." };
  }
}

export async function startAuthorization(connectionId: string): Promise<StartAuthorizationResult> {
  const session = await currentUserSession();
  if (session === undefined) return { kind: "refused", message: "Sign in again, then try connecting the account." };
  if (!connectEnabledFor(session.tenantId)) return { kind: "refused", message: "Connect is not enabled for this organization." };
  if (!isConnectionId(connectionId)) return { kind: "refused", message: "That account could not be connected." };
  try {
    const accepted = await userApiRequest<{ authorizationRequestId: string }>(
      readWebConfig(),
      session,
      `/api/v1/connections/${encodeURIComponent(connectionId)}/authorization-requests`,
      { method: "POST", headers: { "idempotency-key": randomUUID() } },
    );
    if (!isConnectionId(accepted.authorizationRequestId)) throw new Error("Invalid authorization request response.");
    return { kind: "accepted", connectionId, authorizationRequestId: accepted.authorizationRequestId };
  } catch (error) {
    if (error instanceof UserSignInRequired) return { kind: "refused", message: "Sign in again, then try connecting the account." };
    if (error instanceof UserApiError && error.status === 403) {
      return { kind: "refused", message: "Only the person assigned to this account can connect it." };
    }
    if (error instanceof UserApiError && error.status === 409) {
      return { kind: "refused", message: "This account is not ready to connect." };
    }
    return { kind: "refused", message: "That account could not be connected. Try again." };
  }
}

export async function readAuthorization(connectionId: string, requestId: string): Promise<ReadAuthorizationResult> {
  const session = await currentUserSession();
  if (session === undefined) return { kind: "refused", message: "Sign in again, then try connecting the account." };
  if (!connectEnabledFor(session.tenantId)) return { kind: "refused", message: "Connect is not enabled for this organization." };
  if (!isConnectionId(connectionId) || !isConnectionId(requestId)) {
    return { kind: "refused", message: "That authorization request is invalid." };
  }
  try {
    const request = await userApiRequest<{ status?: { phase?: string; authorizationUrl?: string } }>(
      readWebConfig(),
      session,
      `/api/v1/connections/${encodeURIComponent(connectionId)}/authorization-requests/${encodeURIComponent(requestId)}`,
    );
    return delegatedAuthorizationReadResult(request.status ?? {});
  } catch (error) {
    if (error instanceof UserSignInRequired) return { kind: "refused", message: "Sign in again, then try connecting the account." };
    if (error instanceof UserApiError && error.status === 403) {
      return { kind: "refused", message: "Only the person assigned to this account can connect it." };
    }
    if (error instanceof UserApiError && error.status === 409) {
      return { kind: "refused", message: "This authorization request is no longer active." };
    }
    return { kind: "refused", message: "The authorization request could not be checked. Try again." };
  }
}

export async function confirmAuthorization(
  connectionId: string,
  requestId: string,
  sessionUri: string,
): Promise<ConfirmAuthorizationResult> {
  const session = await currentUserSession();
  if (session === undefined) return { kind: "refused", message: "Sign in again, then try connecting the account." };
  if (!connectEnabledFor(session.tenantId)) return { kind: "refused", message: "Connect is not enabled for this organization." };
  if (!isConnectionId(connectionId) || !isConnectionId(requestId) || typeof sessionUri !== "string" || sessionUri.length === 0 || sessionUri.length > 2048) {
    return { kind: "refused", message: "That authorization return is invalid." };
  }
  try {
    await userApiRequestVoid(
      readWebConfig(),
      session,
      `/api/v1/connections/${encodeURIComponent(connectionId)}/authorization-requests/${encodeURIComponent(requestId)}:confirm`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionUri }) },
    );
    return { kind: "confirmed" };
  } catch (error) {
    if (error instanceof UserSignInRequired) return { kind: "refused", message: "Sign in again, then try connecting the account." };
    if (error instanceof UserApiError && error.status === 403) {
      return { kind: "refused", message: "Only the person who started this request can finish it." };
    }
    if (error instanceof UserApiError && error.status === 409) {
      return { kind: "refused", message: "This authorization return does not match the active request." };
    }
    return { kind: "refused", message: "The account could not be connected. Try again." };
  }
}
