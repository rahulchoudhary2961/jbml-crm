-- The list of web forms (CRM-01): viewers and submissions by day, who last opened or closed a form, and reset of the counters.
ALTER TABLE lead_forms
  ADD COLUMN active_changed_at TIMESTAMPTZ,
  ADD COLUMN active_changed_by UUID REFERENCES users(id) ON DELETE SET NULL;

CREATE TABLE form_days (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  form_id UUID NOT NULL REFERENCES lead_forms(id) ON DELETE CASCADE,
  -- The day in India.
  day DATE NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  submissions INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (form_id, day)
);
ALTER TABLE form_days ENABLE ROW LEVEL SECURITY;
CREATE POLICY form_days_tenant ON form_days FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON form_days TO crm_app;
