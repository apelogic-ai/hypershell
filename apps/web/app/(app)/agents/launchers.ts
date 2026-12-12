import {
  agentLaunchers,
  type AgentBackendInventory,
  type AgentBackendList,
  type AgentLauncher,
} from "@/lib/agent-registration.ts";
import { readWebConfig } from "@/lib/config.ts";
import type { Session } from "@/lib/session.ts";
import { UserApiError, userApiRequest } from "@/lib/user-api.ts";

export async function readAgentLaunchers(session: Session): Promise<AgentLauncher[]> {
  const config = readWebConfig();
  const backends = await userApiRequest<AgentBackendList>(config, session, "/api/v1/backends");
  const inventories = await Promise.all(backends.items.map(async ({ metadata }) => {
    try {
      return await userApiRequest<AgentBackendInventory>(
        config,
        session,
        `/api/v1/backends/${encodeURIComponent(metadata.id)}/inventory`,
      );
    } catch (error) {
      if (error instanceof UserApiError && error.status === 404) return undefined;
      throw error;
    }
  }));
  return agentLaunchers(backends, inventories.filter((item) => item !== undefined));
}
