-- Workflows (CRM-46): multi-step, branching automation on top of the rule catalogue phase 7 built (automation_rules,
-- AutomationExecutors). A workflow is a sequential list of blocks (condition, task, approval, notification, set field,
-- set variable, wait, loop, or "run an automation rule"). It starts when a record of its entity is created, when chosen
-- fields change and its start conditions are met, or by hand.
--
-- * Jobs reuse the existing Postgres queue (crm_jobs, 090): the same job kinds table, claimed by the same worker
--   (AutomationEngine.register lets this module add 'workflow.event' and 'workflow.step' handlers to it, so there is
--   only ever one sweep claiming crm_jobs — two independent workers claiming the same table would fight over jobs).
-- * Entity events come from their own trigger function (crm_workflow_emit), not 090's crm_automation_emit, so the
--   automation engine's tables are untouched. It covers leads, deals, invoices, contacts and companies (090 only
--   reaches lead/deal/invoice).
-- * A run snapshots its definition's steps at start, so editing a workflow later never changes a run under way.
-- * Approvals (one person, or several in turn) get their own table so an approver can see and decide their own
--   approval even without access to the record itself.

CREATE TABLE workflow_definitions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  entity TEXT NOT NULL CHECK (entity IN ('lead', 'deal', 'quote', 'invoice', 'contact', 'company')),
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  description TEXT CHECK (description IS NULL OR length(description) <= 2000),
  kind TEXT NOT NULL DEFAULT 'sequential' CHECK (kind = 'sequential'), -- state-based comes later (CRM-46)
  start_mode TEXT NOT NULL CHECK (start_mode IN ('create', 'change', 'manual')),
  -- 'change' only: the run starts when one of these fields is among the ones a save changed, and start_conditions
  -- then hold on the saved record. Empty means "any field".
  start_fields TEXT[] NOT NULL DEFAULT '{}',
  start_conditions JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(start_conditions) = 'array'),
  -- Ordered blocks: [{ id, type, name, settings }, ...]. Validated by the API, not the database.
  steps JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(steps) = 'array'),
  -- Declared variables (set_variable's keys), with a starting value: [{ key, label, value }].
  variables JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(variables) = 'array'),
  -- Who a run acts as when a block has no "on behalf of" of its own. NULL: the record's owner, or the person who
  -- started the run (the "closer") when there is no owner.
  run_as UUID REFERENCES users(id) ON DELETE SET NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX workflow_definitions_entity ON workflow_definitions (tenant_id, entity) WHERE deleted_at IS NULL;
CREATE INDEX workflow_definitions_start ON workflow_definitions (tenant_id, entity, start_mode) WHERE enabled AND deleted_at IS NULL;
ALTER TABLE workflow_definitions ENABLE ROW LEVEL SECURITY;
CREATE POLICY workflow_definitions_tenant ON workflow_definitions FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- Only people with the "Manage automation rules" right build workflows (the same right as the phase 7 rule boards).
CREATE POLICY workflow_definitions_add ON workflow_definitions AS RESTRICTIVE FOR INSERT WITH CHECK (crm_right('automation'));
CREATE POLICY workflow_definitions_edit ON workflow_definitions AS RESTRICTIVE FOR UPDATE USING (crm_right('automation')) WITH CHECK (crm_right('automation'));
CREATE POLICY workflow_definitions_remove ON workflow_definitions AS RESTRICTIVE FOR DELETE USING (crm_right('automation'));
GRANT SELECT, INSERT, UPDATE, DELETE ON workflow_definitions TO crm_app;

-- ---------------------------------------------------------------------------------------------------------------------
-- Runs: one per record per start. Visible as a list with each run's status and the step it is waiting on.
CREATE TABLE workflow_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  workflow_id UUID REFERENCES workflow_definitions(id) ON DELETE SET NULL,
  workflow_name TEXT NOT NULL,
  entity TEXT NOT NULL CHECK (entity IN ('lead', 'deal', 'quote', 'invoice', 'contact', 'company')),
  record_id UUID NOT NULL,
  -- The definition's steps, frozen at the moment the run started.
  steps_snapshot JSONB NOT NULL,
  -- Declared + set_variable values while the run is alive: { "<key>": <value> }.
  variables JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(variables) = 'object'),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'done', 'stopped', 'failed')),
  cursor INTEGER NOT NULL DEFAULT 0,
  stop_reason TEXT CHECK (stop_reason IS NULL OR length(stop_reason) <= 300),
  -- Who started the run: the record's creator or editor for 'create'/'change', the person who clicked "Run" for 'manual'.
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  -- The definition's run_as, frozen at the moment the run started.
  run_as UUID REFERENCES users(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX workflow_runs_record ON workflow_runs (tenant_id, entity, record_id, created_at DESC);
CREATE INDEX workflow_runs_active ON workflow_runs (tenant_id, record_id) WHERE status = 'active';
CREATE INDEX workflow_runs_workflow ON workflow_runs (tenant_id, workflow_id, created_at DESC);
ALTER TABLE workflow_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY workflow_runs_tenant ON workflow_runs FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON workflow_runs TO crm_app;

CREATE TABLE workflow_run_steps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id UUID NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  step_index INTEGER NOT NULL,
  step_type TEXT NOT NULL,
  step_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'waiting', 'running', 'done', 'failed', 'skipped', 'stopped')),
  run_at TIMESTAMPTZ,
  run_as UUID REFERENCES users(id) ON DELETE SET NULL,
  result JSONB,
  message TEXT CHECK (message IS NULL OR length(message) <= 1000),
  error TEXT CHECK (error IS NULL OR length(error) <= 1000),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (run_id, step_index)
);
CREATE INDEX workflow_run_steps_run ON workflow_run_steps (run_id, step_index);
ALTER TABLE workflow_run_steps ENABLE ROW LEVEL SECURITY;
CREATE POLICY workflow_run_steps_tenant ON workflow_run_steps FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON workflow_run_steps TO crm_app;

-- Approvals: one row per approver (several in turn keeps its order in "sequence"). An approver sees and decides their
-- own approval even without the right to manage workflows or access to the record.
CREATE TABLE workflow_approvals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_step_id UUID NOT NULL REFERENCES workflow_run_steps(id) ON DELETE CASCADE,
  approver_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  comment TEXT CHECK (comment IS NULL OR length(comment) <= 1000),
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (run_step_id, approver_id)
);
CREATE INDEX workflow_approvals_step ON workflow_approvals (run_step_id, sequence);
CREATE INDEX workflow_approvals_mine ON workflow_approvals (tenant_id, approver_id) WHERE status = 'pending';
ALTER TABLE workflow_approvals ENABLE ROW LEVEL SECURITY;
CREATE POLICY workflow_approvals_tenant ON workflow_approvals FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- An approver decides only their own, pending, approval; the system (the engine) may still write any row.
CREATE POLICY workflow_approvals_decide ON workflow_approvals AS RESTRICTIVE FOR UPDATE
  USING (current_setting('app.system', true) = 'on' OR approver_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (current_setting('app.system', true) = 'on' OR approver_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON workflow_approvals TO crm_app;

-- ---------------------------------------------------------------------------------------------------------------------
-- Events: a record of one of the five entities was created, or one of its fields changed. Unlike 090's
-- crm_automation_emit, this always enqueues when something is listening for this entity's start mode, whatever the
-- event, because a workflow's start conditions (not just its fields) decide whether it actually starts.
CREATE OR REPLACE FUNCTION crm_workflow_emit(p_tenant UUID, p_entity TEXT, p_record UUID, p_event TEXT, p_fields TEXT[], p_actor UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  listening BOOLEAN;
BEGIN
  IF p_tenant IS NULL OR p_record IS NULL THEN RETURN false; END IF;
  listening := EXISTS (
    SELECT 1 FROM workflow_definitions d
     WHERE d.tenant_id = p_tenant AND d.entity = p_entity AND d.enabled AND d.deleted_at IS NULL
       AND d.start_mode = CASE WHEN p_event = 'removed' THEN d.start_mode ELSE p_event END
  ) OR EXISTS (SELECT 1 FROM workflow_runs r WHERE r.tenant_id = p_tenant AND r.record_id = p_record AND r.status = 'active');
  IF NOT listening THEN RETURN false; END IF;
  INSERT INTO crm_jobs (tenant_id, kind, payload, run_at, idempotency_key)
  VALUES (p_tenant, 'workflow.event',
          jsonb_build_object('event', p_event, 'entity', p_entity, 'record_id', p_record, 'fields', COALESCE(to_jsonb(p_fields), '[]'::jsonb),
                              'actor', p_actor, 'at', clock_timestamp()),
          '-infinity', 'workflow-event:' || gen_random_uuid())
  ON CONFLICT (tenant_id, idempotency_key) DO NOTHING;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION crm_workflow_emit(UUID, TEXT, UUID, TEXT, TEXT[], UUID) FROM PUBLIC;

CREATE OR REPLACE FUNCTION crm_workflow_record_events() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_entity TEXT;
  v_actor UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_cols TEXT[];
  -- Only leads, deals and invoices have a recycle bin (deleted_at); contacts and companies do not yet.
  v_has_bin BOOLEAN := TG_TABLE_NAME IN ('leads', 'deals', 'invoices');
BEGIN
  -- Each branch is its own statement (not one CASE expression), so PL/pgSQL compiles NEW.invoice_type only when this
  -- function actually runs on invoices: a single CASE would have Postgres type-check every branch, including that
  -- column, against whichever table's row fired the trigger, and leads/deals/contacts/companies have no such column.
  IF TG_TABLE_NAME = 'leads' THEN v_entity := 'lead';
  ELSIF TG_TABLE_NAME = 'deals' THEN v_entity := 'deal';
  ELSIF TG_TABLE_NAME = 'contacts' THEN v_entity := 'contact';
  ELSIF TG_TABLE_NAME = 'companies' THEN v_entity := 'company';
  ELSE v_entity := NEW.invoice_type;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NOT v_has_bin OR NEW.deleted_at IS NULL THEN
      PERFORM crm_workflow_emit(NEW.tenant_id, v_entity, NEW.id, 'create', '{}', v_actor);
    END IF;
    RETURN NULL;
  END IF;

  IF v_has_bin THEN
    IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
      PERFORM crm_workflow_emit(NEW.tenant_id, v_entity, NEW.id, 'removed', '{}', v_actor);
      RETURN NULL;
    END IF;
    IF NEW.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
  END IF;

  v_cols := crm_changed_columns(to_jsonb(OLD), to_jsonb(NEW));
  IF cardinality(v_cols) > 0 THEN
    PERFORM crm_workflow_emit(NEW.tenant_id, v_entity, NEW.id, 'change', v_cols, v_actor);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER leads_workflow AFTER INSERT OR UPDATE ON leads FOR EACH ROW EXECUTE FUNCTION crm_workflow_record_events();
CREATE TRIGGER deals_workflow AFTER INSERT OR UPDATE ON deals FOR EACH ROW EXECUTE FUNCTION crm_workflow_record_events();
CREATE TRIGGER invoices_workflow AFTER INSERT OR UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION crm_workflow_record_events();
CREATE TRIGGER contacts_workflow AFTER INSERT OR UPDATE ON contacts FOR EACH ROW EXECUTE FUNCTION crm_workflow_record_events();
CREATE TRIGGER companies_workflow AFTER INSERT OR UPDATE ON companies FOR EACH ROW EXECUTE FUNCTION crm_workflow_record_events();
