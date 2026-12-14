import { sql } from "drizzle-orm";
import {
  check,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const timestampWithTimezone = (name: string) => timestamp(name, { withTimezone: true });
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

export const enrollmentTokens = pgTable("enrollment_tokens", {
  tokenId: text("token_id").primaryKey(),
  secretDigest: bytea("secret_digest").notNull(),
  expiresAt: timestampWithTimezone("expires_at").notNull(),
  consumedAt: timestampWithTimezone("consumed_at"),
  requestDigest: bytea("request_digest"),
  registrationResponse: jsonb("registration_response"),
  tenantId: text("tenant_id"),
});

export const backendRegistrations = pgTable("backend_registrations", {
  backendId: text("backend_id").primaryKey(),
  instanceId: text("instance_id").notNull(),
  leaseGeneration: numeric("lease_generation").notNull(),
  activeSessionId: text("active_session_id").notNull(),
  resourceVersion: text("resource_version").notNull(),
  backendResource: jsonb("backend_resource").notNull(),
  createdAt: timestampWithTimezone("created_at").notNull(),
  updatedAt: timestampWithTimezone("updated_at").notNull(),
  tenantId: text("tenant_id"),
  governorVersion: text("governor_version"),
  governorProfile: text("governor_profile"),
  connectionPublicationAt: timestampWithTimezone("connection_publication_at"),
}, (table) => [
  index("backend_registrations_tenant_id_idx").on(table.tenantId, table.backendId),
]);

export const governorCredentials = pgTable("governor_credentials", {
  credentialId: text("credential_id").primaryKey(),
  secretDigest: bytea("secret_digest").notNull(),
  backendId: text("backend_id").notNull().references(() => backendRegistrations.backendId),
  expiresAt: timestampWithTimezone("expires_at"),
});

export const governorRegistrationAttempts = pgTable("governor_registration_attempts", {
  instanceId: text("instance_id").primaryKey(),
  backendId: text("backend_id").notNull().references(() => backendRegistrations.backendId),
  requestDigest: bytea("request_digest").notNull(),
  registrationResponse: jsonb("registration_response").notNull(),
  createdAt: timestampWithTimezone("created_at").notNull().defaultNow(),
});

export const authorityResources = pgTable("authority_resources", {
  kind: text("kind").notNull(),
  resourceId: text("resource_id").notNull(),
  backendId: text("backend_id").notNull().references(() => backendRegistrations.backendId),
  resourceVersion: text("resource_version").notNull(),
  signedDigest: text("signed_digest").notNull(),
  signingKeyId: text("signing_key_id").notNull(),
  signingPublicKey: text("signing_public_key").notNull(),
  document: jsonb("document").notNull(),
  createdAt: timestampWithTimezone("created_at").notNull(),
  updatedAt: timestampWithTimezone("updated_at").notNull(),
}, (table) => [
  primaryKey({ columns: [table.kind, table.resourceId] }),
]);

export const authorityAdmissionAttempts = pgTable("authority_admission_attempts", {
  idempotencyKey: text("idempotency_key").primaryKey(),
  requestDigest: bytea("request_digest").notNull(),
  response: jsonb("response").notNull(),
  createdAt: timestampWithTimezone("created_at").notNull().defaultNow(),
});

export const authorityStatusUpdates = pgTable("authority_status_updates", {
  updateId: text("update_id").primaryKey(),
  backendId: text("backend_id").notNull().references(() => backendRegistrations.backendId),
  requestDigest: bytea("request_digest").notNull(),
  response: jsonb("response").notNull(),
  createdAt: timestampWithTimezone("created_at").notNull().defaultNow(),
});

export const runs = pgTable("runs", {
  runId: text("run_id").primaryKey(),
  attemptId: text("attempt_id").notNull(),
  backendId: text("backend_id").notNull().references(() => backendRegistrations.backendId),
  roleRef: text("role_ref"),
  flowGrantId: text("flow_grant_id").notNull(),
  flowGrantDigest: text("flow_grant_digest").notNull(),
  document: jsonb("document").notNull(),
  createdAt: timestampWithTimezone("created_at").notNull(),
});

export const runAdmissionAttempts = pgTable("run_admission_attempts", {
  idempotencyKey: text("idempotency_key").primaryKey(),
  requestDigest: bytea("request_digest").notNull(),
  runId: text("run_id").notNull().references(() => runs.runId),
  createdAt: timestampWithTimezone("created_at").notNull().defaultNow(),
});

export const runStatusUpdates = pgTable("run_status_updates", {
  updateId: text("update_id").primaryKey(),
  runId: text("run_id").notNull().references(() => runs.runId),
  backendId: text("backend_id").notNull().references(() => backendRegistrations.backendId),
  requestDigest: bytea("request_digest").notNull(),
  response: jsonb("response").notNull(),
  createdAt: timestampWithTimezone("created_at").notNull().defaultNow(),
});

export const runEvents = pgTable("run_events", {
  runId: text("run_id").notNull().references(() => runs.runId),
  eventId: text("event_id").notNull(),
  sequence: integer("sequence").notNull(),
  attemptId: text("attempt_id").notNull(),
  eventDigest: bytea("event_digest").notNull(),
  document: jsonb("document").notNull(),
  occurredAt: timestampWithTimezone("occurred_at").notNull(),
}, (table) => [
  primaryKey({ columns: [table.runId, table.eventId] }),
  unique().on(table.runId, table.sequence),
  check("run_events_sequence_check", sql`${table.sequence} > 0`),
]);

export const runEventBatches = pgTable("run_event_batches", {
  requestId: text("request_id").primaryKey(),
  backendId: text("backend_id").notNull().references(() => backendRegistrations.backendId),
  runId: text("run_id").notNull().references(() => runs.runId),
  requestDigest: bytea("request_digest").notNull(),
  acceptedEventIds: jsonb("accepted_event_ids").notNull(),
  createdAt: timestampWithTimezone("created_at").notNull().defaultNow(),
});

export const discoveryRequests = pgTable("discovery_requests", {
  requestId: text("request_id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  backendId: text("backend_id").notNull().references(() => backendRegistrations.backendId),
  resourceVersion: text("resource_version").notNull(),
  resource: jsonb("resource").notNull(),
  phase: text("phase").notNull(),
  failureReason: text("failure_reason"),
  inventoryReportedAt: timestampWithTimezone("inventory_reported_at"),
  createdAt: timestampWithTimezone("created_at").notNull(),
  updatedAt: timestampWithTimezone("updated_at").notNull(),
}, (table) => [
  index("discovery_requests_backend_idx").on(table.backendId, table.requestId),
]);

export const discoveryStatusUpdates = pgTable("discovery_status_updates", {
  updateId: text("update_id").primaryKey(),
  requestId: text("request_id").notNull().references(() => discoveryRequests.requestId),
  backendId: text("backend_id").notNull().references(() => backendRegistrations.backendId),
  requestDigest: bytea("request_digest").notNull(),
  response: jsonb("response").notNull(),
});

export const backendInventories = pgTable("backend_inventories", {
  backendId: text("backend_id").primaryKey().references(() => backendRegistrations.backendId),
  tenantId: text("tenant_id").notNull(),
  requestId: text("request_id").references(() => discoveryRequests.requestId),
  inventory: jsonb("inventory").notNull(),
  reportedAt: timestampWithTimezone("reported_at").notNull(),
}, (table) => [
  index("backend_inventories_tenant_id_idx").on(table.tenantId, table.backendId),
]);

export const inventoryReports = pgTable("inventory_reports", {
  reportId: uuid("report_id").primaryKey(),
  backendId: text("backend_id").notNull().references(() => backendRegistrations.backendId),
  tenantId: text("tenant_id").notNull(),
  requestId: text("request_id"),
  reportedAt: timestampWithTimezone("reported_at").notNull(),
  runtimeCount: integer("runtime_count"),
  gatewayCount: integer("gateway_count"),
  findingCount: integer("finding_count"),
}, (table) => [
  index("inventory_reports_backend_idx").on(table.backendId, table.reportedAt),
]);

export const connections = pgTable("connections", {
  connectionId: text("connection_id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  backendId: text("backend_id").notNull().references(() => backendRegistrations.backendId),
  connectionKind: text("connection_kind").notNull(),
  name: text("name").notNull(),
  document: jsonb("document").notNull(),
  encryptedValue: jsonb("encrypted_value"),
  createdAt: timestampWithTimezone("created_at").notNull(),
  updatedAt: timestampWithTimezone("updated_at").notNull(),
}, (table) => [
  unique("connections_tenant_id_connection_kind_name_key").on(table.tenantId, table.connectionKind, table.name),
]);

export const connectionStatusUpdates = pgTable("connection_status_updates", {
  updateId: text("update_id").primaryKey(),
  connectionId: text("connection_id").notNull().references(() => connections.connectionId),
  backendId: text("backend_id").notNull().references(() => backendRegistrations.backendId),
  requestDigest: bytea("request_digest").notNull(),
  response: jsonb("response").notNull(),
  createdAt: timestampWithTimezone("created_at").notNull().defaultNow(),
});

export const connectionAuthorizationRequests = pgTable("connection_authorization_requests", {
  authorizationRequestId: uuid("authorization_request_id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  connectionId: text("connection_id").notNull().references(() => connections.connectionId),
  backendId: text("backend_id").notNull().references(() => backendRegistrations.backendId),
  subjectRef: uuid("subject_ref").notNull().references(() => endUsers.userId),
  idempotencyKey: text("idempotency_key").notNull(),
  requestDigest: bytea("request_digest").notNull(),
  stateDigest: bytea("state_digest"),
  resourceVersion: text("resource_version").notNull(),
  resource: jsonb("resource").notNull(),
  encryptionKey: jsonb("encryption_key"),
  phase: text("phase").notNull(),
  confirmationDigest: bytea("confirmation_digest"),
  pkceVerifier: jsonb("pkce_verifier"),
  authorizationCode: jsonb("authorization_code"),
  authorizationCodeDigest: bytea("authorization_code_digest"),
  authorizationUrl: text("authorization_url"),
  statusUpdateId: text("status_update_id"),
  statusUpdateDigest: bytea("status_update_digest"),
  statusUpdateResponse: jsonb("status_update_response"),
  expiresAt: timestampWithTimezone("expires_at").notNull(),
  createdAt: timestampWithTimezone("created_at").notNull(),
  updatedAt: timestampWithTimezone("updated_at").notNull(),
}, (table) => [
  unique("connection_authorization_requests_tenant_id_idempotency_key_key")
    .on(table.tenantId, table.idempotencyKey),
  unique("connection_authorization_requests_state_digest_key").on(table.stateDigest),
  index("connection_authorization_requests_backend_idx").on(table.backendId, table.connectionId),
  index("connection_authorization_requests_expiry_idx").on(table.expiresAt),
  check("connection_authorization_requests_phase_check",
    sql`${table.phase} = ANY (ARRAY['pending'::text, 'awaiting-confirmation'::text, 'confirmed'::text, 'code-received'::text, 'completed'::text, 'cancelled'::text])`),
  check("connection_authorization_requests_authorization_code_check",
    sql`(${table.authorizationCode} IS NULL) = (${table.authorizationCodeDigest} IS NULL)`),
  check("connection_authorization_requests_status_update_check",
    sql`(${table.statusUpdateId} IS NULL) = (${table.statusUpdateDigest} IS NULL) AND (${table.statusUpdateId} IS NULL) = (${table.statusUpdateResponse} IS NULL)`),
]);

export const agentConnections = pgTable("agent_connections", {
  tenantId: text("tenant_id").notNull(),
  agentId: text("agent_id").notNull(),
  connectionId: text("connection_id").notNull().references(() => connections.connectionId),
  createdAt: timestampWithTimezone("created_at").notNull(),
}, (table) => [
  primaryKey({ columns: [table.tenantId, table.agentId, table.connectionId] }),
]);

export const registeredAgents = pgTable("registered_agents", {
  tenantId: text("tenant_id").notNull(),
  agentId: text("agent_id").notNull(),
  displayName: text("display_name"),
  launcherArn: text("launcher_arn").notNull(),
  ownerRef: text("owner_ref").notNull(),
  tools: jsonb("tools").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  definitionHash: text("definition_hash"),
  createdAt: timestampWithTimezone("created_at").notNull(),
  updatedAt: timestampWithTimezone("updated_at").notNull(),
}, (table) => [
  primaryKey({ columns: [table.tenantId, table.agentId] }),
  index("registered_agents_launcher_idx").on(table.tenantId, table.launcherArn, table.agentId),
]);

export const runRequests = pgTable("run_requests", {
  requestId: text("request_id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  backendId: text("backend_id").notNull().references(() => backendRegistrations.backendId),
  agentId: text("agent_id").notNull(),
  resourceVersion: text("resource_version").notNull(),
  resource: jsonb("resource").notNull(),
  createdAt: timestampWithTimezone("created_at").notNull(),
  updatedAt: timestampWithTimezone("updated_at").notNull(),
}, (table) => [
  index("run_requests_tenant_idx").on(table.tenantId, table.createdAt, table.requestId),
  index("run_requests_backend_idx").on(table.backendId, table.requestId),
]);

export const runRequestStatusUpdates = pgTable("run_request_status_updates", {
  updateId: text("update_id").primaryKey(),
  requestId: text("request_id").notNull().references(() => runRequests.requestId),
  backendId: text("backend_id").notNull().references(() => backendRegistrations.backendId),
  requestDigest: bytea("request_digest").notNull(),
  response: jsonb("response").notNull(),
  createdAt: timestampWithTimezone("created_at").notNull(),
});

export const portalReadAudit = pgTable("portal_read_audit", {
  auditId: uuid("audit_id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  actingUser: text("acting_user").notNull(),
  operation: text("operation").notNull(),
  resourceId: text("resource_id"),
  createdAt: timestampWithTimezone("created_at").notNull(),
});

export const endUsers = pgTable("end_users", {
  userId: uuid("user_id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  linkEmail: text("link_email"),
  displayName: text("display_name"),
  createdAt: timestampWithTimezone("created_at").notNull(),
}, (table) => [
  uniqueIndex("end_users_tenant_link_email_key")
    .on(table.tenantId, table.linkEmail)
    .where(sql`(link_email IS NOT NULL)`),
]);

export const endUserIdentities = pgTable("end_user_identities", {
  tenantId: text("tenant_id").notNull(),
  issuer: text("issuer").notNull(),
  subject: text("subject").notNull(),
  userId: uuid("user_id").notNull().references(() => endUsers.userId),
  providerId: text("provider_id").notNull(),
  createdAt: timestampWithTimezone("created_at").notNull(),
}, (table) => [
  primaryKey({ columns: [table.tenantId, table.issuer, table.subject] }),
]);

// The first verified user to sign in to a tenant owns it; the primary key keeps exactly one owner.
export const tenantOwners = pgTable("tenant_owners", {
  tenantId: text("tenant_id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => endUsers.userId),
  createdAt: timestampWithTimezone("created_at").notNull(),
});

export const heldRuns = pgTable("held_runs", {
  runId: text("run_id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  backendId: text("backend_id").notNull().references(() => backendRegistrations.backendId),
  agentRef: jsonb("agent_ref").notNull(),
  caller: jsonb("caller").notNull(),
  requestDigest: text("request_digest").notNull(),
  differences: jsonb("differences").notNull(),
  holdExpiresAt: timestampWithTimezone("hold_expires_at").notNull(),
  reportDigest: bytea("report_digest").notNull(),
  createdAt: timestampWithTimezone("created_at").notNull(),
  updatedAt: timestampWithTimezone("updated_at").notNull(),
}, (table) => [
  index("held_runs_pending_idx").on(table.tenantId, table.holdExpiresAt),
  index("held_runs_backend_idx").on(table.backendId, table.runId),
]);

export const heldRunDecisions = pgTable("held_run_decisions", {
  runId: text("run_id").primaryKey().references(() => heldRuns.runId),
  approverRef: uuid("approver_ref").notNull().references(() => endUsers.userId),
  decision: text("decision").notNull(),
  decidedAt: timestampWithTimezone("decided_at").notNull(),
}, (table) => [
  check("held_run_decisions_decision_check", sql`${table.decision} = ANY (ARRAY['approved'::text, 'denied'::text])`),
]);

export const apiSchema = {
  enrollmentTokens,
  backendRegistrations,
  governorCredentials,
  governorRegistrationAttempts,
  authorityResources,
  authorityAdmissionAttempts,
  authorityStatusUpdates,
  runs,
  runAdmissionAttempts,
  runStatusUpdates,
  runEvents,
  runEventBatches,
  discoveryRequests,
  discoveryStatusUpdates,
  backendInventories,
  inventoryReports,
  connections,
  connectionStatusUpdates,
  connectionAuthorizationRequests,
  agentConnections,
  registeredAgents,
  runRequests,
  runRequestStatusUpdates,
  portalReadAudit,
  endUsers,
  endUserIdentities,
  tenantOwners,
  heldRuns,
  heldRunDecisions,
};
