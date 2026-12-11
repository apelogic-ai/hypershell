import assert from "node:assert/strict";
import test from "node:test";

import { delegatedConnectionsEnabled, readWebConfig } from "./config.ts";

const environment = {
  WEB_APP_ORIGIN: "https://web.example.test",
  WEB_API_BASE_URL: "https://api.example.test",
  WEB_PORTAL_CLIENT_ID: "portal",
  WEB_PORTAL_CLIENT_SECRET: "secret",
  WEB_SESSION_SECRET: Buffer.alloc(32, 1).toString("base64"),
  WEB_IDENTITY_PROVIDERS_JSON: JSON.stringify([{ id: "idp", label: "Identity", issuer: "https://idp.example.test", clientId: "client" }]),
};

test("delegated Connect is off by default and enabled only for named tenants", () => {
  const off = readWebConfig(environment);
  assert.deepEqual(off.delegatedConnectionTenants, []);
  assert.equal(delegatedConnectionsEnabled(off, "tenant-one"), false);
  const selected = readWebConfig({
    ...environment,
    WEB_DELEGATED_CONNECTIONS_TENANTS: " tenant-one,tenant-two,tenant-one ",
  });
  assert.deepEqual(selected.delegatedConnectionTenants, ["tenant-one", "tenant-two"]);
  assert.equal(delegatedConnectionsEnabled(selected, "tenant-one"), true);
  assert.equal(delegatedConnectionsEnabled(selected, "tenant-three"), false);
});
