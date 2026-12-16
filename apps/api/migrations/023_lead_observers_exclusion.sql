-- Observers on a lead (CRM-25) and a "do not contact" flag (CRM-26), after Bitrix24's group actions
-- "observers" and "exclusion" (crm-modules.md §2.3, §2.5).

-- People who follow a lead without owning it. They are told when it changes stage.
CREATE TABLE lead_observers (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (lead_id, user_id)
);
CREATE INDEX lead_observers_user ON lead_observers (tenant_id, user_id);
ALTER TABLE lead_observers ENABLE ROW LEVEL SECURITY;
CREATE POLICY lead_observers_tenant ON lead_observers FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, DELETE ON lead_observers TO crm_app;

-- "Do not contact": set when someone asked not to be contacted or the lead is spam. Campaigns and call
-- lists must leave these leads out (CRM-16: people who opted out never receive a campaign).
ALTER TABLE leads ADD COLUMN IF NOT EXISTS excluded_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS leads_tenant_excluded ON leads (tenant_id) WHERE excluded_at IS NOT NULL;
