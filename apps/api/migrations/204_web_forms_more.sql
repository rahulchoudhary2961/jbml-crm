-- Web forms, the rest of Bitrix24's CRM forms (CRM-01): a form that makes only the client, or an item of one of the company's own record
-- types; a pipeline for its deals; the client's active deal instead of a new one; a title with personal tags; a message for a failed send;
-- a pause before a redirect; a Google Analytics measurement ID; more of its look; and personal links. Every new setting starts at what a
-- form does today, so forms made earlier look and work as before.
ALTER TABLE lead_forms DROP CONSTRAINT IF EXISTS lead_forms_target_check;
ALTER TABLE lead_forms
  ADD CONSTRAINT lead_forms_target_check CHECK (target IN ('lead', 'deal', 'quote', 'client', 'item')),
  -- For target 'item'. When the record type is deleted the form stays, closed to visitors until another is chosen.
  ADD COLUMN record_type_id UUID REFERENCES crm_record_types(id) ON DELETE SET NULL,
  -- For target 'deal': where new deals go. NULL is the default pipeline.
  ADD COLUMN pipeline_id UUID REFERENCES pipelines(id) ON DELETE SET NULL,
  ADD COLUMN use_active_deal BOOLEAN NOT NULL DEFAULT false,
  -- NULL is the company's name.
  ADD COLUMN title TEXT CHECK (length(title) <= 200),
  ADD COLUMN fail_message TEXT CHECK (length(fail_message) <= 1000),
  ADD COLUMN redirect_delay INTEGER NOT NULL DEFAULT 0 CHECK (redirect_delay BETWEEN 0 AND 60),
  -- Only ever a measurement ID, never a script.
  ADD COLUMN analytics_id TEXT CHECK (analytics_id ~ '^G-[A-Z0-9]{4,15}$'),
  ADD COLUMN field_style TEXT NOT NULL DEFAULT 'standard' CHECK (field_style IN ('standard', 'modern')),
  ADD COLUMN shadow BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN border_sides TEXT[] NOT NULL DEFAULT '{top,right,bottom,left}' CHECK (border_sides <@ ARRAY['top', 'right', 'bottom', 'left']),
  ADD COLUMN page_color TEXT CHECK (page_color ~ '^#[0-9A-Fa-f]{6}$');

-- A personal link: one form for one client, for 14 days. Only a fingerprint of its secret is kept, so the table cannot be used to open one.
CREATE TABLE form_personal_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  form_id UUID NOT NULL REFERENCES lead_forms(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  deal_id UUID REFERENCES deals(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '14 days'
);
CREATE INDEX form_personal_links_expiry ON form_personal_links (tenant_id, expires_at);
ALTER TABLE form_personal_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE form_personal_links FORCE ROW LEVEL SECURITY;
CREATE POLICY form_personal_links_tenant ON form_personal_links FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, DELETE ON form_personal_links TO crm_app;
