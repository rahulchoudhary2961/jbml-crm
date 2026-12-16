-- Dropdown lists (CRM-27), after Bitrix24's "Statuses and dropdowns": each company keeps its own
-- sources, contact and company types, industries, company sizes, deal types, salutations and call
-- results. Records keep storing the value's name, so imports, web forms and older code that write
-- plain text keep working; renaming a value rewrites the records that use it in the same transaction.

CREATE TABLE crm_lists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  list TEXT NOT NULL CHECK (list IN ('source', 'contact_type', 'company_type', 'industry', 'company_size', 'deal_type', 'salutation', 'call_result')),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  position INTEGER NOT NULL,
  -- Default sources can be renamed but not deleted, so there is always something to pick.
  is_system BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX crm_lists_tenant_list_name ON crm_lists (tenant_id, list, lower(name));
CREATE INDEX crm_lists_tenant_list_position ON crm_lists (tenant_id, list, position);
ALTER TABLE crm_lists ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_lists_tenant ON crm_lists FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON crm_lists TO crm_app;

-- What the lists hold. The fields that store them: contacts and companies gain the type and size
-- fields, deals a type, and leads and contacts a salutation (full person fields are CRM-28).
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS contact_type TEXT;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS salutation TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS company_type TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS company_size TEXT;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS deal_type TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS salutation TEXT;

CREATE OR REPLACE FUNCTION seed_crm_lists(p_tenant_id UUID)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  INSERT INTO crm_lists (tenant_id, list, name, position, is_system)
  SELECT p_tenant_id, v.list, v.name, v.position, v.is_system
  FROM (VALUES
    ('source', 'Manual', 1, true), ('source', 'Website', 2, true), ('source', 'Web form', 3, true),
    ('source', 'WhatsApp', 4, true), ('source', 'Phone call', 5, true), ('source', 'Email', 6, true),
    ('source', 'Referral', 7, true), ('source', 'IndiaMART', 8, true), ('source', 'Trade fair', 9, true),
    ('source', 'Walk-in', 10, true), ('source', 'Advertising', 11, true), ('source', 'Excel import', 12, true),
    ('contact_type', 'Customer', 1, false), ('contact_type', 'Vendor', 2, false), ('contact_type', 'Partner', 3, false),
    ('company_type', 'Customer', 1, false), ('company_type', 'Vendor', 2, false), ('company_type', 'Partner', 3, false), ('company_type', 'Competitor', 4, false),
    ('industry', 'Manufacturing', 1, false), ('industry', 'Construction', 2, false), ('industry', 'Logistics', 3, false),
    ('industry', 'Retail', 4, false), ('industry', 'IT and software', 5, false), ('industry', 'Healthcare', 6, false),
    ('industry', 'Education', 7, false), ('industry', 'Real estate', 8, false), ('industry', 'Textiles', 9, false),
    ('industry', 'Food and beverage', 10, false), ('industry', 'Other', 11, false),
    ('company_size', '1 to 10', 1, false), ('company_size', '11 to 50', 2, false), ('company_size', '51 to 200', 3, false),
    ('company_size', '201 to 500', 4, false), ('company_size', 'More than 500', 5, false),
    ('deal_type', 'Sale', 1, false), ('deal_type', 'Service', 2, false), ('deal_type', 'Rent', 3, false), ('deal_type', 'Repeat sale', 4, false),
    ('salutation', 'Mr.', 1, false), ('salutation', 'Mrs.', 2, false), ('salutation', 'Ms.', 3, false), ('salutation', 'Dr.', 4, false),
    ('call_result', 'Reached', 1, false), ('call_result', 'No answer', 2, false), ('call_result', 'Busy', 3, false),
    ('call_result', 'Wrong number', 4, false), ('call_result', 'Call back later', 5, false)
  ) AS v(list, name, position, is_system)
  ON CONFLICT (tenant_id, list, lower(name)) DO NOTHING;
$$;
REVOKE ALL ON FUNCTION seed_crm_lists(UUID) FROM PUBLIC;

CREATE OR REPLACE FUNCTION tenants_seed_crm_lists() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM seed_crm_lists(NEW.id);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION tenants_seed_crm_lists() FROM PUBLIC;
CREATE TRIGGER tenants_crm_lists AFTER INSERT ON tenants
  FOR EACH ROW EXECUTE FUNCTION tenants_seed_crm_lists();

SELECT seed_crm_lists(id) FROM tenants;

-- Sources and industries people already typed stay valid: they become values in the list, after the defaults.
INSERT INTO crm_lists (tenant_id, list, name, position, is_system)
SELECT s.tenant_id, 'source', s.name, 100 + row_number() OVER (PARTITION BY s.tenant_id ORDER BY s.name), false
FROM (SELECT DISTINCT tenant_id, trim(source) AS name FROM (
        SELECT tenant_id, source FROM leads UNION ALL SELECT tenant_id, source FROM deals) x
      WHERE trim(COALESCE(source, '')) <> '' AND length(trim(source)) <= 60) s
ON CONFLICT (tenant_id, list, lower(name)) DO NOTHING;
INSERT INTO crm_lists (tenant_id, list, name, position, is_system)
SELECT c.tenant_id, 'industry', c.name, 100 + row_number() OVER (PARTITION BY c.tenant_id ORDER BY c.name), false
FROM (SELECT DISTINCT tenant_id, trim(industry) AS name FROM companies
      WHERE trim(COALESCE(industry, '')) <> '' AND length(trim(industry)) <= 60) c
ON CONFLICT (tenant_id, list, lower(name)) DO NOTHING;

-- Stage colours (CRM-27): a palette key that maps to a design-token chip colour in the web app.
ALTER TABLE lead_stages ADD COLUMN IF NOT EXISTS color TEXT CHECK (color IS NULL OR color IN ('info', 'success', 'warning', 'danger', 'ai', 'neutral', 'amber'));
ALTER TABLE pipeline_stages ADD COLUMN IF NOT EXISTS color TEXT CHECK (color IS NULL OR color IN ('info', 'success', 'warning', 'danger', 'ai', 'neutral', 'amber'));
