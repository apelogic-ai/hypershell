import { unseal } from "./sealed.ts";

export const SESSION_COOKIE = "__Host-hs_web_session";
export const TRANSACTION_COOKIE = "__Host-hs_web_sign_in";
export const SESSION_PURPOSE = "session";
export const TRANSACTION_PURPOSE = "sign-in";
export const TRANSACTION_TTL_SECONDS = 600;

// The signed-in person as the web app keeps it: identifiers and display names only, never a token.
export interface Session {
  userId: string;
  tenantId: string;
  providerId: string;
  email?: string;
  name?: string;
  expiresAt: number;
}

function optionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

export function readSession(cookie: string | undefined, secret: Buffer, nowSeconds: number): Session | undefined {
  const value = unseal(SESSION_PURPOSE, cookie, secret);
  if (value === null || typeof value !== "object") return undefined;
  const session = value as Record<string, unknown>;
  if (
    typeof session.userId !== "string" || typeof session.tenantId !== "string" ||
    typeof session.providerId !== "string" || typeof session.expiresAt !== "number" ||
    !optionalString(session.email) || !optionalString(session.name) ||
    session.expiresAt <= nowSeconds
  ) {
    return undefined;
  }
  return session as unknown as Session;
}

export function cookieOptions(maxAgeSeconds: number) {
  return { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/", maxAge: maxAgeSeconds };
}
