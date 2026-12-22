-- Currencies (CRM-42). INR is the base: every company has it, it cannot be changed or removed, and reports add up in ₹.
--
-- * crm_currencies: the currencies a company works in (code, name, symbol, decimals). INR is seeded for every company.
-- * crm_currency_rates: what one whole unit of a currency is worth in ₹, from a date on. Rates are kept as history, so a deal won on
--   10 Mar is counted at the rate that applied on 10 Mar even after the rate changes. Before a currency's first rate, the first rate applies.
-- * deals.currency and leads.currency: the currency of value / expected_value, which are whole minor units of that currency (paise for
--   INR, cents for USD, yen for JPY). Every record that exists today is INR, so every amount keeps its meaning.
-- * Product lines (record_products) are in their record's currency. Quotes and invoices stay in ₹ (GST invoices; the PRD has no export
--   invoices), so a quote made from a USD deal converts its lines at that day's rate.
-- * crm_to_inr(amount, currency, date) is the one conversion every report uses. INR returns the amount unchanged, so companies that only
--   use rupees pay nothing for it.

CREATE TABLE crm_currencies (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL CHECK (code ~ '^[A-Z]{3}$'),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 60),
  symbol TEXT NOT NULL CHECK (length(trim(symbol)) > 0 AND length(symbol) <= 6),
  decimals SMALLINT NOT NULL DEFAULT 2 CHECK (decimals BETWEEN 0 AND 3),
  is_active BOOLEAN NOT NULL DEFAULT true,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, code),
  -- INR is the base and always has two decimals.
  CHECK (code <> 'INR' OR (decimals = 2 AND is_active))
);
ALTER TABLE crm_currencies ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_currencies_tenant ON crm_currencies FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON crm_currencies TO crm_app;

CREATE TABLE crm_currency_rates (
  tenant_id UUID NOT NULL,
  code TEXT NOT NULL,
  rate_date DATE NOT NULL,
  -- ₹ for one whole unit (1 USD = 83.25). Up to 6 decimals, so weak currencies (1 IDR = 0.005234) still convert.
  rate NUMERIC(18, 6) NOT NULL CHECK (rate > 0),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, code, rate_date),
  FOREIGN KEY (tenant_id, code) REFERENCES crm_currencies (tenant_id, code) ON DELETE CASCADE,
  CHECK (code <> 'INR')
);
ALTER TABLE crm_currency_rates ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_currency_rates_tenant ON crm_currency_rates FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON crm_currency_rates TO crm_app;

CREATE OR REPLACE FUNCTION seed_currencies(p_tenant_id UUID) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  INSERT INTO crm_currencies (tenant_id, code, name, symbol, decimals, position)
  VALUES (p_tenant_id, 'INR', 'Indian rupee', '₹', 2, 0)
  ON CONFLICT (tenant_id, code) DO NOTHING;
$$;
REVOKE ALL ON FUNCTION seed_currencies(UUID) FROM PUBLIC;

CREATE OR REPLACE FUNCTION tenants_seed_currencies() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM seed_currencies(NEW.id);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION tenants_seed_currencies() FROM PUBLIC;
CREATE TRIGGER tenants_currencies AFTER INSERT ON tenants FOR EACH ROW EXECUTE FUNCTION tenants_seed_currencies();
SELECT seed_currencies(id) FROM tenants;

-- Every existing amount is in rupees. The pair (tenant, currency) must be one of the company's currencies, so a currency in use
-- cannot be removed (it can be switched off) and another company's currency can never be named.
-- deals.currency was created in 003 (nullable, never read or written by the app); every amount so far was counted as paise.
UPDATE deals SET currency = 'INR' WHERE currency IS DISTINCT FROM 'INR';
ALTER TABLE deals ALTER COLUMN currency SET DEFAULT 'INR';
ALTER TABLE deals ALTER COLUMN currency SET NOT NULL;
ALTER TABLE deals ADD CONSTRAINT deals_currency_fk FOREIGN KEY (tenant_id, currency) REFERENCES crm_currencies (tenant_id, code);
ALTER TABLE leads ADD COLUMN currency TEXT NOT NULL DEFAULT 'INR';
ALTER TABLE leads ADD CONSTRAINT leads_currency_fk FOREIGN KEY (tenant_id, currency) REFERENCES crm_currencies (tenant_id, code);
CREATE INDEX deals_tenant_currency ON deals (tenant_id, currency) WHERE currency <> 'INR';
CREATE INDEX leads_tenant_currency ON leads (tenant_id, currency) WHERE currency <> 'INR';

-- A recurring deal keeps its source deal's currency, and each deal it makes gets it too.
ALTER TABLE deal_recurring ADD COLUMN currency TEXT NOT NULL DEFAULT 'INR';
ALTER TABLE deal_recurring ADD CONSTRAINT deal_recurring_currency_fk FOREIGN KEY (tenant_id, currency) REFERENCES crm_currencies (tenant_id, code);

CREATE OR REPLACE FUNCTION crm_recurring_currency() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.source_deal_id IS NOT NULL THEN
    NEW.currency := COALESCE((SELECT d.currency FROM deals d WHERE d.id = NEW.source_deal_id), NEW.currency);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER deal_recurring_currency BEFORE INSERT ON deal_recurring FOR EACH ROW EXECUTE FUNCTION crm_recurring_currency();

-- The sweep (crm_run_recurring_deals) writes the new deal's id on its run; the deal then takes the template's currency.
CREATE OR REPLACE FUNCTION crm_recurring_run_currency() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.deal_id IS NOT NULL AND OLD.deal_id IS DISTINCT FROM NEW.deal_id THEN
    UPDATE deals d SET currency = t.currency FROM deal_recurring t
     WHERE t.id = NEW.template_id AND d.id = NEW.deal_id AND d.currency IS DISTINCT FROM t.currency;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER deal_recurring_runs_currency AFTER UPDATE OF deal_id ON deal_recurring_runs FOR EACH ROW EXECUTE FUNCTION crm_recurring_run_currency();

-- The rate of a currency on a day: the latest rate from that day or before, else (a day before the first rate) the first rate.
CREATE OR REPLACE FUNCTION crm_rate_on(p_currency TEXT, p_on DATE) RETURNS NUMERIC
LANGUAGE sql STABLE
AS $$
  SELECT CASE WHEN p_currency IS NULL OR p_currency = 'INR' THEN 1::numeric ELSE (
    SELECT r.rate FROM crm_currency_rates r
     WHERE r.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND r.code = p_currency
     ORDER BY (r.rate_date <= p_on) DESC, CASE WHEN r.rate_date <= p_on THEN r.rate_date END DESC NULLS LAST, r.rate_date
     LIMIT 1) END
$$;

-- An amount in a currency's minor units, as paise, at the rate of the given day.
CREATE OR REPLACE FUNCTION crm_to_inr(p_amount BIGINT, p_currency TEXT, p_on DATE) RETURNS BIGINT
LANGUAGE sql STABLE
AS $$
  SELECT CASE WHEN p_amount IS NULL THEN NULL WHEN p_currency IS NULL OR p_currency = 'INR' THEN p_amount ELSE (
    SELECT round(p_amount::numeric * crm_rate_on(p_currency, p_on) * 100 / power(10::numeric, c.decimals))::bigint
      FROM crm_currencies c
     WHERE c.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND c.code = p_currency) END
$$;

-- An amount from one currency to another (minor units to minor units), through ₹, at the rate of the given day.
CREATE OR REPLACE FUNCTION crm_convert(p_amount BIGINT, p_from TEXT, p_to TEXT, p_on DATE) RETURNS BIGINT
LANGUAGE sql STABLE
AS $$
  SELECT CASE WHEN p_amount IS NULL THEN NULL WHEN p_from = p_to THEN p_amount
              WHEN p_to = 'INR' THEN crm_to_inr(p_amount, p_from, p_on) ELSE (
    SELECT round(crm_to_inr(p_amount, p_from, p_on)::numeric / 100 / crm_rate_on(p_to, p_on) * power(10::numeric, c.decimals))::bigint
      FROM crm_currencies c
     WHERE c.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND c.code = p_to) END
$$;

-- A deal's value in paise as reports count it: a won or lost deal at the rate of the day (IST) it was closed, an open deal at today's.
CREATE OR REPLACE FUNCTION crm_deal_inr(p_value BIGINT, p_currency TEXT, p_status TEXT, p_closed_at TIMESTAMPTZ) RETURNS BIGINT
LANGUAGE sql STABLE
AS $$
  SELECT CASE WHEN p_value IS NULL THEN NULL WHEN p_currency IS NULL OR p_currency = 'INR' THEN p_value
              ELSE crm_to_inr(p_value, p_currency,
                     CASE WHEN p_status IN ('won', 'lost') AND p_closed_at IS NOT NULL THEN (p_closed_at AT TIME ZONE 'Asia/Kolkata')::date
                          ELSE (now() AT TIME ZONE 'Asia/Kolkata')::date END) END
$$;
GRANT EXECUTE ON FUNCTION crm_rate_on(TEXT, DATE), crm_to_inr(BIGINT, TEXT, DATE), crm_convert(BIGINT, TEXT, TEXT, DATE),
  crm_deal_inr(BIGINT, TEXT, TEXT, TIMESTAMPTZ) TO crm_app;
