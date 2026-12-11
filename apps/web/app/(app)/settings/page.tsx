import { Page } from "@/components/page.tsx";
import { AccountSettings } from "@/components/v3/account-settings.tsx";
import type { AppState } from "@/lib/app-context.tsx";
import { readWebConfig } from "@/lib/config.ts";
import { userSession } from "@/lib/user-session.ts";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const config = readWebConfig();
  const session = await userSession("/settings");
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
  return <Page><AccountSettings app={app} /></Page>;
}
