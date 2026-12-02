import assert from "node:assert/strict";
import { test } from "node:test";

import { createDatabase } from "../src/database.ts";
import { readDatabaseDriver } from "../src/config.ts";

const databaseUrl = "postgres://postgres:postgres@127.0.0.1:5432/hypershell";

test("database configuration defaults to the node-postgres driver", () => {
  assert.equal(readDatabaseDriver({}), "node-postgres");
  assert.equal(readDatabaseDriver({ DATABASE_DRIVER: "node-postgres" }), "node-postgres");
});

test("database configuration refuses an unsupported driver before connecting", () => {
  assert.throws(
    () => readDatabaseDriver({ DATABASE_DRIVER: "unsupported" }),
    /DATABASE_DRIVER must name a supported database driver/,
  );
  assert.throws(
    () => createDatabase({ driver: "unsupported", url: databaseUrl }),
    /Database driver "unsupported" is not supported/,
  );
});
