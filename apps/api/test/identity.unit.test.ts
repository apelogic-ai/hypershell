import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, type KeyObject } from "node:crypto";
import { test } from "node:test";

import { createLocalJWKSet, exportJWK, SignJWT } from "jose";

import { readTrustedIdentityProviders } from "../src/config.ts";
import {
  IdentityRefused,
  verifyProviderToken,
  type IdentityProvider,
  type ProviderKeys,
} from "../src/identity.ts";

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherRsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });

const workspace: IdentityProvider = {
  tenantId: "tenant-one",
  providerId: "workspace",
  issuer: "https://accounts.example.test",
  audiences: ["portal-one"],
  algorithms: ["RS256"],
  claims: { subject: "sub", email: "email", emailVerified: "email_verified", name: "name" },
  requiredClaims: { hd: "example.test" },
  emailVerification: "required",
  linkByEmail: true,
};
const directory: IdentityProvider = {
  tenantId: "tenant-two",
  providerId: "directory",
  issuer: "https://directory.example.test",
  audiences: ["portal-two"],
  algorithms: ["RS256"],
  claims: { subject: "sub", email: "email", emailVerified: "email_verified", name: "name" },
  requiredClaims: {},
  emailVerification: "not_required",
  linkByEmail: false,
};
const providers = [workspace, directory];

async function keysFor(...keys: KeyObject[]): Promise<ProviderKeys> {
  const jwks = createLocalJWKSet({
    keys: await Promise.all(keys.map(async (key, index) => ({
      ...await exportJWK(key),
      kid: `key-${index}`,
    }))),
  });
  return () => jwks;
}

async function idToken(
  claims: Record<string, unknown>,
  options: { key?: KeyObject; alg?: string; kid?: string; expiresIn?: string | number } = {},
): Promise<string> {
  let token = new SignJWT({
    email: "person@example.test",
    email_verified: true,
    hd: "example.test",
    ...claims,
  })
    .setProtectedHeader({ alg: options.alg ?? "RS256", kid: options.kid ?? "key-0" })
    .setIssuer(String(claims.iss ?? workspace.issuer))
    .setAudience((claims.aud as string | string[] | undefined) ?? "portal-one")
    .setSubject(String(claims.sub ?? "subject-one"))
    .setIssuedAt();
  token = token.setExpirationTime(options.expiresIn ?? "5m");
  return token.sign(options.key ?? rsa.privateKey);
}

async function refused(promise: Promise<unknown>): Promise<void> {
  await assert.rejects(promise, (error) => error instanceof IdentityRefused);
}

test("a token from a trusted provider resolves to its provider, subject and email", async () => {
  const keys = await keysFor(rsa.publicKey);
  const identity = await verifyProviderToken(
    await idToken({ email: "Person@Example.Test" }),
    "tenant-one",
    providers,
    keys,
  );

  assert.equal(identity.provider.providerId, "workspace");
  assert.equal(identity.subject, "subject-one");
  assert.equal(identity.email, "person@example.test");
  assert.equal(identity.emailVerified, true);
});

test("tokens from untrusted issuers or audiences are refused", async () => {
  const keys = await keysFor(rsa.publicKey);
  await refused(verifyProviderToken(
    await idToken({ iss: "https://elsewhere.example.test" }), "tenant-one", providers, keys,
  ));
  await refused(verifyProviderToken(
    await idToken({ aud: "another-application" }), "tenant-one", providers, keys,
  ));
});

test("a provider of another tenant is refused for this tenant's portal client", async () => {
  const keys = await keysFor(rsa.publicKey);
  await refused(verifyProviderToken(
    await idToken({ iss: directory.issuer, aud: "portal-two" }), "tenant-one", providers, keys,
  ));
});

test("expired and not-yet-valid tokens are refused", async () => {
  const keys = await keysFor(rsa.publicKey);
  await refused(verifyProviderToken(
    await idToken({}, { expiresIn: Math.floor(Date.now() / 1000) - 3600 }),
    "tenant-one",
    providers,
    keys,
  ));
  await refused(verifyProviderToken(
    await idToken({ nbf: Math.floor(Date.now() / 1000) + 3600 }),
    "tenant-one",
    providers,
    keys,
  ));
});

test("algorithms outside the provider's list are refused, including none and HMAC with the public key", async () => {
  const keys = await keysFor(rsa.publicKey, ec.publicKey);
  await refused(verifyProviderToken(
    await idToken({}, { key: ec.privateKey, alg: "ES256", kid: "key-1" }),
    "tenant-one",
    providers,
    keys,
  ));

  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const payload = encode({
    iss: workspace.issuer, aud: "portal-one", sub: "subject-one", iat: now, exp: now + 300,
    email: "person@example.test", email_verified: true, hd: "example.test",
  });
  const unsigned = `${encode({ alg: "none" })}.${payload}.`;
  await refused(verifyProviderToken(unsigned, "tenant-one", providers, keys));

  const hmacInput = `${encode({ alg: "HS256", kid: "key-0" })}.${payload}`;
  const publicPem = rsa.publicKey.export({ type: "spki", format: "pem" });
  const hmac = createHmac("sha256", publicPem).update(hmacInput).digest("base64url");
  await refused(verifyProviderToken(`${hmacInput}.${hmac}`, "tenant-one", providers, keys));
});

test("a token signed by another key is refused", async () => {
  const keys = await keysFor(rsa.publicKey);
  await refused(verifyProviderToken(
    await idToken({}, { key: otherRsa.privateKey }), "tenant-one", providers, keys,
  ));
});

test("a missing or different required claim is refused", async () => {
  const keys = await keysFor(rsa.publicKey);
  await refused(verifyProviderToken(
    await idToken({ hd: undefined }), "tenant-one", providers, keys,
  ));
  await refused(verifyProviderToken(
    await idToken({ hd: "elsewhere.test" }), "tenant-one", providers, keys,
  ));
});

test("a required-verification provider refuses a missing email or an unverified one", async () => {
  const keys = await keysFor(rsa.publicKey);
  await refused(verifyProviderToken(
    await idToken({ email: undefined }), "tenant-one", providers, keys,
  ));
  await refused(verifyProviderToken(
    await idToken({ email_verified: false }), "tenant-one", providers, keys,
  ));
  await refused(verifyProviderToken(
    await idToken({ email_verified: undefined }), "tenant-one", providers, keys,
  ));
});

test("a provider that does not require verification accepts a token without the verified flag", async () => {
  const keys = await keysFor(rsa.publicKey);
  const identity = await verifyProviderToken(
    await idToken({ iss: directory.issuer, aud: "portal-two", email_verified: undefined }),
    "tenant-two",
    providers,
    keys,
  );

  assert.equal(identity.provider.providerId, "directory");
  assert.equal(identity.email, "person@example.test");
});

test("trusted provider configuration parses with safe defaults", () => {
  const parsed = readTrustedIdentityProviders(JSON.stringify([{
    tenantId: "tenant-one",
    providerId: "directory",
    issuer: "https://directory.example.test",
    audiences: ["portal-one"],
    algorithms: ["RS256"],
  }]));

  assert.deepEqual(parsed, [{
    tenantId: "tenant-one",
    providerId: "directory",
    issuer: "https://directory.example.test",
    audiences: ["portal-one"],
    algorithms: ["RS256"],
    claims: { subject: "sub", email: "email", emailVerified: "email_verified", name: "name" },
    requiredClaims: {},
    emailVerification: "required",
    linkByEmail: false,
  }]);
  assert.deepEqual(readTrustedIdentityProviders(undefined), []);
  // The admin chooses which claim holds the person's name.
  assert.equal(readTrustedIdentityProviders(JSON.stringify([{
    tenantId: "tenant-one",
    providerId: "directory",
    issuer: "https://directory.example.test",
    audiences: ["portal-one"],
    algorithms: ["RS256"],
    claims: { name: "display_name" },
  }]))[0]!.claims.name, "display_name");
});

test("trusted provider configuration refuses unsafe or ambiguous providers", () => {
  const base = {
    tenantId: "tenant-one",
    providerId: "directory",
    issuer: "https://directory.example.test",
    audiences: ["portal-one"],
    algorithms: ["RS256"],
  };
  for (const [change, message] of [
    [{ algorithms: ["HS256"] }, /algorithms/],
    [{ algorithms: ["none"] }, /algorithms/],
    [{ algorithms: [] }, /algorithms/],
    [{ issuer: "http://directory.example.test" }, /issuer/],
    [{ audiences: [] }, /audiences/],
    [{ jwksUri: "http://directory.example.test/keys" }, /jwksUri/],
    [{ emailVerification: "sometimes" }, /emailVerification/],
    [{ linkByEmail: "yes" }, /linkByEmail/],
    [{ requiredClaims: { hd: 1 } }, /requiredClaims/],
  ] as const) {
    assert.throws(
      () => readTrustedIdentityProviders(JSON.stringify([{ ...base, ...change }])),
      message,
    );
  }
  assert.throws(
    () => readTrustedIdentityProviders(JSON.stringify([
      base,
      { ...base, tenantId: "tenant-two", providerId: "other" },
    ])),
    /issuer and audience/,
  );
  assert.throws(
    () => readTrustedIdentityProviders(JSON.stringify([
      base,
      { ...base, audiences: ["portal-two"] },
    ])),
    /providerId/,
  );
});

test("the provider's name claim is read trimmed, and a missing or unusable one is simply absent", async () => {
  const keys = await keysFor(rsa.publicKey);
  const verify = async (claims: Record<string, unknown>) =>
    verifyProviderToken(await idToken({ email: "person@example.test", ...claims }), "tenant-one", providers, keys);

  assert.equal((await verify({ name: "  Alex Example  " })).name, "Alex Example");
  assert.equal((await verify({ name: "A".repeat(500) })).name, "A".repeat(500));
  for (const name of [undefined, "", "   ", 42, "Alex\u0000Example", "Alex\nExample", "Alex\u007fExample"]) {
    const identity = await verify({ name });
    assert.equal(identity.name, undefined, JSON.stringify(name));
    assert.equal(identity.subject, "subject-one");
  }
});
