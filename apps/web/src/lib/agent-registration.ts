export interface AgentBackendList {
  items: Array<{
    metadata: { id: string };
    spec?: {
      displayName?: string;
      capabilities?: {
        connectionKinds?: Array<string | {
          kind: string;
          tools?: Array<{ name: string }>;
        }>;
      };
    };
  }>;
  identities?: Array<{ backendId: string; backendIdentity: string }>;
}

export interface AgentBackendInventory {
  backendId: string;
  inventory: {
    runtimes: Array<{
      agentRuntimeArn: string;
      agentRuntimeId: string;
      agentRuntimeName?: string;
    }>;
  };
}

export interface AgentLauncher {
  launcherArn: string;
  name: string;
  backendName: string;
  tools: string[];
}

export interface RegisterAgentInput {
  agentId: string;
  displayName: string;
  launcherArn: string;
  owner: string;
  tools: string[];
}

export type AgentSaveResult =
  | { kind: "saved"; agentId: string }
  | { kind: "refused"; message: string };
export type AgentRemoveResult =
  | { kind: "removed" }
  | { kind: "refused"; message: string };

export function agentLaunchers(
  backends: AgentBackendList,
  inventories: readonly AgentBackendInventory[],
): AgentLauncher[] {
  const inventoryByBackend = new Map(inventories.map((view) => [view.backendId, view]));
  return backends.items.flatMap((backend) => {
    const inventory = inventoryByBackend.get(backend.metadata.id);
    if (inventory === undefined) return [];
    const tools = [...new Set((backend.spec?.capabilities?.connectionKinds ?? []).flatMap((kind) =>
      typeof kind === "string" ? [] : (kind.tools ?? []).map((tool) => tool.name)
    ))];
    const backendName = backends.identities?.find(({ backendId }) => backendId === backend.metadata.id)?.backendIdentity
      ?? backend.spec?.displayName
      ?? backend.metadata.id;
    return inventory.inventory.runtimes.map((runtime) => ({
      launcherArn: runtime.agentRuntimeArn,
      name: runtime.agentRuntimeName ?? runtime.agentRuntimeId,
      backendName,
      tools,
    }));
  });
}
