CREATE TABLE IF NOT EXISTS tenant_owners (
    tenant_id text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES end_users (user_id),
    created_at timestamptz NOT NULL
);
