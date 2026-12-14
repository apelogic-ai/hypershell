-- The person's name as their identity provider last gave it at sign-in, so a run can name who started it.
ALTER TABLE end_users ADD COLUMN IF NOT EXISTS display_name text;
