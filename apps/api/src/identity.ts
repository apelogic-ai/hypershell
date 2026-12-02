import { randomUUID } from "node:crypto";

import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTVerifyGetKey } from "jose";

import type { Database } from "./database.ts";

export interface IdentityProviderClaims {
  subject: string;
  email: string;
  emailVerified: string;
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
}

export type ProviderKeys = (provider: IdentityProvider) => JWTVerifyGetKey;

// Asymmetric algorithms only: a symmetric algorithm would let anyone holding the
// provider's public key mint tokens.
export const ALLOWED_PROVIDER_ALGORITHMS: ReadonlySet<string> = new Set([
  "RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA",
]);

const CLOCK_TOLERANCE_SECONDS = 60;

export class IdentityRefused extends Error {
  constructor() {
    super("The identity token could not be accepted.");
    this.name = "IdentityRefused";
  }
}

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
  if (provider === undefined || provider.tenantId !== tenantId) throw new IdentityRefused();
  let payload: Record<string, unknown>;
  try {
    ({ payload } = await jwtVerify(token, keys(provider), {
      issuer: provider.issuer,
      audience: [...provider.audiences],
      algorithms: [...provider.algorithms],
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      requiredClaims: ["exp"],
    }));
  } catch {
    throw new IdentityRefused();
  }
  const subject = payload[provider.claims.subject];
  if (typeof subject !== "string" || subject.length === 0) throw new IdentityRefused();
  for (const [name, value] of Object.entries(provider.requiredClaims)) {
    if (payload[name] !== value) throw new IdentityRefused();
  }
  const email = payload[provider.claims.email];
  const hasEmail = typeof email === "string" && email.length > 0;
  if (
    provider.emailVerification === "required" &&
    (!hasEmail || payload[provider.claims.emailVerified] !== true)
  ) {
    throw new IdentityRefused();
  }
  return {
    provider,
    subject,
    ...(hasEmail ? { email: email.toLowerCase() } : {}),
  };
}

async function discoveredJwksUri(issuer: string): Promise<string> {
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
    if (known[0] !== undefined) return known[0].user_id;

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
    if (attached[0] !== undefined) return attached[0].user_id;
    const raced = await transaction<Array<{ user_id: string }>>`
      SELECT user_id FROM end_user_identities
      WHERE tenant_id = ${provider.tenantId} AND issuer = ${provider.issuer} AND subject = ${subject}
    `;
    if (raced[0] === undefined) throw new Error("The identity could not be resolved.");
    return raced[0].user_id;
  });
}
