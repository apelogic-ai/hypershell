import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { readWebConfig } from "../../src/lib/config.ts";
import { readSession, SESSION_COOKIE } from "../../src/lib/session.ts";
import { safeReturnPath } from "../../src/lib/sign-in-return.ts";
import { SignInView } from "../sign-in-view.tsx";

export const dynamic = "force-dynamic";

export default async function SignInPage({ searchParams }: {
  searchParams: Promise<{ next?: string | string[]; reauth?: string | string[] }>;
}) {
  const config = readWebConfig();
  const { next, reauth } = await searchParams;
  const returnPath = safeReturnPath(typeof next === "string" ? next : undefined);
  const session = readSession(
    (await cookies()).get(SESSION_COOKIE)?.value,
    config.sessionSecret,
    Math.floor(Date.now() / 1000),
  );
  if (session !== undefined && reauth !== "1") redirect(returnPath);
  return <SignInView providers={config.providers} next={returnPath} failed={false} />;
}
