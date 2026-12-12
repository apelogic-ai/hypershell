import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUserSession: vi.fn(),
  readWebConfig: vi.fn(),
  userApiRequestVoid: vi.fn(),
}));

vi.mock("@/lib/user-session.ts", () => ({ currentUserSession: mocks.currentUserSession }));
vi.mock("@/lib/config.ts", () => ({ readWebConfig: mocks.readWebConfig }));
vi.mock("@/lib/user-api.ts", () => ({
  UserApiError: class extends Error { constructor(readonly status: number) { super(); } },
  UserSignInRequired: class extends Error {},
  userApiRequestVoid: mocks.userApiRequestVoid,
}));

import { stopRun } from "./actions.ts";

function form(reason = "No longer needed.") {
  const value = new FormData();
  value.set("runId", "run-one");
  value.set("reason", reason);
  return value;
}

describe("stopRun", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUserSession.mockResolvedValue({ userId: "person-one", tenantId: "tenant-one", role: "admin" });
    mocks.userApiRequestVoid.mockResolvedValue(undefined);
  });

  it("posts only the run ID and trimmed reason", async () => {
    await expect(stopRun(form("  No longer needed.  "))).resolves.toEqual({ kind: "accepted" });
    expect(mocks.userApiRequestVoid).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ role: "admin" }),
      "/api/v1/runs/run-one/stop",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: "No longer needed." }),
      },
    );
  });

  it("refuses members and empty reasons before calling the API", async () => {
    mocks.currentUserSession.mockResolvedValue({ role: "member" });
    await expect(stopRun(form())).resolves.toEqual({
      kind: "refused",
      message: "Only an owner or admin can stop runs.",
    });
    mocks.currentUserSession.mockResolvedValue({ role: "admin" });
    await expect(stopRun(form("  "))).resolves.toEqual({
      kind: "refused",
      message: "Enter a reason.",
    });
    expect(mocks.userApiRequestVoid).not.toHaveBeenCalled();
  });
});
