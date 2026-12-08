-- One row per inventory report a Governor stored: when, how, and what it found. The report itself is kept only in
-- backend_inventories (the latest); here only its counts. The API keeps the newest 20 per backend.
CREATE TABLE IF NOT EXISTS inventory_reports (
    report_id uuid PRIMARY KEY,
    backend_id text NOT NULL REFERENCES backend_registrations (backend_id),
    tenant_id text NOT NULL,
    request_id text,
    reported_at timestamptz NOT NULL,
    runtime_count integer NOT NULL,
    gateway_count integer NOT NULL,
    finding_count integer NOT NULL
);

CREATE INDEX IF NOT EXISTS inventory_reports_backend_idx
    ON inventory_reports (backend_id, reported_at);

-- Backends that reported before this table existed start with their latest report.
INSERT INTO inventory_reports (
    report_id, backend_id, tenant_id, request_id, reported_at, runtime_count, gateway_count, finding_count
)
SELECT gen_random_uuid(), inventory.backend_id, inventory.tenant_id, inventory.request_id, inventory.reported_at,
       jsonb_array_length(inventory.inventory -> 'runtimes'),
       jsonb_array_length(inventory.inventory -> 'gateways'),
       jsonb_array_length(inventory.inventory -> 'findings')
FROM backend_inventories AS inventory
WHERE NOT EXISTS (
    SELECT 1 FROM inventory_reports AS report WHERE report.backend_id = inventory.backend_id
);
