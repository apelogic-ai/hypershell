export interface AgentBackendList {
  items: Array<{
    metadata: { id: string };
    spec?: {
      displayName?: string;
      capabilities?: {
        connectionKinds?: Array<string | {
          kind: string;
          tools?: AgentTool[];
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
  tools: AgentTool[];
}

export interface AgentTool {
  name: string;
  action?: "read" | "write" | "delete";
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

export interface AgentTestRunInput {
  tools: string[];
  prompt: string;
  spendCap: { amount: string; currency: string };
}

export type AgentTestRunResult =
  | { kind: "started"; requestId: string; status: "Pending" }
  | { kind: "refused"; message: string; findings?: true };

export function agentLaunchers(
  backends: AgentBackendList,
  inventories: readonly AgentBackendInventory[],
): AgentLauncher[] {
  const inventoryByBackend = new Map(inventories.map((view) => [view.backendId, view]));
  return backends.items.flatMap((backend) => {
    const inventory = inventoryByBackend.get(backend.metadata.id);
    if (inventory === undefined) return [];
    const tools = [...new Map((backend.spec?.capabilities?.connectionKinds ?? []).flatMap((kind) =>
      typeof kind === "string" ? [] : (kind.tools ?? [])
    ).map((tool) => [tool.name, tool])).values()];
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
