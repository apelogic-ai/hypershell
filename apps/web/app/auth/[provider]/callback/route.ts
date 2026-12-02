import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { readWebConfig } from "../../../../src/lib/config.ts";
import { seal, unseal } from "../../../../src/lib/sealed.ts";
import {
  cookieOptions,
  SESSION_COOKIE,
  SESSION_PURPOSE,
  TRANSACTION_COOKIE,
  TRANSACTION_PURPOSE,
} from "../../../../src/lib/session.ts";
import { completeSignIn, decodeTransaction, defaultDependencies, signInFailureLine } from "../../../../src/lib/sign-in.ts";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ provider: string }> }) {
  const config = readWebConfig();
  const { provider } = await context.params;
  const query = new URL(request.url).searchParams;
  const transaction = decodeTransaction(
    unseal(TRANSACTION_PURPOSE, (await cookies()).get(TRANSACTION_COOKIE)?.value, config.sessionSecret),
  );
  try {
    const session = await completeSignIn(config, {
      pathProviderId: provider,
      code: query.get("code") ?? "",
      state: query.get("state") ?? "",
      ...(query.get("error") ? { error: query.get("error")! } : {}),
      transaction,
    }, defaultDependencies);
    const response = NextResponse.redirect(new URL(transaction?.next ?? "/", config.appOrigin));
    response.cookies.set(
      SESSION_COOKIE,
      seal(SESSION_PURPOSE, session, config.sessionSecret),
      cookieOptions(config.sessionTtlSeconds),
    );
    response.cookies.set(TRANSACTION_COOKIE, "", cookieOptions(0));
    return response;
  } catch (error) {
    console.error(JSON.stringify(signInFailureLine(error)));
    const response = NextResponse.redirect(new URL("/?sign_in=failed", config.appOrigin));
    response.cookies.set(TRANSACTION_COOKIE, "", cookieOptions(0));
    return response;
  }
}
