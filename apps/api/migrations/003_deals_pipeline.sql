-- Phase 2: Deals and Pipeline (CRM-06, CRM-07)
-- Multiple pipelines with custom stages, win probability, required fields per stage

-- Create pipelines table (can have multiple per tenant)
CREATE TABLE IF NOT EXISTS pipelines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  is_default BOOLEAN DEFAULT false,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Create pipeline stages (each pipeline has multiple stages)
CREATE TABLE IF NOT EXISTS pipeline_stages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pipeline_id UUID NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  required_fields JSONB DEFAULT '[]'::jsonb,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Create deals table
CREATE TABLE IF NOT EXISTS deals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  pipeline_id UUID NOT NULL REFERENCES pipelines(id),
  stage_id UUID REFERENCES pipeline_stages(id),
  name TEXT NOT NULL,
  description TEXT,
  value BIGINT, -- Amount in paise (₹1 = 100 paise)
  currency TEXT DEFAULT 'INR',
  win_probability INTEGER DEFAULT 0, -- 0-100
  expected_close_date DATE,
  owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
  contact_id UUID, -- Will reference contacts table later
  status TEXT NOT NULL DEFAULT 'open', -- open, won, lost
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  status_updated_at TIMESTAMP WITH TIME ZONE
);

-- Create deal activities log (every move is logged per CRM-06)
CREATE TABLE IF NOT EXISTS deal_activities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id UUID NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  activity_type TEXT NOT NULL, -- 'stage_change', 'value_change', 'owner_change', 'created', 'note'
  old_value TEXT,
  new_value TEXT,
  user_id UUID REFERENCES users(id),
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Enable RLS on all tables
ALTER TABLE pipelines ENABLE ROW LEVEL SECURITY;
ALTER TABLE pipeline_stages ENABLE ROW LEVEL SECURITY;
ALTER TABLE deals ENABLE ROW LEVEL SECURITY;
ALTER TABLE deal_activities ENABLE ROW LEVEL SECURITY;

-- RLS policies for pipelines
CREATE POLICY pipelines_tenant_isolation ON pipelines FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY pipelines_insert ON pipelines FOR INSERT
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY pipelines_update ON pipelines FOR UPDATE
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- RLS policies for pipeline_stages (inherits through pipeline_id)
CREATE POLICY pipeline_stages_tenant_isolation ON pipeline_stages FOR SELECT
  USING (pipeline_id IN (
    SELECT id FROM pipelines
    WHERE tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  ));

-- RLS policies for deals
CREATE POLICY deals_tenant_isolation ON deals FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY deals_insert ON deals FOR INSERT
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY deals_update ON deals FOR UPDATE
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY deals_delete ON deals FOR DELETE
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- RLS policies for deal_activities
CREATE POLICY deal_activities_tenant_isolation ON deal_activities FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY deal_activities_insert ON deal_activities FOR INSERT
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Create indexes for fast queries
CREATE INDEX IF NOT EXISTS pipelines_tenant_id ON pipelines (tenant_id);
CREATE INDEX IF NOT EXISTS pipelines_tenant_default ON pipelines (tenant_id, is_default);
CREATE INDEX IF NOT EXISTS pipeline_stages_pipeline_id ON pipeline_stages (pipeline_id, position);
CREATE INDEX IF NOT EXISTS deals_tenant_pipeline ON deals (tenant_id, pipeline_id);
CREATE INDEX IF NOT EXISTS deals_tenant_stage ON deals (tenant_id, stage_id);
CREATE INDEX IF NOT EXISTS deals_tenant_owner ON deals (tenant_id, owner_id);
CREATE INDEX IF NOT EXISTS deals_tenant_status ON deals (tenant_id, status);
CREATE INDEX IF NOT EXISTS deals_tenant_created ON deals (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS deal_activities_deal_id ON deal_activities (deal_id, created_at DESC);
CREATE INDEX IF NOT EXISTS deal_activities_tenant ON deal_activities (tenant_id, created_at DESC);

-- Create default pipeline for new tenants (this will be called from API during tenant creation)
-- For now, we'll insert it manually when needed

-- Grant permissions to crm_app role
GRANT SELECT, INSERT, UPDATE, DELETE ON pipelines TO crm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON pipeline_stages TO crm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON deals TO crm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON deal_activities TO crm_app;

-- Alter default privileges
ALTER DEFAULT PRIVILEGES FOR USER crm_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO crm_app;
