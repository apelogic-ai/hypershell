import { isConnectionId } from "./connections.ts";

export const DELEGATED_AUTHORIZATION_STORAGE_KEY = "hypershell.delegated-authorization";

export interface DelegatedAuthorizationState {
  backendId: string;
  connectionId: string;
  authorizationRequestId: string;
}

export type DelegatedAuthorizationReadResult =
  | { kind: "waiting" }
  | { kind: "redirect"; authorizationUrl: string }
  | { kind: "refused"; message: string };

export function serializeDelegatedAuthorizationState(state: DelegatedAuthorizationState): string {
  if (![state.backendId, state.connectionId, state.authorizationRequestId].every(isConnectionId)) {
    throw new Error("The authorization request identifiers are invalid.");
  }
  return JSON.stringify(state);
}

export function delegatedAuthorizationState(value: string | null): DelegatedAuthorizationState | undefined {
  if (value === null) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const candidate = parsed as Record<string, unknown>;
  if (
    Object.keys(candidate).length !== 3 ||
    !isConnectionId(candidate.backendId) ||
    !isConnectionId(candidate.connectionId) ||
    !isConnectionId(candidate.authorizationRequestId)
  ) return undefined;
  return candidate as unknown as DelegatedAuthorizationState;
}

export function readReturnedSessionId(parameters: URLSearchParams): string | undefined {
  const values = parameters.getAll("session_id");
  if (values.length !== 1 || values[0] === undefined || values[0].length === 0 || values[0].length > 2048) return undefined;
  return values[0];
}

export function delegatedAuthorizationReadResult(status: { phase?: string; authorizationUrl?: string }): DelegatedAuthorizationReadResult {
  if (["Cancelled", "Completed", "Expired", "Failed", "Confirmed", "Refused"].includes(status.phase ?? "")) {
    return { kind: "refused", message: "This authorization request is no longer active." };
  }
  if (status.authorizationUrl === undefined) return { kind: "waiting" };
  try {
    const url = new URL(status.authorizationUrl);
    return url.protocol === "https:" && url.username === "" && url.password === ""
      ? { kind: "redirect", authorizationUrl: url.toString() }
      : { kind: "refused", message: "The authorization link is invalid." };
  } catch {
    return { kind: "refused", message: "The authorization link is invalid." };
  }
}
