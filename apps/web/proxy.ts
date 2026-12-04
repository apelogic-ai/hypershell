import { NextResponse, type NextRequest } from "next/server";

import { publicHost } from "./src/lib/forwarded-host.ts";

// Next refuses a Server Action unless the browser's Origin matches the app's host, which it reads from
// x-forwarded-host or host. Behind a CDN that forwards to the app under another host (a function URL),
// that host is the internal one. Report the configured public origin's host instead, read at request
// time from WEB_APP_ORIGIN, overwriting any client-supplied value. The origin check itself stays on:
// only the configured public origin passes.
export function proxy(request: NextRequest) {
  const host = publicHost(process.env.WEB_APP_ORIGIN);
  if (host === undefined) return NextResponse.next();
  const headers = new Headers(request.headers);
  headers.set("x-forwarded-host", host);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|health).*)"],
};
