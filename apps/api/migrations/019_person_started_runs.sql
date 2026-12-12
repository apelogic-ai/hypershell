-- A person-started test run records its person principal in the Run document. Existing service-started
-- runs continue to carry a role reference.
ALTER TABLE runs ALTER COLUMN role_ref DROP NOT NULL;
