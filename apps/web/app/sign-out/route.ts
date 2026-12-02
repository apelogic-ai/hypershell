import { NextResponse } from "next/server";

import { readWebConfig } from "../../src/lib/config.ts";
import { cookieOptions, SESSION_COOKIE } from "../../src/lib/session.ts";
import { isSameOrigin } from "../../src/lib/sign-in.ts";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const config = readWebConfig();
  if (!isSameOrigin(config, request.headers.get("origin"))) {
    return new NextResponse("Sign-out must come from this site.", { status: 403 });
  }
  const response = NextResponse.redirect(new URL("/", config.appOrigin), 303);
  response.cookies.set(SESSION_COOKIE, "", cookieOptions(0));
  return response;
}
