-- Lead timeline (CRM-20), merging duplicate leads (CRM-22) and the indexes the
-- server-side lead list needs (CRM-03). Pattern taken from the Bitrix24 lead list
-- (crm-modules.md §2.6, §2.17, §11): every stage change, edit, note, merge and
-- conversion is kept on the lead, and the deal it becomes shows that history (CRM-05).

CREATE TABLE lead_activities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  activity_type TEXT NOT NULL
    CHECK (activity_type IN ('created', 'status_change', 'owner_change', 'updated', 'note', 'merged', 'converted')),
  old_value TEXT,
  new_value TEXT,
  body TEXT CHECK (body IS NULL OR length(body) <= 5000),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX lead_activities_lead ON lead_activities (tenant_id, lead_id, created_at DESC);

ALTER TABLE lead_activities ENABLE ROW LEVEL SECURITY;
CREATE POLICY lead_activities_tenant ON lead_activities FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- History is never edited. Only lead_id can change, so a merge can move it to the kept lead (CRM-22);
-- deleting a lead removes its history through the cascade.
GRANT SELECT, INSERT, DELETE ON lead_activities TO crm_app;
GRANT UPDATE (lead_id) ON lead_activities TO crm_app;

-- Every existing lead starts its timeline with when it came in.
INSERT INTO lead_activities (tenant_id, lead_id, activity_type, new_value, created_at)
SELECT tenant_id, id, 'created', source, created_at FROM leads;

-- To-do counters on the lead list look up open tasks by the record they belong to (CRM-21).
-- The lead indexes for phone, email, GSTIN, owner, status and created_at exist since 002 and 013.
CREATE INDEX IF NOT EXISTS tasks_tenant_related_open ON tasks (tenant_id, related_type, related_id) WHERE status <> 'done';
