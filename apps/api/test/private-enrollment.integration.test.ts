import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, beforeEach, test } from "node:test";

import postgres from "postgres";

import {
  databaseEnrollmentStore,
  PrivateEnrollmentAlreadyProvisionedError,
  provisionPrivateEnrollment,
} from "../src/private-enrollment.ts";

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  "postgres://postgres:postgres@127.0.0.1:5432/hypershell";
const sql = postgres(databaseUrl, { max: 1 });
const credentialSecretArn =
  "arn:aws:secretsmanager:us-east-2:123456789012:secret:governor-credential";

beforeEach(async () => {
  await sql`TRUNCATE enrollment_tokens CASCADE`;
});

after(async () => {
  await sql.end();
});

test("commits one private enrollment and refuses a second secret write", async () => {
  const writes: string[] = [];
  const dependencies = {
    randomSecret: () => "integration-test-secret",
    now: () => new Date("2026-11-30T00:00:00.000Z"),
    storeEnrollment: databaseEnrollmentStore(databaseUrl),
    writeSecret: async (_secretArn: string, value: string) => {
      writes.push(value);
    },
  };

  assert.deepEqual(await provisionPrivateEnrollment({
    credentialSecretArn,
    tenantId: "tenant-one",
    ttlSeconds: 600,
  }, dependencies), { success: true });
  await assert.rejects(
    provisionPrivateEnrollment({ credentialSecretArn, tenantId: "tenant-one", ttlSeconds: 600 }, dependencies),
    PrivateEnrollmentAlreadyProvisionedError,
  );

  const rows = await sql<{ token_id: string; tenant_id: string; secret_digest: Buffer; expires_at: Date }[]>`
    SELECT token_id, tenant_id, secret_digest, expires_at FROM enrollment_tokens
  `;
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.tenant_id, "tenant-one");
  assert.equal(rows[0]?.token_id, writes[0]?.split(".", 1)[0]);
  assert.deepEqual(
    rows[0]?.secret_digest,
    createHash("sha256").update("integration-test-secret").digest(),
  );
  assert.equal(rows[0]?.expires_at.toISOString(), "2026-11-30T00:10:00.000Z");
  assert.equal(writes.length, 1);
});
