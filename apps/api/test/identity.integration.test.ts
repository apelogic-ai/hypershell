import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { createLocalJWKSet, decodeJwt, exportJWK, SignJWT } from "jose";

import { createApiApplication, hashSecret, type ApiApplication } from "../src/api.ts";
import type { IdentityProvider } from "../src/identity.ts";
import { integrationApiDatabase, integrationDatabase as sql } from "./integration-database.ts";

const keyDirectory = mkdtempSync(join(tmpdir(), "hypershell-identity-"));
const authorityKeyFile = join(keyDirectory, "authority.pem");
const tokenKeyFile = join(keyDirectory, "token.pem");
writeFileSync(
  authorityKeyFile,
  generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }),
  { mode: 0o600 },
);
writeFileSync(
  tokenKeyFile,
  generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "pem", type: "pkcs8" }),
  { mode: 0o600 },
);
const providerKey = generateKeyPairSync("rsa", { modulusLength: 2048 });

const clients = [
  { tenantId: "tenant-one", clientId: "identity-client-one", secret: "secret-one" },
  { tenantId: "tenant-two", clientId: "identity-client-two", secret: "secret-two" },
];

function provider(
  providerId: string,
  tenantId: string,
  overrides: Partial<IdentityProvider> = {},
): IdentityProvider {
  return {
    tenantId,
    providerId,
    issuer: `https://${providerId}.example.test`,
    audiences: [`${providerId}-portal`],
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
  provider("directory", "tenant-one", { emailVerification: "not_required" }),
  provider("open", "tenant-one", { linkByEmail: false }),
  provider("other", "tenant-two"),
];

let application: ApiApplication;
let baseUrl: string;

before(async () => {
  const jwks = createLocalJWKSet({ keys: [{ ...await exportJWK(providerKey.publicKey), kid: "provider-key" }] });
  application = createApiApplication({
    ...integrationApiDatabase,
    leaseDurationSeconds: 90,
    authoritySigningPrivateKeyFile: authorityKeyFile,
    authoritySigningKeyId: "authority-key-one",
    authorityFreshnessValidForSeconds: 60,
    authorityAdmissionBearerDigest: hashSecret("admission-token"),
    ciIdentityVerifier: { async verify() { throw new Error("not used"); } },
    runTokenSigningPrivateKeyFile: tokenKeyFile,
    runTokenSigningKeyId: "token-key-one",
    runTokenAudience: "gateway-audience",
    runTokenValidForSeconds: 300,
    portalClients: clients.map(({ tenantId, clientId, secret }) => ({
      tenantId,
      clientId,
      secretDigest: hashSecret(secret),
    })),
    portalTokenAudience: "portal-audience",
    portalTokenValidForSeconds: 300,
    publicOrigin: "https://api.example.test",
    trustedIdentityProviders: providers,
    userTokenValidForSeconds: 120,
    identityProviderKeys: () => jwks,
  });
  await new Promise<void>((resolve, reject) => {
    application.server.once("error", reject);
    application.server.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${(application.server.address() as AddressInfo).port}`;
});

after(async () => {
  await application.close();
  await sql.end();
  rmSync(keyDirectory, { recursive: true, force: true });
});

async function idToken(providerId: string, claims: Record<string, unknown>): Promise<string> {
  const { issuer, audiences } = providers.find((candidate) => candidate.providerId === providerId)!;
  return new SignJWT({ email_verified: true, hd: "example.test", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "provider-key" })
    .setIssuer(issuer)
    .setAudience(audiences[0]!)
    .setSubject(String(claims.sub ?? randomUUID()))
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(providerKey.privateKey);
}

function exchange(
  clientIndex: number,
  subjectToken: string,
  fields: Record<string, string> = {},
): Promise<Response> {
  const client = clients[clientIndex]!;
  return fetch(`${baseUrl}/api/v1/auth/token`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${client.clientId}:${client.secret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: subjectToken,
      subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
      ...fields,
    }).toString(),
  });
}

async function userIdFor(providerId: string, claims: Record<string, unknown>): Promise<string> {
  const response = await exchange(0, await idToken(providerId, claims));
  assert.equal(response.status, 200);
  const body = await response.json() as { access_token: string };
  return String(decodeJwt(body.access_token).user_id);
}

async function identityCount(subject: string): Promise<number> {
  const rows = await sql<Array<{ count: string | number }>>`
    SELECT count(*) AS count FROM end_user_identities WHERE subject = ${subject}
  `;
  return Number(rows[0]!.count);
}

test("token exchange issues a short-lived user token bound to the tenant, client and verified email", async () => {
  const email = `${randomUUID()}@example.test`;
  const identityToken = await idToken("workspace", { email });
  const response = await exchange(0, identityToken);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json() as {
    access_token: string;
    token_type: string;
    expires_in: number;
    issued_token_type: string;
  };
  assert.equal(body.token_type, "Bearer");
  assert.equal(body.expires_in, 120);
  assert.equal(body.issued_token_type, "urn:ietf:params:oauth:token-type:access_token");
  const claims = decodeJwt(body.access_token);
  assert.equal(claims.aud, "portal-audience");
  assert.equal(claims.tenant_id, "tenant-one");
  assert.equal(claims.client_id, "identity-client-one");
  assert.equal(typeof claims.user_id, "string");
  assert.equal(claims.sub, claims.user_id);
  assert.equal(claims.email, email);
  assert.equal(claims.email_verified, true);
  assert.ok(claims.role === "admin" || claims.role === "member");
  assert.equal(Number(claims.exp) - Number(claims.iat), 120);

  await sql`
    UPDATE tenant_owners SET user_id = ${sql.uuid(String(claims.user_id))}
    WHERE tenant_id = 'tenant-one'
  `;
  const adminResponse = await exchange(0, identityToken);
  assert.equal(adminResponse.status, 200);
  const admin = await adminResponse.json() as { access_token: string };
  assert.equal(decodeJwt(admin.access_token).role, "admin", "the existing tenant owner is represented as admin");

  const memberResponse = await exchange(0, await idToken("workspace", { email: `${randomUUID()}@example.test` }));
  assert.equal(memberResponse.status, 200);
  const member = await memberResponse.json() as { access_token: string };
  assert.equal(decodeJwt(member.access_token).role, "member");
});

test("the same identity always resolves to the same user", async () => {
  const subject = randomUUID();
  const email = `${randomUUID()}@example.test`;
  const first = await userIdFor("workspace", { sub: subject, email });
  const second = await userIdFor("workspace", { sub: subject, email: `${randomUUID()}@example.test` });

  assert.equal(second, first);
});

test("providers trusted for linking resolve one person to one user by email", async () => {
  const email = `${randomUUID()}@example.test`;
  const workspaceUser = await userIdFor("workspace", { email: email.toUpperCase() });
  const directoryUser = await userIdFor("directory", { email, email_verified: undefined });

  assert.equal(directoryUser, workspaceUser);
});

test("a provider not trusted for linking never links, and never becomes a link target", async () => {
  const email = `${randomUUID()}@example.test`;
  const openUser = await userIdFor("open", { email });
  const trustedUser = await userIdFor("workspace", { email });
  const secondTrusted = await userIdFor("directory", { email, email_verified: undefined });

  assert.notEqual(trustedUser, openUser);
  assert.equal(secondTrusted, trustedUser);
});

test("a portal client cannot exchange a token from another tenant's provider", async () => {
  const subject = randomUUID();
  const response = await exchange(1, await idToken("workspace", { sub: subject, email: "a@example.test" }));

  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "AUTHENTICATION_FAILED");
  assert.equal(await identityCount(subject), 0);
});

test("refused identity tokens create no user", async () => {
  const subject = randomUUID();
  for (const token of [
    await idToken("workspace", { sub: subject, email: "b@example.test", email_verified: false }),
    await idToken("workspace", { sub: subject, email: "b@example.test", hd: "elsewhere.test" }),
    await new SignJWT({ email: "b@example.test", email_verified: true })
      .setProtectedHeader({ alg: "RS256", kid: "provider-key" })
      .setIssuer("https://untrusted.example.test")
      .setAudience("workspace-portal")
      .setSubject(subject)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(providerKey.privateKey),
  ]) {
    const response = await exchange(0, token);
    assert.equal(response.status, 401);
  }
  assert.equal(await identityCount(subject), 0);
});

test("token exchange refuses other subject token types and extra parameters", async () => {
  const token = await idToken("workspace", { email: "c@example.test" });
  const variants: Array<Record<string, string>> = [
    { subject_token_type: "urn:ietf:params:oauth:token-type:access_token" },
    { scope: "admin" },
    { actor_token: token },
  ];
  for (const fields of variants) {
    const response = await exchange(0, token, fields);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "INVALID_REQUEST");
  }
});

test("a user token acts for its user on portal routes and refuses a different acting user", async () => {
  const response = await exchange(0, await idToken("workspace", { email: `${randomUUID()}@example.test` }));
  const { access_token: token } = await response.json() as { access_token: string };
  const userId = String(decodeJwt(token).user_id);

  const own = await fetch(`${baseUrl}/api/v1/backends`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(own.status, 200);
  const audit = await sql<Array<{ acting_user: string }>>`
    SELECT acting_user FROM portal_read_audit
    WHERE client_id = 'identity-client-one' AND acting_user = ${userId}
  `;
  assert.equal(audit.length, 1);

  const matching = await fetch(`${baseUrl}/api/v1/backends`, {
    headers: { authorization: `Bearer ${token}`, "x-acting-user": userId },
  });
  assert.equal(matching.status, 200);

  const other = await fetch(`${baseUrl}/api/v1/backends`, {
    headers: { authorization: `Bearer ${token}`, "x-acting-user": "someone-else" },
  });
  assert.equal(other.status, 403);
  assert.equal((await other.json()).code, "PERMISSION_DENIED");
});

async function displayName(userId: string): Promise<string | null> {
  const rows = await sql<Array<{ display_name: string | null }>>`
    SELECT display_name FROM end_users WHERE user_id = ${sql.uuid(userId)}
  `;
  return rows[0]!.display_name;
}

test("each sign-in records the provider's name for the person, and never needs one", async () => {
  const subject = randomUUID();
  const email = `${randomUUID()}@example.test`;
  const userId = await userIdFor("workspace", { sub: subject, email });
  assert.equal(await displayName(userId), null);

  await userIdFor("workspace", { sub: subject, email, name: " Alex Example " });
  assert.equal(await displayName(userId), "Alex Example");

  await userIdFor("workspace", { sub: subject, email, name: "Alex Renamed" });
  assert.equal(await displayName(userId), "Alex Renamed");

  // A sign-in without a usable name keeps the last one and still succeeds.
  await userIdFor("workspace", { sub: subject, email });
  await userIdFor("workspace", { sub: subject, email, name: "Alex\u0000Renamed" });
  assert.equal(await displayName(userId), "Alex Renamed");
});
