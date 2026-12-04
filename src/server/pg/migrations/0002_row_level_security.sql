-- ReconFlow PostgreSQL Defence-in-Depth Isolation & Immutability (0002)
-- Enforces Row Level Security (when app.workspace_id is set on the transaction)
-- and guarantees workflow_versions snapshots cannot be mutated after creation.

CREATE OR REPLACE FUNCTION reconflow_prevent_version_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.snapshot IS DISTINCT FROM OLD.snapshot
     OR NEW.hash IS DISTINCT FROM OLD.hash
     OR NEW.number IS DISTINCT FROM OLD.number
     OR NEW.workflow_id IS DISTINCT FROM OLD.workflow_id
     OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'workflow_versions snapshots are immutable; only label may be updated';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_workflow_versions_immutable ON workflow_versions;
CREATE TRIGGER trg_workflow_versions_immutable
  BEFORE UPDATE ON workflow_versions
  FOR EACH ROW
  EXECUTE FUNCTION reconflow_prevent_version_mutation();

-- Row Level Security policies scoped to current_setting('app.workspace_id', true)
-- When app.workspace_id is set inside a workspace transaction, rows from any other
-- workspace are invisible and unwritable at the PostgreSQL engine level.
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'workspace_settings',
    'workflows',
    'workflow_versions',
    'servers',
    'runs',
    'run_nodes',
    'activities',
    'audit_logs',
    'schedules',
    'schedule_grants'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS workspace_isolation_policy ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY workspace_isolation_policy ON %I
         USING (
           COALESCE(current_setting(''app.workspace_id'', true), '''') = ''''
           OR workspace_id = current_setting(''app.workspace_id'', true)
         )
         WITH CHECK (
           COALESCE(current_setting(''app.workspace_id'', true), '''') = ''''
           OR workspace_id = current_setting(''app.workspace_id'', true)
         )',
      tbl
    );
  END LOOP;
END $$;
