import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";

import { readWebConfig, type WebConfig } from "./config.ts";
import { seal, unseal } from "./sealed.ts";
import { readSession, SESSION_PURPOSE } from "./session.ts";
import { safeReturnPath } from "./sign-in-return.ts";
import {
  beginSignIn,
  callbackUri,
  completeSignIn,
  isSameOrigin,
  signInFailureLine,
  SignInFailure,
  UnknownProviderError,
  type SignInDependencies,
  type Transaction,
} from "./sign-in.ts";

const environment = {
  WEB_APP_ORIGIN: "https://portal.example.test",
  WEB_API_BASE_URL: "https://api.example.test",
  WEB_PORTAL_CLIENT_ID: "web-client",
  WEB_PORTAL_CLIENT_SECRET: "web-secret",
  WEB_SESSION_SECRET: randomBytes(32).toString("base64"),
  WEB_IDENTITY_PROVIDERS_JSON: JSON.stringify([
    {
      id: "okta",
      label: "Okta",
      issuer: "https://directory.example.test",
      clientId: "directory-client",
      clientSecret: "directory-secret",
    },
    {
      id: "google",
      label: "Google",
      issuer: "https://accounts.example.test",
      clientId: "accounts-client",
      authorizationParams: { hd: "example.test" },
    },
  ]),
};
const config: WebConfig = readWebConfig(environment);

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function unsignedJwt(claims: Record<string, unknown>): string {
  return `${encode({ alg: "RS256" })}.${encode(claims)}.signature`;
}

interface Recorded {
  url: string;
  headers: Record<string, string>;
  body: URLSearchParams;
}

function dependencies(options: {
  idTokenClaims?: Record<string, unknown>;
  apiStatus?: number;
  calls?: Recorded[];
} = {}): SignInDependencies {
  const calls = options.calls ?? [];
  return {
    random: (size) => Buffer.alloc(size, 7),
    async discover(issuer) {
      return {
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
      };
    },
    async fetch(input, init) {
      const url = String(input);
      calls.push({
        url,
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: new URLSearchParams(String(init?.body ?? "")),
      });
      if (url.endsWith("/token") && !url.startsWith(config.apiBaseUrl)) {
        return Response.json({
          id_token: unsignedJwt({
            iss: "https://directory.example.test",
            aud: "directory-client",
            exp: 1_000_000 + 300,
            nonce: "expected-nonce",
            email: "person@example.test",
            name: "Person Example",
            ...options.idTokenClaims,
          }),
          access_token: "provider-access-token",
        });
      }
      if (url === `${config.apiBaseUrl}/api/v1/auth/token`) {
        if ((options.apiStatus ?? 200) !== 200) {
          return Response.json({ code: "AUTHENTICATION_FAILED" }, { status: options.apiStatus });
        }
        return Response.json({
          access_token: unsignedJwt({ tenant_id: "tenant-one", user_id: "user-one", sub: "user-one", role: "admin" }),
          token_type: "Bearer",
          expires_in: 300,
          issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
        });
      }
      throw new Error(`unexpected request to ${url}`);
    },
    now: () => 1_000_000,
  };
}

const transaction: Transaction = {
  providerId: "okta",
  state: "expected-state",
  codeVerifier: "expected-verifier",
  nonce: "expected-nonce",
  next: "/after",
};

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof SignInFailure, String(error));
    return error.reason;
  }
  assert.fail("sign-in must fail");
}

test("sign-in starts an authorization code flow with PKCE, state and nonce at the chosen provider", async () => {
  const { location, transaction: started } = await beginSignIn(config, "google", "/somewhere", dependencies());
  const url = new URL(location);

  assert.equal(`${url.origin}${url.pathname}`, "https://accounts.example.test/authorize");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("client_id"), "accounts-client");
  assert.equal(url.searchParams.get("redirect_uri"), "https://portal.example.test/auth/google/callback");
  assert.equal(url.searchParams.get("scope"), "openid email profile");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(
    url.searchParams.get("code_challenge"),
    createHash("sha256").update(started.codeVerifier).digest("base64url"),
  );
  assert.equal(url.searchParams.get("state"), started.state);
  assert.equal(url.searchParams.get("nonce"), started.nonce);
  assert.equal(url.searchParams.get("hd"), "example.test");
  assert.equal(started.providerId, "google");
  assert.equal(started.next, "/somewhere");
  assert.notEqual(started.state, started.codeVerifier);
  assert.notEqual(started.state, started.nonce);
});

test("an unknown provider is refused before any request or redirect", async () => {
  let requests = 0;
  const counting: SignInDependencies = {
    ...dependencies(),
    async discover() {
      requests += 1;
      throw new Error("must not discover");
    },
    async fetch() {
      requests += 1;
      throw new Error("must not fetch");
    },
  };

  await assert.rejects(beginSignIn(config, "elsewhere", "/", counting), UnknownProviderError);
  assert.equal(requests, 0);
});

test("an unsafe return path falls back to the home page", async () => {
  for (const next of ["https://evil.example", "//evil.example", "/\\evil", "javascript:alert(1)", "/%2F%2Fevil"]) {
    const { transaction: started } = await beginSignIn(config, "okta", next, dependencies());
    assert.equal(started.next, "/", next);
  }
  assert.equal(safeReturnPath("/agents?view=all"), "/agents?view=all");
});

test("sign-in completes by redeeming the code with PKCE and exchanging the ID token at the API", async () => {
  const calls: Recorded[] = [];
  const session = await completeSignIn(config, {
    pathProviderId: "okta",
    code: "authorization-code",
    state: "expected-state",
    transaction,
  }, dependencies({ calls }));

  assert.deepEqual(session, {
    userId: "user-one",
    tenantId: "tenant-one",
    providerId: "okta",
    email: "person@example.test",
    name: "Person Example",
    role: "admin",
    userAccessToken: unsignedJwt({ tenant_id: "tenant-one", user_id: "user-one", sub: "user-one", role: "admin" }),
    userAccessTokenExpiresAt: 1_000_300,
    expiresAt: 1_000_000 + config.sessionTtlSeconds,
  });
  const redeem = calls[0]!;
  assert.equal(redeem.url, "https://directory.example.test/token");
  assert.equal(redeem.body.get("grant_type"), "authorization_code");
  assert.equal(redeem.body.get("code"), "authorization-code");
  assert.equal(redeem.body.get("code_verifier"), "expected-verifier");
  assert.equal(redeem.body.get("redirect_uri"), callbackUri(config.appOrigin, "okta"));
  assert.equal(redeem.body.get("client_id"), "directory-client");
  assert.equal(redeem.body.get("client_secret"), "directory-secret");
  const exchange = calls[1]!;
  assert.equal(exchange.url, "https://api.example.test/api/v1/auth/token");
  assert.equal(exchange.headers.authorization, `Basic ${Buffer.from("web-client:web-secret").toString("base64")}`);
  assert.equal(exchange.body.get("grant_type"), "urn:ietf:params:oauth:grant-type:token-exchange");
  assert.equal(exchange.body.get("subject_token_type"), "urn:ietf:params:oauth:token-type:id_token");
  assert.ok(exchange.body.get("subject_token"));
});

test("sign-in completion refuses a missing transaction, a provider error and a missing code", async () => {
  assert.equal(await failure(completeSignIn(config, {
    pathProviderId: "okta", code: "c", state: "expected-state", transaction: undefined,
  }, dependencies())), "transaction_missing");
  assert.equal(await failure(completeSignIn(config, {
    pathProviderId: "okta", code: "", state: "expected-state", error: "access_denied", transaction,
  }, dependencies())), "provider_error");
  assert.equal(await failure(completeSignIn(config, {
    pathProviderId: "okta", code: "", state: "expected-state", transaction,
  }, dependencies())), "code_missing");
});

test("sign-in completion refuses a state mismatch before any request", async () => {
  const calls: Recorded[] = [];
  assert.equal(await failure(completeSignIn(config, {
    pathProviderId: "okta", code: "c", state: "other-state", transaction,
  }, dependencies({ calls }))), "state_mismatch");
  assert.equal(calls.length, 0);
});

test("the callback provider must match the transaction's provider", async () => {
  const calls: Recorded[] = [];
  assert.equal(await failure(completeSignIn(config, {
    pathProviderId: "google", code: "c", state: "expected-state", transaction,
  }, dependencies({ calls }))), "provider_mismatch");
  assert.equal(calls.length, 0);
});

test("an ID token for another sign-in attempt is refused before the API exchange", async () => {
  const calls: Recorded[] = [];
  assert.equal(await failure(completeSignIn(config, {
    pathProviderId: "okta", code: "c", state: "expected-state", transaction,
  }, dependencies({ calls, idTokenClaims: { nonce: "other-nonce" } }))), "nonce_mismatch");
  assert.equal(calls.filter((call) => call.url.startsWith(config.apiBaseUrl)).length, 0);
});

test("an ID token for another provider, another client or already expired is refused before the API exchange", async () => {
  for (const claims of [
    { iss: "https://accounts.example.test" },
    { aud: "accounts-client" },
    { aud: ["directory-client", "accounts-client"] },
    { aud: ["directory-client", "accounts-client"], azp: "accounts-client" },
    { exp: 1_000_000 - 120 },
    { exp: undefined },
  ]) {
    const calls: Recorded[] = [];
    assert.equal(await failure(completeSignIn(config, {
      pathProviderId: "okta", code: "c", state: "expected-state", transaction,
    }, dependencies({ calls, idTokenClaims: claims }))), "token_invalid", JSON.stringify(claims));
    assert.equal(calls.filter((call) => call.url.startsWith(config.apiBaseUrl)).length, 0);
  }
  const session = await completeSignIn(config, {
    pathProviderId: "okta", code: "c", state: "expected-state", transaction,
  }, dependencies({ idTokenClaims: { aud: ["directory-client", "other"], azp: "directory-client" } }));
  assert.equal(session.userId, "user-one");
});

test("an API refusal fails the sign-in without a session", async () => {
  assert.equal(await failure(completeSignIn(config, {
    pathProviderId: "okta", code: "c", state: "expected-state", transaction,
  }, dependencies({ apiStatus: 401 }))), "api_refused");
});

test("failure log lines carry only a reason and never a token", () => {
  const line = JSON.stringify(signInFailureLine(new SignInFailure("api_refused", { status: 401 })));
  assert.equal(line, '{"event":"web_sign_in_failed","reason":"api_refused","status":401}');
  assert.equal(
    JSON.stringify(signInFailureLine(new Error("secret eyJ token"))),
    '{"event":"web_sign_in_failed","reason":"unexpected","error":"Error"}',
  );
});

// Changes one bit of the sealed bytes. Replacing the last two characters with "AA" left the bytes unchanged
// whenever the cookie already ended in them, about once in 1,100 seals, and the tamper check then failed.
function tampered(sealed: string): string {
  const bytes = Buffer.from(sealed, "base64url");
  bytes[bytes.length - 1] ^= 0x01;
  return bytes.toString("base64url");
}

test("tampering always changes the sealed bytes, so every tampered session is refused", () => {
  const session = {
    userId: "user-one",
    tenantId: "tenant-one",
    providerId: "okta",
    email: "person@example.test",
    name: "Person Example",
    role: "member",
    userAccessToken: "header.payload.signature",
    userAccessTokenExpiresAt: 1_300,
    expiresAt: 2_000,
  };
  for (let attempt = 0; attempt < 5_000; attempt += 1) {
    const cookie = seal(SESSION_PURPOSE, session, config.sessionSecret);
    const changed = tampered(cookie);
    assert.notDeepEqual(Buffer.from(changed, "base64url"), Buffer.from(cookie, "base64url"));
    assert.equal(readSession(changed, config.sessionSecret, 1_000), undefined);
  }
});

test("the sealed session protects the short-lived user token and refuses tampering, other purposes and expiry", () => {
  const session = {
    userId: "user-one",
    tenantId: "tenant-one",
    providerId: "okta",
    email: "person@example.test",
    name: "Person Example",
    role: "member",
    userAccessToken: "header.payload.signature",
    userAccessTokenExpiresAt: 1_300,
    expiresAt: 2_000,
  };
  const cookie = seal(SESSION_PURPOSE, session, config.sessionSecret);

  assert.deepEqual(readSession(cookie, config.sessionSecret, 1_000), session);
  assert.equal(readSession(cookie, config.sessionSecret, 2_000), undefined);
  assert.equal(readSession(tampered(cookie), config.sessionSecret, 1_000), undefined);
  assert.equal(unseal("transaction", cookie, config.sessionSecret), undefined);
  assert.equal(readSession(cookie, randomBytes(32), 1_000), undefined);
  assert.doesNotMatch(cookie, /header|payload|signature/i);
});

test("web configuration refuses unsafe or incomplete settings", () => {
  for (const [change, message] of [
    [{ WEB_APP_ORIGIN: "http://portal.example.test" }, /WEB_APP_ORIGIN/],
    [{ WEB_API_BASE_URL: undefined }, /WEB_API_BASE_URL/],
    [{ WEB_SESSION_SECRET: Buffer.alloc(8).toString("base64") }, /WEB_SESSION_SECRET/],
    [{ WEB_IDENTITY_PROVIDERS_JSON: "[]" }, /WEB_IDENTITY_PROVIDERS_JSON/],
    [{ WEB_IDENTITY_PROVIDERS_JSON: JSON.stringify([{ id: "x", label: "X", issuer: "http://x.test", clientId: "c" }]) }, /issuer/],
    [{ WEB_IDENTITY_PROVIDERS_JSON: JSON.stringify([{ id: "bad id", label: "X", issuer: "https://x.test", clientId: "c" }]) }, /id/],
  ] as const) {
    assert.throws(() => readWebConfig({ ...environment, ...change }), message);
  }
});

test("sign-out accepts only requests from the web app's own origin", () => {
  assert.equal(isSameOrigin(config, "https://portal.example.test"), true);
  assert.equal(isSameOrigin(config, "https://evil.example"), false);
  assert.equal(isSameOrigin(config, null), false);
});
