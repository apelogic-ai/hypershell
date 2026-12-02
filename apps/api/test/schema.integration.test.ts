import assert from "node:assert/strict";
import { after, test } from "node:test";

import { getTableName } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import pg from "pg";

import { apiSchema } from "../src/schema.ts";

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  "postgres://postgres:postgres@127.0.0.1:5432/hypershell";
const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
const tables = Object.values(apiSchema) as PgTable[];
const tableNames = tables.map(getTableName).sort();

after(async () => {
  await pool.end();
});

test("Drizzle tables and columns match the SQL migrations", async () => {
  const expected = tables.flatMap((table) => {
    const config = getTableConfig(table);
    return config.columns.map((column) => ({
      table_name: config.name,
      column_name: column.name,
      sql_type: column.getSQLType(),
      is_nullable: !column.notNull,
      has_default: column.hasDefault,
    }));
  }).sort(compareRecords);
  const result = await pool.query<{
    table_name: string;
    column_name: string;
    sql_type: string;
    is_nullable: boolean;
    has_default: boolean;
  }>(`
    SELECT c.table_name, c.column_name,
           format_type(a.atttypid, a.atttypmod) AS sql_type,
           c.is_nullable = 'YES' AS is_nullable,
           c.column_default IS NOT NULL AS has_default
    FROM information_schema.columns c
    JOIN pg_class r ON r.relname = c.table_name
    JOIN pg_namespace n ON n.oid = r.relnamespace AND n.nspname = c.table_schema
    JOIN pg_attribute a ON a.attrelid = r.oid AND a.attname = c.column_name
    WHERE c.table_schema = 'public' AND c.table_name = ANY($1)
  `, [tableNames]);

  assert.deepEqual(result.rows.sort(compareRecords), expected);
});

test("Drizzle constraints and indexes match the SQL migrations", async () => {
  const expectedConstraints = tables.flatMap((table) => {
    const config = getTableConfig(table);
    const primaryColumns = config.columns.filter((column) => column.primary);
    return [
      ...(primaryColumns.length === 0 ? [] : [{
        table_name: config.name,
        kind: "p",
        columns: primaryColumns.map((column) => column.name),
        references_table: null,
        references_columns: null,
      }]),
      ...config.primaryKeys.map((constraint) => ({
        table_name: config.name,
        kind: "p",
        columns: constraint.columns.map((column) => column.name),
        references_table: null,
        references_columns: null,
      })),
      ...config.uniqueConstraints.map((constraint) => ({
        table_name: config.name,
        kind: "u",
        columns: constraint.columns.map((column) => column.name),
        references_table: null,
        references_columns: null,
      })),
      ...config.foreignKeys.map((constraint) => {
        const reference = constraint.reference();
        return {
          table_name: config.name,
          kind: "f",
          columns: reference.columns.map((column) => column.name),
          references_table: getTableName(reference.foreignTable),
          references_columns: reference.foreignColumns.map((column) => column.name),
        };
      }),
    ];
  }).sort(compareRecords);
  const constraints = await pool.query<{
    table_name: string;
    kind: string;
    columns: string[];
    references_table: string | null;
    references_columns: string[] | null;
  }>(`
    SELECT relation.relname AS table_name, constraint.contype AS kind,
           array_agg(attribute.attname ORDER BY source.ordinality) AS columns,
           foreign_relation.relname AS references_table,
           CASE WHEN constraint.contype = 'f'
             THEN array_agg(foreign_attribute.attname ORDER BY source.ordinality)
             ELSE NULL
           END AS references_columns
    FROM pg_constraint constraint
    JOIN pg_class relation ON relation.oid = constraint.conrelid
    JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
    JOIN unnest(constraint.conkey) WITH ORDINALITY AS source(attribute_number, ordinality)
      ON true
    JOIN pg_attribute attribute
      ON attribute.attrelid = relation.oid AND attribute.attnum = source.attribute_number
    LEFT JOIN pg_class foreign_relation ON foreign_relation.oid = constraint.confrelid
    LEFT JOIN pg_attribute foreign_attribute
      ON foreign_attribute.attrelid = foreign_relation.oid
      AND foreign_attribute.attnum = constraint.confkey[source.ordinality]
    WHERE namespace.nspname = 'public'
      AND relation.relname = ANY($1)
      AND constraint.contype IN ('p', 'u', 'f')
    GROUP BY relation.relname, constraint.oid, constraint.contype, foreign_relation.relname
  `, [tableNames]);
  assert.deepEqual(constraints.rows.sort(compareRecords), expectedConstraints);

  const expectedChecks = tables.flatMap((table) => {
    const config = getTableConfig(table);
    return config.checks.map((constraint) => ({
      table_name: config.name,
      constraint_name: constraint.name,
    }));
  }).sort(compareRecords);
  const checks = await pool.query<{ table_name: string; constraint_name: string }>(`
    SELECT relation.relname AS table_name, constraint.conname AS constraint_name
    FROM pg_constraint constraint
    JOIN pg_class relation ON relation.oid = constraint.conrelid
    JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname = 'public'
      AND relation.relname = ANY($1)
      AND constraint.contype = 'c'
  `, [tableNames]);
  assert.deepEqual(checks.rows.sort(compareRecords), expectedChecks);

  const expectedIndexes = tables.flatMap((table) => {
    const config = getTableConfig(table);
    return config.indexes.map((item) => ({
      table_name: config.name,
      index_name: item.config.name!,
      columns: item.config.columns.map((column) => {
        if (!("name" in column) || typeof column.name !== "string") {
          throw new Error("Schema agreement tests require indexes over named columns.");
        }
        return column.name;
      }),
    }));
  }).sort(compareRecords);
  const indexes = await pool.query<{
    table_name: string;
    index_name: string;
    columns: string[];
  }>(`
    SELECT relation.relname AS table_name, index_relation.relname AS index_name,
           array_agg(attribute.attname ORDER BY source.ordinality) AS columns
    FROM pg_index index_data
    JOIN pg_class relation ON relation.oid = index_data.indrelid
    JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
    JOIN pg_class index_relation ON index_relation.oid = index_data.indexrelid
    JOIN unnest(index_data.indkey) WITH ORDINALITY AS source(attribute_number, ordinality)
      ON true
    JOIN pg_attribute attribute
      ON attribute.attrelid = relation.oid AND attribute.attnum = source.attribute_number
    WHERE namespace.nspname = 'public'
      AND relation.relname = ANY($1)
      AND NOT index_data.indisprimary
      AND NOT index_data.indisunique
    GROUP BY relation.relname, index_relation.relname
  `, [tableNames]);
  assert.deepEqual(indexes.rows.sort(compareRecords), expectedIndexes);
});

function compareRecords(first: object, second: object): number {
  return JSON.stringify(first).localeCompare(JSON.stringify(second));
}
