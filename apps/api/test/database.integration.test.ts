import assert from "node:assert/strict";
import { after, test } from "node:test";

import { integrationDatabase as sql } from "./integration-database.ts";

after(async () => {
  await sql.end();
});

test("text-parameter compatibility preserves PostgreSQL typed values", async () => {
  const occurredAt = "2026-12-01T18:00:00.123+05:45";
  const amount = "12345678901234567890.123456789012345678";
  const id = "5a875ee4-9b7b-4867-8296-345e431a2569";
  const document = { nested: ["exact", 7], active: true };

  const rows = await sql<Array<{
    occurred_at: Date;
    amount: string;
    optional_amount: string | null;
    id: string;
    document: unknown;
  }>>`
    SELECT ${sql.timestamptz(occurredAt)} AS occurred_at,
           ${sql.numeric(amount)} AS amount,
           ${sql.numeric(null)} AS optional_amount,
           ${sql.uuid(id)} AS id,
           ${sql.json(document)} AS document
  `;

  assert.equal(rows[0]?.occurred_at.toISOString(), "2026-12-01T12:15:00.123Z");
  assert.equal(rows[0]?.amount, amount);
  assert.equal(rows[0]?.optional_amount, null);
  assert.equal(rows[0]?.id, id);
  assert.deepEqual(rows[0]?.document, document);
});

test("text-parameter compatibility rejects an uncast JSONB value", {
  skip: process.env.TEST_NODE_POSTGRES_TEXT_PARAMETERS !== "true",
}, async () => {
  await sql`CREATE TEMP TABLE data_api_parameter_probe (document jsonb NOT NULL)`;
  await assert.rejects(
    sql`
      INSERT INTO data_api_parameter_probe (document)
      VALUES (${JSON.stringify({ active: true })})
    `,
    (error) => (
      error instanceof Error &&
      error.cause instanceof Error &&
      /column "document" is of type jsonb but expression is of type text/u.test(error.cause.message)
    ),
  );
});

test("text-parameter compatibility covers transaction clients", {
  skip: process.env.TEST_NODE_POSTGRES_TEXT_PARAMETERS !== "true",
}, async () => {
  await sql`CREATE TEMP TABLE data_api_transaction_probe (document jsonb NOT NULL)`;
  await sql.begin(async (transaction) => {
    await assert.rejects(
      transaction`
        INSERT INTO data_api_transaction_probe (document)
        VALUES (${JSON.stringify({ active: true })})
      `,
      (error) => (
        error instanceof Error &&
        error.cause instanceof Error &&
        /column "document" is of type jsonb but expression is of type text/u.test(
          error.cause.message,
        )
      ),
    );
  });
});
