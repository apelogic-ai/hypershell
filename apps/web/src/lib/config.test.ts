import assert from "node:assert/strict";
import test from "node:test";

import { readWebConfig } from "./config.ts";

const environment = {
  WEB_APP_ORIGIN: "https://web.example.test",
  WEB_API_BASE_URL: "https://api.example.test",
  WEB_PORTAL_CLIENT_ID: "portal",
  WEB_PORTAL_CLIENT_SECRET: "secret",
  WEB_SESSION_SECRET: Buffer.alloc(32, 1).toString("base64"),
  WEB_IDENTITY_PROVIDERS_JSON: JSON.stringify([{ id: "idp", label: "Identity", issuer: "https://idp.example.test", clientId: "client" }]),
};

test("delegated Connect is false by default and accepts only explicit booleans", () => {
  assert.equal(readWebConfig(environment).delegatedConnectionsEnabled, false);
  assert.equal(readWebConfig({ ...environment, WEB_DELEGATED_CONNECTIONS_ENABLED: "true" }).delegatedConnectionsEnabled, true);
  assert.equal(readWebConfig({ ...environment, WEB_DELEGATED_CONNECTIONS_ENABLED: "false" }).delegatedConnectionsEnabled, false);
  assert.throws(() => readWebConfig({ ...environment, WEB_DELEGATED_CONNECTIONS_ENABLED: "yes" }), /WEB_DELEGATED_CONNECTIONS_ENABLED/u);
});
