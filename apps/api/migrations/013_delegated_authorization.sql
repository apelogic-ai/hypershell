-- Short-lived, subject-bound OAuth authorization-code requests. Provider codes and PKCE verifiers are stored
-- only as envelopes encrypted to the connection's backend. Raw state is represented only by its digest.
CREATE TABLE IF NOT EXISTS connection_authorization_requests (
    authorization_request_id uuid PRIMARY KEY,
    tenant_id text NOT NULL,
    connection_id text NOT NULL REFERENCES connections (connection_id),
    backend_id text NOT NULL REFERENCES backend_registrations (backend_id),
    subject_ref uuid NOT NULL REFERENCES end_users (user_id),
    idempotency_key text NOT NULL,
    request_digest bytea NOT NULL,
    state_digest bytea NOT NULL,
    resource_version text NOT NULL,
    resource jsonb NOT NULL,
    encryption_key jsonb NOT NULL,
    phase text NOT NULL CHECK (phase = ANY (ARRAY['pending'::text, 'awaiting-confirmation'::text, 'code-received'::text, 'completed'::text, 'cancelled'::text])),
    confirmation_digest bytea,
    pkce_verifier jsonb,
    authorization_code jsonb,
    authorization_code_digest bytea,
    authorization_url text NOT NULL,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT connection_authorization_requests_tenant_id_idempotency_key_key UNIQUE (tenant_id, idempotency_key),
    CONSTRAINT connection_authorization_requests_state_digest_key UNIQUE (state_digest),
    CONSTRAINT connection_authorization_requests_authorization_code_check
        CHECK ((authorization_code IS NULL) = (authorization_code_digest IS NULL))
);

CREATE INDEX IF NOT EXISTS connection_authorization_requests_backend_idx
    ON connection_authorization_requests (backend_id, connection_id);
CREATE INDEX IF NOT EXISTS connection_authorization_requests_expiry_idx
    ON connection_authorization_requests (expires_at);
