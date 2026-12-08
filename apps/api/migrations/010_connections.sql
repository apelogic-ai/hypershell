-- Connections: named instances of a system's credential in a tenant, held and used by one backend. The document is
-- the Connection resource; it never holds a credential value. A name is unique per tenant and system.
CREATE TABLE IF NOT EXISTS connections (
    connection_id text PRIMARY KEY,
    tenant_id text NOT NULL,
    backend_id text NOT NULL REFERENCES backend_registrations (backend_id),
    connection_kind text NOT NULL,
    name text NOT NULL,
    document jsonb NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    UNIQUE (tenant_id, connection_kind, name)
);

-- Which agents may use which connections. An agent uses exactly the connections bound to it.
CREATE TABLE IF NOT EXISTS agent_connections (
    tenant_id text NOT NULL,
    agent_id text NOT NULL,
    connection_id text NOT NULL REFERENCES connections (connection_id),
    created_at timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, agent_id, connection_id)
);
