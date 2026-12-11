-- A backend vault owns callback state and provider material for its consent sessions. HyperShell retains only
-- the subject-bound request, the browser URL and the vault's opaque session reference in the resource document.
ALTER TABLE connection_authorization_requests
    ALTER COLUMN state_digest DROP NOT NULL,
    ALTER COLUMN encryption_key DROP NOT NULL,
    ALTER COLUMN authorization_url DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS status_update_id text,
    ADD COLUMN IF NOT EXISTS status_update_digest bytea,
    ADD COLUMN IF NOT EXISTS status_update_response jsonb;

ALTER TABLE connection_authorization_requests
    DROP CONSTRAINT IF EXISTS connection_authorization_requests_status_update_check,
    ADD CONSTRAINT connection_authorization_requests_status_update_check
    CHECK (
        (status_update_id IS NULL) = (status_update_digest IS NULL)
        AND (status_update_id IS NULL) = (status_update_response IS NULL)
    );

ALTER TABLE connection_authorization_requests
    DROP CONSTRAINT connection_authorization_requests_phase_check;

ALTER TABLE connection_authorization_requests
    ADD CONSTRAINT connection_authorization_requests_phase_check
    CHECK (phase = ANY (ARRAY[
        'pending'::text,
        'awaiting-confirmation'::text,
        'confirmed'::text,
        'code-received'::text,
        'completed'::text,
        'cancelled'::text
    ]));
