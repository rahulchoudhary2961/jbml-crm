-- Several contacts on a deal, a deal's start date, and the rest of the recurring deals page (CRM-06, CRM-37).
--
-- * deals.contact_id stays the first contact: rules, messages, quotes and repeat sales go by it, as the Bitrix24 pages say. Any further
--   contact is a row of deal_contacts, in order. A contact is on a deal once.
-- * A schedule can repeat by the year, hand each new deal further contacts, wait some days before the deal starts (its start date) and say how
--   long the deal is open (its expected close date). Old schedules set neither date, as before.
-- * "Create deal" makes one now, outside the schedule: its run is marked manual and does not use up a date or one of the repetitions.

CREATE TABLE IF NOT EXISTS deal_contacts (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id UUID NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (deal_id, contact_id)
);
CREATE INDEX IF NOT EXISTS deal_contacts_contact ON deal_contacts (tenant_id, contact_id);
ALTER TABLE deal_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE deal_contacts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deal_contacts_tenant ON deal_contacts;
CREATE POLICY deal_contacts_tenant ON deal_contacts
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON deal_contacts TO crm_app;

-- A further contact who becomes the first one is not listed twice.
CREATE OR REPLACE FUNCTION crm_deal_first_contact() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM deal_contacts WHERE deal_id = NEW.id AND contact_id = NEW.contact_id;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION crm_deal_first_contact() FROM PUBLIC;
DROP TRIGGER IF EXISTS deals_first_contact ON deals;
CREATE TRIGGER deals_first_contact AFTER UPDATE OF contact_id ON deals FOR EACH ROW
  WHEN (NEW.contact_id IS NOT NULL AND NEW.contact_id IS DISTINCT FROM OLD.contact_id) EXECUTE FUNCTION crm_deal_first_contact();

ALTER TABLE deals ADD COLUMN IF NOT EXISTS start_date DATE;

ALTER TABLE deal_recurring
  ADD COLUMN IF NOT EXISTS extra_contact_ids UUID[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS wait_days INTEGER NOT NULL DEFAULT 0 CHECK (wait_days BETWEEN 0 AND 365),
  ADD COLUMN IF NOT EXISTS duration_days INTEGER CHECK (duration_days BETWEEN 1 AND 3650);
ALTER TABLE deal_recurring DROP CONSTRAINT IF EXISTS deal_recurring_unit_check;
ALTER TABLE deal_recurring ADD CONSTRAINT deal_recurring_unit_check CHECK (unit IN ('days', 'weeks', 'months', 'years'));

CREATE OR REPLACE FUNCTION crm_recurring_date(p_unit text, p_every integer, p_start date, p_n integer) RETURNS date LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_unit
    WHEN 'days' THEN p_start + p_n * p_every
    WHEN 'weeks' THEN p_start + p_n * p_every * 7
    WHEN 'years' THEN (p_start + make_interval(years => p_n * p_every))::date
    ELSE (p_start + make_interval(months => p_n * p_every))::date
  END
$$;
CREATE OR REPLACE FUNCTION crm_recurring_index_from(p_unit text, p_every integer, p_start date, p_from date) RETURNS integer LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  n INTEGER;
BEGIN
  IF p_from <= p_start THEN RETURN 0; END IF;
  n := CASE p_unit
    WHEN 'days' THEN ceil((p_from - p_start)::numeric / p_every)::int
    WHEN 'weeks' THEN ceil((p_from - p_start)::numeric / (7 * p_every))::int
    WHEN 'years' THEN greatest(0, (extract(year FROM p_from) - extract(year FROM p_start))::int / p_every - 1)
    ELSE greatest(0, ((extract(year FROM p_from) - extract(year FROM p_start)) * 12 + extract(month FROM p_from) - extract(month FROM p_start))::int / p_every - 1)
  END;
  WHILE crm_recurring_date(p_unit, p_every, p_start, n) < p_from LOOP n := n + 1; END LOOP;
  WHILE n > 0 AND crm_recurring_date(p_unit, p_every, p_start, n - 1) >= p_from LOOP n := n - 1; END LOOP;
  RETURN n;
END $$;

-- One run a date for the schedule; as many by hand as wanted.
ALTER TABLE deal_recurring_runs ADD COLUMN IF NOT EXISTS manual BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE deal_recurring_runs DROP CONSTRAINT IF EXISTS deal_recurring_runs_template_id_run_date_key;
CREATE UNIQUE INDEX IF NOT EXISTS deal_recurring_runs_once ON deal_recurring_runs (template_id, run_date) WHERE NOT manual;
CREATE INDEX IF NOT EXISTS deal_recurring_runs_template ON deal_recurring_runs (template_id, run_date);

/* Makes the deal of one run. */
CREATE OR REPLACE FUNCTION crm_make_recurring_deal(t deal_recurring, p_date DATE, p_run UUID, p_user UUID) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  v_deal UUID;
  v_lines INTEGER;
  v_total BIGINT;
  v_manual BOOLEAN;
  stg RECORD;
BEGIN
  -- What every new deal of this schedule gets: its product lines and their total with tax. The amount is that total unless it was set
  -- by hand; an amount with no products behind it was always set by hand.
  SELECT count(*), COALESCE(sum(p.line_total_in_paise + p.tax_in_paise), 0) INTO v_lines, v_total FROM deal_recurring_products p WHERE p.template_id = t.id;
  v_manual := t.value_manual OR (v_lines = 0 AND COALESCE(t.value, 0) > 0);
  -- The template's stage if it is still in the pipeline, else the pipeline's first stage.
  SELECT s.id, s.win_probability INTO stg FROM pipeline_stages s
   WHERE s.pipeline_id = t.pipeline_id ORDER BY (s.id = t.stage_id) DESC NULLS LAST, s.position LIMIT 1;
  -- The deal is complete in this one statement: changing it afterwards would send a "deal changed" event nobody caused. The
  -- setting keeps the "set by hand" trigger from marking an amount that comes from the products.
  PERFORM set_config('app.products_sync', 'on', true);
  INSERT INTO deals (tenant_id, name, description, pipeline_id, stage_id, value, currency, products_total_in_paise, products_count, value_manual,
                     visible_to_all, win_probability, start_date, expected_close_date, owner_id, contact_id, company_id, source, deal_type, status, custom)
  VALUES (t.tenant_id, t.name, t.description, t.pipeline_id, stg.id, CASE WHEN v_manual OR v_lines = 0 THEN t.value ELSE v_total END, t.currency,
          v_total, v_lines, v_manual, t.visible_to_all, COALESCE(stg.win_probability, 0),
          CASE WHEN t.wait_days > 0 OR t.duration_days IS NOT NULL THEN p_date + t.wait_days END, p_date + t.wait_days + t.duration_days, t.owner_id, t.contact_id, t.company_id, t.source,
          t.deal_type, 'open', t.custom)
  RETURNING id INTO v_deal;
  PERFORM set_config('app.products_sync', '', true);
  INSERT INTO record_products (tenant_id, deal_id, product_id, name, description, unit, hsn_sac_code, quantity, unit_price_in_paise,
                               discount_percent, tax_rate, discount_in_paise, line_total_in_paise, tax_in_paise, purchase_price_in_paise, position)
  SELECT p.tenant_id, v_deal, p.product_id, p.name, p.description, p.unit, p.hsn_sac_code, p.quantity, p.unit_price_in_paise,
         p.discount_percent, p.tax_rate, p.discount_in_paise, p.line_total_in_paise, p.tax_in_paise, p.purchase_price_in_paise, p.position
    FROM deal_recurring_products p WHERE p.template_id = t.id;
  INSERT INTO deal_contacts (tenant_id, deal_id, contact_id, position)
  SELECT t.tenant_id, v_deal, x.id, x.n FROM unnest(t.extra_contact_ids) WITH ORDINALITY AS x(id, n)
   WHERE x.id IS DISTINCT FROM t.contact_id AND EXISTS (SELECT 1 FROM contacts c WHERE c.id = x.id AND c.tenant_id = t.tenant_id);
  UPDATE deal_recurring_runs SET deal_id = v_deal WHERE id = p_run;
  INSERT INTO deal_activities (tenant_id, deal_id, activity_type, new_value, user_id, body)
  VALUES (t.tenant_id, v_deal, 'activity', t.name, p_user, 'Created by the recurring deal “' || left(t.name, 120) || '” for ' || to_char(p_date, 'DD Mon YYYY'));
  RETURN v_deal;
END;
$function$;
REVOKE ALL ON FUNCTION crm_make_recurring_deal(deal_recurring, DATE, UUID, UUID) FROM PUBLIC;

-- "Create deal" on a schedule. The caller has checked the person's rights; the schedule must be of the company the session is in.
CREATE OR REPLACE FUNCTION crm_recurring_deal_now(p_template UUID, p_user UUID) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  t deal_recurring;
  v_run UUID;
  v_today DATE := (now() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  SELECT * INTO t FROM deal_recurring
   WHERE id = p_template AND deleted_at IS NULL AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO deal_recurring_runs (tenant_id, template_id, run_date, manual) VALUES (t.tenant_id, t.id, v_today, true) RETURNING id INTO v_run;
  RETURN crm_make_recurring_deal(t, v_today, v_run, p_user);
END;
$function$;
REVOKE ALL ON FUNCTION crm_recurring_deal_now(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_recurring_deal_now(UUID, UUID) TO crm_app;

CREATE OR REPLACE FUNCTION public.crm_run_recurring_deals(p_now timestamp with time zone DEFAULT now(), p_max_per_template integer DEFAULT 31, p_tenants uuid[] DEFAULT NULL::uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  today DATE := (p_now AT TIME ZONE 'Asia/Kolkata')::date;
  t deal_recurring;
  made INTEGER := 0;
  d DATE;
  steps INTEGER;
  done INTEGER;
  v_run UUID;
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
      SELECT count(*) INTO done FROM deal_recurring_runs WHERE template_id = t.id AND NOT manual;
      new_next := t.next_index;
      new_status := 'active';
      steps := 0;
      LOOP
        d := crm_recurring_date(t.unit, t.every, t.start_date, new_next);
        IF t.end_kind = 'on' AND d > t.end_date THEN new_status := 'ended'; EXIT; END IF;
        IF t.end_kind = 'after' AND done >= t.max_runs THEN new_status := 'ended'; EXIT; END IF;
        EXIT WHEN d > today OR steps >= p_max_per_template;
        INSERT INTO deal_recurring_runs (tenant_id, template_id, run_date) VALUES (t.tenant_id, t.id, d)
          ON CONFLICT (template_id, run_date) WHERE NOT manual DO NOTHING RETURNING id INTO v_run;
        IF v_run IS NOT NULL THEN
          PERFORM crm_make_recurring_deal(t, d, v_run, NULL);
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
$function$;
