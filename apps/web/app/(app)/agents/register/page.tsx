import Link from "next/link";

import { Page } from "@/components/page.tsx";
import { AgentRegistration } from "@/components/v3/agent-registration.tsx";
import { PageHeader } from "@/components/v3/page-header.tsx";
import { userSession } from "@/lib/user-session.ts";

import { registerAgent } from "../actions.ts";
import { readAgentLaunchers } from "../launchers.ts";

export const dynamic = "force-dynamic";
const RETURN_PATH = "/agents/register";

export default async function RegisterAgentPage() {
  const session = await userSession(RETURN_PATH);
  if (session.role !== "admin") {
    return <Page><p className="notice">Only the organization owner can register agents.</p></Page>;
  }
  const launchers = await readAgentLaunchers(session);
  return (
    <Page>
      <PageHeader title="Register agent" back={{ href: "/agents", label: "← Agents" }} />
      <p className="m-0 text-sm text-muted-foreground">
        Choose a discovered launcher and the tools this agent may use.
      </p>
      <AgentRegistration
        launchers={launchers}
        register={registerAgent}
      />
      <p className="m-0 text-sm"><Link href="/agents">Cancel</Link></p>
    </Page>
  );
}
