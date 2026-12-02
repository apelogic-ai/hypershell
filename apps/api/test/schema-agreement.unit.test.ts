import assert from "node:assert/strict";
import { test } from "node:test";

import {
  assertSchemaAgreement,
  type SchemaSnapshot,
} from "./schema-agreement.ts";

const matching: SchemaSnapshot = {
  tables: ["widgets"],
  columns: [{
    table: "widgets",
    name: "value",
    definition: "integer; not null; no default",
  }],
  constraints: [{
    table: "widgets",
    name: "widgets_value_check",
    definition: "CHECK (value > 0)",
  }, {
    table: "widgets",
    name: "widgets_parent_id_fkey",
    definition: "FOREIGN KEY (parent_id) REFERENCES widgets(id)",
  }],
  indexes: [{
    table: "widgets",
    name: "widgets_value_idx",
    definition: "CREATE INDEX widgets_value_idx ON widgets USING btree (value)",
  }],
};

test("schema agreement accepts identical snapshots", () => {
  assert.doesNotThrow(() => assertSchemaAgreement(matching, structuredClone(matching)));
});

test("schema agreement refuses a table present only in SQL", () => {
  const catalog = structuredClone(matching);
  catalog.tables.push("sql_only");
  assert.throws(() => assertSchemaAgreement(matching, catalog), /tables do not match/);
});

test("schema agreement refuses a table present only in Drizzle", () => {
  const schema = structuredClone(matching);
  schema.tables.push("drizzle_only");
  assert.throws(() => assertSchemaAgreement(schema, matching), /tables do not match/);
});

test("schema agreement refuses SQL NOT NULL when Drizzle is nullable", () => {
  const schema = structuredClone(matching);
  schema.columns![0]!.definition = "integer; nullable; no default";
  assert.throws(() => assertSchemaAgreement(schema, matching), /columns do not match/);
});

test("schema agreement refuses SQL nullable when Drizzle is NOT NULL", () => {
  const catalog = structuredClone(matching);
  catalog.columns![0]!.definition = "integer; nullable; no default";
  assert.throws(() => assertSchemaAgreement(matching, catalog), /columns do not match/);
});

test("schema agreement refuses a same-name check with a different expression", () => {
  const catalog = structuredClone(matching);
  catalog.constraints[0]!.definition = "CHECK (value >= 0)";
  assert.throws(() => assertSchemaAgreement(matching, catalog), /constraints do not match/);
});

test("schema agreement refuses a changed foreign key definition", () => {
  const catalog = structuredClone(matching);
  catalog.constraints[1]!.definition = "FOREIGN KEY (parent_id) REFERENCES other_widgets(id)";
  assert.throws(() => assertSchemaAgreement(matching, catalog), /constraints do not match/);
});

test("schema agreement refuses a changed index definition", () => {
  const catalog = structuredClone(matching);
  catalog.indexes[0]!.definition = "CREATE INDEX widgets_value_idx ON widgets USING hash (value)";
  assert.throws(() => assertSchemaAgreement(matching, catalog), /indexes do not match/);
});
