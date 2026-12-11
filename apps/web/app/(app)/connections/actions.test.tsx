import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readWebConfig: vi.fn(),
  currentUserSession: vi.fn(),
  userApiRequest: vi.fn(),
}));

vi.mock("@/lib/config.ts", () => ({ readWebConfig: mocks.readWebConfig }));
vi.mock("@/lib/user-session.ts", () => ({ currentUserSession: mocks.currentUserSession }));
vi.mock("@/lib/user-api.ts", () => ({
  UserApiError: class extends Error {},
  UserSignInRequired: class extends Error {},
  userApiRequest: mocks.userApiRequest,
  userApiRequestVoid: vi.fn(),
}));

import { createConnection } from "./actions";

describe("connection actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.readWebConfig.mockReturnValue({ delegatedConnectionsEnabled: false });
    mocks.currentUserSession.mockResolvedValue({
      userId: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b",
      role: "admin",
    });
  });

  it("refuses delegated OAuth app setup while the feature flag is off", async () => {
    const result = await createConnection({
      backendId: "4f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5c",
      connectionKind: "jira",
      mode: "delegated",
      name: "jira-oauth",
      displayName: "Jira OAuth",
      parameters: {},
      encryptedValue: {
        format: "encrypted",
        version: 2,
        issuedAt: 1_796_817_600,
        suite: "RSA-OAEP-256+A256GCM",
        recipients: [{ keyId: "key-1", algorithm: "RSA-OAEP-256", encapsulation: "wrapped" }],
        nonce: "nonce",
        ciphertext: "ciphertext",
      },
    });
    expect(result).toEqual({ kind: "refused", message: "Connect is not enabled yet." });
    expect(mocks.userApiRequest).not.toHaveBeenCalled();
  });
});
