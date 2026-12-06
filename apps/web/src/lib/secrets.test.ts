import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

import { readWebConfig } from "./config.ts";
import { resolveWebSecrets, type SecretReader } from "./secrets.ts";

const sessionSecret = randomBytes(32).toString("base64");
const base = {
  WEB_APP_ORIGIN: "https://portal.example.test",
  WEB_API_BASE_URL: "https://api.example.test",
  WEB_PORTAL_CLIENT_ID: "web-client",
};

function reader(values: Record<string, string | undefined>, reads: string[] = []): SecretReader {
  return async (arn) => {
    reads.push(arn);
    if (!(arn in values)) throw new Error(`AccessDeniedException for ${arn}`);
    return values[arn];
  };
}

test("secrets named by ARN are read once and replace their environment values", async () => {
  const reads: string[] = [];
  const resolved = await resolveWebSecrets({
    ...base,
    WEB_PORTAL_CLIENT_SECRET_ARN: "arn:portal",
    WEB_SESSION_SECRET_ARN: "arn:session",
    WEB_IDENTITY_PROVIDERS_JSON: JSON.stringify([
      { id: "okta", label: "Okta", issuer: "https://directory.example.test", clientId: "c", clientSecretArn: "arn:okta" },
      { id: "google", label: "Google", issuer: "https://accounts.example.test", clientId: "g" },
    ]),
  }, reader({ "arn:portal": "portal-secret", "arn:session": sessionSecret, "arn:okta": "okta-secret" }, reads));

  assert.deepEqual(reads.sort(), ["arn:okta", "arn:portal", "arn:session"]);
  assert.equal(resolved.WEB_PORTAL_CLIENT_SECRET, "portal-secret");
  assert.equal(resolved.WEB_SESSION_SECRET, sessionSecret);
  assert.equal(resolved.WEB_PORTAL_CLIENT_SECRET_ARN, undefined);
  assert.equal(resolved.WEB_SESSION_SECRET_ARN, undefined);
  const config = readWebConfig(resolved);
  assert.equal(config.portalClientSecret, "portal-secret");
  assert.equal(config.providers[0]!.clientSecret, "okta-secret");
  assert.equal(config.providers[1]!.clientSecret, undefined);
});

test("plain values stay usable for local development without any read", async () => {
  const reads: string[] = [];
  const environment = {
    ...base,
    WEB_PORTAL_CLIENT_SECRET: "local-secret",
    WEB_SESSION_SECRET: sessionSecret,
    WEB_IDENTITY_PROVIDERS_JSON: JSON.stringify([
      { id: "okta", label: "Okta", issuer: "https://directory.example.test", clientId: "c", clientSecret: "local" },
    ]),
  };

  assert.deepEqual(await resolveWebSecrets(environment, reader({}, reads)), environment);
  assert.equal(reads.length, 0);
});

test("a failed or empty read fails closed without revealing any value", async () => {
  await assert.rejects(
    resolveWebSecrets({ ...base, WEB_SESSION_SECRET_ARN: "arn:missing" }, reader({})),
    (error: Error) => error.message === "WEB_SESSION_SECRET_ARN could not be read.",
  );
  await assert.rejects(
    resolveWebSecrets({ ...base, WEB_PORTAL_CLIENT_SECRET_ARN: "arn:empty" }, reader({ "arn:empty": "" })),
    /WEB_PORTAL_CLIENT_SECRET_ARN could not be read/,
  );
  await assert.rejects(
    resolveWebSecrets({
      ...base,
      WEB_IDENTITY_PROVIDERS_JSON: JSON.stringify([
        { id: "okta", label: "Okta", issuer: "https://directory.example.test", clientId: "c", clientSecretArn: "arn:gone" },
      ]),
    }, reader({})),
    /clientSecretArn for provider okta could not be read/,
  );
});

test("a secret given both by value and by ARN is refused", async () => {
  await assert.rejects(
    resolveWebSecrets({ ...base, WEB_SESSION_SECRET: sessionSecret, WEB_SESSION_SECRET_ARN: "arn:session" }, reader({})),
    /both WEB_SESSION_SECRET and WEB_SESSION_SECRET_ARN/,
  );
  await assert.rejects(
    resolveWebSecrets({
      ...base,
      WEB_IDENTITY_PROVIDERS_JSON: JSON.stringify([
        { id: "okta", label: "Okta", issuer: "https://directory.example.test", clientId: "c", clientSecret: "x", clientSecretArn: "arn:okta" },
      ]),
    }, reader({ "arn:okta": "y" })),
    /both clientSecret and clientSecretArn/,
  );
});

test("configuration refuses a provider secret that was never resolved", () => {
  assert.throws(() => readWebConfig({
    ...base,
    WEB_PORTAL_CLIENT_SECRET: "s",
    WEB_SESSION_SECRET: sessionSecret,
    WEB_IDENTITY_PROVIDERS_JSON: JSON.stringify([
      { id: "okta", label: "Okta", issuer: "https://directory.example.test", clientId: "c", clientSecretArn: "arn:okta" },
    ]),
  }), /clientSecretArn/);
});
