-- Roles and permissions for CRM (ADM-05).
--
-- Company roles stay owner / admin / member (memberships.role). The owner and admins always reach everything.
-- Everyone else gets their access from CRM roles: for each kind of record (lead, deal, contact, company, quote,
-- invoice) a role sets a level for read, add, edit, delete, export and import:
--   none    nothing
--   own     records the person is responsible for (owner_id)
--   shared  their own plus records marked "visible to everyone"
--   all     every record
-- A person may hold several roles; the highest level of each action applies. A member with no role gets the
-- company's default role. Roles are read live (no cache), so a change applies at once.
--
-- Read, edit and delete scope are enforced here, by RESTRICTIVE row-level security policies, like the recycle bin:
-- every list, count, search, board, export and report already goes through these tables, so none of them can miss
-- a rule. Departments (ADM-07) do not exist yet, so there is no department level; it will slot in between own and all.
--
-- Who is "the person": app.user_id. When a request has no signed-in person (the public web form, timers, the
-- assignment engine) the API sets app.system = 'on' and everything is reachable. With neither, nothing is.

CREATE TABLE crm_roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  system_key TEXT CHECK (system_key IN ('administrator', 'sales_manager', 'employee')),
  is_default BOOLEAN NOT NULL DEFAULT false,
  -- yes-or-no rights that are not about records: settings, stage totals
  rights JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX crm_roles_name ON crm_roles (tenant_id, lower(name));
CREATE UNIQUE INDEX crm_roles_system ON crm_roles (tenant_id, system_key) WHERE system_key IS NOT NULL;
CREATE UNIQUE INDEX crm_roles_one_default ON crm_roles (tenant_id) WHERE is_default;

CREATE TABLE crm_role_permissions (
  role_id UUID NOT NULL REFERENCES crm_roles(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  entity TEXT NOT NULL CHECK (entity IN ('lead', 'deal', 'contact', 'company', 'quote', 'invoice')),
  action TEXT NOT NULL CHECK (action IN ('read', 'add', 'edit', 'delete', 'export', 'import')),
  level TEXT NOT NULL CHECK (level IN ('none', 'own', 'shared', 'all')),
  PRIMARY KEY (role_id, entity, action)
);

CREATE TABLE crm_role_members (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES crm_roles(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, role_id)
);
CREATE INDEX crm_role_members_role ON crm_role_members (role_id);
CREATE INDEX crm_role_members_tenant_user ON crm_role_members (tenant_id, user_id);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['crm_roles', 'crm_role_permissions', 'crm_role_members'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON %I FOR ALL
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t || '_tenant', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO crm_app', t);
  END LOOP;
END $$;

-- The responsible person for contacts and companies: "own" needs something to compare with. New records belong to
-- whoever creates them; records that exist today belong to the company's owner.
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES users(id) ON DELETE SET NULL;
UPDATE contacts c SET owner_id = (SELECT m.user_id FROM memberships m WHERE m.tenant_id = c.tenant_id AND m.role = 'owner' ORDER BY m.created_at LIMIT 1) WHERE owner_id IS NULL;
UPDATE companies c SET owner_id = (SELECT m.user_id FROM memberships m WHERE m.tenant_id = c.tenant_id AND m.role = 'owner' ORDER BY m.created_at LIMIT 1) WHERE owner_id IS NULL;
CREATE INDEX IF NOT EXISTS contacts_tenant_owner ON contacts (tenant_id, owner_id);
CREATE INDEX IF NOT EXISTS companies_tenant_owner ON companies (tenant_id, owner_id);
CREATE INDEX IF NOT EXISTS invoices_tenant_owner ON invoices (tenant_id, owner_id);

-- "Visible to everyone" already exists on leads and contacts (default yes); the other record types get it too.
ALTER TABLE deals ADD COLUMN IF NOT EXISTS visible_to_all BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS visible_to_all BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS visible_to_all BOOLEAN NOT NULL DEFAULT true;

-- The signed-in person for this transaction.
CREATE OR REPLACE FUNCTION crm_uid() RETURNS uuid LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;

-- What level this person has for an action on a kind of record. Read live, so a role change applies at once.
CREATE OR REPLACE FUNCTION crm_level(p_entity TEXT, p_action TEXT) RETURNS TEXT
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_user UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_role TEXT;
  v_best INTEGER;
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
  RETURN CASE v_best WHEN 3 THEN 'all' WHEN 2 THEN 'shared' WHEN 1 THEN 'own' ELSE 'none' END;
END;
$$;

-- Yes-or-no rights (settings, stage totals). Owner and admins have all of them.
CREATE OR REPLACE FUNCTION crm_right(p_right TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_user UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_role TEXT;
BEGIN
  IF current_setting('app.system', true) = 'on' THEN RETURN true; END IF;
  IF v_tenant IS NULL OR v_user IS NULL THEN RETURN false; END IF;
  SELECT role INTO v_role FROM memberships WHERE tenant_id = v_tenant AND user_id = v_user AND status = 'active';
  IF v_role IS NULL THEN RETURN false; END IF;
  IF v_role IN ('owner', 'admin') THEN RETURN true; END IF;
  RETURN EXISTS (
    SELECT 1 FROM crm_roles r
    WHERE r.tenant_id = v_tenant AND COALESCE((r.rights ->> p_right)::boolean, false)
      AND (r.id IN (SELECT mm.role_id FROM crm_role_members mm WHERE mm.tenant_id = v_tenant AND mm.user_id = v_user)
           OR (r.is_default AND NOT EXISTS (SELECT 1 FROM crm_role_members x WHERE x.tenant_id = v_tenant AND x.user_id = v_user)))
  );
END;
$$;

-- Starting roles for a company: Administrator and Sales manager see everything, Employee only their own.
-- (The PRD lists nine starting roles; the other six belong to modules that are not built, ADM-06.)
CREATE OR REPLACE FUNCTION crm_seed_roles(p_tenant UUID) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  r_admin UUID; r_mgr UUID; r_emp UUID;
  e TEXT; a TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM crm_roles WHERE tenant_id = p_tenant) THEN RETURN; END IF;
  INSERT INTO crm_roles (tenant_id, name, system_key, rights) VALUES
    (p_tenant, 'Administrator', 'administrator', '{"pipelines":true,"stages":true,"fields":true,"delete_fields":true,"layout":true,"automation":true,"crm_settings":true,"exceptions":true,"sales_plan":true,"history":true,"stage_totals":true}')
    RETURNING id INTO r_admin;
  INSERT INTO crm_roles (tenant_id, name, system_key, rights) VALUES
    (p_tenant, 'Sales manager', 'sales_manager', '{"automation":true,"sales_plan":true,"history":true,"stage_totals":true}')
    RETURNING id INTO r_mgr;
  INSERT INTO crm_roles (tenant_id, name, system_key, is_default, rights) VALUES
    (p_tenant, 'Employee', 'employee', true, '{}')
    RETURNING id INTO r_emp;
  FOREACH e IN ARRAY ARRAY['lead', 'deal', 'contact', 'company', 'quote', 'invoice'] LOOP
    FOREACH a IN ARRAY ARRAY['read', 'add', 'edit', 'delete', 'export', 'import'] LOOP
      INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES
        (r_admin, p_tenant, e, a, 'all'),
        (r_mgr, p_tenant, e, a, 'all'),
        (r_emp, p_tenant, e, a,
          CASE
            WHEN a = 'add' THEN 'all'
            WHEN a IN ('read', 'edit') THEN 'own'
            WHEN a = 'delete' AND e IN ('lead', 'deal', 'quote') THEN 'own'
            ELSE 'none'
          END);
    END LOOP;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION crm_seed_roles(UUID) FROM PUBLIC;

CREATE OR REPLACE FUNCTION crm_seed_roles_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ BEGIN PERFORM crm_seed_roles(NEW.id); RETURN NEW; END; $$;
CREATE TRIGGER tenants_seed_crm_roles AFTER INSERT ON tenants FOR EACH ROW EXECUTE FUNCTION crm_seed_roles_trigger();

-- Companies that exist today keep what their members can reach today: members become Sales managers, and only
-- people invited from now on start as Employees. (An owner can change anyone's role in settings.)
DO $$
DECLARE t UUID;
BEGIN
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM crm_seed_roles(t);
  END LOOP;
END $$;
INSERT INTO crm_role_members (tenant_id, role_id, user_id)
SELECT m.tenant_id, r.id, m.user_id
FROM memberships m JOIN crm_roles r ON r.tenant_id = m.tenant_id AND r.system_key = 'sales_manager'
WHERE m.role = 'member'
ON CONFLICT DO NOTHING;

-- The policies. One expression per action: the level is looked up once per statement (an InitPlan), then each row
-- is compared with it. Quotes and invoices share a table and are told apart by invoice_type.
DO $$
DECLARE
  spec RECORD;
  lvl TEXT;
  act TEXT;
  expr TEXT;
BEGIN
  FOR spec IN SELECT * FROM (VALUES
    ('leads', 'lead', NULL), ('deals', 'deal', NULL), ('contacts', 'contact', NULL), ('companies', 'company', NULL), ('invoices', NULL, 'invoice')
  ) AS v(tbl, ent, inv) LOOP
    FOREACH act IN ARRAY ARRAY['read', 'edit', 'delete'] LOOP
      IF spec.inv IS NULL THEN
        lvl := format('(SELECT crm_level(%L, %L))', spec.ent, act);
      ELSE
        lvl := format('(CASE WHEN invoice_type = ''quote'' THEN (SELECT crm_level(''quote'', %L)) ELSE (SELECT crm_level(''invoice'', %L)) END)', act, act);
      END IF;
      expr := format('CASE %s WHEN ''all'' THEN true WHEN ''shared'' THEN (owner_id = crm_uid() OR visible_to_all) WHEN ''own'' THEN owner_id = crm_uid() ELSE false END', lvl);
      IF act = 'read' THEN
        EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR SELECT USING (%s)', spec.tbl || '_scope_read', spec.tbl, expr);
      ELSIF act = 'edit' THEN
        EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR UPDATE USING (%s) WITH CHECK (true)', spec.tbl || '_scope_edit', spec.tbl, expr);
      ELSE
        EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR DELETE USING (%s)', spec.tbl || '_scope_delete', spec.tbl, expr);
      END IF;
    END LOOP;
    -- Adding needs any level but none.
    IF spec.inv IS NULL THEN
      lvl := format('(SELECT crm_level(%L, ''add''))', spec.ent);
    ELSE
      lvl := '(CASE WHEN invoice_type = ''quote'' THEN (SELECT crm_level(''quote'', ''add'')) ELSE (SELECT crm_level(''invoice'', ''add'')) END)';
    END IF;
    EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR INSERT WITH CHECK (%s <> ''none'')', spec.tbl || '_scope_add', spec.tbl, lvl);
  END LOOP;
END $$;

-- Moving a record to the recycle bin is an UPDATE of deleted_at, so the delete level is checked here, not by a policy.
CREATE OR REPLACE FUNCTION crm_guard_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_entity TEXT := CASE TG_TABLE_NAME WHEN 'leads' THEN 'lead' WHEN 'deals' THEN 'deal' WHEN 'contacts' THEN 'contact'
                    WHEN 'companies' THEN 'company' WHEN 'invoices' THEN CASE WHEN NEW.invoice_type = 'quote' THEN 'quote' ELSE 'invoice' END END;
  v_level TEXT;
  v_ok BOOLEAN;
BEGIN
  IF NEW.deleted_at IS NULL OR OLD.deleted_at IS NOT NULL THEN RETURN NEW; END IF;
  v_level := crm_level(v_entity, 'delete');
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
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['leads', 'deals', 'contacts', 'companies', 'invoices'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OF deleted_at ON %I FOR EACH ROW EXECUTE FUNCTION crm_guard_delete()', t || '_guard_delete', t);
  END LOOP;
END $$;

GRANT EXECUTE ON FUNCTION crm_uid() TO crm_app;
GRANT EXECUTE ON FUNCTION crm_level(TEXT, TEXT) TO crm_app;
GRANT EXECUTE ON FUNCTION crm_right(TEXT) TO crm_app;
REVOKE ALL ON FUNCTION crm_level(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION crm_right(TEXT) FROM PUBLIC;
