CREATE TABLE IF NOT EXISTS held_runs (
    run_id text PRIMARY KEY,
    tenant_id text NOT NULL,
    backend_id text NOT NULL REFERENCES backend_registrations(backend_id),
    agent_ref jsonb NOT NULL,
    caller jsonb NOT NULL,
    request_digest text NOT NULL,
    differences jsonb NOT NULL,
    hold_expires_at timestamptz NOT NULL,
    report_digest bytea NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS held_runs_pending_idx
    ON held_runs (tenant_id, hold_expires_at);

CREATE INDEX IF NOT EXISTS held_runs_backend_idx
    ON held_runs (backend_id, run_id);

CREATE TABLE IF NOT EXISTS held_run_decisions (
    run_id text PRIMARY KEY REFERENCES held_runs(run_id),
    approver_ref uuid NOT NULL REFERENCES end_users(user_id),
    decision text NOT NULL CHECK (decision = ANY (ARRAY['approved'::text, 'denied'::text])),
    decided_at timestamptz NOT NULL
);
