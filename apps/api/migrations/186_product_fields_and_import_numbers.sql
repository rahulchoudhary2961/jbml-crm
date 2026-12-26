-- Custom fields and form layouts for products (CRM-09, ADM-13), and the number a quote or an invoice had where it was imported from (CRM-34).

ALTER TABLE products ADD COLUMN IF NOT EXISTS custom JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS idx_products_custom ON products USING gin (custom);

ALTER TABLE custom_fields DROP CONSTRAINT IF EXISTS custom_fields_entity_check;
ALTER TABLE custom_fields ADD CONSTRAINT custom_fields_entity_check
  CHECK (entity ~ '^(lead|deal|contact|company|quote|invoice|product|type:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$');
ALTER TABLE form_layouts DROP CONSTRAINT IF EXISTS form_layouts_entity_check;
ALTER TABLE form_layouts ADD CONSTRAINT form_layouts_entity_check
  CHECK (entity ~ '^((boxes:)?(lead|deal|contact|company|quote|invoice|type:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})|product)$');
ALTER TABLE crm_named_layouts DROP CONSTRAINT IF EXISTS crm_named_layouts_entity_check;
ALTER TABLE crm_named_layouts ADD CONSTRAINT crm_named_layouts_entity_check
  CHECK (entity ~ '^(lead|deal|contact|company|quote|invoice|product|type:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$');

-- An imported document gets the company's next number, so the series stays consecutive (CRM-11); the number it had before is kept beside it,
-- and the same sheet brought in twice is recognised by it.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS import_number TEXT CHECK (length(import_number) BETWEEN 1 AND 60);
CREATE INDEX IF NOT EXISTS idx_invoices_import_number ON invoices (tenant_id, invoice_type, lower(import_number)) WHERE import_number IS NOT NULL;
