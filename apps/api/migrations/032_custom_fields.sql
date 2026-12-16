-- Custom fields (ADM-13), after Bitrix24's "Custom fields in CRM": each company adds its own fields to leads,
-- deals, contacts, companies, quotes and invoices. A field's value lives in the record's `custom` column,
-- keyed by the field's stable code (never its label), so renaming a field loses nothing.

CREATE TABLE custom_fields (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  entity TEXT NOT NULL CHECK (entity IN ('lead', 'deal', 'contact', 'company', 'quote', 'invoice')),
  code TEXT NOT NULL CHECK (code ~ '^cf_[0-9a-f]{10}$'),
  label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 60),
  type TEXT NOT NULL CHECK (type IN ('text', 'number', 'money', 'date', 'datetime', 'boolean', 'list', 'multilist', 'person', 'record', 'address', 'url')),
  -- Choices of a list field: [{code, label}]. Codes stay when a choice is renamed.
  options JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(options) = 'array'),
  -- A link-to-record field says which kind of record it points to: {target: 'contact'}.
  config JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config) = 'object'),
  -- '*' means required on every save; otherwise the lead stage codes or deal stage ids it is required at.
  required_stages TEXT[] NOT NULL DEFAULT '{}',
  -- NULL means everyone; otherwise only these people can see and edit the field (the server hides it from the rest).
  visible_to UUID[],
  tooltip TEXT CHECK (tooltip IS NULL OR length(tooltip) <= 250),
  position INTEGER NOT NULL DEFAULT 0,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
CREATE UNIQUE INDEX custom_fields_tenant_entity_label ON custom_fields (tenant_id, entity, lower(label));
CREATE INDEX custom_fields_tenant_entity ON custom_fields (tenant_id, entity, position);
ALTER TABLE custom_fields ENABLE ROW LEVEL SECURITY;
CREATE POLICY custom_fields_tenant ON custom_fields FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON custom_fields TO crm_app;

ALTER TABLE leads ADD COLUMN IF NOT EXISTS custom JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(custom) = 'object');
ALTER TABLE deals ADD COLUMN IF NOT EXISTS custom JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(custom) = 'object');
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS custom JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(custom) = 'object');
ALTER TABLE companies ADD COLUMN IF NOT EXISTS custom JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(custom) = 'object');
-- Quotes and invoices share one table; a field belongs to one of the two kinds.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS custom JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(custom) = 'object');
