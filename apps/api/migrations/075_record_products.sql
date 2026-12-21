-- Products on leads and deals (CRM-09), as in Bitrix24: lines with quantity, discount and tax, and a total that is the record's
-- amount until someone types an amount by hand.
--
-- * One table for both kinds of record, with one real foreign key each (like crm_activities): a purged parent takes its lines with
--   it, and a line is visible exactly when its parent is (the parent's own row security, including a deal's pipeline permissions,
--   applies inside). Changing a line needs the right to edit the parent.
-- * Money is whole paise. Per line: gross = round(quantity x price), discount = round(gross x discount % / 100), net = gross - discount,
--   tax = round(net x tax % / 100). Tax is ADDED to the net (never included in the price). This is the same rule the invoices use
--   (common/gst.ts), so a quote made from a deal has the same total to the paisa.
-- * The parent keeps products_total_in_paise (net + tax of every line) and products_count so lists stay fast.
-- * deals.value / leads.expected_value follow the products' total while *_manual is false; a hand-typed amount sets it true.

CREATE TABLE record_products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id UUID REFERENCES leads(id) ON DELETE CASCADE,
  deal_id UUID REFERENCES deals(id) ON DELETE CASCADE,
  product_id UUID REFERENCES products(id) ON DELETE SET NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 255),
  description TEXT CHECK (description IS NULL OR length(description) <= 1000),
  unit TEXT CHECK (unit IS NULL OR length(unit) <= 20),
  hsn_sac_code TEXT CHECK (hsn_sac_code IS NULL OR length(hsn_sac_code) <= 10),
  quantity NUMERIC(10, 2) NOT NULL CHECK (quantity > 0),
  unit_price_in_paise BIGINT NOT NULL CHECK (unit_price_in_paise >= 0),
  discount_percent NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (discount_percent >= 0 AND discount_percent <= 100),
  tax_rate NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 100),
  -- Worked out by the API from the four numbers above, kept so totals and exports need no arithmetic.
  discount_in_paise BIGINT NOT NULL DEFAULT 0,
  line_total_in_paise BIGINT NOT NULL,   -- net of discount, before tax
  tax_in_paise BIGINT NOT NULL DEFAULT 0,
  -- What the catalogue said when the line was added. Only people with the "purchase price" right ever get it back.
  purchase_price_in_paise BIGINT CHECK (purchase_price_in_paise IS NULL OR purchase_price_in_paise >= 0),
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(lead_id, deal_id) = 1)
);
CREATE INDEX record_products_lead ON record_products (lead_id, position) WHERE lead_id IS NOT NULL;
CREATE INDEX record_products_deal ON record_products (deal_id, position) WHERE deal_id IS NOT NULL;
CREATE INDEX record_products_product ON record_products (tenant_id, product_id) WHERE product_id IS NOT NULL;

ALTER TABLE record_products ENABLE ROW LEVEL SECURITY;
CREATE POLICY record_products_tenant ON record_products FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- Visible exactly when the parent record is.
CREATE POLICY record_products_parent ON record_products AS RESTRICTIVE FOR ALL
  USING (CASE WHEN lead_id IS NOT NULL THEN EXISTS (SELECT 1 FROM leads p WHERE p.id = lead_id)
              ELSE EXISTS (SELECT 1 FROM deals p WHERE p.id = deal_id) END)
  WITH CHECK (CASE WHEN lead_id IS NOT NULL THEN EXISTS (SELECT 1 FROM leads p WHERE p.id = lead_id)
                   ELSE EXISTS (SELECT 1 FROM deals p WHERE p.id = deal_id) END);
-- Changed only by someone who may edit the parent (the same rule as the parent's own edit policy).
CREATE POLICY record_products_edit_ins ON record_products AS RESTRICTIVE FOR INSERT
  WITH CHECK (
    CASE WHEN lead_id IS NOT NULL THEN EXISTS (
           SELECT 1 FROM leads p WHERE p.id = lead_id AND
             CASE (SELECT crm_level('lead', 'edit')) WHEN 'all' THEN true WHEN 'shared' THEN (p.owner_id = crm_uid() OR p.visible_to_all)
                  WHEN 'own' THEN COALESCE(p.owner_id = crm_uid(), false) ELSE false END)
         ELSE EXISTS (
           SELECT 1 FROM deals p WHERE p.id = deal_id AND
             CASE WHEN p.pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'all') THEN true
                  WHEN p.pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'shared') THEN (p.owner_id = crm_uid() OR p.visible_to_all)
                  WHEN p.pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'own') THEN COALESCE(p.owner_id = crm_uid(), false)
                  ELSE false END) END);
CREATE POLICY record_products_edit_upd ON record_products AS RESTRICTIVE FOR UPDATE
  USING (
    CASE WHEN lead_id IS NOT NULL THEN EXISTS (
           SELECT 1 FROM leads p WHERE p.id = lead_id AND
             CASE (SELECT crm_level('lead', 'edit')) WHEN 'all' THEN true WHEN 'shared' THEN (p.owner_id = crm_uid() OR p.visible_to_all)
                  WHEN 'own' THEN COALESCE(p.owner_id = crm_uid(), false) ELSE false END)
         ELSE EXISTS (
           SELECT 1 FROM deals p WHERE p.id = deal_id AND
             CASE WHEN p.pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'all') THEN true
                  WHEN p.pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'shared') THEN (p.owner_id = crm_uid() OR p.visible_to_all)
                  WHEN p.pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'own') THEN COALESCE(p.owner_id = crm_uid(), false)
                  ELSE false END) END);
CREATE POLICY record_products_edit_del ON record_products AS RESTRICTIVE FOR DELETE
  USING (
    CASE WHEN lead_id IS NOT NULL THEN EXISTS (
           SELECT 1 FROM leads p WHERE p.id = lead_id AND
             CASE (SELECT crm_level('lead', 'edit')) WHEN 'all' THEN true WHEN 'shared' THEN (p.owner_id = crm_uid() OR p.visible_to_all)
                  WHEN 'own' THEN COALESCE(p.owner_id = crm_uid(), false) ELSE false END)
         ELSE EXISTS (
           SELECT 1 FROM deals p WHERE p.id = deal_id AND
             CASE WHEN p.pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'all') THEN true
                  WHEN p.pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'shared') THEN (p.owner_id = crm_uid() OR p.visible_to_all)
                  WHEN p.pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'own') THEN COALESCE(p.owner_id = crm_uid(), false)
                  ELSE false END) END);
GRANT SELECT, INSERT, UPDATE, DELETE ON record_products TO crm_app;

-- The record's stored total and whether its amount is typed by hand. Records that already have an amount keep it as typed.
ALTER TABLE deals ADD COLUMN products_total_in_paise BIGINT NOT NULL DEFAULT 0;
ALTER TABLE deals ADD COLUMN products_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE deals ADD COLUMN value_manual BOOLEAN NOT NULL DEFAULT false;
UPDATE deals SET value_manual = true WHERE value IS NOT NULL AND value > 0;
ALTER TABLE leads ADD COLUMN products_total_in_paise BIGINT NOT NULL DEFAULT 0;
ALTER TABLE leads ADD COLUMN products_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE leads ADD COLUMN expected_value_manual BOOLEAN NOT NULL DEFAULT false;
UPDATE leads SET expected_value_manual = true WHERE expected_value IS NOT NULL AND expected_value > 0;

-- Quote and invoice lines can carry a discount: line_total_in_paise is then the net (after discount), the amount tax is charged on.
ALTER TABLE invoice_line_items ADD COLUMN IF NOT EXISTS discount_percent NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (discount_percent >= 0 AND discount_percent <= 100);
ALTER TABLE invoice_line_items ADD COLUMN IF NOT EXISTS discount_in_paise BIGINT NOT NULL DEFAULT 0;
