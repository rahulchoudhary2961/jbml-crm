-- Deal permissions per pipeline (CRM-36, the phase 2 gap).
--
-- A role's deal permissions (crm_role_permissions, entity 'deal') apply to every pipeline. A role can now override one action for one
-- pipeline: "may read all deals in Sales, only its own in Renewals, none in Partners". Where a role has no override, its general deal
-- level applies. A person with several roles gets the highest level any of them gives for that pipeline, as before.
--
-- crm_deal_levels(action) works the level out for every pipeline once per statement; the deal policies ask it through uncorrelated
-- IN lists, so a list of 10,000 deals costs three small lookups, not one per row.

CREATE TABLE crm_role_pipeline_permissions (
  role_id UUID NOT NULL REFERENCES crm_roles(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  pipeline_id UUID NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('read', 'add', 'edit', 'delete', 'export', 'import')),
  level TEXT NOT NULL CHECK (level IN ('none', 'own', 'shared', 'all')),
  PRIMARY KEY (role_id, pipeline_id, action)
);
CREATE INDEX crm_role_pipeline_permissions_pipeline ON crm_role_pipeline_permissions (pipeline_id);
ALTER TABLE crm_role_pipeline_permissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_role_pipeline_permissions_tenant ON crm_role_pipeline_permissions FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON crm_role_pipeline_permissions TO crm_app;

-- The level the signed-in person has for an action on deals, for each pipeline of the company. A pipeline missing from the result is "none".
CREATE OR REPLACE FUNCTION crm_deal_levels(p_action TEXT) RETURNS TABLE (pipeline_id UUID, level TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_user UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_role TEXT;
BEGIN
  IF v_tenant IS NULL THEN RETURN; END IF;
  IF current_setting('app.system', true) = 'on' THEN
    RETURN QUERY SELECT p.id, 'all'::text FROM pipelines p WHERE p.tenant_id = v_tenant;
    RETURN;
  END IF;
  IF v_user IS NULL THEN RETURN; END IF;
  SELECT m.role INTO v_role FROM memberships m WHERE m.tenant_id = v_tenant AND m.user_id = v_user AND m.status = 'active';
  IF v_role IS NULL THEN RETURN; END IF;
  IF v_role IN ('owner', 'admin') THEN
    RETURN QUERY SELECT p.id, 'all'::text FROM pipelines p WHERE p.tenant_id = v_tenant;
    RETURN;
  END IF;
  RETURN QUERY
  SELECT p.id,
         CASE max(CASE COALESCE(o.level, b.level) WHEN 'all' THEN 3 WHEN 'shared' THEN 2 WHEN 'own' THEN 1 ELSE 0 END)
           WHEN 3 THEN 'all' WHEN 2 THEN 'shared' WHEN 1 THEN 'own' ELSE 'none' END
    FROM pipelines p
   CROSS JOIN (
           SELECT mm.role_id FROM crm_role_members mm WHERE mm.tenant_id = v_tenant AND mm.user_id = v_user
           UNION
           SELECT r.id FROM crm_roles r WHERE r.tenant_id = v_tenant AND r.is_default
              AND NOT EXISTS (SELECT 1 FROM crm_role_members x WHERE x.tenant_id = v_tenant AND x.user_id = v_user)
         ) my(role_id)
    LEFT JOIN crm_role_permissions b ON b.role_id = my.role_id AND b.entity = 'deal' AND b.action = p_action
    LEFT JOIN crm_role_pipeline_permissions o ON o.role_id = my.role_id AND o.pipeline_id = p.id AND o.action = p_action
   WHERE p.tenant_id = v_tenant
   GROUP BY p.id;
END;
$$;
REVOKE ALL ON FUNCTION crm_deal_levels(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_deal_levels(TEXT) TO crm_app;

-- Whether a person can do anything with deals at all: the best of the general level and every pipeline's own. The services use this as a
-- first gate ("may this person add deals?"); the row policies below decide pipeline by pipeline.
CREATE OR REPLACE FUNCTION crm_level(p_entity TEXT, p_action TEXT) RETURNS TEXT
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_user UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_role TEXT;
  v_best INTEGER;
  v_over INTEGER;
BEGIN
  IF current_setting('app.system', true) = 'on' THEN RETURN 'all'; END IF;
  IF v_tenant IS NULL OR v_user IS NULL THEN RETURN 'none'; END IF;
  SELECT role INTO v_role FROM memberships WHERE tenant_id = v_tenant AND user_id = v_user AND status = 'active';
  IF v_role IS NULL THEN RETURN 'none'; END IF;
  IF v_role IN ('owner', 'admin') THEN RETURN 'all'; END IF;
  SELECT max(CASE p.level WHEN 'all' THEN 3 WHEN 'shared' THEN 2 WHEN 'own' THEN 1 ELSE 0 END) INTO v_best
  FROM crm_role_permissions p
  WHERE p.tenant_id = v_tenant AND p.entity = p_entity AND p.action = p_action
    AND p.role_id IN (
      SELECT mm.role_id FROM crm_role_members mm WHERE mm.tenant_id = v_tenant AND mm.user_id = v_user
      UNION
      SELECT r.id FROM crm_roles r WHERE r.tenant_id = v_tenant AND r.is_default
        AND NOT EXISTS (SELECT 1 FROM crm_role_members x WHERE x.tenant_id = v_tenant AND x.user_id = v_user)
    );
  IF p_entity = 'deal' THEN
    SELECT max(CASE o.level WHEN 'all' THEN 3 WHEN 'shared' THEN 2 WHEN 'own' THEN 1 ELSE 0 END) INTO v_over
    FROM crm_role_pipeline_permissions o
    WHERE o.tenant_id = v_tenant AND o.action = p_action
      AND o.role_id IN (
        SELECT mm.role_id FROM crm_role_members mm WHERE mm.tenant_id = v_tenant AND mm.user_id = v_user
        UNION
        SELECT r.id FROM crm_roles r WHERE r.tenant_id = v_tenant AND r.is_default
          AND NOT EXISTS (SELECT 1 FROM crm_role_members x WHERE x.tenant_id = v_tenant AND x.user_id = v_user)
      );
    v_best := GREATEST(COALESCE(v_best, 0), COALESCE(v_over, 0));
  END IF;
  RETURN CASE v_best WHEN 3 THEN 'all' WHEN 2 THEN 'shared' WHEN 1 THEN 'own' ELSE 'none' END;
END;
$$;

-- The deal policies, pipeline by pipeline. Three uncorrelated lookups (all, shared, own), each worked out once per statement.
DROP POLICY deals_scope_read ON deals;
DROP POLICY deals_scope_edit ON deals;
DROP POLICY deals_scope_delete ON deals;
DROP POLICY deals_scope_add ON deals;
CREATE POLICY deals_scope_read ON deals AS RESTRICTIVE FOR SELECT USING (
  CASE WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('read') l WHERE l.level = 'all') THEN true
       WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('read') l WHERE l.level = 'shared') THEN (owner_id = crm_uid() OR visible_to_all)
       WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('read') l WHERE l.level = 'own') THEN owner_id = crm_uid()
       ELSE false END);
CREATE POLICY deals_scope_edit ON deals AS RESTRICTIVE FOR UPDATE USING (
  CASE WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'all') THEN true
       WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'shared') THEN (owner_id = crm_uid() OR visible_to_all)
       WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'own') THEN owner_id = crm_uid()
       ELSE false END) WITH CHECK (true);
CREATE POLICY deals_scope_delete ON deals AS RESTRICTIVE FOR DELETE USING (
  CASE WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('delete') l WHERE l.level = 'all') THEN true
       WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('delete') l WHERE l.level = 'shared') THEN (owner_id = crm_uid() OR visible_to_all)
       WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('delete') l WHERE l.level = 'own') THEN owner_id = crm_uid()
       ELSE false END);
CREATE POLICY deals_scope_add ON deals AS RESTRICTIVE FOR INSERT WITH CHECK (
  pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('add') l WHERE l.level <> 'none'));

-- Moving a deal to the recycle bin checks the delete level of the deal's own pipeline.
CREATE OR REPLACE FUNCTION crm_guard_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_entity TEXT;
  v_level TEXT;
  v_ok BOOLEAN;
BEGIN
  IF NEW.deleted_at IS NULL OR OLD.deleted_at IS NOT NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'leads' THEN v_entity := 'lead';
  ELSIF TG_TABLE_NAME = 'deals' THEN v_entity := 'deal';
  ELSIF TG_TABLE_NAME = 'contacts' THEN v_entity := 'contact';
  ELSIF TG_TABLE_NAME = 'companies' THEN v_entity := 'company';
  ELSE v_entity := CASE WHEN to_jsonb(NEW) ->> 'invoice_type' = 'quote' THEN 'quote' ELSE 'invoice' END;
  END IF;
  IF v_entity = 'deal' THEN
    SELECT l.level INTO v_level FROM crm_deal_levels('delete') l WHERE l.pipeline_id = OLD.pipeline_id;
    v_level := COALESCE(v_level, 'none');
  ELSE
    v_level := crm_level(v_entity, 'delete');
  END IF;
  v_ok := CASE v_level
    WHEN 'all' THEN true
    WHEN 'shared' THEN OLD.owner_id = crm_uid() OR OLD.visible_to_all
    WHEN 'own' THEN OLD.owner_id = crm_uid()
    ELSE false END;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'You do not have permission to delete this' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

-- Recurring deal templates (CRM-37) follow the pipeline they create deals in. On a new database their table comes later (055), and
-- 057 gives it these rules.
DO $recurring$
BEGIN
IF to_regclass('public.deal_recurring') IS NOT NULL THEN
  DROP POLICY deal_recurring_scope_read ON deal_recurring;
  DROP POLICY deal_recurring_scope_edit ON deal_recurring;
  DROP POLICY deal_recurring_scope_add ON deal_recurring;
  CREATE POLICY deal_recurring_scope_read ON deal_recurring AS RESTRICTIVE FOR SELECT USING (
    CASE WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('read') l WHERE l.level IN ('all', 'shared')) THEN true
         WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('read') l WHERE l.level = 'own') THEN owner_id = crm_uid()
         ELSE false END);
  CREATE POLICY deal_recurring_scope_edit ON deal_recurring AS RESTRICTIVE FOR UPDATE USING (
    CASE WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level IN ('all', 'shared')) THEN true
         WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'own') THEN owner_id = crm_uid()
         ELSE false END) WITH CHECK (true);
  CREATE POLICY deal_recurring_scope_add ON deal_recurring AS RESTRICTIVE FOR INSERT WITH CHECK (
    pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('add') l WHERE l.level <> 'none'));
END IF;
END
$recurring$;
