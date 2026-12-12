-- Compatibility-array counts cannot stand in for a governance graph. Older rows predate the neutral graph, so their
-- counts become unknown; new reports store counts only when the graph was reported.
DO $migration$
BEGIN
  IF (
    SELECT count(*) = 3
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'inventory_reports'
      AND column_name IN ('runtime_count', 'gateway_count', 'finding_count')
      AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE inventory_reports ALTER COLUMN runtime_count DROP NOT NULL;
    ALTER TABLE inventory_reports ALTER COLUMN gateway_count DROP NOT NULL;
    ALTER TABLE inventory_reports ALTER COLUMN finding_count DROP NOT NULL;

    UPDATE inventory_reports
    SET runtime_count = NULL, gateway_count = NULL, finding_count = NULL;
  END IF;
END
$migration$;

ALTER TABLE inventory_reports ALTER COLUMN runtime_count DROP NOT NULL;
ALTER TABLE inventory_reports ALTER COLUMN gateway_count DROP NOT NULL;
ALTER TABLE inventory_reports ALTER COLUMN finding_count DROP NOT NULL;
