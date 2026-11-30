ALTER TABLE enrollment_tokens
    ADD COLUMN IF NOT EXISTS tenant_id text;

ALTER TABLE backend_registrations
    ADD COLUMN IF NOT EXISTS tenant_id text;

CREATE INDEX IF NOT EXISTS backend_registrations_tenant_id_idx
    ON backend_registrations (tenant_id, backend_id);

CREATE TABLE IF NOT EXISTS discovery_requests (
    request_id text PRIMARY KEY,
    tenant_id text NOT NULL,
    backend_id text NOT NULL REFERENCES backend_registrations(backend_id),
    resource_version text NOT NULL,
    resource jsonb NOT NULL,
    phase text NOT NULL,
    failure_reason text,
    inventory_reported_at timestamptz,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS discovery_requests_backend_idx
    ON discovery_requests (backend_id, request_id);

CREATE TABLE IF NOT EXISTS discovery_status_updates (
    update_id text PRIMARY KEY,
    request_id text NOT NULL REFERENCES discovery_requests(request_id),
    backend_id text NOT NULL REFERENCES backend_registrations(backend_id),
    request_digest bytea NOT NULL,
    response jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS backend_inventories (
    backend_id text PRIMARY KEY REFERENCES backend_registrations(backend_id),
    tenant_id text NOT NULL,
    request_id text REFERENCES discovery_requests(request_id),
    inventory jsonb NOT NULL,
    reported_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS backend_inventories_tenant_id_idx
    ON backend_inventories (tenant_id, backend_id);

CREATE TABLE IF NOT EXISTS portal_read_audit (
    audit_id uuid PRIMARY KEY,
    tenant_id text NOT NULL,
    client_id text NOT NULL,
    acting_user text NOT NULL,
    operation text NOT NULL,
    resource_id text,
    created_at timestamptz NOT NULL
);
