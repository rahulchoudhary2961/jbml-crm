-- Server-side lists for contacts and companies (CRM-34).
-- * include_in_export: a person or company can be left out of exports, as in Bitrix24 (default: included).
-- * Saved views can be kept for contacts, companies, quotes and invoices as well as leads and deals.
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS include_in_export BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS include_in_export BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE saved_views DROP CONSTRAINT IF EXISTS saved_views_entity_check;
ALTER TABLE saved_views ADD CONSTRAINT saved_views_entity_check CHECK (entity IN ('leads', 'deals', 'contacts', 'companies', 'quotes', 'invoices'));
CREATE INDEX IF NOT EXISTS contacts_tenant_created ON contacts (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS companies_tenant_name ON companies (tenant_id, lower(name));
