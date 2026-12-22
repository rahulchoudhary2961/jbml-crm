-- Automation rules and triggers (CRM-44, CRM-45, CRM-36 tunnels), as Bitrix24's robots and triggers.
--
-- * A rule or trigger sits on one stage of leads, of one deal pipeline, of quotes or of invoices (automation_rules).
--   Rules run when a record enters their stage; triggers move a record into their stage when something happens.
-- * Entering a stage starts a run (automation_runs) with one step per rule (automation_steps). Steps run in blocks:
--   a rule "with the previous one" shares its block, a rule "after the previous one" starts the next block, which
--   begins when every step of the block before it has finished.
-- * The work itself goes through a Postgres job queue (crm_jobs), the pattern every timer here uses: a row per job with
--   its company, run_at, attempts and a UNIQUE idempotency key (INSERT ... ON CONFLICT DO NOTHING), claimed with
--   FOR UPDATE SKIP LOCKED by a sweep. The API hides it behind a small queue interface so BullMQ can replace it later.
-- * Events come from the database itself: triggers on leads, deals, invoices, form submissions and documents enqueue an
--   event job in the same transaction as the change, so every path (bulk moves, web forms, recurring deals, stage
--   removal) is seen, and a change that rolls back leaves no event. Website chat and "document viewed" call
--   crm_automation_emit() from the API.
-- * Company working hours and days off (crm_work_schedule, crm_days_off) are the minimum the timing needs; the "away
--   until" per person is member_away from web forms (085).

-- ---------------------------------------------------------------------------------------------------------------------
-- Working hours and days off (company-wide, IST). Weeks run Monday (1) to Sunday (7).
CREATE TABLE crm_work_schedule (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  days SMALLINT[] NOT NULL DEFAULT '{1,2,3,4,5,6}' CHECK (days <@ '{1,2,3,4,5,6,7}'::smallint[] AND cardinality(days) BETWEEN 1 AND 7),
  start_time TIME NOT NULL DEFAULT '10:00',
  end_time TIME NOT NULL DEFAULT '19:00',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (start_time < end_time)
);
CREATE TABLE crm_days_off (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  name TEXT NOT NULL DEFAULT '' CHECK (length(name) <= 100),
  PRIMARY KEY (tenant_id, day)
);
ALTER TABLE crm_work_schedule ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_days_off ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_work_schedule_tenant ON crm_work_schedule FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY crm_days_off_tenant ON crm_days_off FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- Changing them needs the "Change other CRM settings" right.
CREATE POLICY crm_work_schedule_write ON crm_work_schedule AS RESTRICTIVE FOR INSERT WITH CHECK (crm_right('crm_settings'));
CREATE POLICY crm_work_schedule_update ON crm_work_schedule AS RESTRICTIVE FOR UPDATE USING (crm_right('crm_settings')) WITH CHECK (crm_right('crm_settings'));
CREATE POLICY crm_days_off_write ON crm_days_off AS RESTRICTIVE FOR INSERT WITH CHECK (crm_right('crm_settings'));
CREATE POLICY crm_days_off_delete ON crm_days_off AS RESTRICTIVE FOR DELETE USING (crm_right('crm_settings'));
GRANT SELECT, INSERT, UPDATE ON crm_work_schedule TO crm_app;
GRANT SELECT, INSERT, DELETE ON crm_days_off TO crm_app;

-- ---------------------------------------------------------------------------------------------------------------------
-- Rules and triggers.
CREATE TABLE automation_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  entity TEXT NOT NULL CHECK (entity IN ('lead', 'deal', 'quote', 'invoice')),
  -- Deals only: the pipeline the stage belongs to.
  pipeline_id UUID REFERENCES pipelines(id) ON DELETE CASCADE,
  -- The stage: a lead stage code, or a deal or document stage id as text.
  stage TEXT NOT NULL CHECK (length(stage) BETWEEN 1 AND 60),
  kind TEXT NOT NULL CHECK (kind IN ('rule', 'trigger')),
  type TEXT NOT NULL CHECK (type ~ '^[a-z_]{2,40}$'),
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  position INTEGER NOT NULL DEFAULT 0,
  -- Runs alongside the rule above it instead of after it.
  with_previous BOOLEAN NOT NULL DEFAULT false,
  settings JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(settings) = 'object'),
  timing JSONB NOT NULL DEFAULT '{"kind":"now"}' CHECK (jsonb_typeof(timing) = 'object'),
  conditions JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(conditions) = 'array'),
  -- "Change on behalf of": who the rule acts as. NULL is the record's owner.
  run_as UUID REFERENCES users(id) ON DELETE SET NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((entity = 'deal') = (pipeline_id IS NOT NULL))
);
CREATE INDEX automation_rules_stage ON automation_rules (tenant_id, entity, pipeline_id, stage, kind, position);
CREATE INDEX automation_rules_enabled ON automation_rules (tenant_id, entity, kind, type) WHERE enabled;
ALTER TABLE automation_rules ENABLE ROW LEVEL SECURITY;
CREATE POLICY automation_rules_tenant ON automation_rules FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- Only people with the "Manage automation rules" right change them.
CREATE POLICY automation_rules_add ON automation_rules AS RESTRICTIVE FOR INSERT WITH CHECK (crm_right('automation'));
CREATE POLICY automation_rules_edit ON automation_rules AS RESTRICTIVE FOR UPDATE USING (crm_right('automation')) WITH CHECK (crm_right('automation'));
CREATE POLICY automation_rules_remove ON automation_rules AS RESTRICTIVE FOR DELETE USING (crm_right('automation'));
GRANT SELECT, INSERT, UPDATE, DELETE ON automation_rules TO crm_app;

-- ---------------------------------------------------------------------------------------------------------------------
-- Runs and steps: what happened on each record. Seen exactly when the record is.
CREATE TABLE automation_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  entity TEXT NOT NULL CHECK (entity IN ('lead', 'deal', 'quote', 'invoice')),
  record_id UUID NOT NULL,
  pipeline_id UUID,
  stage TEXT,
  -- 'stage': the stage's rules. 'trigger': one trigger that fired.
  source TEXT NOT NULL DEFAULT 'stage' CHECK (source IN ('stage', 'trigger')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'done', 'stopped')),
  stop_reason TEXT CHECK (stop_reason IS NULL OR length(stop_reason) <= 300),
  -- When the record entered the stage: delays count from here.
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX automation_runs_record ON automation_runs (tenant_id, entity, record_id, created_at DESC);
CREATE INDEX automation_runs_active ON automation_runs (tenant_id, record_id) WHERE status = 'active';

CREATE TABLE automation_steps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id UUID NOT NULL REFERENCES automation_runs(id) ON DELETE CASCADE,
  record_id UUID NOT NULL,
  rule_id UUID REFERENCES automation_rules(id) ON DELETE SET NULL,
  rule_type TEXT NOT NULL,
  rule_name TEXT NOT NULL,
  position INTEGER NOT NULL,
  block INTEGER NOT NULL,
  -- pending: its block has not started. waiting: due at run_at (or, for "Wait for stage", until the record gets there).
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'waiting', 'running', 'done', 'failed', 'skipped', 'stopped')),
  run_at TIMESTAMPTZ,
  wait_stages TEXT[],
  run_as UUID REFERENCES users(id) ON DELETE SET NULL,
  result JSONB,
  message TEXT CHECK (message IS NULL OR length(message) <= 1000),
  error TEXT CHECK (error IS NULL OR length(error) <= 1000),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX automation_steps_run ON automation_steps (run_id, position);
CREATE INDEX automation_steps_record ON automation_steps (tenant_id, record_id);
-- "Wait for lead stage" and "Wait for deal stage" keep one waiting copy per record: a second is refused.
CREATE UNIQUE INDEX automation_steps_one_wait ON automation_steps (tenant_id, record_id)
  WHERE status = 'waiting' AND rule_type IN ('wait_lead_stage', 'wait_deal_stage');

ALTER TABLE automation_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_steps ENABLE ROW LEVEL SECURITY;
CREATE POLICY automation_runs_tenant ON automation_runs FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY automation_steps_tenant ON automation_steps FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY automation_runs_parent ON automation_runs AS RESTRICTIVE FOR SELECT USING (
  CASE entity WHEN 'lead' THEN EXISTS (SELECT 1 FROM leads p WHERE p.id = record_id)
              WHEN 'deal' THEN EXISTS (SELECT 1 FROM deals p WHERE p.id = record_id)
              ELSE EXISTS (SELECT 1 FROM invoices p WHERE p.id = record_id) END);
CREATE POLICY automation_steps_parent ON automation_steps AS RESTRICTIVE FOR SELECT USING (
  EXISTS (SELECT 1 FROM automation_runs r WHERE r.id = run_id));
GRANT SELECT, INSERT, UPDATE ON automation_runs TO crm_app;
GRANT SELECT, INSERT, UPDATE ON automation_steps TO crm_app;

-- ---------------------------------------------------------------------------------------------------------------------
-- The job queue. Every row carries its company; the key makes enqueueing idempotent.
CREATE TABLE crm_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind ~ '^[a-z_.]{2,60}$'),
  payload JSONB NOT NULL DEFAULT '{}',
  run_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 20),
  locked_until TIMESTAMPTZ,
  last_error TEXT CHECK (last_error IS NULL OR length(last_error) <= 1000),
  idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  UNIQUE (tenant_id, idempotency_key)
);
CREATE INDEX crm_jobs_due ON crm_jobs (run_at) WHERE status IN ('queued', 'running');
ALTER TABLE crm_jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_jobs_tenant ON crm_jobs FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON crm_jobs TO crm_app;

-- Claims up to p_limit due jobs, in every company or only in p_tenants (tests), and leases them for p_lease_seconds.
-- A job whose lease ran out (the server stopped mid-way) is claimed again. p_now is the clock, so tests can move it.
CREATE OR REPLACE FUNCTION crm_jobs_claim(p_now TIMESTAMPTZ, p_limit INTEGER, p_tenants UUID[] DEFAULT NULL, p_lease_seconds INTEGER DEFAULT 300)
RETURNS TABLE (id UUID, tenant_id UUID, kind TEXT, payload JSONB, run_at TIMESTAMPTZ, attempts INTEGER, max_attempts INTEGER)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT j.id FROM crm_jobs j
     WHERE ((j.status = 'queued' AND j.run_at <= p_now) OR (j.status = 'running' AND j.locked_until < p_now))
       AND (p_tenants IS NULL OR j.tenant_id = ANY (p_tenants))
     ORDER BY j.run_at, j.created_at
     LIMIT p_limit
     FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE crm_jobs j SET status = 'running', attempts = j.attempts + 1, locked_until = p_now + make_interval(secs => p_lease_seconds)
      FROM due WHERE j.id = due.id
    RETURNING j.id, j.tenant_id, j.kind, j.payload, j.run_at, j.attempts, j.max_attempts, j.created_at
  )
  -- RETURNING keeps no order: events first, then by when they are due.
  SELECT c.id, c.tenant_id, c.kind, c.payload, c.run_at, c.attempts, c.max_attempts FROM claimed c ORDER BY c.run_at, c.created_at;
END;
$$;
REVOKE ALL ON FUNCTION crm_jobs_claim(TIMESTAMPTZ, INTEGER, UUID[], INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_jobs_claim(TIMESTAMPTZ, INTEGER, UUID[], INTEGER) TO crm_app;

-- ---------------------------------------------------------------------------------------------------------------------
-- Events. An event is enqueued only when the company has something listening, so companies without automation pay a
-- single index lookup per change.
CREATE OR REPLACE FUNCTION crm_automation_emit(p_tenant UUID, p_entity TEXT, p_record UUID, p_event TEXT, p_data JSONB DEFAULT '{}')
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  listening BOOLEAN;
BEGIN
  IF p_tenant IS NULL OR p_record IS NULL THEN RETURN false; END IF;
  IF p_event IN ('entered', 'removed') THEN
    listening := EXISTS (SELECT 1 FROM automation_rules r WHERE r.tenant_id = p_tenant AND r.entity = p_entity AND r.kind = 'rule' AND r.enabled)
              OR EXISTS (SELECT 1 FROM automation_runs a WHERE a.tenant_id = p_tenant AND a.record_id = p_record AND a.status = 'active');
  ELSE
    listening := EXISTS (SELECT 1 FROM automation_rules r WHERE r.tenant_id = p_tenant AND r.entity = p_entity AND r.kind = 'trigger' AND r.type = p_event AND r.enabled);
  END IF;
  IF NOT listening THEN RETURN false; END IF;
  INSERT INTO crm_jobs (tenant_id, kind, payload, run_at, idempotency_key)
  VALUES (p_tenant, 'automation.event',
          jsonb_build_object('event', p_event, 'entity', p_entity, 'record_id', p_record, 'data', COALESCE(p_data, '{}'::jsonb),
                             'actor', NULLIF(current_setting('app.user_id', true), ''), 'at', clock_timestamp()),
          -- Due at once, oldest first, whatever the sweeping server's clock says.
          '-infinity', 'event:' || gen_random_uuid())
  ON CONFLICT (tenant_id, idempotency_key) DO NOTHING;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION crm_automation_emit(UUID, TEXT, UUID, TEXT, JSONB) FROM PUBLIC;
-- The API calls it for events the database cannot see (website chat, a document link opened). It refuses another company.
CREATE OR REPLACE FUNCTION crm_automation_emit_here(p_entity TEXT, p_record UUID, p_event TEXT, p_data JSONB DEFAULT '{}')
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  ok BOOLEAN;
BEGIN
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'No company in the session'; END IF;
  ok := CASE p_entity
    WHEN 'lead' THEN EXISTS (SELECT 1 FROM leads WHERE id = p_record AND tenant_id = v_tenant)
    WHEN 'deal' THEN EXISTS (SELECT 1 FROM deals WHERE id = p_record AND tenant_id = v_tenant)
    WHEN 'quote' THEN EXISTS (SELECT 1 FROM invoices WHERE id = p_record AND tenant_id = v_tenant AND invoice_type = 'quote')
    WHEN 'invoice' THEN EXISTS (SELECT 1 FROM invoices WHERE id = p_record AND tenant_id = v_tenant AND invoice_type = 'invoice')
    ELSE false END;
  IF NOT ok THEN RETURN false; END IF;
  RETURN crm_automation_emit(v_tenant, p_entity, p_record, p_event, p_data);
END;
$$;
REVOKE ALL ON FUNCTION crm_automation_emit_here(TEXT, UUID, TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_automation_emit_here(TEXT, UUID, TEXT, JSONB) TO crm_app;

-- A document's public link was opened: no session, the token is the key.
CREATE OR REPLACE FUNCTION crm_automation_document_viewed(p_token TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  d RECORD;
BEGIN
  SELECT doc.tenant_id, doc.deal_id, doc.invoice_id, doc.template_key, i.invoice_type INTO d
    FROM documents doc LEFT JOIN invoices i ON i.id = doc.invoice_id WHERE doc.public_token = p_token;
  IF NOT FOUND THEN RETURN false; END IF;
  IF d.deal_id IS NOT NULL THEN
    RETURN crm_automation_emit(d.tenant_id, 'deal', d.deal_id, 'document_viewed', jsonb_build_object('template_key', d.template_key));
  END IF;
  RETURN crm_automation_emit(d.tenant_id, d.invoice_type, d.invoice_id, 'document_viewed', jsonb_build_object('template_key', d.template_key));
END;
$$;
REVOKE ALL ON FUNCTION crm_automation_document_viewed(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_automation_document_viewed(TEXT) TO crm_app;

-- Which columns changed, without the bookkeeping ones.
CREATE OR REPLACE FUNCTION crm_changed_columns(p_old JSONB, p_new JSONB) RETURNS TEXT[]
LANGUAGE sql IMMUTABLE
AS $$
  SELECT COALESCE(array_agg(n.key ORDER BY n.key), '{}') FROM jsonb_each(p_new) n
   WHERE n.value IS DISTINCT FROM (p_old -> n.key)
     AND n.key NOT IN ('updated_at', 'updated_by', 'attention_at', 'todo_deadlines', 'status_updated_at', 'assigned_at', 'search_vector',
                       'phone_normalized', 'email_lower', 'repeat_kind', 'win_probability')
$$;

CREATE OR REPLACE FUNCTION crm_automation_record_events() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_entity TEXT;
  v_stage TEXT;
  v_old_stage TEXT;
  v_pipeline UUID;
  v_old_pipeline UUID;
  v_cols TEXT[];
BEGIN
  IF TG_TABLE_NAME = 'leads' THEN
    v_entity := 'lead';
    v_stage := NEW.status;
    v_old_stage := CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END;
  ELSIF TG_TABLE_NAME = 'deals' THEN
    v_entity := 'deal';
    -- A won or lost deal is in the "Won" or "Lost" column, whatever its stage.
    v_stage := CASE WHEN NEW.status IN ('won', 'lost') THEN NEW.status ELSE NEW.stage_id::text END;
    v_pipeline := NEW.pipeline_id;
    v_old_stage := CASE WHEN TG_OP = 'UPDATE' THEN CASE WHEN OLD.status IN ('won', 'lost') THEN OLD.status ELSE OLD.stage_id::text END END;
    v_old_pipeline := CASE WHEN TG_OP = 'UPDATE' THEN OLD.pipeline_id END;
  ELSE
    v_entity := NEW.invoice_type;
    v_stage := NEW.stage_id::text;
    v_old_stage := CASE WHEN TG_OP = 'UPDATE' THEN OLD.stage_id::text END;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.deleted_at IS NULL AND v_stage IS NOT NULL THEN
      PERFORM crm_automation_emit(NEW.tenant_id, v_entity, NEW.id, 'entered', jsonb_build_object('stage', v_stage, 'pipeline_id', v_pipeline, 'created', true));
    END IF;
    RETURN NULL;
  END IF;

  -- Into the recycle bin: its rules stop. Back out of it: nothing restarts (as Bitrix24).
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    PERFORM crm_automation_emit(NEW.tenant_id, v_entity, NEW.id, 'removed', '{}'::jsonb);
    RETURN NULL;
  END IF;
  IF NEW.deleted_at IS NOT NULL THEN RETURN NULL; END IF;

  IF v_stage IS DISTINCT FROM v_old_stage AND v_stage IS NOT NULL THEN
    PERFORM crm_automation_emit(NEW.tenant_id, v_entity, NEW.id, 'entered',
      jsonb_build_object('stage', v_stage, 'from', v_old_stage, 'pipeline_id', v_pipeline, 'from_pipeline', v_old_pipeline));
  END IF;
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    PERFORM crm_automation_emit(NEW.tenant_id, v_entity, NEW.id, 'owner_changed', jsonb_build_object('from', OLD.owner_id, 'to', NEW.owner_id));
  END IF;
  IF EXISTS (SELECT 1 FROM automation_rules r WHERE r.tenant_id = NEW.tenant_id AND r.entity = v_entity AND r.kind = 'trigger' AND r.type = 'field_changed' AND r.enabled) THEN
    v_cols := crm_changed_columns(to_jsonb(OLD), to_jsonb(NEW));
    IF cardinality(v_cols) > 0 THEN
      PERFORM crm_automation_emit(NEW.tenant_id, v_entity, NEW.id, 'field_changed', jsonb_build_object('fields', to_jsonb(v_cols)));
    END IF;
  END IF;
  -- An invoice paid in full: for the invoice's deal (a deal trigger).
  -- (Nested: PL/pgSQL would read NEW.payment_status on every table otherwise.)
  IF TG_TABLE_NAME = 'invoices' THEN
    IF NEW.payment_status = 'paid' AND OLD.payment_status IS DISTINCT FROM 'paid' AND NEW.deal_id IS NOT NULL THEN
      PERFORM crm_automation_emit(NEW.tenant_id, 'deal', NEW.deal_id, 'invoice_paid', jsonb_build_object('invoice_id', NEW.id));
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER leads_automation AFTER INSERT OR UPDATE ON leads FOR EACH ROW EXECUTE FUNCTION crm_automation_record_events();
CREATE TRIGGER deals_automation AFTER INSERT OR UPDATE ON deals FOR EACH ROW EXECUTE FUNCTION crm_automation_record_events();
CREATE TRIGGER invoices_automation AFTER INSERT OR UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION crm_automation_record_events();

-- A CRM form was sent for a record.
CREATE OR REPLACE FUNCTION crm_automation_form_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.record_id IS NOT NULL AND NEW.record_type IN ('lead', 'deal') THEN
    PERFORM crm_automation_emit(NEW.tenant_id, NEW.record_type, NEW.record_id, 'form_submitted', jsonb_build_object('form_id', NEW.form_id));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER form_submissions_automation AFTER INSERT ON form_submissions FOR EACH ROW EXECUTE FUNCTION crm_automation_form_event();

-- A document was made from a template.
CREATE OR REPLACE FUNCTION crm_automation_document_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_type TEXT;
BEGIN
  IF NEW.deal_id IS NOT NULL THEN
    PERFORM crm_automation_emit(NEW.tenant_id, 'deal', NEW.deal_id, 'document_created', jsonb_build_object('template_key', NEW.template_key, 'document_id', NEW.id));
  ELSE
    SELECT invoice_type INTO v_type FROM invoices WHERE id = NEW.invoice_id;
    PERFORM crm_automation_emit(NEW.tenant_id, v_type, NEW.invoice_id, 'document_created', jsonb_build_object('template_key', NEW.template_key, 'document_id', NEW.id));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER documents_automation AFTER INSERT ON documents FOR EACH ROW EXECUTE FUNCTION crm_automation_document_event();
