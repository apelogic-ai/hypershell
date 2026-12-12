-- Registered agents carry only their display identity and tool envelope. Executable definitions remain outside
-- HyperShell. Existing registrations keep their agent ID as the display fallback and start with no tools.
ALTER TABLE registered_agents
    ADD COLUMN IF NOT EXISTS display_name text;

ALTER TABLE registered_agents
    ADD COLUMN IF NOT EXISTS tools jsonb NOT NULL DEFAULT '[]'::jsonb;
