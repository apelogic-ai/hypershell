type Environment = Readonly<Record<string, string | undefined>>;

export type SecretReader = (secretArn: string) => Promise<string | undefined>;

const SECRET_VARIABLES = ["WEB_PORTAL_CLIENT_SECRET", "WEB_SESSION_SECRET"] as const;

async function read(reader: SecretReader, arn: string, label: string): Promise<string> {
  let value: string | undefined;
  try {
    value = await reader(arn);
  } catch {
    throw new Error(`${label} could not be read.`);
  }
  if (value === undefined || value.length === 0) throw new Error(`${label} could not be read.`);
  return value;
}

// Resolves secrets that the environment names by Secrets Manager ARN into the plain values the
// configuration reads. Plain values stay usable for local development; giving both is refused.
// Errors name only the setting, never a value.
export async function resolveWebSecrets(
  environment: Environment,
  reader: SecretReader,
): Promise<Record<string, string | undefined>> {
  const resolved: Record<string, string | undefined> = { ...environment };
  for (const name of SECRET_VARIABLES) {
    const arn = environment[`${name}_ARN`];
    if (arn === undefined) continue;
    if (environment[name] !== undefined) throw new Error(`Set only one of both ${name} and ${name}_ARN.`);
    resolved[name] = await read(reader, arn, `${name}_ARN`);
    delete resolved[`${name}_ARN`];
  }
  const providersJson = environment.WEB_IDENTITY_PROVIDERS_JSON;
  if (providersJson !== undefined) {
    let providers: unknown;
    try {
      providers = JSON.parse(providersJson);
    } catch {
      return resolved;
    }
    if (Array.isArray(providers) && providers.some((provider) => provider?.clientSecretArn !== undefined)) {
      const withSecrets = [];
      for (const provider of providers as Array<Record<string, unknown>>) {
        if (provider?.clientSecretArn === undefined) {
          withSecrets.push(provider);
          continue;
        }
        if (provider.clientSecret !== undefined) {
          throw new Error(`Set only one of both clientSecret and clientSecretArn for provider ${String(provider.id)}.`);
        }
        const { clientSecretArn, ...rest } = provider;
        withSecrets.push({
          ...rest,
          clientSecret: await read(
            reader,
            String(clientSecretArn),
            `clientSecretArn for provider ${String(provider.id)}`,
          ),
        });
      }
      resolved.WEB_IDENTITY_PROVIDERS_JSON = JSON.stringify(withSecrets);
    }
  }
  return resolved;
}

export async function secretsManagerReader(): Promise<SecretReader> {
  const { GetSecretValueCommand, SecretsManagerClient } = await import("@aws-sdk/client-secrets-manager");
  const client = new SecretsManagerClient({});
  return async (secretArn) => (await client.send(new GetSecretValueCommand({ SecretId: secretArn }))).SecretString;
}

export function needsSecretResolution(environment: Environment): boolean {
  return SECRET_VARIABLES.some((name) => environment[`${name}_ARN`] !== undefined) ||
    (environment.WEB_IDENTITY_PROVIDERS_JSON ?? "").includes("clientSecretArn");
}
