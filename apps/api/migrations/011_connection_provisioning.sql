-- Browser-encrypted connection values stay outside the public Connection document. The Governor assigned to the
-- connection may fetch the ciphertext until it reports a terminal provisioning result, which clears this column.
ALTER TABLE connections
    ADD COLUMN IF NOT EXISTS encrypted_value jsonb;

-- A Governor may safely retry a provisioning result after the ciphertext has been cleared. The accepted response
-- is retained by update identity, while a different payload under the same identity is refused.
CREATE TABLE IF NOT EXISTS connection_status_updates (
    update_id text PRIMARY KEY,
    connection_id text NOT NULL REFERENCES connections (connection_id),
    backend_id text NOT NULL REFERENCES backend_registrations (backend_id),
    request_digest bytea NOT NULL,
    response jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
