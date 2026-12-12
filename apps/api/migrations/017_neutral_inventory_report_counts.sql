-- Compatibility-array counts cannot stand in for a governance graph. Older rows predate the neutral graph, so their
-- counts become unknown; new reports store counts only when the graph was reported.
ALTER TABLE inventory_reports ALTER COLUMN runtime_count DROP NOT NULL;
ALTER TABLE inventory_reports ALTER COLUMN gateway_count DROP NOT NULL;
ALTER TABLE inventory_reports ALTER COLUMN finding_count DROP NOT NULL;

UPDATE inventory_reports
SET runtime_count = NULL, gateway_count = NULL, finding_count = NULL;
