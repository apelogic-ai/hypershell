import type { Server } from "node:http";

import type { components } from "./generated/governor.ts";

export type RegistrationRequest = components["schemas"]["RegistrationRequest"];
export type RegistrationResponse = Omit<
  components["schemas"]["RegistrationResponse"],
  "backend"
> & {
  backend: BackendResource;
};
export type BackendResource = components["schemas"]["Backend"];

export interface ApiConfig {
  databaseUrl: string;
  leaseDurationSeconds?: number;
  supportedProtocolVersions?: readonly string[];
  supportedResourceApiVersions?: readonly string[];
}

export interface ApiApplication {
  server: Server;
  close(): Promise<void>;
}

export interface BackendResourceInput {
  backendId: string;
  resourceVersion: string;
  generation: number;
  now: Date;
}

export function selectVersion(
  _serverVersions: readonly string[],
  _clientVersions: readonly string[] | undefined,
): string {
  throw new Error("Not implemented");
}

export function canonicalJson(_value: unknown): string {
  throw new Error("Not implemented");
}

export function hashSecret(_secret: string): Buffer {
  throw new Error("Not implemented");
}

export function verifySecret(_secret: string, _expectedDigest: Buffer): boolean {
  throw new Error("Not implemented");
}

export function buildBackendResource(
  _request: RegistrationRequest,
  _input: BackendResourceInput,
): BackendResource {
  throw new Error("Not implemented");
}

export function createApiApplication(_config: ApiConfig): ApiApplication {
  throw new Error("Not implemented");
}

export async function migrateDatabase(_databaseUrl: string): Promise<void> {
  throw new Error("Not implemented");
}

export async function issueEnrollmentToken(
  _databaseUrl: string,
  _ttlSeconds: number,
): Promise<string> {
  throw new Error("Not implemented");
}
