CREATE TABLE IF NOT EXISTS authority_resources (
    kind text NOT NULL,
    resource_id text NOT NULL,
    backend_id text NOT NULL REFERENCES backend_registrations(backend_id),
    resource_version text NOT NULL,
    signed_digest text NOT NULL,
    signing_key_id text NOT NULL,
    signing_public_key text NOT NULL,
    document jsonb NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    PRIMARY KEY (kind, resource_id)
);

CREATE TABLE IF NOT EXISTS authority_admission_attempts (
    idempotency_key text PRIMARY KEY,
    request_digest bytea NOT NULL,
    response jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS authority_status_updates (
    update_id text PRIMARY KEY,
    backend_id text NOT NULL REFERENCES backend_registrations(backend_id),
    request_digest bytea NOT NULL,
    response jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
