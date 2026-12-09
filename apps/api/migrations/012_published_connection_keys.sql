-- Connection keys and kinds in a Backend document are now published only by heartbeats. This records when a
-- backend's Governor last published them; it stays null until one has.
ALTER TABLE backend_registrations ADD COLUMN IF NOT EXISTS connection_publication_at timestamptz;

-- Until now a Backend document carried the key its Governor registered with. That key exists only in the memory
-- of the registering process, so nothing can decrypt a value encrypted to it. Remove it wherever no heartbeat
-- has published keys; a document a heartbeat has written is left alone, so running this again changes nothing.
UPDATE backend_registrations
SET backend_resource = backend_resource #- '{spec,encryptionKeys}'
WHERE connection_publication_at IS NULL
  AND backend_resource #> '{spec,encryptionKeys}' IS NOT NULL;
