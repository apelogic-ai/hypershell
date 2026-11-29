import { issueEnrollmentToken } from "./api.ts";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://postgres:postgres@127.0.0.1:5432/hypershell";
const ttlSeconds = Number(process.env.ENROLLMENT_TOKEN_TTL_SECONDS ?? "600");

const token = await issueEnrollmentToken(databaseUrl, ttlSeconds);
console.log(token);
