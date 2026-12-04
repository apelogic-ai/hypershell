import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { readWebConfig } from "./config.ts";
import { readSession, SESSION_COOKIE, type Session } from "./session.ts";
import { UserSignInRequired } from "./user-api.ts";

export function userSignInPath(returnPath: string): string {
  return `/sign-in?next=${encodeURIComponent(returnPath)}&reauth=1`;
}

// The session cookie with an unexpired user token, or undefined.
export async function currentUserSession(): Promise<Session | undefined> {
  const config = readWebConfig();
  const nowSeconds = Math.floor(Date.now() / 1000);
  const session = readSession((await cookies()).get(SESSION_COOKIE)?.value, config.sessionSecret, nowSeconds);
  if (session === undefined || session.userAccessToken === undefined ||
      session.userAccessTokenExpiresAt === undefined || session.userAccessTokenExpiresAt <= nowSeconds) {
    return undefined;
  }
  return session;
}

export async function userSession(returnPath: string): Promise<Session> {
  const session = await currentUserSession();
  if (session === undefined) redirect(userSignInPath(returnPath));
  return session;
}

export function redirectForExpiredUserToken(error: unknown, returnPath: string): never {
  if (error instanceof UserSignInRequired) redirect(userSignInPath(returnPath));
  throw error;
}
