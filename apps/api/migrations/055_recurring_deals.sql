-- Recurring deals (CRM-37): a deal template that makes a new deal on a schedule.
--
-- * A template is its own row (deal_recurring) holding a snapshot of the deal's fields plus the schedule. Deals, boards, counters and
--   exports are untouched. Each run is a row in deal_recurring_runs; the new deal is a normal deal.
-- * Schedule dates are India calendar dates. A run is due at 00:00 IST on its date. Run number n (0, 1, 2...) falls on
--   start + n * every days/weeks/months, always worked out from the start date, so 31 Jan -> 28 Feb -> 31 Mar.
-- * Never twice: UNIQUE (template_id, run_date) and INSERT ... ON CONFLICT DO NOTHING; the deal is created only when the run row was
--   inserted, in the same transaction. A missed run is made on the next sweep, oldest first, at most 31 runs per template per sweep.
-- * The sweep is crm_run_recurring_deals(now), run every 30 seconds by the API. The clock is a parameter so tests can move it.
-- * Role scope: a template is seen and changed by the deal read and edit levels, by its owner, like a deal.

CREATE TABLE deal_recurring (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source_deal_id UUID REFERENCES deals(id) ON DELETE SET NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 200),
  description TEXT CHECK (description IS NULL OR length(description) <= 5000),
  pipeline_id UUID NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
  stage_id UUID REFERENCES pipeline_stages(id) ON DELETE SET NULL,
  value BIGINT CHECK (value IS NULL OR value >= 0),
  owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
  contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL,
  company_id UUID REFERENCES companies(id) ON DELETE SET NULL,
  source TEXT CHECK (source IS NULL OR length(source) <= 200),
  deal_type TEXT CHECK (deal_type IS NULL OR length(deal_type) <= 50),
  custom JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(custom) = 'object'),
  every INTEGER NOT NULL CHECK (every BETWEEN 1 AND 365),
  unit TEXT NOT NULL CHECK (unit IN ('days', 'weeks', 'months')),
  start_date DATE NOT NULL,
  end_kind TEXT NOT NULL DEFAULT 'never' CHECK (end_kind IN ('never', 'after', 'on')),
  max_runs INTEGER CHECK (max_runs IS NULL OR max_runs BETWEEN 1 AND 1000),
  end_date DATE,
  -- Run number of the next date to make. Dates before the day the schedule was made or resumed are never made.
  next_index INTEGER NOT NULL DEFAULT 0 CHECK (next_index >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'ended')),
  last_error TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  deleted_by UUID REFERENCES users(id) ON DELETE SET NULL,
  CHECK ((end_kind = 'after') = (max_runs IS NOT NULL)),
  CHECK ((end_kind = 'on') = (end_date IS NOT NULL))
);
CREATE INDEX deal_recurring_due ON deal_recurring (tenant_id, status) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX deal_recurring_one_per_deal ON deal_recurring (source_deal_id) WHERE source_deal_id IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE deal_recurring_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  template_id UUID NOT NULL REFERENCES deal_recurring(id) ON DELETE CASCADE,
  run_date DATE NOT NULL,
  deal_id UUID REFERENCES deals(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (template_id, run_date)
);
CREATE INDEX deal_recurring_runs_deal ON deal_recurring_runs (deal_id) WHERE deal_id IS NOT NULL;

ALTER TABLE deal_recurring ENABLE ROW LEVEL SECURITY;
ALTER TABLE deal_recurring_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY deal_recurring_tenant ON deal_recurring FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY deal_recurring_runs_tenant ON deal_recurring_runs FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Role scope, as for deals (035_crm_roles.sql). Templates have no "visible to all" flag: at the "shared" level everyone sees them.
CREATE POLICY deal_recurring_scope_read ON deal_recurring AS RESTRICTIVE FOR SELECT USING (
  CASE (SELECT crm_level('deal', 'read')) WHEN 'all' THEN true WHEN 'shared' THEN true WHEN 'own' THEN owner_id = crm_uid() ELSE false END);
CREATE POLICY deal_recurring_scope_edit ON deal_recurring AS RESTRICTIVE FOR UPDATE USING (
  CASE (SELECT crm_level('deal', 'edit')) WHEN 'all' THEN true WHEN 'shared' THEN true WHEN 'own' THEN owner_id = crm_uid() ELSE false END)
  WITH CHECK (true);
CREATE POLICY deal_recurring_scope_add ON deal_recurring AS RESTRICTIVE FOR INSERT WITH CHECK ((SELECT crm_level('deal', 'add')) <> 'none');
-- A run is seen exactly when its template is.
CREATE POLICY deal_recurring_runs_parent ON deal_recurring_runs AS RESTRICTIVE FOR SELECT USING (
  EXISTS (SELECT 1 FROM deal_recurring t WHERE t.id = template_id));

-- Templates are never destroyed by the app: removing one sets deleted_at.
GRANT SELECT, INSERT, UPDATE ON deal_recurring TO crm_app;
GRANT SELECT ON deal_recurring_runs TO crm_app;

-- Date of run number n.
CREATE OR REPLACE FUNCTION crm_recurring_date(p_unit TEXT, p_every INTEGER, p_start DATE, p_n INTEGER) RETURNS DATE
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE p_unit
    WHEN 'days' THEN p_start + p_n * p_every
    WHEN 'weeks' THEN p_start + p_n * p_every * 7
    ELSE (p_start + make_interval(months => p_n * p_every))::date
  END
$$;

-- The first run number whose date is on or after p_from.
CREATE OR REPLACE FUNCTION crm_recurring_index_from(p_unit TEXT, p_every INTEGER, p_start DATE, p_from DATE) RETURNS INTEGER
LANGUAGE plpgsql IMMUTABLE
AS $$
DECLARE
  n INTEGER;
BEGIN
  IF p_from <= p_start THEN RETURN 0; END IF;
  n := CASE p_unit
    WHEN 'days' THEN ceil((p_from - p_start)::numeric / p_every)::int
    WHEN 'weeks' THEN ceil((p_from - p_start)::numeric / (7 * p_every))::int
    ELSE greatest(0, ((extract(year FROM p_from) - extract(year FROM p_start)) * 12 + extract(month FROM p_from) - extract(month FROM p_start))::int / p_every - 1)
  END;
  WHILE crm_recurring_date(p_unit, p_every, p_start, n) < p_from LOOP n := n + 1; END LOOP;
  WHILE n > 0 AND crm_recurring_date(p_unit, p_every, p_start, n - 1) >= p_from LOOP n := n - 1; END LOOP;
  RETURN n;
END;
$$;

-- Makes every due run, once, in every company. Returns how many deals were made.
-- p_now is the clock (tests move it). A run is due when its date is on or before today's date in India.
CREATE OR REPLACE FUNCTION crm_run_recurring_deals(p_now TIMESTAMPTZ DEFAULT now(), p_max_per_template INTEGER DEFAULT 31) RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  today DATE := (p_now AT TIME ZONE 'Asia/Kolkata')::date;
  t RECORD;
  made INTEGER := 0;
  d DATE;
  steps INTEGER;
  done INTEGER;
  v_run UUID;
  v_deal UUID;
  stg RECORD;
  new_next INTEGER;
  new_status TEXT;
BEGIN
  FOR t IN
    SELECT * FROM deal_recurring
     WHERE status = 'active' AND deleted_at IS NULL
       AND crm_recurring_date(unit, every, start_date, next_index) <= today
     ORDER BY created_at LIMIT 200 FOR UPDATE SKIP LOCKED
  LOOP
    BEGIN
      IF t.owner_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.tenant_id = t.tenant_id AND m.user_id = t.owner_id AND m.status = 'active') THEN
        UPDATE deal_recurring SET last_error = 'The owner is no longer active in this company. Give the schedule to someone else.' WHERE id = t.id;
        CONTINUE;
      END IF;
      SELECT count(*) INTO done FROM deal_recurring_runs WHERE template_id = t.id;
      new_next := t.next_index;
      new_status := 'active';
      steps := 0;
      LOOP
        d := crm_recurring_date(t.unit, t.every, t.start_date, new_next);
        IF t.end_kind = 'on' AND d > t.end_date THEN new_status := 'ended'; EXIT; END IF;
        IF t.end_kind = 'after' AND done >= t.max_runs THEN new_status := 'ended'; EXIT; END IF;
        EXIT WHEN d > today OR steps >= p_max_per_template;
        INSERT INTO deal_recurring_runs (tenant_id, template_id, run_date) VALUES (t.tenant_id, t.id, d)
          ON CONFLICT (template_id, run_date) DO NOTHING RETURNING id INTO v_run;
        IF v_run IS NOT NULL THEN
          -- The template's stage if it is still in the pipeline, else the pipeline's first stage.
          SELECT s.id, s.win_probability INTO stg FROM pipeline_stages s
           WHERE s.pipeline_id = t.pipeline_id ORDER BY (s.id = t.stage_id) DESC NULLS LAST, s.position LIMIT 1;
          INSERT INTO deals (tenant_id, name, description, pipeline_id, stage_id, value, win_probability, owner_id, contact_id, company_id, source, deal_type, status, custom)
          VALUES (t.tenant_id, t.name, t.description, t.pipeline_id, stg.id, t.value, COALESCE(stg.win_probability, 0), t.owner_id, t.contact_id,
                  t.company_id, t.source, t.deal_type, 'open', t.custom)
          RETURNING id INTO v_deal;
          UPDATE deal_recurring_runs SET deal_id = v_deal WHERE id = v_run;
          INSERT INTO deal_activities (tenant_id, deal_id, activity_type, new_value, body)
          VALUES (t.tenant_id, v_deal, 'activity', t.name, 'Created by the recurring deal “' || left(t.name, 120) || '” for ' || to_char(d, 'DD Mon YYYY'));
          made := made + 1;
          done := done + 1;
        END IF;
        steps := steps + 1;
        new_next := new_next + 1;
      END LOOP;
      UPDATE deal_recurring SET next_index = new_next, status = new_status, last_error = NULL, updated_at = now() WHERE id = t.id;
    EXCEPTION WHEN OTHERS THEN
      -- One broken template must not stop the others; its runs from this sweep are undone and it is tried again next time.
      UPDATE deal_recurring SET last_error = left(SQLERRM, 300) WHERE id = t.id;
    END;
  END LOOP;
  RETURN made;
END;
$$;
REVOKE ALL ON FUNCTION crm_run_recurring_deals(TIMESTAMPTZ, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_run_recurring_deals(TIMESTAMPTZ, INTEGER) TO crm_app;
GRANT EXECUTE ON FUNCTION crm_recurring_date(TEXT, INTEGER, DATE, INTEGER) TO crm_app;
GRANT EXECUTE ON FUNCTION crm_recurring_index_from(TEXT, INTEGER, DATE, DATE) TO crm_app;
