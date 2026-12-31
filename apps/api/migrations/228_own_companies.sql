-- Several own companies (CRM-11, SET-01): one account can sell as more than one business, each with its own GSTIN, state, bank accounts,
-- stamp and number series. The company profile (tenants) stays the main company; these are the further ones. A quote or invoice whose
-- own_company_id is empty was issued by the main company, so nothing that exists changes.
CREATE TABLE own_companies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  -- In the company's invoice numbers. Two characters keep "AB/2026-27/00001" within the 16 a GST invoice number may have.
  -- Q is what quotes of the main company start with.
  prefix TEXT NOT NULL CHECK (prefix ~ '^[A-Z0-9]{1,2}$' AND prefix <> 'Q'),
  gstin TEXT, state TEXT, address TEXT, phone TEXT, email TEXT, pan TEXT, bank_details TEXT, invoice_terms TEXT, upi_id TEXT,
  website TEXT CHECK (website IS NULL OR length(website) <= 200),
  is_active BOOLEAN NOT NULL DEFAULT true,
  logo_file_id UUID REFERENCES stored_files(id) ON DELETE SET NULL,
  stamp_file_id UUID REFERENCES stored_files(id) ON DELETE SET NULL,
  signature_file_id UUID REFERENCES stored_files(id) ON DELETE SET NULL,
  signatory TEXT CHECK (signatory IS NULL OR length(signatory) <= 120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX own_companies_prefix ON own_companies (tenant_id, prefix);
CREATE UNIQUE INDEX own_companies_name ON own_companies (tenant_id, lower(btrim(name)));
ALTER TABLE own_companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE own_companies FORCE ROW LEVEL SECURITY;
CREATE POLICY own_companies_tenant ON own_companies FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY own_companies_ins ON own_companies AS RESTRICTIVE FOR INSERT WITH CHECK ((SELECT crm_right('crm_settings')));
CREATE POLICY own_companies_upd ON own_companies AS RESTRICTIVE FOR UPDATE USING ((SELECT crm_right('crm_settings'))) WITH CHECK ((SELECT crm_right('crm_settings')));
CREATE POLICY own_companies_del ON own_companies AS RESTRICTIVE FOR DELETE USING ((SELECT crm_right('crm_settings')));
GRANT SELECT, INSERT, UPDATE, DELETE ON own_companies TO crm_app;

-- The seller of a new quote, invoice or deal document when nobody chooses; empty for the main company.
ALTER TABLE crm_settings ADD COLUMN default_seller_id UUID,
  ADD CONSTRAINT crm_settings_default_seller_fk FOREIGN KEY (tenant_id, default_seller_id) REFERENCES own_companies (tenant_id, id) ON DELETE SET NULL (default_seller_id);

-- An issued document keeps its seller: a company that has one cannot be deleted. The pair of keys keeps it within the account.
ALTER TABLE invoices ADD COLUMN own_company_id UUID,
  ADD CONSTRAINT invoices_own_company_fk FOREIGN KEY (tenant_id, own_company_id) REFERENCES own_companies (tenant_id, id);
CREATE INDEX invoices_own_company ON invoices (tenant_id, own_company_id) WHERE own_company_id IS NOT NULL;
-- A quote's number has both marks: "Q/AB/2026-27/00001".
ALTER TABLE invoices ALTER COLUMN invoice_number TYPE VARCHAR(24);
ALTER TABLE documents ADD COLUMN own_company_id UUID,
  ADD CONSTRAINT documents_own_company_fk FOREIGN KEY (tenant_id, own_company_id) REFERENCES own_companies (tenant_id, id);
CREATE INDEX documents_own_company ON documents (tenant_id, own_company_id) WHERE own_company_id IS NOT NULL;

-- Each company has its own bank accounts, one of them the default.
ALTER TABLE company_bank_accounts ADD COLUMN own_company_id UUID,
  ADD CONSTRAINT company_bank_accounts_own_company_fk FOREIGN KEY (tenant_id, own_company_id) REFERENCES own_companies (tenant_id, id) ON DELETE CASCADE;
DROP INDEX company_bank_accounts_default;
CREATE UNIQUE INDEX company_bank_accounts_default ON company_bank_accounts (tenant_id, COALESCE(own_company_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE is_default;

-- How many quotes, invoices and saved documents a company issued, also those this person may not see or that are in the recycle bin.
CREATE OR REPLACE FUNCTION own_company_uses(p_company UUID) RETURNS INTEGER
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT ((SELECT count(*) FROM invoices i WHERE i.tenant_id = x.t AND i.own_company_id = p_company)
        + (SELECT count(*) FROM documents d WHERE d.tenant_id = x.t AND d.own_company_id = p_company))::int
    FROM (SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid AS t) x
$$;
REVOKE ALL ON FUNCTION own_company_uses(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION own_company_uses(UUID) TO crm_app;

-- A shared document's page names the company that issued it, with its own logo or none.
CREATE OR REPLACE FUNCTION public_document_page(p_token text)
RETURNS TABLE(out_name text, out_company text, out_has_logo boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT d.name, COALESCE(o.name, t.name),
         EXISTS (SELECT 1 FROM stored_files l WHERE l.tenant_id = d.tenant_id AND l.id = CASE WHEN d.own_company_id IS NULL
                   THEN (SELECT a.logo_file_id FROM company_document_assets a WHERE a.tenant_id = d.tenant_id) ELSE o.logo_file_id END)
    FROM documents d
    JOIN tenants t ON t.id = d.tenant_id
    LEFT JOIN own_companies o ON o.id = d.own_company_id AND o.tenant_id = d.tenant_id
    JOIN stored_files f ON f.id = d.pdf_file_id AND f.tenant_id = d.tenant_id
   WHERE d.public_token = p_token
     AND p_token ~ '^[A-Za-z0-9_-]{32,64}$'
     AND ((d.deal_id IS NOT NULL AND EXISTS (SELECT 1 FROM deals x WHERE x.id = d.deal_id AND x.deleted_at IS NULL))
       OR (d.invoice_id IS NOT NULL AND EXISTS (SELECT 1 FROM invoices x WHERE x.id = d.invoice_id AND x.deleted_at IS NULL)))
$$;
CREATE OR REPLACE FUNCTION public_document_logo(p_token text)
RETURNS TABLE(out_content_type text, out_data bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT l.content_type, l.data
    FROM documents d
    LEFT JOIN own_companies o ON o.id = d.own_company_id AND o.tenant_id = d.tenant_id
    JOIN stored_files l ON l.tenant_id = d.tenant_id AND l.id = CASE WHEN d.own_company_id IS NULL
           THEN (SELECT a.logo_file_id FROM company_document_assets a WHERE a.tenant_id = d.tenant_id) ELSE o.logo_file_id END
   WHERE d.public_token = p_token AND EXISTS (SELECT 1 FROM public_document_page(p_token))
$$;
