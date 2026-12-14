import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readWebConfig: vi.fn(),
  currentUserSession: vi.fn(),
  userApiRequest: vi.fn(),
  userApiRequestVoid: vi.fn(),
}));

vi.mock("@/lib/config.ts", () => ({
  readWebConfig: mocks.readWebConfig,
  delegatedConnectionsEnabled: (config: { delegatedConnectionTenants: string[] }, tenantId: string) =>
    config.delegatedConnectionTenants.includes(tenantId),
}));
vi.mock("@/lib/user-session.ts", () => ({ currentUserSession: mocks.currentUserSession }));
vi.mock("@/lib/user-api.ts", () => ({
  UserApiError: class extends Error {},
  UserSignInRequired: class extends Error {},
  userApiRequest: mocks.userApiRequest,
  userApiRequestVoid: mocks.userApiRequestVoid,
}));

import {
  confirmAuthorization,
  createConnection,
  readAuthorization,
  readConnectionAuthorizationOutcome,
  startAuthorization,
} from "./actions";

describe("connection actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.readWebConfig.mockReturnValue({ delegatedConnectionTenants: [] });
    mocks.currentUserSession.mockResolvedValue({
      userId: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b",
      tenantId: "tenant-one",
      role: "admin",
    });
  });

  it("refuses delegated OAuth app setup while the feature flag is off", async () => {
    const result = await createConnection({
      backendId: "4f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5c",
      connectionKind: "tracker",
      mode: "delegated",
      name: "tracker-oauth",
      displayName: "Tracker OAuth",
      parameters: {},
      scopes: ["work:read"],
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
    expect(result).toEqual({ kind: "refused", message: "Connect is not enabled for this organization." });
    expect(mocks.userApiRequest).not.toHaveBeenCalled();
  });

  it("refuses a tenant that is absent from a non-empty allowlist", async () => {
    mocks.readWebConfig.mockReturnValue({ delegatedConnectionTenants: ["tenant-two"] });
    const result = await createConnection({
      backendId: "4f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5c",
      connectionKind: "tracker",
      mode: "delegated",
      name: "tracker-oauth",
      displayName: "Tracker OAuth",
      parameters: {},
      scopes: ["work:read"],
      encryptedValue: {
        format: "encrypted", version: 2, issuedAt: 1_796_817_600,
        suite: "RSA-OAEP-256+A256GCM",
        recipients: [{ keyId: "key-1", algorithm: "RSA-OAEP-256", encapsulation: "wrapped" }],
        nonce: "nonce", ciphertext: "ciphertext",
      },
    });
    expect(result).toEqual({ kind: "refused", message: "Connect is not enabled for this organization." });
    expect(mocks.userApiRequest).not.toHaveBeenCalled();
  });

  it("refuses every delegated authorization action for a tenant outside the allowlist", async () => {
    mocks.readWebConfig.mockReturnValue({ delegatedConnectionTenants: ["tenant-two"] });
    const connectionId = "4f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5c";
    const requestId = "5f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5c";
    const refusal = { kind: "refused", message: "Connect is not enabled for this organization." };

    await expect(startAuthorization(connectionId)).resolves.toEqual(refusal);
    await expect(readAuthorization(connectionId, requestId)).resolves.toEqual(refusal);
    await expect(confirmAuthorization(connectionId, requestId, "session-uri")).resolves.toEqual(refusal);
    await expect(readConnectionAuthorizationOutcome(connectionId)).resolves.toEqual(refusal);

    expect(mocks.userApiRequest).not.toHaveBeenCalled();
    expect(mocks.userApiRequestVoid).not.toHaveBeenCalled();
  });
});
