-- What each test run of a pipeline's rules said (CRM-44, test mode): kept so it can be opened again, compared and renamed. A test still
-- changes nothing on the deal; this is only its log.
CREATE TABLE automation_test_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  pipeline_id UUID REFERENCES pipelines(id) ON DELETE SET NULL,
  pipeline_name TEXT NOT NULL,
  -- No foreign key: the log outlives the deal. Its words are shown only to people who may see the deal, or who ran the test.
  deal_id UUID NOT NULL,
  deal_name TEXT NOT NULL,
  steps JSONB NOT NULL CHECK (jsonb_typeof(steps) = 'array'),
  errors INTEGER NOT NULL DEFAULT 0,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX automation_test_logs_recent ON automation_test_logs (tenant_id, created_at DESC);
ALTER TABLE automation_test_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_test_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY automation_test_logs_tenant ON automation_test_logs FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- Test mode is for people with the right to change CRM settings, and so are its logs.
CREATE POLICY automation_test_logs_right ON automation_test_logs AS RESTRICTIVE FOR ALL USING (crm_right('crm_settings')) WITH CHECK (crm_right('crm_settings'));
GRANT SELECT, INSERT, UPDATE, DELETE ON automation_test_logs TO crm_app;
