-- Reports (CRM-43): sales plan targets, scheduled report emails and the outbox they are written to.
--
-- * Funnels and per-person reports are queries over the history that already exists (lead_activities, deal_activities,
--   crm_activities); they need no tables. Two indexes keep them quick on large companies.
-- * sales_targets: what each person should win in a month. Set by people with the "sales_plan" right (ADM-05).
-- * report_schedules: which report goes to whom, on which weekday and time in IST. The schedule's owner is the person
--   whose role decides which records the numbers cover.
-- * report_runs: one row per schedule and slot; UNIQUE (schedule_id, slot) makes a slot send once, even with two API
--   instances. report_claim_due() finds and claims due slots across companies, as crm_send_due_reminders() does.
-- * report_outbox: every email, written by the default mailer until a real email provider is chosen (phase 9).

CREATE TABLE sales_targets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- First day of the month (the month is read in IST).
  month DATE NOT NULL CHECK (month = date_trunc('month', month)::date),
  target_in_paise BIGINT NOT NULL DEFAULT 0 CHECK (target_in_paise >= 0 AND target_in_paise <= 100000000000000),
  target_deals INTEGER CHECK (target_deals IS NULL OR (target_deals >= 0 AND target_deals <= 100000)),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id, month)
);
CREATE INDEX sales_targets_month ON sales_targets (tenant_id, month);

CREATE TABLE report_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  report TEXT NOT NULL CHECK (report IN ('dashboard', 'leads_funnel', 'deals_funnel', 'people', 'sales_plan')),
  -- The period the numbers cover, worked out in IST on the day of sending.
  period TEXT NOT NULL DEFAULT 'last_7_days' CHECK (period IN ('last_7_days', 'last_30_days', 'this_month', 'last_month', 'this_fy')),
  pipeline_id UUID REFERENCES pipelines(id) ON DELETE SET NULL,
  -- ISO weekday: 1 = Monday ... 7 = Sunday. Time of day is IST.
  weekday SMALLINT NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  send_time TIME NOT NULL,
  recipient_ids UUID[] NOT NULL CHECK (cardinality(recipient_ids) BETWEEN 1 AND 50),
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX report_schedules_due ON report_schedules (weekday) WHERE enabled;
CREATE INDEX report_schedules_tenant ON report_schedules (tenant_id, created_at);

CREATE TABLE report_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  schedule_id UUID NOT NULL REFERENCES report_schedules(id) ON DELETE CASCADE,
  -- 'YYYY-MM-DDTHH:MM' in IST, or 'manual-...' for "send now".
  slot TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed', 'sent', 'failed')),
  recipients INTEGER NOT NULL DEFAULT 0,
  error TEXT CHECK (error IS NULL OR length(error) <= 500),
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  UNIQUE (schedule_id, slot)
);
CREATE INDEX report_runs_tenant ON report_runs (tenant_id, claimed_at DESC);

CREATE TABLE report_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  schedule_id UUID REFERENCES report_schedules(id) ON DELETE SET NULL,
  run_id UUID REFERENCES report_runs(id) ON DELETE SET NULL,
  to_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  html TEXT NOT NULL,
  -- 'queued' means written but not handed to a provider; the default mailer stops there.
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed')),
  provider TEXT NOT NULL DEFAULT 'outbox',
  error TEXT CHECK (error IS NULL OR length(error) <= 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ
);
CREATE INDEX report_outbox_tenant ON report_outbox (tenant_id, created_at DESC);

ALTER TABLE sales_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_outbox ENABLE ROW LEVEL SECURITY;

CREATE POLICY sales_targets_tenant ON sales_targets FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY report_schedules_tenant ON report_schedules FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY report_runs_tenant ON report_runs FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY report_outbox_tenant ON report_outbox FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- A schedule is seen by the person who owns it and by people with the CRM settings right (they manage them all).
CREATE POLICY report_schedules_visible ON report_schedules AS RESTRICTIVE FOR ALL
  USING (owner_id = crm_uid() OR crm_right('crm_settings'))
  WITH CHECK (owner_id = crm_uid() OR crm_right('crm_settings'));

GRANT SELECT, INSERT, UPDATE, DELETE ON sales_targets, report_schedules TO crm_app;
GRANT SELECT, INSERT, UPDATE ON report_runs TO crm_app;
GRANT SELECT, INSERT, UPDATE ON report_outbox TO crm_app;

-- Funnels read the history of one person's visible records, grouped by kind and time.
CREATE INDEX IF NOT EXISTS lead_activities_moves ON lead_activities (tenant_id, lead_id, created_at) WHERE activity_type IN ('status_change', 'converted');
CREATE INDEX IF NOT EXISTS deal_activities_moves ON deal_activities (tenant_id, deal_id, created_at) WHERE activity_type IN ('stage_change', 'status_change');
CREATE INDEX IF NOT EXISTS leads_tenant_owner_created ON leads (tenant_id, owner_id, created_at);
CREATE INDEX IF NOT EXISTS deals_tenant_pipeline_status ON deals (tenant_id, pipeline_id, status, status_updated_at);
CREATE INDEX IF NOT EXISTS crm_activities_tenant_created ON crm_activities (tenant_id, responsible_id, created_at);

-- Finds the schedules due at p_now and claims each slot once. A slot is the schedule's weekday and time on that IST day.
-- Not due: before the time, more than 6 hours after it (a restart does not send a backlog), before the schedule existed,
-- or when the owner has left the company. Other people see nothing of this function: it returns only run ids.
CREATE OR REPLACE FUNCTION report_claim_due(p_now TIMESTAMPTZ) RETURNS TABLE (o_run_id UUID, o_tenant_id UUID, o_schedule_id UUID, o_slot TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN QUERY
  WITH cand AS (
    SELECT s.id AS sid, s.tenant_id AS tid,
           to_char(d.day, 'YYYY-MM-DD') || 'T' || to_char(s.send_time, 'HH24:MI') AS slot_text,
           ((d.day + s.send_time) AT TIME ZONE 'Asia/Kolkata') AS slot_at
      FROM report_schedules s
      CROSS JOIN LATERAL (SELECT (p_now AT TIME ZONE 'Asia/Kolkata')::date AS day) d
     WHERE s.enabled AND extract(isodow FROM d.day) = s.weekday
       AND EXISTS (SELECT 1 FROM memberships m WHERE m.tenant_id = s.tenant_id AND m.user_id = s.owner_id AND m.status = 'active')
  ), due AS (
    SELECT * FROM cand c
     WHERE p_now >= c.slot_at AND p_now < c.slot_at + interval '6 hours'
       AND c.slot_at >= (SELECT s.created_at FROM report_schedules s WHERE s.id = c.sid)
  ), claimed AS (
    INSERT INTO report_runs AS r (tenant_id, schedule_id, slot)
    SELECT due.tid, due.sid, due.slot_text FROM due
    ON CONFLICT ON CONSTRAINT report_runs_schedule_id_slot_key DO NOTHING
    RETURNING r.id, r.tenant_id, r.schedule_id, r.slot
  )
  SELECT claimed.id, claimed.tenant_id, claimed.schedule_id, claimed.slot FROM claimed;
END;
$$;
REVOKE ALL ON FUNCTION report_claim_due(TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION report_claim_due(TIMESTAMPTZ) TO crm_app;
