import { NextResponse } from "next/server";

import { readWebConfig } from "../../src/lib/config.ts";
import { seal } from "../../src/lib/sealed.ts";
import { cookieOptions, TRANSACTION_COOKIE, TRANSACTION_PURPOSE, TRANSACTION_TTL_SECONDS } from "../../src/lib/session.ts";
import { beginSignIn, defaultDependencies, signInFailureLine, UnknownProviderError } from "../../src/lib/sign-in.ts";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const config = readWebConfig();
  const query = new URL(request.url).searchParams;
  try {
    const { location, transaction } = await beginSignIn(
      config,
      query.get("provider"),
      query.get("next"),
      defaultDependencies,
    );
    const response = NextResponse.redirect(location);
    response.cookies.set(
      TRANSACTION_COOKIE,
      seal(TRANSACTION_PURPOSE, transaction, config.sessionSecret),
      cookieOptions(TRANSACTION_TTL_SECONDS),
    );
    return response;
  } catch (error) {
    if (error instanceof UnknownProviderError) {
      return new NextResponse("Unknown sign-in provider.", { status: 400 });
    }
    console.error(JSON.stringify(signInFailureLine(error)));
    return NextResponse.redirect(new URL("/?sign_in=failed", config.appOrigin));
  }
}
