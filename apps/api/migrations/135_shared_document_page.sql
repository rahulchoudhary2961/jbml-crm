-- The page of a shared document (CRM-40), /d/<token> in the web app: what it shows around the PDF. No sign-in, so no company in the session:
-- the token is the only key, as for the PDF itself (public_document_file, 080, which every older link keeps using as it is).
--
-- * public_document_page: the document's name, the company's name, and whether the company has a logo. Nothing about the customer, the
--   record or a person.
-- * public_document_logo: that logo.
-- Both answer exactly when the PDF is served: the link is on, the PDF is there, and the record is not in the recycle bin.

CREATE OR REPLACE FUNCTION public_document_page(p_token TEXT)
RETURNS TABLE (out_name TEXT, out_company TEXT, out_has_logo BOOLEAN)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT d.name, t.name,
         EXISTS (SELECT 1 FROM company_document_assets a JOIN stored_files l ON l.id = a.logo_file_id AND l.tenant_id = a.tenant_id WHERE a.tenant_id = d.tenant_id)
    FROM documents d
    JOIN tenants t ON t.id = d.tenant_id
    JOIN stored_files f ON f.id = d.pdf_file_id AND f.tenant_id = d.tenant_id
   WHERE d.public_token = p_token
     AND p_token ~ '^[A-Za-z0-9_-]{32,64}$'
     AND ((d.deal_id IS NOT NULL AND EXISTS (SELECT 1 FROM deals x WHERE x.id = d.deal_id AND x.deleted_at IS NULL))
       OR (d.invoice_id IS NOT NULL AND EXISTS (SELECT 1 FROM invoices x WHERE x.id = d.invoice_id AND x.deleted_at IS NULL)))
$$;
REVOKE ALL ON FUNCTION public_document_page(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_document_page(TEXT) TO crm_app;

CREATE OR REPLACE FUNCTION public_document_logo(p_token TEXT)
RETURNS TABLE (out_content_type TEXT, out_data BYTEA)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT l.content_type, l.data
    FROM documents d
    JOIN company_document_assets a ON a.tenant_id = d.tenant_id
    JOIN stored_files l ON l.id = a.logo_file_id AND l.tenant_id = d.tenant_id
   WHERE d.public_token = p_token AND EXISTS (SELECT 1 FROM public_document_page(p_token))
$$;
REVOKE ALL ON FUNCTION public_document_logo(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_document_logo(TEXT) TO crm_app;
