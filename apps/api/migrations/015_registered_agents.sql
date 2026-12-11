-- Platform agent identities are tenant-scoped bindings to a shared launcher. HyperShell stores only the
-- identity, owner reference, and optional definition hash; the executable agent definition stays outside.
CREATE TABLE IF NOT EXISTS registered_agents (
    tenant_id text NOT NULL,
    agent_id text NOT NULL,
    launcher_arn text NOT NULL,
    owner_ref text NOT NULL,
    definition_hash text,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, agent_id)
);

CREATE INDEX IF NOT EXISTS registered_agents_launcher_idx
    ON registered_agents (tenant_id, launcher_arn, agent_id);
