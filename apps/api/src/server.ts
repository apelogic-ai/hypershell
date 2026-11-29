import { createApiApplication, migrateDatabase } from "./api.ts";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://postgres:postgres@127.0.0.1:5432/hypershell";
const port = Number(process.env.PORT ?? "3000");

if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error("PORT must be an integer from 0 through 65535.");
}

await migrateDatabase(databaseUrl);
const application = createApiApplication({ databaseUrl });
application.server.listen(port, "127.0.0.1", () => {
  const address = application.server.address();
  const listeningPort = typeof address === "object" && address !== null ? address.port : port;
  console.log(`HyperShell API listening on http://127.0.0.1:${listeningPort}`);
});

async function stop(): Promise<void> {
  await application.close();
}

process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());
