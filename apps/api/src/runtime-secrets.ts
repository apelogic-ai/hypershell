import { writeFileSync } from "node:fs";

import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";

type Environment = Readonly<Record<string, string | undefined>>;
type SecretReader = (secretArn: string) => Promise<string | undefined>;

export interface RuntimeSecrets {
  databaseUrl?: string;
  authoritySigningPrivateKey: string;
  runTokenSigningPrivateKey: string;
}

export async function resolveDatabaseUrl(
  environment: Environment,
  reader: SecretReader,
): Promise<string> {
  const databaseSecret = await secret(reader, required(environment, "DATABASE_SECRET_ARN"));
  let database: Record<string, unknown>;
  try {
    database = JSON.parse(databaseSecret) as Record<string, unknown>;
  } catch {
    throw new Error("The database secret is not valid JSON.");
  }
  const stringField = (name: string): string => {
    const value = database[name];
    if (typeof value !== "string" || value.length === 0) {
      throw new Error(`The database secret must contain ${name}.`);
    }
    return value;
  };
  const host = required(environment, "DATABASE_HOST");
  const port = Number(required(environment, "DATABASE_PORT"));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("DATABASE_PORT must be an integer from 1 through 65535.");
  }
  const databaseName = required(environment, "DATABASE_NAME");
  const username = encodeURIComponent(stringField("username"));
  const password = encodeURIComponent(stringField("password"));
  return `postgres://${username}:${password}@${host}:${port}/${encodeURIComponent(databaseName)}?sslmode=verify-full`;
}

function required(environment: Environment, name: string): string {
  const value = environment[name];
  if (value === undefined || value.length === 0) throw new Error(`${name} is required.`);
  return value;
}

async function secret(reader: SecretReader, arn: string): Promise<string> {
  const value = await reader(arn);
  if (value === undefined || value.length === 0) {
    throw new Error(`The secret ${arn} did not contain a string value.`);
  }
  return value;
}

export async function resolveRuntimeSecrets(
  environment: Environment,
  reader: SecretReader,
): Promise<RuntimeSecrets> {
  return {
    ...(environment.DATABASE_DRIVER === "aws-data-api"
      ? {}
      : { databaseUrl: await resolveDatabaseUrl(environment, reader) }),
    authoritySigningPrivateKey: await secret(
      reader,
      required(environment, "AUTHORITY_SIGNING_PRIVATE_KEY_SECRET_ARN"),
    ),
    runTokenSigningPrivateKey: await secret(
      reader,
      required(environment, "RUN_TOKEN_SIGNING_PRIVATE_KEY_SECRET_ARN"),
    ),
  };
}

export async function prepareRuntimeSecrets(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  if (environment.DATABASE_SECRET_ARN === undefined) return;
  const client = new SecretsManagerClient({});
  const values = await resolveRuntimeSecrets(environment, async (secretArn) => {
    const response = await client.send(new GetSecretValueCommand({ SecretId: secretArn }));
    if (response.SecretString !== undefined) return response.SecretString;
    return response.SecretBinary === undefined
      ? undefined
      : Buffer.from(response.SecretBinary).toString("utf8");
  });
  const authorityFile = "/tmp/hypershell-authority-signing-key.pem";
  const runTokenFile = "/tmp/hypershell-run-token-signing-key.pem";
  writeFileSync(authorityFile, values.authoritySigningPrivateKey, { mode: 0o600 });
  writeFileSync(runTokenFile, values.runTokenSigningPrivateKey, { mode: 0o600 });
  if (values.databaseUrl !== undefined) environment.DATABASE_URL = values.databaseUrl;
  environment.AUTHORITY_SIGNING_PRIVATE_KEY_FILE = authorityFile;
  environment.RUN_TOKEN_SIGNING_PRIVATE_KEY_FILE = runTokenFile;
}
