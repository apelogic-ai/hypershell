import { Suspense } from "react";

import { Page } from "@/components/page.tsx";
import { SectionBoundary } from "@/components/section-boundary.tsx";
import { SignInAgain } from "@/components/sections.tsx";
import { ListSkeleton } from "@/components/skeletons.tsx";
import { PageHeader } from "@/components/v3/page-header.tsx";
import { RunListView } from "@/components/v3/runs.tsx";
import { readWebConfig } from "@/lib/config.ts";
import type { RunFilters, RunSummary } from "@/lib/runs.ts";
import type { Session } from "@/lib/session.ts";
import { userApiRequest, UserSignInRequired } from "@/lib/user-api.ts";
import { userSession } from "@/lib/user-session.ts";

export const dynamic = "force-dynamic";

const RETURN_PATH = "/runs";

function first(value: string | string[] | undefined): string | undefined {
  const selected = Array.isArray(value) ? value[0] : value;
  return selected === undefined || selected.length === 0 ? undefined : selected;
}

async function RunList({ session, filters, cursor }: { session: Session; filters: RunFilters; cursor?: string }) {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(filters)) {
    if (value !== undefined) query.set(name, value);
  }
  query.set("limit", "50");
  if (cursor !== undefined) query.set("cursor", cursor);
  let result: { items: RunSummary[]; nextCursor?: string };
  try {
    result = await userApiRequest<{ items: RunSummary[]; nextCursor?: string }>(
      readWebConfig(),
      session,
      `/api/v1/runs?${query.toString()}`,
    );
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath={RETURN_PATH} />;
    throw error;
  }
  return (
    <RunListView
      items={result.items}
      filters={filters}
      nextCursor={result.nextCursor}
      viewer={{ id: session.userId, ...(session.name === undefined ? {} : { name: session.name }) }}
    />
  );
}

export default async function RunsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const filters: RunFilters = {
    ...(first(query.agent) === undefined ? {} : { agent: first(query.agent)! }),
    ...(first(query.backend) === undefined ? {} : { backend: first(query.backend)! }),
    ...(first(query.status) === undefined ? {} : { status: first(query.status)! }),
    ...(first(query.role) === undefined ? {} : { role: first(query.role)! }),
  };
  const cursor = first(query.cursor);
  const session = await userSession(RETURN_PATH);
  return (
    <Page>
      <PageHeader title="Runs" />
      <SectionBoundary fallback="Runs could not be loaded. Try again shortly.">
        <Suspense fallback={<ListSkeleton label="Loading runs…" />}>
          <RunList session={session} filters={filters} cursor={cursor} />
        </Suspense>
      </SectionBoundary>
    </Page>
  );
}
