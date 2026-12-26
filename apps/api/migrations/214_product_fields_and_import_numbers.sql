-- Custom fields and form layouts for products (CRM-09, ADM-13), and the number a quote or an invoice had where it was imported from (CRM-34).

ALTER TABLE products ADD COLUMN IF NOT EXISTS custom JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS idx_products_custom ON products USING gin (custom);

-- The kinds of record these take are added to, not written anew: another migration may have added one of its own (140 adds tasks).
DO $$
DECLARE t TEXT; def TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['custom_fields', 'form_layouts', 'crm_named_layouts'] LOOP
    SELECT pg_get_constraintdef(oid) INTO STRICT def FROM pg_constraint WHERE conname = t || '_entity_check' AND conrelid = t::regclass;
    IF position('product' IN def) = 0 THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_entity_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (entity = %L OR %s)', t, t || '_entity_check', 'product', substr(def, 7));
    END IF;
  END LOOP;
END $$;

-- An imported document gets the company's next number, so the series stays consecutive (CRM-11); the number it had before is kept beside it,
-- and the same sheet brought in twice is recognised by it.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS import_number TEXT CHECK (length(import_number) BETWEEN 1 AND 60);
CREATE INDEX IF NOT EXISTS idx_invoices_import_number ON invoices (tenant_id, invoice_type, lower(import_number)) WHERE import_number IS NOT NULL;
