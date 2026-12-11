import { createHash, createHmac, randomBytes } from "node:crypto";

import type { WebConfig, WebProvider } from "./config.ts";
import type { Session } from "./session.ts";
import { safeReturnPath } from "./sign-in-return.ts";

const CLOCK_SKEW_SECONDS = 60;
const TOKEN_EXCHANGE_GRANT = "urn:ietf:params:oauth:grant-type:token-exchange";
const ID_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:id_token";

export interface ProviderEndpoints {
  authorization_endpoint: string;
  token_endpoint: string;
}

export interface SignInDependencies {
  random(size: number): Buffer;
  discover(issuer: string): Promise<ProviderEndpoints>;
  fetch: typeof fetch;
  now(): number;
}

// What the browser carries, sealed, between leaving for the provider and coming back.
export interface Transaction {
  providerId: string;
  state: string;
  codeVerifier: string;
  nonce: string;
  next: string;
}

export class UnknownProviderError extends Error {
  constructor() {
    super("The sign-in provider is not configured.");
    this.name = "UnknownProviderError";
  }
}

export type SignInFailureReason =
  | "transaction_missing"
  | "provider_error"
  | "provider_mismatch"
  | "state_mismatch"
  | "code_missing"
  | "provider_refused"
  | "nonce_mismatch"
  | "token_invalid"
  | "api_refused"
  | "api_unreachable";

export class SignInFailure extends Error {
  readonly reason: SignInFailureReason;
  readonly details: { status?: number };

  constructor(reason: SignInFailureReason, details: { status?: number } = {}) {
    super("Sign-in could not be completed.");
    this.name = "SignInFailure";
    this.reason = reason;
    this.details = details;
  }
}

// The one log line for a failed sign-in: a reason and an HTTP status at most, never a token or claim.
export function signInFailureLine(error: unknown): Record<string, unknown> {
  return error instanceof SignInFailure
    ? { event: "web_sign_in_failed", reason: error.reason, ...error.details }
    : { event: "web_sign_in_failed", reason: "unexpected", error: error instanceof Error ? error.name : "Error" };
}

export function callbackUri(appOrigin: string, providerId: string): string {
  return `${appOrigin}/auth/${encodeURIComponent(providerId)}/callback`;
}

export function findProvider(config: WebConfig, providerId: string | null | undefined): WebProvider | undefined {
  return config.providers.find((provider) => provider.id === providerId);
}

function derived(label: string, entropy: Buffer): string {
  return createHmac("sha256", entropy).update(label).digest("base64url");
}

export async function beginSignIn(
  config: WebConfig,
  providerId: string | null | undefined,
  next: string | null | undefined,
  dependencies: SignInDependencies,
): Promise<{ location: string; transaction: Transaction }> {
  const provider = findProvider(config, providerId);
  if (provider === undefined) throw new UnknownProviderError();
  const entropy = dependencies.random(32);
  const transaction: Transaction = {
    providerId: provider.id,
    state: derived("state", entropy),
    codeVerifier: derived("verifier", entropy),
    nonce: derived("nonce", entropy),
    next: safeReturnPath(next),
  };
  const endpoints = await dependencies.discover(provider.issuer);
  const location = new URL(endpoints.authorization_endpoint);
  for (const [name, value] of Object.entries({
    ...provider.authorizationParams,
    response_type: "code",
    client_id: provider.clientId,
    redirect_uri: callbackUri(config.appOrigin, provider.id),
    scope: provider.scopes.join(" "),
    state: transaction.state,
    nonce: transaction.nonce,
    code_challenge: createHash("sha256").update(transaction.codeVerifier).digest("base64url"),
    code_challenge_method: "S256",
  })) {
    location.searchParams.set(name, value);
  }
  return { location: location.toString(), transaction };
}

function jwtClaims(token: unknown): Record<string, unknown> | undefined {
  if (typeof token !== "string") return undefined;
  const payload = token.split(".")[1];
  if (payload === undefined) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as unknown;
    return claims !== null && typeof claims === "object" ? claims as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

async function redeemCode(
  config: WebConfig,
  provider: WebProvider,
  code: string,
  codeVerifier: string,
  dependencies: SignInDependencies,
): Promise<string> {
  const endpoints = await dependencies.discover(provider.issuer);
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: callbackUri(config.appOrigin, provider.id),
    client_id: provider.clientId,
    code_verifier: codeVerifier,
    ...(provider.clientSecret === undefined ? {} : { client_secret: provider.clientSecret }),
  });
  let response: Response;
  try {
    response = await dependencies.fetch(endpoints.token_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: body.toString(),
    });
  } catch {
    throw new SignInFailure("provider_refused");
  }
  if (!response.ok) throw new SignInFailure("provider_refused", { status: response.status });
  const result = await response.json().catch(() => undefined) as { id_token?: unknown } | undefined;
  if (typeof result?.id_token !== "string") throw new SignInFailure("provider_refused");
  return result.id_token;
}

async function exchangeAtApi(
  config: WebConfig,
  idToken: string,
  dependencies: SignInDependencies,
): Promise<{
  userId: string;
  tenantId: string;
  accessToken: string;
  accessTokenExpiresAt: number;
  role: "admin" | "member";
}> {
  let response: Response;
  try {
    response = await dependencies.fetch(`${config.apiBaseUrl}/api/v1/auth/token`, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${config.portalClientId}:${config.portalClientSecret}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: TOKEN_EXCHANGE_GRANT,
        subject_token: idToken,
        subject_token_type: ID_TOKEN_TYPE,
      }).toString(),
    });
  } catch {
    throw new SignInFailure("api_unreachable");
  }
  if (!response.ok) throw new SignInFailure("api_refused", { status: response.status });
  const result = await response.json().catch(() => undefined) as {
    access_token?: unknown;
    expires_in?: unknown;
  } | undefined;
  const claims = jwtClaims(result?.access_token);
  if (typeof result?.access_token !== "string" ||
      typeof result.expires_in !== "number" || !Number.isFinite(result.expires_in) || result.expires_in <= 0 ||
      typeof claims?.user_id !== "string" || typeof claims.tenant_id !== "string" ||
      (claims.role !== "admin" && claims.role !== "member")) {
    throw new SignInFailure("api_refused");
  }
  return {
    userId: claims.user_id,
    tenantId: claims.tenant_id,
    role: claims.role,
    accessToken: result.access_token,
    accessTokenExpiresAt: dependencies.now() + result.expires_in,
  };
}

// Completes the provider redirect. The ID token is checked against this attempt's nonce, then
// verified and exchanged by the API; the resulting user token stays inside the sealed session.
export async function completeSignIn(
  config: WebConfig,
  input: {
    pathProviderId: string;
    code: string;
    state: string;
    error?: string;
    transaction: Transaction | undefined;
  },
  dependencies: SignInDependencies,
): Promise<Session> {
  const { transaction } = input;
  if (transaction === undefined) throw new SignInFailure("transaction_missing");
  if (input.error) throw new SignInFailure("provider_error");
  const provider = findProvider(config, transaction.providerId);
  if (input.pathProviderId !== transaction.providerId || provider === undefined) {
    throw new SignInFailure("provider_mismatch");
  }
  if (!input.state || input.state !== transaction.state) throw new SignInFailure("state_mismatch");
  if (!input.code) throw new SignInFailure("code_missing");
  const idToken = await redeemCode(config, provider, input.code, transaction.codeVerifier, dependencies);
  const claims = jwtClaims(idToken);
  if (claims?.nonce !== transaction.nonce) throw new SignInFailure("nonce_mismatch");
  if (!issuedForThisAttempt(claims, provider, dependencies.now())) throw new SignInFailure("token_invalid");
  const { userId, tenantId, role, accessToken, accessTokenExpiresAt } = await exchangeAtApi(config, idToken, dependencies);
  return {
    userId,
    tenantId,
    providerId: provider.id,
    role,
    ...(typeof claims.email === "string" ? { email: claims.email } : {}),
    ...(typeof claims.name === "string" ? { name: claims.name } : {}),
    userAccessToken: accessToken,
    userAccessTokenExpiresAt: accessTokenExpiresAt,
    expiresAt: dependencies.now() + config.sessionTtlSeconds,
  };
}

// The token came straight from this provider's token endpoint over TLS, and the API verifies its
// signature. These checks bind it to the provider and client this attempt started with, so a token
// from another provider the tenant trusts cannot complete this sign-in.
function issuedForThisAttempt(claims: Record<string, unknown>, provider: WebProvider, now: number): boolean {
  const audiences = typeof claims.aud === "string"
    ? [claims.aud]
    : Array.isArray(claims.aud) ? claims.aud.filter((item): item is string => typeof item === "string") : [];
  return claims.iss === provider.issuer &&
    audiences.includes(provider.clientId) &&
    (audiences.length === 1 || claims.azp === provider.clientId) &&
    typeof claims.exp === "number" && claims.exp > now - CLOCK_SKEW_SECONDS;
}

export function decodeTransaction(value: unknown): Transaction | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const transaction = value as Record<string, unknown>;
  return ["providerId", "state", "codeVerifier", "nonce", "next"].every((field) => typeof transaction[field] === "string")
    ? transaction as unknown as Transaction
    : undefined;
}

const discovered = new Map<string, Promise<ProviderEndpoints>>();

async function discover(issuer: string): Promise<ProviderEndpoints> {
  let endpoints = discovered.get(issuer);
  if (endpoints === undefined) {
    endpoints = (async () => {
      const response = await fetch(`${issuer.replace(/\/+$/u, "")}/.well-known/openid-configuration`);
      if (!response.ok) throw new Error("The provider configuration could not be read.");
      const configuration = await response.json() as Partial<ProviderEndpoints>;
      if (
        typeof configuration.authorization_endpoint !== "string" ||
        typeof configuration.token_endpoint !== "string" ||
        !configuration.authorization_endpoint.startsWith("https://") ||
        !configuration.token_endpoint.startsWith("https://")
      ) {
        throw new Error("The provider configuration has no HTTPS endpoints.");
      }
      return { authorization_endpoint: configuration.authorization_endpoint, token_endpoint: configuration.token_endpoint };
    })();
    discovered.set(issuer, endpoints);
    endpoints.catch(() => discovered.delete(issuer));
  }
  return endpoints;
}

export const defaultDependencies: SignInDependencies = {
  random: randomBytes,
  discover,
  fetch: (input, init) => fetch(input, init),
  now: () => Math.floor(Date.now() / 1000),
};

// Sign-out is a state change, so it is accepted only from a page of this site.
export function isSameOrigin(config: WebConfig, origin: string | null): boolean {
  return origin !== null && origin === config.appOrigin;
}
