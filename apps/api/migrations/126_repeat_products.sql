-- A repeating deal carries everything its amount is made of (CRM-37, CRM-09, CRM-42).
--
-- * A schedule has its own product lines, copied from its deal when the repeat starts or is refreshed. They are rows, not JSON: removing
--   a product from the catalogue only empties product_id, so a sweep never fails on it.
-- * The schedule also keeps the "amount set by hand" flag. Its currency has been there since 100_currencies.sql.
-- * A repeated deal is complete in its INSERT: currency, products' total and count, flag. Before, the currency was put right by a second
--   statement (a trigger on deal_recurring_runs), which sent a "deal changed" event, so automation and workflows could start for a deal
--   nobody had changed. That trigger is gone.
-- * A schedule is as visible as its deal. A deal hidden from the others used to repeat as deals everybody could see, and at the "shared"
--   level everyone saw the schedule itself, with the deal's name and amount.

-- Only schedules from before this migration are filled in below, also when the file is run a second time.
CREATE TEMP TABLE old_schedules ON COMMIT DROP AS
  SELECT t.id FROM deal_recurring t WHERE to_regclass('public.deal_recurring_products') IS NULL;

ALTER TABLE deal_recurring ADD COLUMN IF NOT EXISTS value_manual BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE deal_recurring ADD COLUMN IF NOT EXISTS visible_to_all BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS deal_recurring_products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  template_id UUID NOT NULL REFERENCES deal_recurring(id) ON DELETE CASCADE,
  product_id UUID REFERENCES products(id) ON DELETE SET NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 255),
  description TEXT CHECK (description IS NULL OR length(description) <= 1000),
  unit TEXT CHECK (unit IS NULL OR length(unit) <= 20),
  hsn_sac_code TEXT CHECK (hsn_sac_code IS NULL OR length(hsn_sac_code) <= 10),
  quantity NUMERIC(10,2) NOT NULL CHECK (quantity > 0),
  -- Money is in the smallest unit of the schedule's currency, like the lines of the deal it came from.
  unit_price_in_paise BIGINT NOT NULL CHECK (unit_price_in_paise >= 0),
  discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  tax_rate NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (tax_rate BETWEEN 0 AND 100),
  discount_in_paise BIGINT NOT NULL DEFAULT 0,
  line_total_in_paise BIGINT NOT NULL,
  tax_in_paise BIGINT NOT NULL DEFAULT 0,
  purchase_price_in_paise BIGINT CHECK (purchase_price_in_paise IS NULL OR purchase_price_in_paise >= 0),
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS deal_recurring_products_template ON deal_recurring_products (template_id, position);
CREATE INDEX IF NOT EXISTS deal_recurring_products_product ON deal_recurring_products (tenant_id, product_id) WHERE product_id IS NOT NULL;

-- A schedule is seen and changed like its deal: by everyone at "all", at "shared" by its owner or when it is visible to everyone, at "own"
-- by its owner.
DROP POLICY IF EXISTS deal_recurring_scope_read ON deal_recurring;
CREATE POLICY deal_recurring_scope_read ON deal_recurring AS RESTRICTIVE FOR SELECT USING (
  CASE
    WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('read') l WHERE l.level = 'all') THEN true
    WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('read') l WHERE l.level = 'shared') THEN (owner_id = crm_uid() OR visible_to_all)
    WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('read') l WHERE l.level = 'own') THEN owner_id = crm_uid()
    ELSE false
  END);
DROP POLICY IF EXISTS deal_recurring_scope_edit ON deal_recurring;
CREATE POLICY deal_recurring_scope_edit ON deal_recurring AS RESTRICTIVE FOR UPDATE USING (
  CASE
    WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'all') THEN true
    WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'shared') THEN (owner_id = crm_uid() OR visible_to_all)
    WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'own') THEN owner_id = crm_uid()
    ELSE false
  END)
  WITH CHECK (true);

-- The lines are seen exactly when their schedule is, and written only by someone who may change that schedule.
CREATE OR REPLACE FUNCTION crm_can_edit_recurring(p_template UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM deal_recurring t JOIN crm_deal_levels('edit') l ON l.pipeline_id = t.pipeline_id
     WHERE t.id = p_template
       AND CASE l.level WHEN 'all' THEN true WHEN 'shared' THEN (t.owner_id = crm_uid() OR t.visible_to_all) WHEN 'own' THEN t.owner_id = crm_uid() ELSE false END)
$$;
GRANT EXECUTE ON FUNCTION crm_can_edit_recurring(UUID) TO crm_app;

ALTER TABLE deal_recurring_products ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deal_recurring_products_tenant ON deal_recurring_products;
CREATE POLICY deal_recurring_products_tenant ON deal_recurring_products FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
DROP POLICY IF EXISTS deal_recurring_products_parent ON deal_recurring_products;
CREATE POLICY deal_recurring_products_parent ON deal_recurring_products AS RESTRICTIVE FOR ALL
  USING (EXISTS (SELECT 1 FROM deal_recurring t WHERE t.id = template_id))
  WITH CHECK (EXISTS (SELECT 1 FROM deal_recurring t WHERE t.id = template_id));
DROP POLICY IF EXISTS deal_recurring_products_edit_ins ON deal_recurring_products;
CREATE POLICY deal_recurring_products_edit_ins ON deal_recurring_products AS RESTRICTIVE FOR INSERT WITH CHECK (crm_can_edit_recurring(template_id));
DROP POLICY IF EXISTS deal_recurring_products_edit_upd ON deal_recurring_products;
CREATE POLICY deal_recurring_products_edit_upd ON deal_recurring_products AS RESTRICTIVE FOR UPDATE USING (crm_can_edit_recurring(template_id));
DROP POLICY IF EXISTS deal_recurring_products_edit_del ON deal_recurring_products;
CREATE POLICY deal_recurring_products_edit_del ON deal_recurring_products AS RESTRICTIVE FOR DELETE USING (crm_can_edit_recurring(template_id));
-- Lines are replaced as a set, never changed one by one.
GRANT SELECT, INSERT, DELETE ON deal_recurring_products TO crm_app;

-- Schedules that are already running: the lines their deal has now, if both are in the same currency. The amount people saw on the
-- schedule stays; where it is not the products' total it counts as set by hand.
INSERT INTO deal_recurring_products (tenant_id, template_id, product_id, name, description, unit, hsn_sac_code, quantity, unit_price_in_paise,
                                     discount_percent, tax_rate, discount_in_paise, line_total_in_paise, tax_in_paise, purchase_price_in_paise, position)
SELECT t.tenant_id, t.id, r.product_id, r.name, r.description, r.unit, r.hsn_sac_code, r.quantity, r.unit_price_in_paise,
       r.discount_percent, r.tax_rate, r.discount_in_paise, r.line_total_in_paise, r.tax_in_paise, r.purchase_price_in_paise,
       row_number() OVER (PARTITION BY t.id ORDER BY r.position, r.created_at, r.id) - 1
  FROM old_schedules o
  JOIN deal_recurring t ON t.id = o.id AND t.deleted_at IS NULL
  JOIN deals d ON d.id = t.source_deal_id AND d.currency = t.currency
  JOIN record_products r ON r.deal_id = d.id;
UPDATE deal_recurring t
   SET visible_to_all = COALESCE((SELECT d.visible_to_all FROM deals d WHERE d.id = t.source_deal_id), true),
       value_manual = COALESCE((SELECT d.value_manual FROM deals d WHERE d.id = t.source_deal_id), false)
         OR COALESCE(t.value, 0) <> COALESCE((SELECT sum(p.line_total_in_paise + p.tax_in_paise) FROM deal_recurring_products p WHERE p.template_id = t.id), 0)
  FROM old_schedules o WHERE o.id = t.id;

-- A new schedule takes its deal's currency and visibility, whoever writes it.
CREATE OR REPLACE FUNCTION crm_recurring_currency() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  src RECORD;
BEGIN
  IF NEW.source_deal_id IS NOT NULL THEN
    SELECT d.currency, d.visible_to_all INTO src FROM deals d WHERE d.id = NEW.source_deal_id;
    IF FOUND THEN
      NEW.currency := src.currency;
      NEW.visible_to_all := src.visible_to_all;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- Hiding a deal, or showing it again, does the same to its schedule.
CREATE OR REPLACE FUNCTION crm_recurring_follow_deal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE deal_recurring SET visible_to_all = NEW.visible_to_all
   WHERE source_deal_id = NEW.id AND deleted_at IS NULL AND visible_to_all IS DISTINCT FROM NEW.visible_to_all;
  RETURN NULL;
END;
$$;
CREATE OR REPLACE TRIGGER deals_recurring_follow AFTER UPDATE OF visible_to_all ON deals
  FOR EACH ROW WHEN (OLD.visible_to_all IS DISTINCT FROM NEW.visible_to_all) EXECUTE FUNCTION crm_recurring_follow_deal();

DROP TRIGGER IF EXISTS deal_recurring_runs_currency ON deal_recurring_runs;
DROP FUNCTION IF EXISTS crm_recurring_run_currency();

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
  v_lines INTEGER;
  v_total BIGINT;
  v_manual BOOLEAN;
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
      -- What every new deal of this schedule gets: its product lines and their total with tax. The amount is that total unless it was set
      -- by hand; an amount with no products behind it was always set by hand.
      SELECT count(*), COALESCE(sum(p.line_total_in_paise + p.tax_in_paise), 0) INTO v_lines, v_total FROM deal_recurring_products p WHERE p.template_id = t.id;
      v_manual := t.value_manual OR (v_lines = 0 AND COALESCE(t.value, 0) > 0);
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
          -- The deal is complete in this one statement: changing it afterwards would send a "deal changed" event nobody caused. The
          -- setting keeps the "set by hand" trigger from marking an amount that comes from the products.
          PERFORM set_config('app.products_sync', 'on', true);
          INSERT INTO deals (tenant_id, name, description, pipeline_id, stage_id, value, currency, products_total_in_paise, products_count, value_manual,
                             visible_to_all, win_probability, owner_id, contact_id, company_id, source, deal_type, status, custom)
          VALUES (t.tenant_id, t.name, t.description, t.pipeline_id, stg.id, CASE WHEN v_manual OR v_lines = 0 THEN t.value ELSE v_total END, t.currency,
                  v_total, v_lines, v_manual, t.visible_to_all, COALESCE(stg.win_probability, 0), t.owner_id, t.contact_id, t.company_id, t.source,
                  t.deal_type, 'open', t.custom)
          RETURNING id INTO v_deal;
          PERFORM set_config('app.products_sync', '', true);
          INSERT INTO record_products (tenant_id, deal_id, product_id, name, description, unit, hsn_sac_code, quantity, unit_price_in_paise,
                                       discount_percent, tax_rate, discount_in_paise, line_total_in_paise, tax_in_paise, purchase_price_in_paise, position)
          SELECT p.tenant_id, v_deal, p.product_id, p.name, p.description, p.unit, p.hsn_sac_code, p.quantity, p.unit_price_in_paise,
                 p.discount_percent, p.tax_rate, p.discount_in_paise, p.line_total_in_paise, p.tax_in_paise, p.purchase_price_in_paise, p.position
            FROM deal_recurring_products p WHERE p.template_id = t.id;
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
