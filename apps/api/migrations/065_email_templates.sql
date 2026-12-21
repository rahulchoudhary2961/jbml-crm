-- Email templates with merge fields (CRM-41).
--
-- * A template has a name, a subject, a plain-text body with {{merge_fields}}, the kind of record it is for ('any' fits all)
--   and a scope: 'personal' (only its author sees and changes it) or 'shared' (everyone sees it; the "CRM settings" right changes it).
-- * Both rules are enforced here, in row-level security, and not only in the screens: a personal template of someone else is not
--   a row the database will show, and a shared template cannot be written without the right.
-- * The work of the system (app.system = 'on', no person) sees every template, as it sees every record.
CREATE TABLE email_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  subject TEXT NOT NULL DEFAULT '' CHECK (length(subject) <= 200),
  body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 4000),
  record_type TEXT NOT NULL DEFAULT 'any' CHECK (record_type IN ('any', 'lead', 'deal', 'contact', 'company', 'quote', 'invoice')),
  scope TEXT NOT NULL DEFAULT 'personal' CHECK (scope IN ('personal', 'shared')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (subject <> '' OR body <> '')
);
CREATE UNIQUE INDEX email_templates_shared_name ON email_templates (tenant_id, lower(btrim(name))) WHERE scope = 'shared';
CREATE UNIQUE INDEX email_templates_personal_name ON email_templates (tenant_id, created_by, lower(btrim(name))) WHERE scope = 'personal';
CREATE INDEX email_templates_list ON email_templates (tenant_id, record_type);

ALTER TABLE email_templates ENABLE ROW LEVEL SECURITY;
CREATE POLICY email_templates_tenant ON email_templates FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Who sees a template: everyone sees shared ones; a personal one is its author's alone.
CREATE POLICY email_templates_read ON email_templates AS RESTRICTIVE FOR SELECT
  USING (current_setting('app.system', true) = 'on' OR scope = 'shared' OR created_by = crm_uid());

-- Who changes one: the author, for a personal template; a person with the "CRM settings" right, for a shared one.
CREATE POLICY email_templates_insert ON email_templates AS RESTRICTIVE FOR INSERT
  WITH CHECK ((scope = 'personal' AND created_by = crm_uid()) OR (scope = 'shared' AND crm_right('crm_settings')));
CREATE POLICY email_templates_update ON email_templates AS RESTRICTIVE FOR UPDATE
  USING ((scope = 'personal' AND created_by = crm_uid()) OR (scope = 'shared' AND crm_right('crm_settings')))
  WITH CHECK ((scope = 'personal' AND created_by = crm_uid()) OR (scope = 'shared' AND crm_right('crm_settings')));
CREATE POLICY email_templates_delete ON email_templates AS RESTRICTIVE FOR DELETE
  USING ((scope = 'personal' AND created_by = crm_uid()) OR (scope = 'shared' AND crm_right('crm_settings')));

GRANT SELECT, INSERT, UPDATE, DELETE ON email_templates TO crm_app;
