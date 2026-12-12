import { cookies } from "next/headers";
import type { ReactNode } from "react";

import { AppShell } from "@/components/shell/app-shell.tsx";
import { NotificationsProvider } from "@/components/notifications.tsx";
import { AppProvider, type AppState } from "@/lib/app-context.tsx";
import { readWebConfig } from "@/lib/config.ts";
import { readSession, SESSION_COOKIE } from "@/lib/session.ts";

// Frames signed-in pages. It authorizes nothing: each page and the API still check the session.
export default async function SignedInLayout({ children }: { children: ReactNode }) {
  const config = readWebConfig();
  const session = readSession(
    (await cookies()).get(SESSION_COOKIE)?.value,
    config.sessionSecret,
    Math.floor(Date.now() / 1000),
  );
  if (session === undefined) return children;
  const provider = config.providers.find((candidate) => candidate.id === session.providerId);
  const app: AppState = {
    tenant: { id: session.tenantId },
    user: {
      id: session.userId,
      ...(session.name ? { name: session.name } : {}),
      ...(session.email ? { email: session.email } : {}),
      providerLabel: provider?.label ?? session.providerId,
      role: session.role ?? "member",
    },
  };
  return (
    <AppProvider value={app}>
      <NotificationsProvider>
        <AppShell app={app}>{children}</AppShell>
      </NotificationsProvider>
    </AppProvider>
  );
}
