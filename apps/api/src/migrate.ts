import { migrateDatabase } from "./api.ts";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://postgres:postgres@127.0.0.1:5432/hypershell";

await migrateDatabase(databaseUrl);
