import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { agentLaunchers, type AgentBackendList } from "./agent-registration.ts";

describe("agent launchers", () => {
  it("pairs each discovered runtime with only its backend's declared tools", () => {
    const backends: AgentBackendList = {
      items: [
        {
          metadata: { id: "backend-one" },
          spec: {
            displayName: "Primary backend",
            capabilities: {
              connectionKinds: [
                { kind: "work-items", tools: [{ name: "readItem", action: "read" }, { name: "editItem", action: "write" }] },
                { kind: "chat", tools: [{ name: "sendMessage", action: "write" }, { name: "readItem", action: "read" }] },
              ],
            },
          },
        },
        {
          metadata: { id: "backend-two" },
          spec: {
            displayName: "Secondary backend",
            capabilities: { connectionKinds: [{ kind: "files", tools: [{ name: "readFile", action: "read" }] }] },
          },
        },
      ],
    };
    const inventories = [
      {
        backendId: "backend-one",
        inventory: {
          runtimes: [{
            agentRuntimeArn: "arn:example:runtime/shared-one",
            agentRuntimeId: "shared-one",
            agentRuntimeName: "Shared launcher",
          }],
        },
      },
      {
        backendId: "backend-two",
        inventory: {
          runtimes: [{
            agentRuntimeArn: "arn:example:runtime/shared-two",
            agentRuntimeId: "shared-two",
          }],
        },
      },
    ];

    assert.deepEqual(agentLaunchers(backends, inventories), [
      {
        launcherArn: "arn:example:runtime/shared-one",
        name: "Shared launcher",
        backendName: "Primary backend",
        tools: [
          { name: "readItem", action: "read" },
          { name: "editItem", action: "write" },
          { name: "sendMessage", action: "write" },
        ],
      },
      {
        launcherArn: "arn:example:runtime/shared-two",
        name: "shared-two",
        backendName: "Secondary backend",
        tools: [{ name: "readFile", action: "read" }],
      },
    ]);
  });

  it("does not invent launchers for a backend without reported inventory", () => {
    assert.deepEqual(agentLaunchers({ items: [{ metadata: { id: "backend-one" } }] }, []), []);
  });
});
