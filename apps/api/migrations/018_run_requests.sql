-- A portal test run is desired state for one backend. The prompt stays only in this resource and is never
-- copied into status, events, errors, or request logs. Status updates are idempotent because Governors poll.
CREATE TABLE IF NOT EXISTS run_requests (
    request_id text PRIMARY KEY,
    tenant_id text NOT NULL,
    backend_id text NOT NULL REFERENCES backend_registrations (backend_id),
    agent_id text NOT NULL,
    resource_version text NOT NULL,
    resource jsonb NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS run_requests_tenant_idx
    ON run_requests (tenant_id, created_at, request_id);

CREATE INDEX IF NOT EXISTS run_requests_backend_idx
    ON run_requests (backend_id, request_id);

CREATE TABLE IF NOT EXISTS run_request_status_updates (
    update_id text PRIMARY KEY,
    request_id text NOT NULL REFERENCES run_requests (request_id),
    backend_id text NOT NULL REFERENCES backend_registrations (backend_id),
    request_digest bytea NOT NULL,
    response jsonb NOT NULL,
    created_at timestamptz NOT NULL
);
