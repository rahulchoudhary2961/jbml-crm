-- Recurring deals (CRM-37), part 2:
-- * The sweep can be limited to some companies (p_tenants). The API's timer passes none (every company); tests pass their own, so
--   moving the clock in a test can never touch another company's schedules.
-- * A schedule whose source deal is in the recycle bin makes nothing until the deal is restored. On restore the schedule goes on
--   from the date it had reached, so dates missed while the deal was binned are made then (at most 31 per sweep).
DROP FUNCTION IF EXISTS crm_run_recurring_deals(TIMESTAMPTZ, INTEGER);
-- Makes every due run, once, in every company. Returns how many deals were made.
-- p_now is the clock (tests move it). A run is due when its date is on or before today's date in India.
CREATE OR REPLACE FUNCTION crm_run_recurring_deals(p_now TIMESTAMPTZ DEFAULT now(), p_max_per_template INTEGER DEFAULT 31, p_tenants UUID[] DEFAULT NULL) RETURNS INTEGER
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
       AND (p_tenants IS NULL OR tenant_id = ANY(p_tenants))
       AND (source_deal_id IS NULL OR EXISTS (SELECT 1 FROM deals sd WHERE sd.id = source_deal_id AND sd.deleted_at IS NULL))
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
REVOKE ALL ON FUNCTION crm_run_recurring_deals(TIMESTAMPTZ, INTEGER, UUID[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_run_recurring_deals(TIMESTAMPTZ, INTEGER, UUID[]) TO crm_app;
