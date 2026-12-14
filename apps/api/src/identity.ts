import { randomUUID } from "node:crypto";

import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTVerifyGetKey } from "jose";

import type { Database, DatabaseSession } from "./database.ts";

export interface IdentityProviderClaims {
  subject: string;
  email: string;
  emailVerified: string;
  name: string;
}

export interface IdentityProvider {
  tenantId: string;
  providerId: string;
  issuer: string;
  audiences: readonly string[];
  jwksUri?: string;
  algorithms: readonly string[];
  claims: IdentityProviderClaims;
  requiredClaims: Readonly<Record<string, string>>;
  emailVerification: "required" | "not_required";
  linkByEmail: boolean;
}

export interface VerifiedIdentity {
  provider: IdentityProvider;
  subject: string;
  email?: string;
  emailVerified: boolean;
  // The person's name, when the provider gives a usable one. Never required.
  name?: string;
}

export type ProviderKeys = (provider: IdentityProvider) => JWTVerifyGetKey;

// Asymmetric algorithms only: a symmetric algorithm would let anyone holding the
// provider's public key mint tokens.
export const ALLOWED_PROVIDER_ALGORITHMS: ReadonlySet<string> = new Set([
  "RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA",
]);

const CLOCK_TOLERANCE_SECONDS = 60;

export type IdentityRefusalReason =
  | "no_matching_provider"
  | "tenant_mismatch"
  | "verify_failed"
  | "missing_subject"
  | "required_claim_mismatch"
  | "email_missing"
  | "email_unverified";

// Why a token was refused, for operators: the reason, the provider and, for verification
// failures, the jose error code and claim name. Never the token, its subject or its email.
export interface IdentityRefusalDetails {
  reason: IdentityRefusalReason;
  providerId?: string;
  code?: string;
  claim?: string;
}

export class IdentityRefused extends Error {
  readonly details: IdentityRefusalDetails;

  constructor(details: IdentityRefusalDetails) {
    super("The identity token could not be accepted.");
    this.name = "IdentityRefused";
    this.details = details;
  }
}

// The provider's signing keys could not be fetched, so the token could not be checked at all.
export class ProviderKeysUnavailable extends Error {
  readonly providerId: string;

  constructor(providerId: string) {
    super("The identity provider's keys are unavailable.");
    this.name = "ProviderKeysUnavailable";
    this.providerId = providerId;
  }
}

// jose codes that mean the key set itself could not be obtained, as opposed to a bad token.
const KEY_FETCH_ERROR_CODES = new Set(["ERR_JWKS_TIMEOUT", "ERR_JWKS_INVALID", "ERR_JOSE_GENERIC"]);

function audiencesOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

// The issuer and audience together select one provider, and through it one tenant.
function selectProvider(
  token: string,
  providers: readonly IdentityProvider[],
): IdentityProvider | undefined {
  let claims: Record<string, unknown>;
  try {
    claims = decodeJwt(token);
  } catch {
    return undefined;
  }
  const audiences = audiencesOf(claims.aud);
  return providers.find((provider) =>
    provider.issuer === claims.iss &&
    provider.audiences.some((audience) => audiences.includes(audience))
  );
}

export async function verifyProviderToken(
  token: string,
  tenantId: string,
  providers: readonly IdentityProvider[],
  keys: ProviderKeys,
): Promise<VerifiedIdentity> {
  const provider = selectProvider(token, providers);
  if (provider === undefined) throw new IdentityRefused({ reason: "no_matching_provider" });
  const providerId = provider.providerId;
  if (provider.tenantId !== tenantId) throw new IdentityRefused({ reason: "tenant_mismatch", providerId });
  let payload: Record<string, unknown>;
  try {
    ({ payload } = await jwtVerify(token, keys(provider), {
      issuer: provider.issuer,
      audience: [...provider.audiences],
      algorithms: [...provider.algorithms],
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      requiredClaims: ["exp"],
    }));
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (typeof code !== "string" || !code.startsWith("ERR_") || KEY_FETCH_ERROR_CODES.has(code)) {
      throw new ProviderKeysUnavailable(providerId);
    }
    const claim = (error as { claim?: unknown }).claim;
    throw new IdentityRefused({
      reason: "verify_failed",
      providerId,
      code,
      ...(typeof claim === "string" ? { claim } : {}),
    });
  }
  const subject = payload[provider.claims.subject];
  if (typeof subject !== "string" || subject.length === 0) {
    throw new IdentityRefused({ reason: "missing_subject", providerId });
  }
  for (const [name, value] of Object.entries(provider.requiredClaims)) {
    if (payload[name] !== value) throw new IdentityRefused({ reason: "required_claim_mismatch", providerId, claim: name });
  }
  const email = payload[provider.claims.email];
  const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  const hasEmail = normalizedEmail.length > 0;
  if (provider.emailVerification === "required") {
    if (!hasEmail) throw new IdentityRefused({ reason: "email_missing", providerId });
    if (payload[provider.claims.emailVerified] !== true) {
      throw new IdentityRefused({ reason: "email_unverified", providerId });
    }
  }
  const name = displayName(payload[provider.claims.name]);
  return {
    provider,
    subject,
    ...(hasEmail ? { email: normalizedEmail } : {}),
    emailVerified: provider.emailVerification === "required",
    ...(name === undefined ? {} : { name }),
  };
}

// The name claim as given, trimmed. One with a control character is not used; a sign-in never depends on it.
function displayName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  return name.length === 0 || /\p{Cc}/u.test(name) ? undefined : name;
}

export async function discoveredJwksUri(issuer: string): Promise<string> {
  const response = await fetch(`${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`);
  if (!response.ok) throw new Error("The identity provider configuration could not be read.");
  const configuration = await response.json() as { jwks_uri?: unknown };
  const jwksUri = configuration.jwks_uri;
  if (typeof jwksUri !== "string" || !jwksUri.startsWith("https://")) {
    throw new Error("The identity provider configuration has no HTTPS JWKS URI.");
  }
  return jwksUri;
}

// Fetches each provider's keys from its configured JWKS URI, or from OpenID discovery,
// and keeps them cached; a failed lookup is retried on the next token.
export function remoteProviderKeys(): ProviderKeys {
  const keySets = new Map<string, Promise<JWTVerifyGetKey>>();
  return (provider) => async (header, token) => {
    const key = `${provider.tenantId}\u0000${provider.providerId}`;
    let keySet = keySets.get(key);
    if (keySet === undefined) {
      keySet = (async () =>
        createRemoteJWKSet(new URL(provider.jwksUri ?? await discoveredJwksUri(provider.issuer)))
      )();
      keySets.set(key, keySet);
      keySet.catch(() => keySets.delete(key));
    }
    return (await keySet)(header, token);
  };
}

// Resolves a verified identity to a HyperShell user in its tenant, creating or
// linking the user on the identity's first sign-in. Only a provider trusted for
// linking can match, or set, a user's linking email.
export async function resolveUser(sql: Database, identity: VerifiedIdentity): Promise<string> {
  const { provider, subject } = identity;
  const linkEmail = provider.linkByEmail && identity.email !== undefined ? identity.email : null;
  return sql.begin(async (transaction) => {
    const known = await transaction<Array<{ user_id: string }>>`
      SELECT user_id FROM end_user_identities
      WHERE tenant_id = ${provider.tenantId} AND issuer = ${provider.issuer} AND subject = ${subject}
    `;
    if (known[0] !== undefined) {
      await recordDisplayName(transaction, provider.tenantId, known[0].user_id, identity.name);
      return known[0].user_id;
    }

    let userId: string | undefined;
    if (linkEmail !== null) {
      const created = await transaction<Array<{ user_id: string }>>`
        INSERT INTO end_users (user_id, tenant_id, link_email, created_at)
        VALUES (${transaction.uuid(randomUUID())}, ${provider.tenantId}, ${linkEmail}, ${new Date()})
        ON CONFLICT (tenant_id, link_email) WHERE link_email IS NOT NULL DO NOTHING
        RETURNING user_id
      `;
      userId = created[0]?.user_id;
      if (userId === undefined) {
        const linked = await transaction<Array<{ user_id: string }>>`
          SELECT user_id FROM end_users
          WHERE tenant_id = ${provider.tenantId} AND link_email = ${linkEmail}
        `;
        userId = linked[0]?.user_id;
      }
    } else {
      const created = await transaction<Array<{ user_id: string }>>`
        INSERT INTO end_users (user_id, tenant_id, link_email, created_at)
        VALUES (${transaction.uuid(randomUUID())}, ${provider.tenantId}, NULL, ${new Date()})
        RETURNING user_id
      `;
      userId = created[0]?.user_id;
    }
    if (userId === undefined) throw new Error("The user could not be resolved.");

    const attached = await transaction<Array<{ user_id: string }>>`
      INSERT INTO end_user_identities (tenant_id, issuer, subject, user_id, provider_id, created_at)
      VALUES (
        ${provider.tenantId}, ${provider.issuer}, ${subject}, ${transaction.uuid(userId)},
        ${provider.providerId}, ${new Date()}
      )
      ON CONFLICT (tenant_id, issuer, subject) DO NOTHING
      RETURNING user_id
    `;
    const resolved = attached[0]?.user_id ?? (await transaction<Array<{ user_id: string }>>`
      SELECT user_id FROM end_user_identities
      WHERE tenant_id = ${provider.tenantId} AND issuer = ${provider.issuer} AND subject = ${subject}
    `)[0]?.user_id;
    if (resolved === undefined) throw new Error("The identity could not be resolved.");
    // The first verified user to sign in to a tenant becomes its owner. Ownership comes only
    // from this verified sign-in; the primary key keeps exactly one owner under concurrent sign-ins.
    await transaction`
      INSERT INTO tenant_owners (tenant_id, user_id, created_at)
      VALUES (${provider.tenantId}, ${transaction.uuid(resolved)}, ${new Date()})
      ON CONFLICT (tenant_id) DO NOTHING
    `;
    await recordDisplayName(transaction, provider.tenantId, resolved, identity.name);
    return resolved;
  });
}

// Records the name the provider gave at this sign-in on the person's user in this tenant. Without one, the last
// name stays.
async function recordDisplayName(
  transaction: DatabaseSession,
  tenantId: string,
  userId: string,
  name: string | undefined,
): Promise<void> {
  if (name === undefined) return;
  await transaction`
    UPDATE end_users SET display_name = ${name}
    WHERE user_id = ${transaction.uuid(userId)} AND tenant_id = ${tenantId}
      AND display_name IS DISTINCT FROM ${name}
  `;
}
