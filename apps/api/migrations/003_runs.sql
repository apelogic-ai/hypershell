CREATE TABLE IF NOT EXISTS runs (
    run_id text PRIMARY KEY,
    attempt_id text NOT NULL,
    backend_id text NOT NULL REFERENCES backend_registrations(backend_id),
    role_ref text NOT NULL,
    flow_grant_id text NOT NULL,
    flow_grant_digest text NOT NULL,
    document jsonb NOT NULL,
    created_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS run_admission_attempts (
    idempotency_key text PRIMARY KEY,
    request_digest bytea NOT NULL,
    run_id text NOT NULL REFERENCES runs(run_id),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS run_events (
    run_id text NOT NULL REFERENCES runs(run_id),
    event_id text NOT NULL,
    sequence integer NOT NULL CHECK (sequence > 0),
    attempt_id text NOT NULL,
    event_digest bytea NOT NULL,
    document jsonb NOT NULL,
    occurred_at timestamptz NOT NULL,
    PRIMARY KEY (run_id, event_id),
    UNIQUE (run_id, sequence)
);

CREATE TABLE IF NOT EXISTS run_event_batches (
    request_id text PRIMARY KEY,
    backend_id text NOT NULL REFERENCES backend_registrations(backend_id),
    run_id text NOT NULL REFERENCES runs(run_id),
    request_digest bytea NOT NULL,
    accepted_event_ids jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
