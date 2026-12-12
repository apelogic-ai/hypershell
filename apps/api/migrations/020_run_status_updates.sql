CREATE TABLE IF NOT EXISTS run_status_updates (
    update_id text PRIMARY KEY,
    run_id text NOT NULL REFERENCES runs(run_id),
    backend_id text NOT NULL REFERENCES backend_registrations(backend_id),
    request_digest bytea NOT NULL,
    response jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
