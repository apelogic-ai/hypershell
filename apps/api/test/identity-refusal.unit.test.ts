import assert from "node:assert/strict";
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";

import { createLocalJWKSet, exportJWK, SignJWT } from "jose";

import { createApiApplication, hashSecret } from "../src/api.ts";
import type { IdentityProvider, ProviderKeys } from "../src/identity.ts";

const providerKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const SUBJECT = "subject-that-must-not-be-logged";
const EMAIL = "person-not-logged@example.test";

function provider(providerId: string, tenantId: string, overrides: Partial<IdentityProvider> = {}): IdentityProvider {
  return {
    tenantId,
    providerId,
    issuer: `https://${providerId}.example.test`,
    audiences: [`${providerId}-client`],
    algorithms: ["RS256"],
    claims: { subject: "sub", email: "email", emailVerified: "email_verified", name: "name" },
    requiredClaims: {},
    emailVerification: "required",
    linkByEmail: true,
    ...overrides,
  };
}

const providers = [
  provider("workspace", "tenant-one", { requiredClaims: { hd: "example.test" } }),
  provider("mapped", "tenant-one", { claims: { subject: "uid", email: "email", emailVerified: "email_verified", name: "name" } }),
  provider("other", "tenant-two"),
];

async function idToken(
  providerId: string,
  claims: Record<string, unknown> = {},
  options: { key?: KeyObject; kid?: string; expiresAt?: number } = {},
): Promise<string> {
  const { issuer, audiences } = providers.find((candidate) => candidate.providerId === providerId) ??
    { issuer: `https://${providerId}.example.test`, audiences: [`${providerId}-client`] };
  return new SignJWT({ email: EMAIL, email_verified: true, hd: "example.test", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: options.kid ?? "provider-key" })
    .setIssuer(issuer)
    .setAudience(audiences[0]!)
    .setSubject(SUBJECT)
    .setIssuedAt()
    .setExpirationTime(options.expiresAt ?? "5m")
    .sign(options.key ?? providerKey.privateKey);
}

async function exchange(
  token: string,
  keys?: ProviderKeys,
): Promise<{ status: number; logs: string[] }> {
  const directory = await mkdtemp(join(tmpdir(), "hypershell-identity-refusal-"));
  const authorityKey = join(directory, "authority.pem");
  const runTokenKey = join(directory, "run-token.pem");
  await writeFile(authorityKey, generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }));
  await writeFile(
    runTokenKey,
    generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }),
  );
  const jwks = createLocalJWKSet({ keys: [{ ...await exportJWK(providerKey.publicKey), kid: "provider-key" }] });
  const application = createApiApplication({
    database: { driver: "aws-data-api", resourceArn: "cluster-arn", secretArn: "secret-arn", database: "hypershell" },
    leaseDurationSeconds: 90,
    authoritySigningPrivateKeyFile: authorityKey,
    authoritySigningKeyId: "authority-key-1",
    authorityFreshnessValidForSeconds: 60,
    authorityAdmissionBearerDigest: Buffer.alloc(32),
    ciIdentityVerifier: { async verify() { throw new Error("not used"); } },
    runTokenSigningPrivateKeyFile: runTokenKey,
    runTokenSigningKeyId: "run-token-key-1",
    runTokenAudience: "test-gateway",
    runTokenValidForSeconds: 300,
    portalClients: [{ tenantId: "tenant-one", clientId: "portal-client", secretDigest: hashSecret("client-secret") }],
    portalTokenAudience: "portal-audience",
    trustedIdentityProviders: providers,
    identityProviderKeys: keys ?? (() => jwks),
  });
  await new Promise<void>((resolve) => application.server.listen(0, "127.0.0.1", resolve));
  const logged = mock.method(console, "error", () => {});
  try {
    const { port } = application.server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/auth/token`, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from("portal-client:client-secret").toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: token,
        subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
      }).toString(),
    });
    await response.body?.cancel();
    return { status: response.status, logs: logged.mock.calls.map((call) => call.arguments.map(String).join(" ")) };
  } finally {
    logged.mock.restore();
    await application.close();
    await rm(directory, { recursive: true, force: true });
  }
}

async function refusal(
  token: string,
  expected: Record<string, unknown>,
  options: { keys?: ProviderKeys; status?: number } = {},
): Promise<void> {
  const { status, logs } = await exchange(token, options.keys);
  assert.equal(status, options.status ?? 401);
  const lines = logs.filter((line) => line.includes("identity_refused"));
  assert.equal(lines.length, 1, logs.join("\n"));
  assert.deepEqual(JSON.parse(lines[0]!), { event: "identity_refused", ...expected });
  for (const line of logs) {
    assert.ok(!line.includes(token), "the token must not be logged");
    assert.ok(!line.includes(SUBJECT), "the subject must not be logged");
    assert.ok(!line.includes(EMAIL), "the email must not be logged");
  }
}

test("a token from no trusted provider is logged as no_matching_provider", async () => {
  await refusal(await idToken("unknown"), { reason: "no_matching_provider" });
});

test("a provider of another tenant is logged as tenant_mismatch", async () => {
  await refusal(await idToken("other"), { reason: "tenant_mismatch", providerId: "other" });
});

test("verification failures are logged with the jose error code and claim", async () => {
  await refusal(
    await idToken("workspace", {}, { expiresAt: Math.floor(Date.now() / 1000) - 3600 }),
    { reason: "verify_failed", providerId: "workspace", code: "ERR_JWT_EXPIRED", claim: "exp" },
  );
  await refusal(
    await idToken("workspace", { nbf: Math.floor(Date.now() / 1000) + 3600 }),
    { reason: "verify_failed", providerId: "workspace", code: "ERR_JWT_CLAIM_VALIDATION_FAILED", claim: "nbf" },
  );
  await refusal(
    await idToken("workspace", {}, { key: otherKey.privateKey }),
    { reason: "verify_failed", providerId: "workspace", code: "ERR_JWS_SIGNATURE_VERIFICATION_FAILED" },
  );
  await refusal(
    await idToken("workspace", {}, { kid: "rotated-key" }),
    { reason: "verify_failed", providerId: "workspace", code: "ERR_JWKS_NO_MATCHING_KEY" },
  );
});

test("claim refusals are logged by reason and claim name", async () => {
  await refusal(await idToken("mapped"), { reason: "missing_subject", providerId: "mapped" });
  await refusal(
    await idToken("workspace", { hd: "elsewhere.test" }),
    { reason: "required_claim_mismatch", providerId: "workspace", claim: "hd" },
  );
  await refusal(await idToken("workspace", { email: undefined }), { reason: "email_missing", providerId: "workspace" });
  await refusal(
    await idToken("workspace", { email_verified: undefined }),
    { reason: "email_unverified", providerId: "workspace" },
  );
});

test("unavailable provider keys return a retryable 503 and are logged as keys_unavailable", async () => {
  const unavailable: ProviderKeys = () => async () => {
    throw new TypeError("fetch failed");
  };
  await refusal(
    await idToken("workspace"),
    { reason: "keys_unavailable", providerId: "workspace" },
    { keys: unavailable, status: 503 },
  );
});
