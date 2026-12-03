-- The direct transport of a host with a public address (docs/architecture/direct-transport.md).
-- The host names it with each ticket request; the session ticket answer hands it to devices.
-- Nullable and with a default, so the Worker that runs during the deploy, which reads neither
-- column, works on the new schema.
ALTER TABLE remote_hosts ADD COLUMN direct_url TEXT;
ALTER TABLE remote_hosts ADD COLUMN direct_only INTEGER NOT NULL DEFAULT 0;
