-- CRM-28: a lead can name its client, an existing contact and/or company, as Bitrix24's
-- "Client" field does. Foreign keys do not see row-level security, so the API checks that
-- the contact and company belong to the lead's company before it saves them.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS company_id UUID REFERENCES companies(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS leads_tenant_contact ON leads (tenant_id, contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS leads_tenant_company ON leads (tenant_id, company_id) WHERE company_id IS NOT NULL;
