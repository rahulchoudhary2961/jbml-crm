-- Documents from templates (CRM-40).
--
-- * stored_files: where file bytes live today (Postgres, tenant-scoped, 5 MB cap). The API reaches it only through a small storage
--   interface (put, get, delete by tenant-scoped key), so S3 or similar can replace it without other changes.
-- * company_bank_accounts and company_document_assets: several bank accounts, and the company's logo, stamp and signature.
--   Changing them needs the "CRM settings" right, enforced here in row-level security.
-- * document_templates: admin templates (editable text with merge fields, or an uploaded DOCX). The built-in set lives in code.
-- * documents: a saved document on a deal, quote or invoice. A document is visible exactly when its record is (restrictive parent
--   policy, as crm_activities and crm_history), so the recycle bin and the per-pipeline deal permissions apply to it.

CREATE TABLE stored_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  content_type TEXT NOT NULL CHECK (length(content_type) <= 100),
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0 AND size_bytes <= 5242880),
  data BYTEA NOT NULL CHECK (octet_length(data) <= 5242880),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, key),
  -- A key always starts with its own company's id, so a key can never name another company's file.
  CHECK (key LIKE tenant_id::text || '/%')
);
ALTER TABLE stored_files ENABLE ROW LEVEL SECURITY;
CREATE POLICY stored_files_tenant ON stored_files FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, DELETE ON stored_files TO crm_app;

CREATE TABLE company_bank_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  label TEXT NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 80),
  account_name TEXT CHECK (account_name IS NULL OR length(account_name) <= 120),
  bank_name TEXT CHECK (bank_name IS NULL OR length(bank_name) <= 120),
  account_number TEXT CHECK (account_number IS NULL OR length(account_number) <= 40),
  ifsc TEXT CHECK (ifsc IS NULL OR ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  branch TEXT CHECK (branch IS NULL OR length(branch) <= 120),
  upi_id TEXT CHECK (upi_id IS NULL OR length(upi_id) <= 100),
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX company_bank_accounts_default ON company_bank_accounts (tenant_id) WHERE is_default;
CREATE INDEX company_bank_accounts_tenant ON company_bank_accounts (tenant_id, created_at);
ALTER TABLE company_bank_accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_bank_accounts_tenant ON company_bank_accounts FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY company_bank_accounts_ins ON company_bank_accounts AS RESTRICTIVE FOR INSERT WITH CHECK (crm_right('crm_settings'));
CREATE POLICY company_bank_accounts_upd ON company_bank_accounts AS RESTRICTIVE FOR UPDATE USING (crm_right('crm_settings')) WITH CHECK (crm_right('crm_settings'));
CREATE POLICY company_bank_accounts_del ON company_bank_accounts AS RESTRICTIVE FOR DELETE USING (crm_right('crm_settings'));
GRANT SELECT, INSERT, UPDATE, DELETE ON company_bank_accounts TO crm_app;

CREATE TABLE company_document_assets (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  logo_file_id UUID REFERENCES stored_files(id) ON DELETE SET NULL,
  stamp_file_id UUID REFERENCES stored_files(id) ON DELETE SET NULL,
  signature_file_id UUID REFERENCES stored_files(id) ON DELETE SET NULL,
  signatory TEXT CHECK (signatory IS NULL OR length(signatory) <= 120),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE company_document_assets ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_document_assets_tenant ON company_document_assets FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY company_document_assets_ins ON company_document_assets AS RESTRICTIVE FOR INSERT WITH CHECK (crm_right('crm_settings'));
CREATE POLICY company_document_assets_upd ON company_document_assets AS RESTRICTIVE FOR UPDATE USING (crm_right('crm_settings')) WITH CHECK (crm_right('crm_settings'));
GRANT SELECT, INSERT, UPDATE ON company_document_assets TO crm_app;

CREATE TABLE document_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  record_type TEXT NOT NULL CHECK (record_type IN ('deal', 'quote', 'invoice')),
  format TEXT NOT NULL DEFAULT 'text' CHECK (format IN ('text', 'docx')),
  body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 20000),
  docx_file_id UUID REFERENCES stored_files(id) ON DELETE SET NULL,
  print_company BOOLEAN NOT NULL DEFAULT true,
  print_logo BOOLEAN NOT NULL DEFAULT true,
  bank_mode TEXT NOT NULL DEFAULT 'default' CHECK (bank_mode IN ('none', 'default', 'all', 'chosen')),
  bank_account_ids UUID[] NOT NULL DEFAULT '{}',
  print_stamp BOOLEAN NOT NULL DEFAULT true,
  print_signature BOOLEAN NOT NULL DEFAULT true,
  print_qr BOOLEAN NOT NULL DEFAULT false,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX document_templates_name ON document_templates (tenant_id, record_type, lower(btrim(name)));
ALTER TABLE document_templates ENABLE ROW LEVEL SECURITY;
CREATE POLICY document_templates_tenant ON document_templates FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY document_templates_ins ON document_templates AS RESTRICTIVE FOR INSERT WITH CHECK (crm_right('crm_settings'));
CREATE POLICY document_templates_upd ON document_templates AS RESTRICTIVE FOR UPDATE USING (crm_right('crm_settings')) WITH CHECK (crm_right('crm_settings'));
CREATE POLICY document_templates_del ON document_templates AS RESTRICTIVE FOR DELETE USING (crm_right('crm_settings'));
GRANT SELECT, INSERT, UPDATE, DELETE ON document_templates TO crm_app;

CREATE TABLE documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id UUID REFERENCES deals(id) ON DELETE CASCADE,
  invoice_id UUID REFERENCES invoices(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 160),
  template_key TEXT NOT NULL CHECK (length(template_key) <= 60),
  template_name TEXT NOT NULL CHECK (length(template_name) <= 100),
  content TEXT NOT NULL DEFAULT '' CHECK (length(content) <= 40000),
  snapshot JSONB NOT NULL DEFAULT '{}',
  pdf_file_id UUID REFERENCES stored_files(id) ON DELETE SET NULL,
  docx_file_id UUID REFERENCES stored_files(id) ON DELETE SET NULL,
  public_token TEXT UNIQUE CHECK (public_token IS NULL OR public_token ~ '^[A-Za-z0-9_-]{32,64}$'),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(deal_id, invoice_id) = 1)
);
CREATE INDEX documents_deal ON documents (deal_id, created_at DESC) WHERE deal_id IS NOT NULL;
CREATE INDEX documents_invoice ON documents (invoice_id, created_at DESC) WHERE invoice_id IS NOT NULL;
ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
CREATE POLICY documents_tenant ON documents FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY documents_parent ON documents AS RESTRICTIVE FOR ALL
  USING (CASE WHEN deal_id IS NOT NULL THEN EXISTS (SELECT 1 FROM deals p WHERE p.id = deal_id) ELSE EXISTS (SELECT 1 FROM invoices p WHERE p.id = invoice_id) END)
  WITH CHECK (CASE WHEN deal_id IS NOT NULL THEN EXISTS (SELECT 1 FROM deals p WHERE p.id = deal_id) ELSE EXISTS (SELECT 1 FROM invoices p WHERE p.id = invoice_id) END);
GRANT SELECT, INSERT, UPDATE, DELETE ON documents TO crm_app;

-- A deleted document (or a purged record's documents) takes its files with it.
CREATE OR REPLACE FUNCTION documents_delete_files() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  DELETE FROM stored_files WHERE tenant_id = OLD.tenant_id AND id IN (OLD.pdf_file_id, OLD.docx_file_id);
  RETURN NULL;
END $$;
CREATE TRIGGER documents_files_cleanup AFTER DELETE ON documents FOR EACH ROW EXECUTE FUNCTION documents_delete_files();

-- The public link: no sign-in, so no company in the session. The token is the only key; a document of a deleted record is not served.
CREATE OR REPLACE FUNCTION public_document_file(p_token TEXT)
RETURNS TABLE (out_name TEXT, out_content_type TEXT, out_data BYTEA)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT d.name, f.content_type, f.data
    FROM documents d
    JOIN stored_files f ON f.id = d.pdf_file_id AND f.tenant_id = d.tenant_id
   WHERE d.public_token = p_token
     AND p_token ~ '^[A-Za-z0-9_-]{32,64}$'
     AND ((d.deal_id IS NOT NULL AND EXISTS (SELECT 1 FROM deals x WHERE x.id = d.deal_id AND x.deleted_at IS NULL))
       OR (d.invoice_id IS NOT NULL AND EXISTS (SELECT 1 FROM invoices x WHERE x.id = d.invoice_id AND x.deleted_at IS NULL)))
$$;
REVOKE ALL ON FUNCTION public_document_file(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_document_file(TEXT) TO crm_app;
