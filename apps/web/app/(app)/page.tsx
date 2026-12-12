import { cookies } from "next/headers";
import { cache, Suspense } from "react";
import { Page } from "@/components/page.tsx";
import { SectionBoundary } from "@/components/section-boundary.tsx";
import { SignInAgain } from "@/components/sections.tsx";
import { ListSkeleton } from "@/components/skeletons.tsx";
import { FleetPostureView, RecentRunAttention } from "@/components/v3/home-posture.tsx";
import { PageHeader } from "@/components/v3/page-header.tsx";

import type { BackendInventoryView } from "@/lib/backend-detail.ts";
import { readWebConfig } from "@/lib/config.ts";
import { buildFleetPosture, recentRunAttention, type FleetInventoryRead } from "@/lib/home-posture.ts";
import type { BackendList } from "@/lib/onboarding.ts";
import type { RunSummary } from "@/lib/runs.ts";
import { readSession, SESSION_COOKIE, type Session } from "@/lib/session.ts";
import { UserApiError, userApiRequest, UserSignInRequired } from "@/lib/user-api.ts";
import { SignInView } from "../sign-in-view.tsx";

export const dynamic = "force-dynamic";

const loadFleet = cache(async (session: Session) => {
  const config = readWebConfig();
  const list = await userApiRequest<BackendList>(config, session, "/api/v1/backends");
  const inventories = await Promise.all(list.items.map(async ({ metadata }): Promise<FleetInventoryRead> => {
    try {
      const view = await userApiRequest<BackendInventoryView>(
        config,
        session,
        `/api/v1/backends/${encodeURIComponent(metadata.id)}/inventory`,
      );
      return { backendId: metadata.id, status: "loaded", view };
    } catch (error) {
      if (error instanceof UserSignInRequired) throw error;
      return error instanceof UserApiError && error.status === 404
        ? { backendId: metadata.id, status: "notFound" }
        : { backendId: metadata.id, status: "unavailable" };
    }
  }));
  return buildFleetPosture(list, inventories);
});

async function FleetSection({ session }: { session: Session }) {
  try {
    return <FleetPostureView posture={await loadFleet(session)} now={Date.now()} />;
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath="/" />;
    throw error;
  }
}

async function RunsSection({ session }: { session: Session }) {
  try {
    const result = await userApiRequest<{ items: RunSummary[] }>(
      readWebConfig(),
      session,
      "/api/v1/runs?limit=50",
    );
    return <RecentRunAttention items={recentRunAttention(result.items)} />;
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath="/" />;
    throw error;
  }
}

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
      <SectionBoundary fallback="Fleet posture could not be loaded. Try again shortly.">
        <Suspense fallback={<ListSkeleton label="Loading fleet posture…" rows={4} />}>
          <FleetSection session={session} />
        </Suspense>
      </SectionBoundary>
      <SectionBoundary fallback="Recent runs could not be loaded. Try again shortly.">
        <Suspense fallback={<ListSkeleton label="Loading recent runs…" rows={2} />}>
          <RunsSection session={session} />
        </Suspense>
      </SectionBoundary>
    </Page>
  );
}
