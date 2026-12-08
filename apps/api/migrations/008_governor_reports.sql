-- What each backend's Governor last reported about itself with a heartbeat. Null until it reports them.
ALTER TABLE backend_registrations ADD COLUMN IF NOT EXISTS governor_version text;
ALTER TABLE backend_registrations ADD COLUMN IF NOT EXISTS governor_profile text;
