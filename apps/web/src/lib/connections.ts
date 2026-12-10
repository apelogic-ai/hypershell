import {
  CONNECTION_KEY_ALGORITHM,
  CONNECTION_VALUE_SUITE,
  isSupportedEncryptionKey,
  type ConnectionEncryptionKey,
  type EncryptedConnectionValue,
} from "./connection-value.ts";

const CONNECTION_NAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const BASE64URL = /^[A-Za-z0-9_-]+$/u;

interface ConnectionKindDeclaration {
  kind: string;
  modes?: string[];
  secretFields?: string[];
  parameters?: Array<{ name: string; description?: string; format?: string }>;
}

interface ConnectionsBackend {
  metadata: { id: string };
  spec?: {
    displayName?: string;
    encryptionKeys?: ConnectionEncryptionKey[];
    capabilities?: { connectionKinds?: Array<string | ConnectionKindDeclaration> };
  };
}

export interface ConnectionsBackendList {
  items: ConnectionsBackend[];
  identities?: Array<{ backendId: string; backendIdentity: string }>;
}

export interface JiraProvider {
  backendId: string;
  backendName: string;
  encryptionKeys: ConnectionEncryptionKey[];
}

export interface ConnectionSummary {
  metadata: { id: string };
  spec: {
    displayName: string;
    connectionKind: string;
    backendRef: { id: string };
  };
  status: { phase?: string };
}

export interface ConnectionList {
  items: ConnectionSummary[];
  inUseConnectionIds?: string[];
}

export interface CreateJiraConnectionInput {
  backendId: string;
  name: string;
  displayName: string;
  cloudId: string;
  encryptedValue: EncryptedConnectionValue;
}

export interface JiraConnectionRequestBody {
  backendId: string;
  connectionKind: "jira";
  name: string;
  displayName: string;
  parameters: { cloudId: string };
  encryptedValue: EncryptedConnectionValue;
  authorization: { mode: "service" };
}

function sameMembers(actual: string[] | undefined, expected: string[]): boolean {
  return actual?.length === expected.length && expected.every((member) => actual.includes(member));
}

function supportsJira(kind: string | ConnectionKindDeclaration): kind is ConnectionKindDeclaration {
  return typeof kind !== "string" && kind.kind === "jira" && kind.modes?.includes("service") === true &&
    sameMembers(kind.secretFields, ["clientId", "clientSecret"]) && kind.parameters?.length === 1 &&
    kind.parameters[0]?.name === "cloudId" && kind.parameters[0].format === "uuid";
}

export function jiraProviders(list: ConnectionsBackendList): JiraProvider[] {
  return list.items.flatMap((backend) => {
    if (backend.spec?.capabilities?.connectionKinds?.some(supportsJira) !== true) return [];
    const encryptionKeys = backend.spec.encryptionKeys?.filter(isSupportedEncryptionKey) ?? [];
    if (encryptionKeys.length === 0) return [];
    return [{
      backendId: backend.metadata.id,
      backendName: list.identities?.find((identity) => identity.backendId === backend.metadata.id)?.backendIdentity ??
        backend.spec.displayName ?? backend.metadata.id,
      encryptionKeys,
    }];
  });
}

export function connectionName(displayName: string): string {
  const name = displayName.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-").replace(/^-+|-+$/gu, "").slice(0, 32).replace(/-+$/gu, "");
  if (!/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/u.test(name)) {
    throw new Error("Enter a name that includes a letter or number.");
  }
  return name;
}

export function isConnectionId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function jiraConnectionRequestBody(input: CreateJiraConnectionInput): JiraConnectionRequestBody | undefined {
  const value = input?.encryptedValue;
  const recipient = value?.recipients?.[0];
  const displayName = typeof input?.displayName === "string" ? input.displayName.trim() : "";
  if (
    typeof input?.backendId !== "string" || input.backendId.length === 0 ||
    typeof input.name !== "string" || !CONNECTION_NAME.test(input.name) || displayName.length === 0 ||
    typeof input.cloudId !== "string" || !UUID.test(input.cloudId) ||
    value?.format !== "encrypted" || value.version !== 2 || value.suite !== CONNECTION_VALUE_SUITE ||
    !Number.isInteger(value.issuedAt) || value.issuedAt <= 0 || value.recipients?.length !== 1 ||
    recipient?.algorithm !== CONNECTION_KEY_ALGORITHM || typeof recipient.keyId !== "string" || recipient.keyId.length === 0 ||
    !BASE64URL.test(recipient.encapsulation) || !BASE64URL.test(value.nonce) || !BASE64URL.test(value.ciphertext)
  ) return undefined;

  return {
    backendId: input.backendId,
    connectionKind: "jira",
    name: input.name,
    displayName,
    parameters: { cloudId: input.cloudId },
    encryptedValue: {
      format: "encrypted",
      version: 2,
      issuedAt: value.issuedAt,
      suite: CONNECTION_VALUE_SUITE,
      recipients: [{
        keyId: recipient.keyId,
        algorithm: CONNECTION_KEY_ALGORITHM,
        encapsulation: recipient.encapsulation,
      }],
      nonce: value.nonce,
      ciphertext: value.ciphertext,
    },
    authorization: { mode: "service" },
  };
}
