-- Custom record types (CRM-47), after Bitrix24's "smart processes": a company defines its own kind of record (contracts, service
-- requests) with stages, custom fields, a form layout, permissions, products and links to contacts, companies, deals and other types.
--
-- * One generic table for every item of every type (crm_items), so a new type needs no code and no DDL: its list, board, form and
--   timeline are the same screens reading a different record_type_id.
-- * Permissions per type follow the per-pipeline deal pattern (052/053): crm_role_type_permissions holds a level per role, type and
--   action, and crm_item_levels(action) works out the signed-in person's level for every type once per statement. The item policies ask
--   it through uncorrelated IN lists, the same CASE-by-level shape as deals. A type with no row for a role is "none" for that role.
-- * A new type starts with each role's deal permissions (deals are the closest kind of record), so Administrators and Sales managers
--   reach every item and Employees their own, as with deals.

CREATE TABLE crm_record_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  icon TEXT NOT NULL DEFAULT 'file' CHECK (icon IN ('file', 'briefcase', 'wrench', 'truck', 'clipboard', 'star', 'box', 'calendar', 'shield', 'flag')),
  color TEXT NOT NULL DEFAULT 'info' CHECK (color IN ('info', 'success', 'warning', 'danger', 'ai', 'neutral', 'amber')),
  has_products BOOLEAN NOT NULL DEFAULT false,
  link_contacts BOOLEAN NOT NULL DEFAULT true,
  link_companies BOOLEAN NOT NULL DEFAULT true,
  link_deals BOOLEAN NOT NULL DEFAULT true,
  -- Other record types an item of this type can link to.
  linked_type_ids UUID[] NOT NULL DEFAULT '{}',
  position INTEGER NOT NULL DEFAULT 0,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX crm_record_types_name ON crm_record_types (tenant_id, lower(name));

CREATE TABLE crm_record_type_stages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  record_type_id UUID NOT NULL REFERENCES crm_record_types(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  position INTEGER NOT NULL DEFAULT 0,
  color TEXT CHECK (color IS NULL OR color IN ('info', 'success', 'warning', 'danger', 'ai', 'neutral', 'amber')),
  semantic TEXT NOT NULL DEFAULT 'open' CHECK (semantic IN ('open', 'won', 'lost')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, record_type_id)
);
CREATE INDEX crm_record_type_stages_type ON crm_record_type_stages (record_type_id, position);

CREATE TABLE crm_role_type_permissions (
  role_id UUID NOT NULL REFERENCES crm_roles(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  record_type_id UUID NOT NULL REFERENCES crm_record_types(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('read', 'add', 'edit', 'delete', 'export', 'import')),
  level TEXT NOT NULL CHECK (level IN ('none', 'own', 'shared', 'all')),
  PRIMARY KEY (role_id, record_type_id, action)
);
CREATE INDEX crm_role_type_permissions_type ON crm_role_type_permissions (record_type_id);

CREATE TABLE crm_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  record_type_id UUID NOT NULL REFERENCES crm_record_types(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 255),
  stage_id UUID NOT NULL,
  owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
  visible_to_all BOOLEAN NOT NULL DEFAULT true,
  custom JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(custom) = 'object'),
  -- The amount follows the product lines' total (with GST) until someone types one (CRM-09 rule).
  amount_in_paise BIGINT CHECK (amount_in_paise IS NULL OR amount_in_paise >= 0),
  amount_manual BOOLEAN NOT NULL DEFAULT false,
  products_total_in_paise BIGINT NOT NULL DEFAULT 0,
  products_count INTEGER NOT NULL DEFAULT 0,
  stage_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  deleted_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- A stage of the item's own type.
  FOREIGN KEY (stage_id, record_type_id) REFERENCES crm_record_type_stages (id, record_type_id)
);
CREATE INDEX crm_items_type_stage ON crm_items (tenant_id, record_type_id, stage_id, updated_at DESC);
CREATE INDEX crm_items_owner ON crm_items (tenant_id, owner_id);
CREATE INDEX crm_items_in_bin ON crm_items (tenant_id, deleted_at) WHERE deleted_at IS NOT NULL;

-- Links from an item to a contact, company, deal or another item. Exactly one target per row.
CREATE TABLE crm_item_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  item_id UUID NOT NULL REFERENCES crm_items(id) ON DELETE CASCADE,
  contact_id UUID REFERENCES contacts(id) ON DELETE CASCADE,
  company_id UUID REFERENCES companies(id) ON DELETE CASCADE,
  deal_id UUID REFERENCES deals(id) ON DELETE CASCADE,
  linked_item_id UUID REFERENCES crm_items(id) ON DELETE CASCADE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(contact_id, company_id, deal_id, linked_item_id) = 1),
  CHECK (linked_item_id IS DISTINCT FROM item_id)
);
CREATE UNIQUE INDEX crm_item_links_contact ON crm_item_links (item_id, contact_id) WHERE contact_id IS NOT NULL;
CREATE UNIQUE INDEX crm_item_links_company ON crm_item_links (item_id, company_id) WHERE company_id IS NOT NULL;
CREATE UNIQUE INDEX crm_item_links_deal ON crm_item_links (item_id, deal_id) WHERE deal_id IS NOT NULL;
CREATE UNIQUE INDEX crm_item_links_item ON crm_item_links (item_id, linked_item_id) WHERE linked_item_id IS NOT NULL;
CREATE INDEX crm_item_links_by_contact ON crm_item_links (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX crm_item_links_by_company ON crm_item_links (company_id) WHERE company_id IS NOT NULL;
CREATE INDEX crm_item_links_by_deal ON crm_item_links (deal_id) WHERE deal_id IS NOT NULL;
CREATE INDEX crm_item_links_by_item ON crm_item_links (linked_item_id) WHERE linked_item_id IS NOT NULL;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['crm_record_types', 'crm_record_type_stages', 'crm_role_type_permissions', 'crm_items', 'crm_item_links'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON %I FOR ALL
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t || '_tenant', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO crm_app', t);
  END LOOP;
END $$;

-- The level the signed-in person has for an action on items, for each record type of the company. A type missing from the result is
-- "none". Owners and admins, and work that belongs to the system (app.system), reach every type; the system may have no company in view.
CREATE OR REPLACE FUNCTION crm_item_levels(p_action TEXT) RETURNS TABLE (record_type_id UUID, level TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_user UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_role TEXT;
BEGIN
  IF current_setting('app.system', true) = 'on' THEN
    RETURN QUERY SELECT t.id, 'all'::text FROM crm_record_types t WHERE v_tenant IS NULL OR t.tenant_id = v_tenant;
    RETURN;
  END IF;
  IF v_tenant IS NULL OR v_user IS NULL THEN RETURN; END IF;
  SELECT m.role INTO v_role FROM memberships m WHERE m.tenant_id = v_tenant AND m.user_id = v_user AND m.status = 'active';
  IF v_role IS NULL THEN RETURN; END IF;
  IF v_role IN ('owner', 'admin') THEN
    RETURN QUERY SELECT t.id, 'all'::text FROM crm_record_types t WHERE t.tenant_id = v_tenant;
    RETURN;
  END IF;
  RETURN QUERY
  SELECT t.id,
         CASE max(CASE o.level WHEN 'all' THEN 3 WHEN 'shared' THEN 2 WHEN 'own' THEN 1 ELSE 0 END)
           WHEN 3 THEN 'all' WHEN 2 THEN 'shared' WHEN 1 THEN 'own' ELSE 'none' END
    FROM crm_record_types t
   CROSS JOIN (
           SELECT mm.role_id FROM crm_role_members mm WHERE mm.tenant_id = v_tenant AND mm.user_id = v_user
           UNION
           SELECT r.id FROM crm_roles r WHERE r.tenant_id = v_tenant AND r.is_default
              AND NOT EXISTS (SELECT 1 FROM crm_role_members x WHERE x.tenant_id = v_tenant AND x.user_id = v_user)
         ) my(role_id)
    LEFT JOIN crm_role_type_permissions o ON o.role_id = my.role_id AND o.record_type_id = t.id AND o.action = p_action
   WHERE t.tenant_id = v_tenant
   GROUP BY t.id;
END;
$$;
REVOKE ALL ON FUNCTION crm_item_levels(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_item_levels(TEXT) TO crm_app;

-- One type's level, for the services' gates (adding, exporting, importing).
CREATE OR REPLACE FUNCTION crm_item_level(p_type UUID, p_action TEXT) RETURNS TEXT
LANGUAGE sql STABLE
AS $$ SELECT COALESCE((SELECT l.level FROM crm_item_levels(p_action) l WHERE l.record_type_id = p_type), 'none') $$;
GRANT EXECUTE ON FUNCTION crm_item_level(UUID, TEXT) TO crm_app;

-- Items in the recycle bin are hidden from every normal query, as leads and deals are (034).
CREATE POLICY crm_items_hide_deleted ON crm_items AS RESTRICTIVE FOR ALL
  USING (deleted_at IS NULL OR current_setting('app.show_deleted', true) = 'on') WITH CHECK (true);

-- Read, edit and delete scope per type, the same CASE-by-level shape as the deal policies (052).
CREATE POLICY crm_items_scope_read ON crm_items AS RESTRICTIVE FOR SELECT USING (
  CASE WHEN record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('read') l WHERE l.level = 'all') THEN true
       WHEN record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('read') l WHERE l.level = 'shared') THEN (owner_id = crm_uid() OR visible_to_all)
       WHEN record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('read') l WHERE l.level = 'own') THEN owner_id = crm_uid()
       ELSE false END);
CREATE POLICY crm_items_scope_edit ON crm_items AS RESTRICTIVE FOR UPDATE USING (
  CASE WHEN record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('edit') l WHERE l.level = 'all') THEN true
       WHEN record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('edit') l WHERE l.level = 'shared') THEN (owner_id = crm_uid() OR visible_to_all)
       WHEN record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('edit') l WHERE l.level = 'own') THEN owner_id = crm_uid()
       ELSE false END) WITH CHECK (true);
CREATE POLICY crm_items_scope_delete ON crm_items AS RESTRICTIVE FOR DELETE USING (
  CASE WHEN record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('delete') l WHERE l.level = 'all') THEN true
       WHEN record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('delete') l WHERE l.level = 'shared') THEN (owner_id = crm_uid() OR visible_to_all)
       WHEN record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('delete') l WHERE l.level = 'own') THEN owner_id = crm_uid()
       ELSE false END);
CREATE POLICY crm_items_scope_add ON crm_items AS RESTRICTIVE FOR INSERT WITH CHECK (
  record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('add') l WHERE l.level <> 'none'));

-- A link is visible exactly when its item is (the item's own policies apply inside).
CREATE POLICY crm_item_links_parent ON crm_item_links AS RESTRICTIVE FOR ALL
  USING (EXISTS (SELECT 1 FROM crm_items p WHERE p.id = item_id))
  WITH CHECK (EXISTS (SELECT 1 FROM crm_items p WHERE p.id = item_id));

-- Moving an item to the recycle bin is an UPDATE of deleted_at, so the type's delete level is checked here (as crm_guard_delete does
-- for the other records; that function treats unknown tables as invoices, so items have their own).
CREATE OR REPLACE FUNCTION crm_item_guard_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_level TEXT;
  v_ok BOOLEAN;
BEGIN
  IF NEW.deleted_at IS NULL OR OLD.deleted_at IS NOT NULL THEN RETURN NEW; END IF;
  SELECT l.level INTO v_level FROM crm_item_levels('delete') l WHERE l.record_type_id = OLD.record_type_id;
  v_ok := CASE COALESCE(v_level, 'none')
    WHEN 'all' THEN true
    WHEN 'shared' THEN OLD.owner_id = crm_uid() OR OLD.visible_to_all
    WHEN 'own' THEN OLD.owner_id = crm_uid()
    ELSE false END;
  IF NOT COALESCE(v_ok, false) THEN
    RAISE EXCEPTION 'You do not have permission to delete this' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION crm_item_guard_delete() FROM PUBLIC;
CREATE TRIGGER crm_items_guard_delete BEFORE UPDATE OF deleted_at ON crm_items FOR EACH ROW EXECUTE FUNCTION crm_item_guard_delete();

-- Who added an item and who last changed its details, from the signed-in person (050's rule for leads): counters, product totals and
-- the recycle bin do not count as changing the details, and a job with nobody behind it does not take the credit.
CREATE OR REPLACE FUNCTION crm_item_authors() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := COALESCE(NEW.created_by, crm_uid());
    NEW.updated_by := COALESCE(NEW.updated_by, NEW.created_by);
    IF COALESCE(current_setting('app.products_sync', true), '') <> 'on' AND COALESCE(NEW.amount_in_paise, 0) > 0 THEN NEW.amount_manual := true; END IF;
    RETURN NEW;
  END IF;
  IF NEW.stage_id IS DISTINCT FROM OLD.stage_id THEN NEW.stage_changed_at := now(); END IF;
  IF NEW.amount_in_paise IS DISTINCT FROM OLD.amount_in_paise AND COALESCE(current_setting('app.products_sync', true), '') <> 'on' THEN
    NEW.amount_manual := true;
  END IF;
  IF crm_uid() IS NOT NULL AND (NEW.title, NEW.stage_id, NEW.owner_id, NEW.visible_to_all, NEW.custom) IS DISTINCT FROM (OLD.title, OLD.stage_id, OLD.owner_id, OLD.visible_to_all, OLD.custom)
     OR (crm_uid() IS NOT NULL AND NEW.amount_in_paise IS DISTINCT FROM OLD.amount_in_paise AND COALESCE(current_setting('app.products_sync', true), '') <> 'on') THEN
    NEW.updated_by := crm_uid();
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER crm_items_authors BEFORE INSERT OR UPDATE ON crm_items FOR EACH ROW EXECUTE FUNCTION crm_item_authors();

-- A new type starts with each role's general deal permissions, for every role of the company.
CREATE OR REPLACE FUNCTION crm_record_type_seed_permissions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO crm_role_type_permissions (role_id, tenant_id, record_type_id, action, level)
  SELECT r.id, r.tenant_id, NEW.id, a.action, COALESCE(p.level, 'none')
    FROM crm_roles r
   CROSS JOIN unnest(ARRAY['read', 'add', 'edit', 'delete', 'export', 'import']) AS a(action)
    LEFT JOIN crm_role_permissions p ON p.role_id = r.id AND p.entity = 'deal' AND p.action = a.action
   WHERE r.tenant_id = NEW.tenant_id
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION crm_record_type_seed_permissions() FROM PUBLIC;
CREATE TRIGGER crm_record_types_seed_permissions AFTER INSERT ON crm_record_types FOR EACH ROW EXECUTE FUNCTION crm_record_type_seed_permissions();
