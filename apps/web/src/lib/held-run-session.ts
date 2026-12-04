import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { readWebConfig } from "./config.ts";
import { UserSignInRequired } from "./held-runs.ts";
import { readSession, SESSION_COOKIE, type Session } from "./session.ts";

export function heldRunSignInPath(returnPath: string): string {
  return `/sign-in?next=${encodeURIComponent(returnPath)}&reauth=1`;
}

export async function heldRunSession(returnPath: string): Promise<Session> {
  const config = readWebConfig();
  const session = readSession(
    (await cookies()).get(SESSION_COOKIE)?.value,
    config.sessionSecret,
    Math.floor(Date.now() / 1000),
  );
  if (session === undefined || session.userAccessToken === undefined ||
      session.userAccessTokenExpiresAt === undefined ||
      session.userAccessTokenExpiresAt <= Math.floor(Date.now() / 1000)) {
    redirect(heldRunSignInPath(returnPath));
  }
  return session;
}

export function redirectForExpiredUserToken(error: unknown, returnPath: string): never {
  if (error instanceof UserSignInRequired) redirect(heldRunSignInPath(returnPath));
  throw error;
}
