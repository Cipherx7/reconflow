-- Migration 0004: Runs filtering columns, failure reasons, node-status fields, and composite indexes

ALTER TABLE runs ADD COLUMN IF NOT EXISTS failure_reason TEXT;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS items_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS failed_node_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS ok_node_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE run_nodes ADD COLUMN IF NOT EXISTS node_type TEXT;
ALTER TABLE run_nodes ADD COLUMN IF NOT EXISTS node_label TEXT;
ALTER TABLE run_nodes ADD COLUMN IF NOT EXISTS fix_hint TEXT;
ALTER TABLE run_nodes ADD COLUMN IF NOT EXISTS stderr_tail_json JSONB;

CREATE INDEX IF NOT EXISTS idx_runs_ws_started
  ON runs (workspace_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_runs_ws_workflow_started
  ON runs (workspace_id, workflow_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_runs_ws_status_started
  ON runs (workspace_id, status, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_runs_ws_items_started
  ON runs (workspace_id, items_count DESC, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_run_nodes_run_type_status
  ON run_nodes (run_id, node_type, status);

CREATE INDEX IF NOT EXISTS idx_run_nodes_type_status_run
  ON run_nodes (node_type, status, run_id);
