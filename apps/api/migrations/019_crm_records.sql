-- CRM records done properly (CRM-01, CRM-05, CRM-06, CRM-08).
-- Lead fields that conversion needs, links from a lead to what it became,
-- a company on the deal itself, and the missing foreign key from deals to contacts.

-- Leads: who the person works for and where, and what the deal might be worth.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS company_name TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS title TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS website TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS city TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS state_code TEXT CHECK (state_code ~ '^[0-9]{2}$');
ALTER TABLE leads ADD COLUMN IF NOT EXISTS expected_value BIGINT CHECK (expected_value IS NULL OR expected_value >= 0); -- paise

-- What the lead became (CRM-05). Kept when those records are deleted later, as plain NULLs.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS converted_at TIMESTAMPTZ;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS converted_contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS converted_company_id UUID REFERENCES companies(id) ON DELETE SET NULL;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS converted_deal_id UUID REFERENCES deals(id) ON DELETE SET NULL;

-- Contacts keep the number as typed (the normalised one is for matching).
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS phone TEXT;
UPDATE contacts SET phone = phone_normalized WHERE phone IS NULL AND phone_normalized IS NOT NULL;

-- Deals: their own company, where they came from, and a real link to the contact.
ALTER TABLE deals ADD COLUMN IF NOT EXISTS company_id UUID REFERENCES companies(id) ON DELETE SET NULL;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS source TEXT;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS lead_id UUID REFERENCES leads(id) ON DELETE SET NULL;
UPDATE deals d SET company_id = c.company_id
  FROM contacts c WHERE c.id = d.contact_id AND d.company_id IS NULL AND c.company_id IS NOT NULL;
UPDATE deals d SET contact_id = NULL
  WHERE contact_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM contacts c WHERE c.id = d.contact_id);
DO $$ BEGIN
  ALTER TABLE deals ADD CONSTRAINT deals_contact_fk FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Conversion moves tasks off the lead, so a deal's lead history is found by lead_id.
CREATE INDEX IF NOT EXISTS deals_tenant_company ON deals (tenant_id, company_id);
CREATE INDEX IF NOT EXISTS deals_tenant_contact ON deals (tenant_id, contact_id);
CREATE INDEX IF NOT EXISTS companies_tenant_name_lower ON companies (tenant_id, lower(name));
