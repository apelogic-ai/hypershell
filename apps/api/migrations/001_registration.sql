CREATE TABLE IF NOT EXISTS enrollment_tokens (
    token_id text PRIMARY KEY,
    secret_digest bytea NOT NULL,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz,
    request_digest bytea,
    registration_response jsonb
);

CREATE TABLE IF NOT EXISTS backend_registrations (
    backend_id text PRIMARY KEY,
    instance_id text NOT NULL,
    lease_generation numeric NOT NULL,
    active_session_id text NOT NULL,
    resource_version text NOT NULL,
    backend_resource jsonb NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS governor_credentials (
    credential_id text PRIMARY KEY,
    secret_digest bytea NOT NULL,
    backend_id text NOT NULL REFERENCES backend_registrations(backend_id),
    expires_at timestamptz
);

CREATE TABLE IF NOT EXISTS governor_registration_attempts (
    instance_id text PRIMARY KEY,
    backend_id text NOT NULL REFERENCES backend_registrations(backend_id),
    request_digest bytea NOT NULL,
    registration_response jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
