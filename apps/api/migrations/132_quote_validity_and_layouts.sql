-- Quotes and invoices, two additions.
--
-- * How long a new quote is valid (CRM-39): a company setting in days. A quote made without a "valid until" date gets its own date plus
--   this many days, whoever or whatever made it. Empty means no date, which is how it was. The setting is read when a quote is made, so
--   quotes that are already there keep the date they have.
-- * Form layouts for quotes and invoices (ADM-13), beside leads, deals, contacts, companies and a company's own record types.

ALTER TABLE crm_settings ADD COLUMN IF NOT EXISTS quote_valid_days INTEGER;
ALTER TABLE crm_settings DROP CONSTRAINT IF EXISTS crm_settings_quote_valid_days_check;
ALTER TABLE crm_settings ADD CONSTRAINT crm_settings_quote_valid_days_check
  CHECK (quote_valid_days IS NULL OR quote_valid_days BETWEEN 1 AND 365);

ALTER TABLE form_layouts DROP CONSTRAINT IF EXISTS form_layouts_entity_check;
ALTER TABLE form_layouts ADD CONSTRAINT form_layouts_entity_check
  CHECK (entity IN ('lead', 'deal', 'contact', 'company', 'quote', 'invoice') OR entity ~ '^type:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
