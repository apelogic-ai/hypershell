import { cookies } from "next/headers";
import Link from "next/link";
import { Page } from "@/components/page.tsx";

import { readWebConfig } from "@/lib/config.ts";
import { readSession, SESSION_COOKIE } from "@/lib/session.ts";
import { SignInView } from "../sign-in-view.tsx";

export const dynamic = "force-dynamic";

export default async function HomePage({ searchParams }: { searchParams: Promise<{ sign_in?: string | string[] }> }) {
  const config = readWebConfig();
  const session = readSession(
    (await cookies()).get(SESSION_COOKIE)?.value,
    config.sessionSecret,
    Math.floor(Date.now() / 1000),
  );
  if (session === undefined) {
    const { sign_in: signIn } = await searchParams;
    return <SignInView providers={config.providers} next="/" failed={signIn === "failed"} />;
  }
  const provider = config.providers.find((candidate) => candidate.id === session.providerId);
  return (
    <Page>
      <h1>Signed in</h1>
      <dl>
        {session.name ? <><dt>Name</dt><dd>{session.name}</dd></> : null}
        {session.email ? <><dt>Email</dt><dd>{session.email}</dd></> : null}
        <dt>User</dt><dd>{session.userId}</dd>
        <dt>Tenant</dt><dd>{session.tenantId}</dd>
        <dt>Signed in with</dt><dd>{provider?.label ?? session.providerId}</dd>
      </dl>
      <Link className="button" href="/backends">Connected accounts</Link>
      <Link className="button" href="/agents">Agents</Link>
      <Link className="button" href="/held-runs">Held runs</Link>
      <form method="post" action="/sign-out">
        <button type="submit">Sign out</button>
      </form>
    </Page>
  );
}
