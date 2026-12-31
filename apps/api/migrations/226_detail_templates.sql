-- Detail templates (CRM-08, CRM-39): which legal details a client has. A person has a PAN, a sole proprietor a trade name and a Udyam
-- number, a company a CIN. Each contact and company uses one template; documents can print what is filled in.
CREATE TABLE detail_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  -- [{ "code": "cin", "label": "CIN" }], in the order the form shows them. A code of our own list is checked for its format.
  fields JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(fields) = 'array'),
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort INTEGER NOT NULL DEFAULT 500 CHECK (sort BETWEEN 0 AND 100000),
  -- The one a new contact, or a new company, starts with.
  contact_default BOOLEAN NOT NULL DEFAULT false,
  company_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX detail_templates_name ON detail_templates (tenant_id, lower(btrim(name)));
CREATE UNIQUE INDEX detail_templates_contact ON detail_templates (tenant_id) WHERE contact_default;
CREATE UNIQUE INDEX detail_templates_company ON detail_templates (tenant_id) WHERE company_default;
ALTER TABLE detail_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE detail_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY detail_templates_tenant ON detail_templates FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY detail_templates_ins ON detail_templates AS RESTRICTIVE FOR INSERT WITH CHECK ((SELECT crm_right('crm_settings')));
CREATE POLICY detail_templates_upd ON detail_templates AS RESTRICTIVE FOR UPDATE USING ((SELECT crm_right('crm_settings'))) WITH CHECK ((SELECT crm_right('crm_settings')));
CREATE POLICY detail_templates_del ON detail_templates AS RESTRICTIVE FOR DELETE USING ((SELECT crm_right('crm_settings')));
GRANT SELECT, INSERT, UPDATE, DELETE ON detail_templates TO crm_app;

-- The three every company starts with; they can be changed, switched off or deleted like any other.
CREATE OR REPLACE FUNCTION seed_detail_templates(p_tenant UUID) RETURNS VOID
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO detail_templates (tenant_id, name, sort, contact_default, company_default, fields) VALUES
    (p_tenant, 'Individual', 100, true, false, '[{"code":"legal_name","label":"Name as on PAN"},{"code":"pan","label":"PAN"}]'),
    (p_tenant, 'Sole proprietor', 200, false, false, '[{"code":"trade_name","label":"Trade name"},{"code":"proprietor_name","label":"Proprietor''s name"},{"code":"gstin","label":"GSTIN"},{"code":"pan","label":"PAN"},{"code":"udyam","label":"Udyam number"}]'),
    (p_tenant, 'Company or LLP', 300, false, true, '[{"code":"legal_name","label":"Legal name"},{"code":"cin","label":"CIN"},{"code":"llpin","label":"LLPIN"},{"code":"tan","label":"TAN"},{"code":"udyam","label":"Udyam number"},{"code":"authorised_person","label":"Authorised person"},{"code":"registered_address","label":"Registered office"}]')
  ON CONFLICT DO NOTHING
$$;
REVOKE ALL ON FUNCTION seed_detail_templates(UUID) FROM PUBLIC;
CREATE OR REPLACE FUNCTION tenants_seed_detail_templates() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM seed_detail_templates(NEW.id);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION tenants_seed_detail_templates() FROM PUBLIC;
CREATE TRIGGER tenants_detail_templates AFTER INSERT ON tenants FOR EACH ROW EXECUTE FUNCTION tenants_seed_detail_templates();
SELECT seed_detail_templates(id) FROM tenants;

-- The pair of keys keeps a record on a template of its own company.
ALTER TABLE contacts ADD COLUMN detail_template_id UUID, ADD COLUMN details JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD CONSTRAINT contacts_detail_template_fk FOREIGN KEY (tenant_id, detail_template_id) REFERENCES detail_templates (tenant_id, id) ON DELETE SET NULL (detail_template_id);
ALTER TABLE companies ADD COLUMN detail_template_id UUID, ADD COLUMN details JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD CONSTRAINT companies_detail_template_fk FOREIGN KEY (tenant_id, detail_template_id) REFERENCES detail_templates (tenant_id, id) ON DELETE SET NULL (detail_template_id);
CREATE INDEX contacts_detail_template ON contacts (tenant_id, detail_template_id) WHERE detail_template_id IS NOT NULL;
CREATE INDEX companies_detail_template ON companies (tenant_id, detail_template_id) WHERE detail_template_id IS NOT NULL;

-- Kept on a quote or invoice as billed, like the client's name and GSTIN.
ALTER TABLE invoices ADD COLUMN bill_to_details TEXT;

-- What is filled in, one "Label: value" a line, in the template's order. A document prints the GSTIN by itself.
CREATE OR REPLACE FUNCTION crm_details_text(p_template UUID, p_details JSONB, p_gstin BOOLEAN) RETURNS TEXT
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT string_agg((f.v->>'label') || ': ' || (p_details->>(f.v->>'code')), E'\n' ORDER BY f.n)
    FROM detail_templates t, jsonb_array_elements(t.fields) WITH ORDINALITY AS f(v, n)
   WHERE t.id = p_template AND COALESCE(p_details->>(f.v->>'code'), '') <> '' AND (p_gstin OR f.v->>'code' <> 'gstin')
$$;
GRANT EXECUTE ON FUNCTION crm_details_text(UUID, JSONB, BOOLEAN) TO crm_app;

-- The timeline says when the details change. Only this line is added to the functions as they are now.
DO $$
DECLARE f TEXT; def TEXT; marker TEXT := 'SELECT k AS field, o AS old_value, n AS new_value FROM (VALUES';
BEGIN
  FOREACH f IN ARRAY ARRAY['crm_history_contact', 'crm_history_company'] LOOP
    def := pg_get_functiondef(f::regproc);
    IF position(marker IN def) = 0 THEN RAISE EXCEPTION '% is not as expected', f; END IF;
    EXECUTE replace(def, marker, marker || E'\n      (''Client details'', replace(crm_details_text(OLD.detail_template_id, OLD.details, true), E''\\n'', '', ''), replace(crm_details_text(NEW.detail_template_id, NEW.details, true), E''\\n'', '', '')),');
  END LOOP;
END $$;

-- How many clients use a template, over the whole company: a number only, also for clients the person may not see.
CREATE OR REPLACE FUNCTION detail_template_uses(p_template UUID) RETURNS INTEGER
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT ((SELECT count(*) FROM contacts c WHERE c.tenant_id = x.t AND c.detail_template_id = p_template)
        + (SELECT count(*) FROM companies c WHERE c.tenant_id = x.t AND c.detail_template_id = p_template))::int
    FROM (SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid AS t) x
$$;
REVOKE ALL ON FUNCTION detail_template_uses(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION detail_template_uses(UUID) TO crm_app;
