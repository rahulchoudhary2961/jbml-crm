-- Saved views for the lead and deal lists (CRM-03): "Saved views keep their filters
-- and columns per person." A view belongs to one person in one company, so RLS checks
-- both app.tenant_id and app.user_id: nobody else, admins included, sees or edits it.

CREATE TABLE saved_views (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entity TEXT NOT NULL CHECK (entity IN ('leads', 'deals')),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  filters JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(filters) = 'object'),
  columns TEXT[] NOT NULL DEFAULT '{}',
  layout TEXT NOT NULL DEFAULT 'list' CHECK (layout IN ('list', 'board')),
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id, entity, name)
);
-- At most one view opens by default per person and list.
CREATE UNIQUE INDEX saved_views_one_default ON saved_views (tenant_id, user_id, entity) WHERE is_default;

ALTER TABLE saved_views ENABLE ROW LEVEL SECURITY;
CREATE POLICY saved_views_own ON saved_views FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
         AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
              AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON saved_views TO crm_app;
