import assert from "node:assert/strict";

export interface SchemaObjectDefinition {
  table: string;
  name: string;
  definition: string;
}

export interface SchemaSnapshot {
  tables: string[];
  columns?: SchemaObjectDefinition[];
  constraints: SchemaObjectDefinition[];
  indexes: SchemaObjectDefinition[];
}

export function normalizeDefinition(value: string): string {
  return value
    .replaceAll('"', "")
    .replace(/\bpublic\./g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function assertSchemaAgreement(
  schema: SchemaSnapshot,
  catalog: SchemaSnapshot,
): void {
  compare("tables", schema.tables, catalog.tables);
  compare("columns", schema.columns ?? [], catalog.columns ?? []);
  compare("constraints", schema.constraints, catalog.constraints);
  compare("indexes", schema.indexes, catalog.indexes);
}

function compare(label: string, expected: unknown[], actual: unknown[]): void {
  const sortedExpected = structuredClone(expected).sort(byJson);
  const sortedActual = structuredClone(actual).sort(byJson);
  try {
    assert.deepEqual(sortedActual, sortedExpected);
  } catch (error) {
    throw new Error(`Schema ${label} do not match.`, { cause: error });
  }
}

function byJson(first: unknown, second: unknown): number {
  return JSON.stringify(first).localeCompare(JSON.stringify(second));
}
