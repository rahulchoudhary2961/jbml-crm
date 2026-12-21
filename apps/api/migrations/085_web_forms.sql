-- CRM forms, fully (CRM-01, phase 5). A form now chooses what it creates, which fields it asks, how it treats duplicates, who gets the
-- new record, what the visitor sees afterwards and how it looks. Old forms keep working exactly as before: "legacy" stays true until
-- someone saves the form in the new builder, and a legacy form is still sent through public_form_submit.
ALTER TABLE lead_forms
  ADD COLUMN IF NOT EXISTS legacy BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS target TEXT NOT NULL DEFAULT 'lead' CHECK (target IN ('lead', 'deal', 'quote')),
  ADD COLUMN IF NOT EXISTS fields JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS duplicate_mode TEXT NOT NULL DEFAULT 'settings' CHECK (duplicate_mode IN ('settings', 'allow', 'replace', 'merge', 'open_deal')),
  ADD COLUMN IF NOT EXISTS consent_required BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS consent_text TEXT,
  ADD COLUMN IF NOT EXISTS consent_version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS hidden_names TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS queue UUID[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS queue_cursor INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS after_action TEXT NOT NULL DEFAULT 'message' CHECK (after_action IN ('message', 'redirect', 'reset')),
  ADD COLUMN IF NOT EXISTS redirect_url TEXT,
  ADD COLUMN IF NOT EXISTS recaptcha_site_key TEXT,
  ADD COLUMN IF NOT EXISTS language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'hi')),
  ADD COLUMN IF NOT EXISTS show_powered_by BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS theme TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark')),
  ADD COLUMN IF NOT EXISTS accent TEXT NOT NULL DEFAULT 'blue' CHECK (accent ~ '^(blue|green|orange|red|purple|slate|#[0-9A-Fa-f]{6})$'),
  ADD COLUMN IF NOT EXISTS intro TEXT,
  ADD COLUMN IF NOT EXISTS button_text TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- The four classic fields of today's form, as the new builder shows them.
UPDATE lead_forms SET fields = '[
  {"key":"lead.name","label":"Your name","required":true,"multiple":false,"default":"","hint":"","show":null},
  {"key":"lead.phones","label":"Mobile number","required":false,"multiple":false,"default":"","hint":"98765 43210","show":null},
  {"key":"lead.emails","label":"Email","required":false,"multiple":false,"default":"","hint":"","show":null},
  {"key":"lead.notes","label":"How can we help?","required":false,"multiple":false,"default":"","hint":"","show":null}
]'::jsonb WHERE fields = '[]'::jsonb;

-- Every submission, whole: what was asked, what was answered, the consent shown, the campaign tags, and the record it touched.
CREATE TABLE IF NOT EXISTS form_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  form_id UUID REFERENCES lead_forms(id) ON DELETE SET NULL,
  form_name TEXT NOT NULL,
  record_type TEXT NOT NULL,
  record_id UUID,
  outcome TEXT NOT NULL,
  answers JSONB NOT NULL DEFAULT '[]',
  hidden JSONB NOT NULL DEFAULT '{}',
  consent JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS form_submissions_form ON form_submissions (tenant_id, form_id, created_at DESC);
ALTER TABLE form_submissions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS form_submissions_tenant ON form_submissions;
CREATE POLICY form_submissions_tenant ON form_submissions FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, DELETE ON form_submissions TO crm_app;

-- "Away until" per person: the form queue skips anyone away today (IST). Set on the form's queue screen.
CREATE TABLE IF NOT EXISTS member_away (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  away_until DATE NOT NULL,
  PRIMARY KEY (tenant_id, user_id)
);
ALTER TABLE member_away ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS member_away_tenant ON member_away;
CREATE POLICY member_away_tenant ON member_away FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON member_away TO crm_app;

-- The only way in for a visitor: one form by its key, with its company. The caller then works under that company's own context.
CREATE OR REPLACE FUNCTION public_form_config(p_key TEXT)
RETURNS TABLE (tenant_id UUID, company TEXT, form JSONB)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT f.tenant_id, t.name, to_jsonb(f) FROM lead_forms f JOIN tenants t ON t.id = f.tenant_id WHERE f.key = p_key;
$$;
REVOKE ALL ON FUNCTION public_form_config(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_form_config(TEXT) TO crm_app;
