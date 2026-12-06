CREATE TABLE IF NOT EXISTS end_users (
    user_id uuid PRIMARY KEY,
    tenant_id text NOT NULL,
    link_email text,
    created_at timestamptz NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS end_users_tenant_link_email_key
    ON end_users (tenant_id, link_email) WHERE link_email IS NOT NULL;

CREATE TABLE IF NOT EXISTS end_user_identities (
    tenant_id text NOT NULL,
    issuer text NOT NULL,
    subject text NOT NULL,
    user_id uuid NOT NULL REFERENCES end_users (user_id),
    provider_id text NOT NULL,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, issuer, subject)
);
