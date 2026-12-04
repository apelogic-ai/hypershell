CREATE TABLE IF NOT EXISTS tenant_owners (
    tenant_id text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES end_users (user_id),
    created_at timestamptz NOT NULL
);

-- Tenants created before ownership existed: their earliest user becomes the owner.
-- A tenant that already has an owner is never changed.
INSERT INTO tenant_owners (tenant_id, user_id, created_at)
SELECT DISTINCT ON (tenant_id) tenant_id, user_id, CURRENT_TIMESTAMP
FROM end_users
ORDER BY tenant_id, created_at, user_id
ON CONFLICT (tenant_id) DO NOTHING;
