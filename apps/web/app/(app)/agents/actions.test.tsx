import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUserSession: vi.fn(),
  readWebConfig: vi.fn(),
  userApiRequest: vi.fn(),
  userApiRequestVoid: vi.fn(),
}));

vi.mock("@/lib/user-session.ts", () => ({ currentUserSession: mocks.currentUserSession }));
vi.mock("@/lib/config.ts", () => ({ readWebConfig: mocks.readWebConfig }));
vi.mock("@/lib/user-api.ts", () => ({
  UserApiError: class extends Error { status = 500; },
  UserSignInRequired: class extends Error {},
  userApiRequest: mocks.userApiRequest,
  userApiRequestVoid: mocks.userApiRequestVoid,
}));

import { UserApiError } from "@/lib/user-api.ts";

import { editAgentEnvelope, registerAgent, startAgentTestRun, unregisterAgent } from "./actions.ts";

describe("agent actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUserSession.mockResolvedValue({
      userId: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b",
      tenantId: "tenant-one",
      role: "admin",
    });
    mocks.userApiRequest.mockResolvedValue({ agentId: "review-agent" });
    mocks.userApiRequestVoid.mockResolvedValue(undefined);
  });

  it("registers only the identity and selected tool envelope", async () => {
    await expect(registerAgent({
      agentId: "review-agent",
      displayName: "Review agent",
      launcherArn: "arn:example:runtime/shared",
      owner: "Platform team",
      tools: ["readItem", "editItem"],
    })).resolves.toEqual({ kind: "saved", agentId: "review-agent" });

    expect(mocks.userApiRequest).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ role: "admin" }),
      "/api/v1/agents",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          agentId: "review-agent",
          displayName: "Review agent",
          launcherArn: "arn:example:runtime/shared",
          owner: "Platform team",
          tools: ["readItem", "editItem"],
        }),
      },
    );
    expect(JSON.stringify(mocks.userApiRequest.mock.calls[0])).not.toContain("prompt");
  });

  it("refuses every management action for a member before calling the API", async () => {
    mocks.currentUserSession.mockResolvedValue({ tenantId: "tenant-one", role: "member" });
    const refused = { kind: "refused", message: "Only the organization owner can manage agents." };

    await expect(registerAgent({
      agentId: "review-agent", displayName: "Review agent", launcherArn: "launcher", owner: "Owner", tools: [],
    })).resolves.toEqual(refused);
    await expect(editAgentEnvelope("review-agent", ["readItem"])).resolves.toEqual(refused);
    await expect(startAgentTestRun("review-agent", {
      tools: ["readItem"],
      prompt: "Read the open item.",
      spendCap: { amount: "1.00", currency: "USD" },
    })).resolves.toEqual(refused);
    await expect(unregisterAgent("review-agent")).resolves.toEqual(refused);
    expect(mocks.userApiRequest).not.toHaveBeenCalled();
    expect(mocks.userApiRequestVoid).not.toHaveBeenCalled();
  });

  it("refuses a test run without a prompt or a spend cap, before calling the API", async () => {
    for (const input of [
      { tools: [], prompt: "  ", spendCap: { amount: "1.00", currency: "USD" } },
      { tools: [], prompt: "Read the open item.", spendCap: { amount: "", currency: "USD" } },
      { tools: [], prompt: "Read the open item.", spendCap: { amount: "-1", currency: "USD" } },
      { tools: [], prompt: "Read the open item.", spendCap: { amount: "0", currency: "USD" } },
      { tools: [], prompt: "Read the open item.", spendCap: { amount: "1.00", currency: "" } },
    ]) {
      await expect(startAgentTestRun("review-agent", input)).resolves.toEqual({
        kind: "refused",
        message: "Enter a prompt and a spend cap with its currency.",
      });
    }
    expect(mocks.userApiRequest).not.toHaveBeenCalled();
  });

  it("starts a prompt-only test run with no tools", async () => {
    mocks.userApiRequest.mockResolvedValue({ requestId: "run-request-2", phase: "Pending" });

    await expect(startAgentTestRun("review-agent", {
      tools: [],
      prompt: "Say hello.",
      spendCap: { amount: "0.50", currency: "USD" },
    })).resolves.toEqual({ kind: "started", requestId: "run-request-2", status: "Pending" });
    expect(JSON.parse(mocks.userApiRequest.mock.calls[0]![3].body as string)).toMatchObject({ tools: [] });
  });

  it("explains a tool or input the API refuses", async () => {
    // The mocked error class ignores its argument; the status is set on the instance.
    const refused = new UserApiError(400);
    Object.assign(refused, { status: 400 });
    mocks.userApiRequest.mockRejectedValue(refused);

    await expect(startAgentTestRun("review-agent", {
      tools: ["deleteEverything"],
      prompt: "Read the open item.",
      spendCap: { amount: "1.00", currency: "USD" },
    })).resolves.toEqual({
      kind: "refused",
      message: "Choose tools from this agent's tools, then try again.",
    });
  });

  it("refuses an agent whose starts aren't governed plainly, pointing at its findings, never as not found", async () => {
    const refused = new UserApiError(409);
    Object.assign(refused, { status: 409 });
    mocks.userApiRequest.mockRejectedValue(refused);

    await expect(startAgentTestRun("review-agent", {
      tools: [], prompt: "Say hello.", spendCap: { amount: "1.00", currency: "USD" },
    })).resolves.toEqual({
      kind: "refused",
      message: "This agent can't be test-run until its starts go through a checked entry.",
      findings: true,
    });
  });

  it("says plainly when the agent's backend doesn't start test runs", async () => {
    const refused = new UserApiError(409);
    Object.assign(refused, { status: 409, code: "BACKEND_UNAVAILABLE" });
    mocks.userApiRequest.mockRejectedValue(refused);

    await expect(startAgentTestRun("review-agent", {
      tools: [], prompt: "Say hello.", spendCap: { amount: "1.00", currency: "USD" },
    })).resolves.toEqual({ kind: "refused", message: "This agent's backend doesn't start test runs." });
  });

  it("starts a test run with only the entered authority", async () => {
    mocks.userApiRequest.mockResolvedValue({ requestId: "run-request-1", phase: "Pending" });

    await expect(startAgentTestRun("review-agent", {
      tools: ["readItem"],
      prompt: "Read the open item.",
      spendCap: { amount: "1.00", currency: "USD" },
    })).resolves.toEqual({ kind: "started", requestId: "run-request-1", status: "Pending" });

    expect(mocks.userApiRequest).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ role: "admin" }),
      "/api/v1/agents/review-agent/test-runs",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          tools: ["readItem"],
          prompt: "Read the open item.",
          spendCap: { amount: "1.00", currency: "USD" },
        }),
      },
    );
  });

  it("replaces an envelope and unregisters the selected agent", async () => {
    await expect(editAgentEnvelope("review-agent", ["editItem"]))
      .resolves.toEqual({ kind: "saved", agentId: "review-agent" });
    expect(mocks.userApiRequest).toHaveBeenCalledWith(
      undefined,
      expect.anything(),
      "/api/v1/agents/review-agent",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tools: ["editItem"] }),
      },
    );

    await expect(unregisterAgent("review-agent")).resolves.toEqual({ kind: "removed" });
    expect(mocks.userApiRequestVoid).toHaveBeenCalledWith(
      undefined,
      expect.anything(),
      "/api/v1/agents/review-agent",
      { method: "DELETE" },
    );
  });
});
