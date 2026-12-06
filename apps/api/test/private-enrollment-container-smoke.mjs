import { spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";

const extraCaFile = process.env.NODE_EXTRA_CA_CERTS;
if (extraCaFile === undefined) {
  throw new Error("NODE_EXTRA_CA_CERTS must identify the pinned RDS trust bundle.");
}
const extraCa = await readFile(extraCaFile, "utf8");
const certificates = extraCa.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/gu) ?? [];
if (!certificates.some((certificate) =>
  new X509Certificate(certificate).subject.includes("OU=Amazon RDS")
)) {
  throw new Error("The configured trust bundle must contain Amazon RDS roots.");
}

const port = 18080;
const child = spawn(process.execPath, ["apps/api/src/private-enrollment-server.ts"], {
  env: {
    ...process.env,
    DATABASE_HOST: "127.0.0.1",
    DATABASE_NAME: "example_api",
    DATABASE_PORT: "5432",
    DATABASE_SECRET_ARN: "arn:aws:secretsmanager:us-east-2:123456789012:secret:database",
    ENROLLMENT_TENANT_ID: "example-tenant",
    ENROLLMENT_TOKEN_TTL_SECONDS: "600",
    GOVERNOR_CREDENTIAL_SECRET_ARN:
      "arn:aws:secretsmanager:us-east-2:123456789012:secret:governor-credential",
    PORT: String(port),
  },
  stdio: ["ignore", "pipe", "pipe"],
});

let stderr = "";
child.stderr.setEncoding("utf8");
child.stderr.on("data", (chunk) => {
  stderr += chunk;
});

const deadline = Date.now() + 5_000;
let ready = false;
try {
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Private enrollment exited before readiness.\n${stderr}`);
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

  if (!ready) {
    throw new Error(`Private enrollment was not ready within five seconds.\n${stderr}`);
  }
} finally {
  if (child.exitCode === null) {
    child.kill("SIGTERM");
    await once(child, "exit");
  }
}
