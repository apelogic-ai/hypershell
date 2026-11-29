type Environment = Readonly<Record<string, string | undefined>>;

export interface ServerConfig {
  databaseUrl: string;
  leaseDurationSeconds: number;
  port: number;
}

export interface EnrollmentConfig {
  databaseUrl: string;
  ttlSeconds: number;
}

export interface MigrationConfig {
  databaseUrl: string;
}

function requiredValue(environment: Environment, name: string): string {
  const value = environment[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`${name} is required.`);
  }
  return value;
}

function integer(
  environment: Environment,
  name: string,
  options: { defaultValue?: number; minimum: number; maximum?: number },
): number {
  const source = environment[name];
  if (source === undefined && options.defaultValue !== undefined) {
    return options.defaultValue;
  }
  const value = Number(requiredValue(environment, name));
  if (
    !Number.isInteger(value) ||
    value < options.minimum ||
    (options.maximum !== undefined && value > options.maximum)
  ) {
    const range = options.maximum === undefined
      ? `an integer of at least ${options.minimum}`
      : `an integer from ${options.minimum} through ${options.maximum}`;
    throw new Error(`${name} must be ${range}.`);
  }
  return value;
}

export function readServerConfig(environment: Environment = process.env): ServerConfig {
  return {
    databaseUrl: requiredValue(environment, "DATABASE_URL"),
    leaseDurationSeconds: integer(environment, "GOVERNOR_LEASE_DURATION_SECONDS", {
      minimum: 1,
    }),
    port: integer(environment, "PORT", { defaultValue: 3000, minimum: 0, maximum: 65535 }),
  };
}

export function readEnrollmentConfig(environment: Environment = process.env): EnrollmentConfig {
  return {
    databaseUrl: requiredValue(environment, "DATABASE_URL"),
    ttlSeconds: integer(environment, "ENROLLMENT_TOKEN_TTL_SECONDS", { minimum: 1 }),
  };
}

export function readMigrationConfig(environment: Environment = process.env): MigrationConfig {
  return { databaseUrl: requiredValue(environment, "DATABASE_URL") };
}
