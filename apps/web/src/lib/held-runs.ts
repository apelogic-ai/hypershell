import type { WebConfig } from "./config.ts";
import type { Session } from "./session.ts";

export interface HeldRunValue {
  kind: "quantity" | "set";
  value?: string;
  unit?: string;
  values?: string[];
}

export interface HeldRunDifference {
  parameter: string;
  requested: HeldRunValue;
  allowed: HeldRunValue;
  ceiling: HeldRunValue;
  classification: string;
  approvers: string[];
  grant: HeldRunValue;
}

export interface HeldRun {
  runId: string;
  agentRef: Record<string, unknown>;
  caller: Record<string, unknown>;
  requestDigest: string;
  differences: HeldRunDifference[];
  holdExpiresAt: string;
  state: "held" | "expired" | "approved" | "denied";
  decision?: "approved" | "denied";
  decidedAt?: string;
}

export class UserSignInRequired extends Error {}

export class HeldRunApiError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("The held-run request could not be completed.");
    this.status = status;
  }
}

export async function heldRunRequest<T>(
  config: WebConfig,
  session: Session,
  path: string,
  init: RequestInit | undefined = undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
  fetcher: typeof fetch = fetch,
): Promise<T> {
  if (session.userAccessToken === undefined || session.userAccessTokenExpiresAt === undefined ||
      session.userAccessTokenExpiresAt <= nowSeconds) {
    throw new UserSignInRequired();
  }
  const headers = new Headers(init?.headers);
  headers.set("authorization", `Bearer ${session.userAccessToken}`);
  headers.set("x-acting-user", session.userId);
  headers.set("accept", "application/json");
  const response = await fetcher(`${config.apiBaseUrl}${path}`, { ...init, headers, cache: "no-store" });
  if (response.status === 401) throw new UserSignInRequired();
  if (!response.ok) throw new HeldRunApiError(response.status);
  return response.json() as Promise<T>;
}
