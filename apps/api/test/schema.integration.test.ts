import { after, test } from "node:test";

import { getTableName } from "drizzle-orm";
import { getTableConfig, PgDialect, type PgTable } from "drizzle-orm/pg-core";
import pg from "pg";

import { apiSchema } from "../src/schema.ts";
import {
  assertSchemaAgreement,
  normalizeDefinition,
  type SchemaObjectDefinition,
  type SchemaSnapshot,
} from "./schema-agreement.ts";

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  "postgres://postgres:postgres@127.0.0.1:5432/hypershell";
const migrationBookkeepingTable = "__drizzle_migrations";
const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
const tables = Object.values(apiSchema) as PgTable[];
const dialect = new PgDialect();

after(async () => {
  await pool.end();
});

test("Drizzle tables and columns match the complete SQL migration catalog", async () => {
  const schema = drizzleSnapshot();
  const catalog = await catalogSnapshot();
  assertSchemaAgreement(
    { ...schema, constraints: [], indexes: [] },
    { ...catalog, constraints: [], indexes: [] },
  );
});

test("Drizzle constraints and indexes match exact SQL migration definitions", async () => {
  assertSchemaAgreement(drizzleSnapshot(), await catalogSnapshot());
});

function drizzleSnapshot(): SchemaSnapshot {
  const snapshot: SchemaSnapshot = {
    tables: [],
    columns: [],
    constraints: [],
    indexes: [],
  };
  for (const table of tables) {
    const config = getTableConfig(table);
    snapshot.tables.push(config.name);
    snapshot.columns!.push(...config.columns.map((column) => ({
      table: config.name,
      name: column.name,
      definition: [
        column.getSQLType(),
        column.notNull ? "not null" : "nullable",
        column.hasDefault ? "default" : "no default",
      ].join("; "),
    })));

    const primaryColumns = config.columns.filter((column) => column.primary);
    if (primaryColumns.length > 0) {
      snapshot.constraints.push(constraint(
        config.name,
        `${config.name}_pkey`,
        `PRIMARY KEY (${columnList(primaryColumns)})`,
      ));
    }
    for (const primaryKey of config.primaryKeys) {
      snapshot.constraints.push(constraint(
        config.name,
        `${config.name}_pkey`,
        `PRIMARY KEY (${columnList(primaryKey.columns)})`,
      ));
    }
    for (const column of config.columns.filter((candidate) => candidate.isUnique)) {
      snapshot.constraints.push(constraint(
        config.name,
        column.uniqueName ?? `${config.name}_${column.name}_key`,
        `UNIQUE (${column.name})`,
      ));
    }
    for (const uniqueConstraint of config.uniqueConstraints) {
      const columns = uniqueConstraint.columns.map((column) => column.name);
      snapshot.constraints.push(constraint(
        config.name,
        `${config.name}_${columns.join("_")}_key`,
        `UNIQUE (${columns.join(", ")})`,
      ));
    }
    for (const foreignKey of config.foreignKeys) {
      const reference = foreignKey.reference();
      const columns = reference.columns.map((column) => column.name);
      const foreignColumns = reference.foreignColumns.map((column) => column.name);
      let definition = `FOREIGN KEY (${columns.join(", ")}) REFERENCES ${
        getTableName(reference.foreignTable)
      }(${foreignColumns.join(", ")})`;
      if (foreignKey.onUpdate !== undefined && foreignKey.onUpdate !== "no action") {
        definition += ` ON UPDATE ${foreignKey.onUpdate.toUpperCase()}`;
      }
      if (foreignKey.onDelete !== undefined && foreignKey.onDelete !== "no action") {
        definition += ` ON DELETE ${foreignKey.onDelete.toUpperCase()}`;
      }
      snapshot.constraints.push(constraint(
        config.name,
        `${config.name}_${columns.join("_")}_fkey`,
        definition,
      ));
    }
    for (const check of config.checks) {
      const expression = dialect.sqlToQuery(check.value);
      if (expression.params.length > 0) {
        throw new Error("Schema checks must contain only inlined values.");
      }
      snapshot.constraints.push(constraint(
        config.name,
        check.name,
        `CHECK (${
          expression.sql.replaceAll(`"${config.name}".`, "").replaceAll('"', "")
        })`,
      ));
    }
    for (const item of config.indexes) {
      if (item.config.name === undefined) {
        throw new Error("Schema agreement tests require named indexes.");
      }
      const columns = item.config.columns.map((column) => {
        if (!("name" in column) || typeof column.name !== "string") {
          throw new Error("Schema agreement tests require indexes over named columns.");
        }
        const indexConfig = column.indexConfig ?? {};
        const order = indexConfig.order === undefined || indexConfig.order === "asc"
          ? ""
          : ` ${indexConfig.order.toUpperCase()}`;
        const defaultNulls = indexConfig.order === "desc" ? "first" : "last";
        const nulls = indexConfig.nulls === undefined || indexConfig.nulls === defaultNulls
          ? ""
          : ` NULLS ${indexConfig.nulls.toUpperCase()}`;
        const operation = indexConfig.opClass === undefined
          ? ""
          : ` ${indexConfig.opClass}`;
        return `${column.name}${operation}${order}${nulls}`;
      });
      let definition = `CREATE ${item.config.unique ? "UNIQUE " : ""}INDEX ${
        item.config.name
      } ON ${config.name} USING ${item.config.method ?? "btree"} (${columns.join(", ")})`;
      if (item.config.where !== undefined) {
        const where = dialect.sqlToQuery(item.config.where);
        if (where.params.length > 0) {
          throw new Error("Schema index predicates must contain only inlined values.");
        }
        definition += ` WHERE ${where.sql.replaceAll(`"${config.name}".`, "")}`;
      }
      snapshot.indexes.push({
        table: config.name,
        name: item.config.name,
        definition: normalizeDefinition(definition),
      });
    }
  }
  return snapshot;
}

async function catalogSnapshot(): Promise<SchemaSnapshot> {
  const tableResult = await pool.query<{ table: string }>(`
    SELECT tablename AS table
    FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> $1
  `, [migrationBookkeepingTable]);
  const tableNames = tableResult.rows.map((row) => row.table);
  const columns = await pool.query<{
    table: string;
    name: string;
    sql_type: string;
    is_nullable: boolean;
    has_default: boolean;
  }>(`
    SELECT c.table_name AS table, c.column_name AS name,
           format_type(a.atttypid, a.atttypmod) AS sql_type,
           c.is_nullable = 'YES' AS is_nullable,
           c.column_default IS NOT NULL AS has_default
    FROM information_schema.columns c
    JOIN pg_class relation ON relation.relname = c.table_name
    JOIN pg_namespace namespace
      ON namespace.oid = relation.relnamespace AND namespace.nspname = c.table_schema
    JOIN pg_attribute a ON a.attrelid = relation.oid AND a.attname = c.column_name
    WHERE c.table_schema = 'public' AND c.table_name = ANY($1)
  `, [tableNames]);
  const constraints = await pool.query<SchemaObjectDefinition>(`
    SELECT relation.relname AS table, cst.conname AS name,
           pg_get_constraintdef(cst.oid, true) AS definition
    FROM pg_constraint cst
    JOIN pg_class relation ON relation.oid = cst.conrelid
    JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname = 'public'
      AND relation.relname = ANY($1)
      AND cst.contype IN ('p', 'u', 'f', 'c')
  `, [tableNames]);
  const indexes = await pool.query<SchemaObjectDefinition>(`
    SELECT relation.relname AS table, index_relation.relname AS name,
           pg_get_indexdef(index_relation.oid) AS definition
    FROM pg_index index_data
    JOIN pg_class relation ON relation.oid = index_data.indrelid
    JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
    JOIN pg_class index_relation ON index_relation.oid = index_data.indexrelid
    WHERE namespace.nspname = 'public'
      AND relation.relname = ANY($1)
      AND NOT EXISTS (
        SELECT 1 FROM pg_constraint cst WHERE cst.conindid = index_relation.oid
      )
  `, [tableNames]);
  return {
    tables: tableNames,
    columns: columns.rows.map((column) => ({
      table: column.table,
      name: column.name,
      definition: [
        column.sql_type,
        column.is_nullable ? "nullable" : "not null",
        column.has_default ? "default" : "no default",
      ].join("; "),
    })),
    constraints: constraints.rows.map((item) => ({
      ...item,
      definition: normalizeDefinition(item.definition),
    })),
    indexes: indexes.rows.map((item) => ({
      ...item,
      definition: normalizeDefinition(item.definition),
    })),
  };
}

function constraint(table: string, name: string, definition: string): SchemaObjectDefinition {
  return { table, name, definition: normalizeDefinition(definition) };
}

function columnList(columns: readonly { name: string }[]): string {
  return columns.map((column) => column.name).join(", ");
}
