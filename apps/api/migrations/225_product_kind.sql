-- A product is goods or a service (CRM-09), and a document template can print only one of them (CRM-40).
ALTER TABLE products ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'goods' CHECK (kind IN ('goods', 'service'));
-- Every SAC, the code of a service, starts with 99; no HSN of goods does.
UPDATE products SET kind = 'service' WHERE hsn_sac_code LIKE '99%';

ALTER TABLE document_templates ADD COLUMN IF NOT EXISTS item_kind TEXT NOT NULL DEFAULT 'all' CHECK (item_kind IN ('all', 'goods', 'service'));
-- A tax invoice lists everything it bills.
ALTER TABLE document_templates ADD CONSTRAINT document_templates_item_kind_invoice CHECK (record_type <> 'invoice' OR item_kind = 'all');

-- What a line is: its product's kind, else what its code says. Someone who may not open the catalogue still gets the right answer,
-- and nothing else about the product.
CREATE OR REPLACE FUNCTION crm_line_kind(p_product UUID, p_code TEXT) RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT p.kind FROM products p WHERE p.id = p_product AND p.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid),
    CASE WHEN p_code LIKE '99%' THEN 'service' ELSE 'goods' END)
$$;
REVOKE ALL ON FUNCTION crm_line_kind(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_line_kind(UUID, TEXT) TO crm_app;
