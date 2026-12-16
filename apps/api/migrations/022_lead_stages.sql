-- Configurable lead stages (CRM-24), after Bitrix24's lead stages (crm-modules.md §2.6):
-- each company names its own stages, marks which ones mean "in work", "won" or "lost",
-- asks for a reason when a lead is lost, and can require fields before a lead enters a stage.
-- leads.status keeps holding a stable stage code, so web forms, import and older code that
-- write 'new' keep working.

CREATE TABLE lead_stages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL CHECK (code ~ '^[a-z0-9_]{1,40}$'),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
  position INTEGER NOT NULL,
  -- open: being worked. won: converted. lost: closed without a deal (needs a reason).
  semantic TEXT NOT NULL CHECK (semantic IN ('open', 'won', 'lost')),
  required_fields TEXT[] NOT NULL DEFAULT '{}',
  -- 'new' (first stage, where every new lead starts) and 'converted' (set only by converting) are fixed.
  is_system BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
CREATE UNIQUE INDEX lead_stages_tenant_name ON lead_stages (tenant_id, lower(name));
CREATE INDEX lead_stages_tenant_position ON lead_stages (tenant_id, position);

ALTER TABLE lead_stages ENABLE ROW LEVEL SECURITY;
CREATE POLICY lead_stages_tenant ON lead_stages FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON lead_stages TO crm_app;

-- The five stages every company has had so far, so nothing changes until someone edits them.
CREATE OR REPLACE FUNCTION seed_lead_stages(p_tenant_id UUID)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  INSERT INTO lead_stages (tenant_id, code, name, position, semantic, is_system)
  VALUES (p_tenant_id, 'new', 'New', 1, 'open', true),
         (p_tenant_id, 'contacted', 'Contacted', 2, 'open', false),
         (p_tenant_id, 'qualified', 'Qualified', 3, 'open', false),
         (p_tenant_id, 'unqualified', 'Not a fit', 4, 'lost', false),
         (p_tenant_id, 'converted', 'Converted', 5, 'won', true)
  ON CONFLICT (tenant_id, code) DO NOTHING;
$$;
REVOKE ALL ON FUNCTION seed_lead_stages(UUID) FROM PUBLIC;

-- A company gets its stages the moment it exists: sign-up, tests and onsite installs alike.
CREATE OR REPLACE FUNCTION tenants_seed_lead_stages() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM seed_lead_stages(NEW.id);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION tenants_seed_lead_stages() FROM PUBLIC;
CREATE TRIGGER tenants_lead_stages AFTER INSERT ON tenants
  FOR EACH ROW EXECUTE FUNCTION tenants_seed_lead_stages();

SELECT seed_lead_stages(id) FROM tenants;

-- A lead can only sit in a stage its company has; a stage with leads cannot be deleted.
ALTER TABLE leads ADD CONSTRAINT leads_stage_fk
  FOREIGN KEY (tenant_id, status) REFERENCES lead_stages (tenant_id, code);

-- Why a lead was lost, asked when it moves to a "lost" stage (CRM-24).
ALTER TABLE leads ADD COLUMN IF NOT EXISTS lost_reason TEXT CHECK (lost_reason IS NULL OR length(lost_reason) <= 500);
