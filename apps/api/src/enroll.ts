import { issueEnrollmentToken } from "./api.ts";
import { readEnrollmentConfig } from "./config.ts";

const { databaseUrl, ttlSeconds } = readEnrollmentConfig();

const token = await issueEnrollmentToken(databaseUrl, ttlSeconds);
console.log(token);
