-- ReconFlow PostgreSQL Initial Schema (0001)
-- Parameterized, workspace-isolated, ACID-compliant relational schema.

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  owner_id TEXT NOT NULL DEFAULT 'anon',
  recovery_key_hash TEXT,
  created_by_ip TEXT,
  signing_public_key_pem TEXT,
  signing_key_fingerprint TEXT,
  signing_private_key_encrypted TEXT,
  signing_key_updated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS workspace_settings (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  transport_mode TEXT NOT NULL DEFAULT 'agent' CHECK (transport_mode IN ('agent', 'ssh', 'mock')),
  rate_limits_json JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS workspace_creations (
  id TEXT PRIMARY KEY,
  ip TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  description TEXT NOT NULL DEFAULT '',
  target_label TEXT NOT NULL DEFAULT '',
  draft JSONB NOT NULL,
  settings JSONB NOT NULL,
  draft_revision INTEGER NOT NULL DEFAULT 1 CHECK (draft_revision >= 1),
  draft_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS workflow_versions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  number INTEGER NOT NULL CHECK (number >= 1),
  hash TEXT NOT NULL,
  snapshot JSONB NOT NULL,
  label TEXT,
  created_by TEXT NOT NULL CHECK (created_by IN ('run', 'schedule', 'manual', 'restore', 'restore-safety')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (workflow_id, number)
);

CREATE TABLE IF NOT EXISTS servers (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  connection_type TEXT NOT NULL DEFAULT 'agent' CHECK (connection_type IN ('agent', 'ssh')),
  system_family TEXT NOT NULL DEFAULT 'unknown',
  host TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 22 CHECK (port >= 1 AND port <= 65535),
  username TEXT NOT NULL,
  auth_type TEXT NOT NULL,
  encrypted_secrets TEXT NOT NULL DEFAULT '',
  client_encrypted_secrets TEXT,
  credential_fingerprint TEXT NOT NULL,
  host_key_fingerprint TEXT,
  host_key_trusted BOOLEAN NOT NULL DEFAULT FALSE,
  jump_host TEXT,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'needs_attention',
  os_info TEXT,
  arch TEXT,
  package_manager TEXT,
  has_sudo BOOLEAN,
  latency_ms INTEGER,
  onboarded BOOLEAN NOT NULL DEFAULT FALSE,
  max_concurrency INTEGER NOT NULL DEFAULT 3 CHECK (max_concurrency >= 1 AND max_concurrency <= 32),
  tools JSONB NOT NULL DEFAULT '{}'::jsonb,
  has_provider_config BOOLEAN NOT NULL DEFAULT FALSE,
  agent_public_key TEXT,
  agent_key_fingerprint TEXT,
  agent_version TEXT,
  agent_mode TEXT NOT NULL DEFAULT 'recon-only' CHECK (agent_mode IN ('recon-only', 'allow-installs')),
  agent_hostname TEXT,
  agent_run_as_user TEXT,
  agent_init_system TEXT,
  agent_revoked_at TIMESTAMPTZ,
  agent_online BOOLEAN NOT NULL DEFAULT FALSE,
  enroll_token_hash TEXT,
  enroll_token_expires_at TIMESTAMPTZ,
  enroll_token_used_at TIMESTAMPTZ,
  preflight_report JSONB,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  workflow_name TEXT NOT NULL,
  version_id TEXT REFERENCES workflow_versions(id) ON DELETE SET NULL,
  version_number INTEGER,
  trigger TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'paused', 'done', 'failed', 'aborted')),
  transport_mode TEXT NOT NULL,
  progress REAL NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 100),
  counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  run_data JSONB NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  duration_ms INTEGER
);

CREATE TABLE IF NOT EXISTS run_nodes (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  status TEXT NOT NULL,
  server_id TEXT REFERENCES servers(id) ON DELETE SET NULL,
  progress REAL,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  exit_code INTEGER,
  remote_pid INTEGER,
  remote_log_path TEXT,
  items_out INTEGER NOT NULL DEFAULT 0 CHECK (items_out >= 0),
  error_message TEXT
);

CREATE TABLE IF NOT EXISTS activities (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  workflow_id TEXT REFERENCES workflows(id) ON DELETE SET NULL,
  workflow_name TEXT,
  run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  user_email TEXT NOT NULL,
  run_id TEXT,
  node_id TEXT,
  server_id TEXT,
  server_name TEXT,
  action TEXT NOT NULL,
  command_redacted TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS schedules (
  workflow_id TEXT PRIMARY KEY REFERENCES workflows(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  cron_expression TEXT NOT NULL,
  last_triggered_minute TEXT NOT NULL DEFAULT '',
  next_run_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS schedule_grants (
  grant_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  workflow_version_hash TEXT NOT NULL,
  cron TEXT NOT NULL,
  max_runs INTEGER NOT NULL DEFAULT 1000 CHECK (max_runs >= 1),
  runs_used INTEGER NOT NULL DEFAULT 0 CHECK (runs_used >= 0),
  issued_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  grant_json JSONB NOT NULL
);

-- Real-query indexes
CREATE INDEX IF NOT EXISTS idx_workflows_workspace ON workflows (workspace_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_workflow_versions_wf_num ON workflow_versions (workspace_id, workflow_id, number DESC);
CREATE INDEX IF NOT EXISTS idx_workflow_versions_hash ON workflow_versions (workspace_id, workflow_id, hash);
CREATE INDEX IF NOT EXISTS idx_runs_workspace_wf ON runs (workspace_id, workflow_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_version ON runs (version_id);
CREATE INDEX IF NOT EXISTS idx_run_nodes_run ON run_nodes (workspace_id, run_id);
CREATE INDEX IF NOT EXISTS idx_servers_workspace ON servers (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_servers_enroll_hash ON servers (enroll_token_hash);
CREATE INDEX IF NOT EXISTS idx_activities_workspace ON activities (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_workspace ON audit_logs (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_schedules_workspace ON schedules (workspace_id, next_run_at);
CREATE INDEX IF NOT EXISTS idx_schedule_grants_wf ON schedule_grants (workspace_id, workflow_id);
CREATE INDEX IF NOT EXISTS idx_ws_creations_ip ON workspace_creations (ip, created_at DESC);
