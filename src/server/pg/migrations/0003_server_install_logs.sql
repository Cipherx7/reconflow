-- Persist per-server tool install terminal logs on the server
ALTER TABLE servers
  ADD COLUMN IF NOT EXISTS install_logs JSONB NOT NULL DEFAULT '[]'::jsonb;
