-- Phase 2: Contacts and Companies (CRM-08)
-- Companies with GSTIN, contacts linked to companies

CREATE TABLE IF NOT EXISTS companies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  gstin TEXT,
  pan TEXT,
  website TEXT,
  industry TEXT,
  employee_count INTEGER,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Extract state from GSTIN (first 2 digits are state code)
-- This will be computed on insert/update from GSTIN

CREATE TABLE IF NOT EXISTS contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  company_id UUID REFERENCES companies(id) ON DELETE SET NULL,
  first_name TEXT NOT NULL,
  last_name TEXT,
  email TEXT,
  phone_normalized TEXT, -- E.164 format
  email_lower TEXT,
  title TEXT, -- Job title
  department TEXT,
  billing_address TEXT,
  shipping_address TEXT,
  is_primary BOOLEAN DEFAULT false,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Enable RLS on all tables
ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE contacts ENABLE ROW LEVEL SECURITY;

-- RLS policies for companies
CREATE POLICY companies_tenant_isolation ON companies FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY companies_insert ON companies FOR INSERT
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY companies_update ON companies FOR UPDATE
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY companies_delete ON companies FOR DELETE
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- RLS policies for contacts
CREATE POLICY contacts_tenant_isolation ON contacts FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY contacts_insert ON contacts FOR INSERT
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY contacts_update ON contacts FOR UPDATE
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY contacts_delete ON contacts FOR DELETE
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Indexes for fast queries
CREATE INDEX IF NOT EXISTS companies_tenant_id ON companies (tenant_id);
CREATE INDEX IF NOT EXISTS companies_tenant_gstin ON companies (tenant_id, gstin);
CREATE INDEX IF NOT EXISTS contacts_tenant_id ON contacts (tenant_id);
CREATE INDEX IF NOT EXISTS contacts_tenant_company ON contacts (tenant_id, company_id);
CREATE INDEX IF NOT EXISTS contacts_tenant_email ON contacts (tenant_id, email_lower);
CREATE INDEX IF NOT EXISTS contacts_tenant_phone ON contacts (tenant_id, phone_normalized);

-- Grant permissions to crm_app role
GRANT SELECT, INSERT, UPDATE, DELETE ON companies TO crm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON contacts TO crm_app;

-- Alter default privileges
ALTER DEFAULT PRIVILEGES FOR USER crm_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO crm_app;
