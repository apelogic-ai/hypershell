import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (process.env.DATABASE_URL === undefined) {
  throw new Error("DATABASE_URL is required for the API container smoke test.");
}

const keyDirectory = await mkdtemp(join(tmpdir(), "hypershell-api-smoke-"));
const authorityKeyFile = join(keyDirectory, "authority.pem");
const runTokenKeyFile = join(keyDirectory, "run-token.pem");
await writeFile(
  authorityKeyFile,
  generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }),
  { mode: 0o600 },
);
await writeFile(
  runTokenKeyFile,
  generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({
    format: "pem",
    type: "pkcs8",
  }),
  { mode: 0o600 },
);

const port = 18081;
const child = spawn(process.execPath, ["apps/api/src/server.ts"], {
  env: {
    ...process.env,
    AUTHORITY_ADMISSION_BEARER_SHA256: "0".repeat(64),
    AUTHORITY_FRESHNESS_VALID_FOR_SECONDS: "60",
    AUTHORITY_SIGNING_KEY_ID: "smoke-authority-key",
    AUTHORITY_SIGNING_PRIVATE_KEY_FILE: authorityKeyFile,
    GITHUB_OIDC_AUDIENCE: "smoke-api",
    GITHUB_OIDC_ISSUER: "https://token.example.test",
    GOVERNOR_LEASE_DURATION_SECONDS: "90",
    PORT: String(port),
    PORTAL_SERVICE_CLIENTS_JSON: JSON.stringify([{
      tenantId: "smoke-tenant",
      clientId: "smoke-client",
      secretSha256: "1".repeat(64),
    }]),
    PORTAL_TOKEN_AUDIENCE: "smoke-portal",
    PORTAL_TOKEN_VALID_FOR_SECONDS: "300",
    RUN_TOKEN_AUDIENCE: "smoke-gateway",
    RUN_TOKEN_SIGNING_KEY_ID: "smoke-run-token-key",
    RUN_TOKEN_SIGNING_PRIVATE_KEY_FILE: runTokenKeyFile,
    RUN_TOKEN_VALID_FOR_SECONDS: "300",
  },
  stdio: ["ignore", "pipe", "pipe"],
});

let output = "";
for (const stream of [child.stdout, child.stderr]) {
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    output += chunk;
  });
}

const deadline = Date.now() + 15_000;
let ready = false;
try {
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`The API exited before readiness.\n${output}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.status === 204) {
        ready = true;
        break;
      }
    } catch {
      // The listener is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  if (!ready) throw new Error(`The API was not ready within fifteen seconds.\n${output}`);
} finally {
  if (child.exitCode === null) {
    child.kill("SIGTERM");
    await once(child, "exit");
  }
  await rm(keyDirectory, { recursive: true });
}
