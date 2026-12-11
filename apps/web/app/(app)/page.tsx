import { cookies } from "next/headers";
import { Page } from "@/components/page.tsx";
import { PageHeader } from "@/components/v3/page-header.tsx";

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
  return (
    <Page>
      <PageHeader title="Home" />
      <section className="rounded-card border bg-card px-5 py-5">
        <h2 className="m-0 text-base font-bold text-hunter">Welcome to HyperShell</h2>
        <p className="mt-2 mb-0 max-w-2xl text-sm text-muted-foreground">
          See your connected infrastructure, govern agents and respond to requests from the navigation.
        </p>
      </section>
    </Page>
  );
}
