-- The role switches the plan promised (ADM-05), part one: what a role can hold and how a person's levels are worked out. The row rules and
-- guards that use them come in 138. After Bitrix24's CRM access permissions: move to stage, edit as observer, own form layout, managing
-- automation per kind of record, and levels that differ at single stages.
--
-- Nothing changes for any role or person until an admin changes something. A switch nobody has set has no row, and no row means:
--   move        the role moves what it may edit;
--   automation  what the role's right "Manage automation rules" says, for every kind of record;
--   observer    no: an observer follows the levels like everybody else;
--   own_layout  yes (a right in crm_roles.rights, where every other missing right means no);
--   a stage     the level of the deal's pipeline, else of the kind of record.
-- So new companies, copied roles and new record types need no rows for them either.
--
-- As before: several roles add up (the highest level of any), the owner, admins and the system pass, and a person's levels are worked out
-- once per statement (sub-selects that do not look at the row), never once per row.

-- ---- What a role can hold ------------------------------------------------------------------------------------------------------------

ALTER TABLE crm_role_permissions DROP CONSTRAINT IF EXISTS crm_role_permissions_action_check;
ALTER TABLE crm_role_permissions ADD CONSTRAINT crm_role_permissions_action_check
  CHECK (action IN ('read', 'add', 'edit', 'delete', 'export', 'import', 'move', 'automation', 'observer'));
ALTER TABLE crm_role_pipeline_permissions DROP CONSTRAINT IF EXISTS crm_role_pipeline_permissions_action_check;
ALTER TABLE crm_role_pipeline_permissions ADD CONSTRAINT crm_role_pipeline_permissions_action_check
  CHECK (action IN ('read', 'add', 'edit', 'delete', 'export', 'import', 'move'));
ALTER TABLE crm_role_type_permissions DROP CONSTRAINT IF EXISTS crm_role_type_permissions_action_check;
ALTER TABLE crm_role_type_permissions ADD CONSTRAINT crm_role_type_permissions_action_check
  CHECK (action IN ('read', 'add', 'edit', 'delete', 'export', 'import', 'move', 'automation'));

-- Levels that differ while a record is in one stage. Only the differences are stored.
CREATE TABLE IF NOT EXISTS crm_role_stage_permissions (
  role_id UUID NOT NULL REFERENCES crm_roles(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  entity TEXT NOT NULL CHECK (entity IN ('lead', 'deal', 'quote', 'invoice')),
  -- Deals: the pipeline the stage is in.
  pipeline_id UUID REFERENCES pipelines(id) ON DELETE CASCADE,
  -- A lead stage's code; a deal's or a document's stage id; '<pipeline id>:won' and '<pipeline id>:lost' for closed deals.
  stage TEXT NOT NULL CHECK (length(stage) BETWEEN 1 AND 60),
  -- read, edit, delete and move (out of it) are about a record that is in the stage; enter is moving a record into it.
  action TEXT NOT NULL CHECK (action IN ('read', 'edit', 'delete', 'move', 'enter')),
  level TEXT NOT NULL CHECK (level IN ('none', 'own', 'shared', 'all')),
  PRIMARY KEY (role_id, entity, stage, action),
  CHECK ((entity = 'deal') = (pipeline_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS crm_role_stage_permissions_stage ON crm_role_stage_permissions (tenant_id, entity, stage);
CREATE INDEX IF NOT EXISTS crm_role_stage_permissions_pipeline ON crm_role_stage_permissions (pipeline_id) WHERE pipeline_id IS NOT NULL;
ALTER TABLE crm_role_stage_permissions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS crm_role_stage_permissions_tenant ON crm_role_stage_permissions;
CREATE POLICY crm_role_stage_permissions_tenant ON crm_role_stage_permissions FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON crm_role_stage_permissions TO crm_app;

-- A stage that is removed takes its rules with it.
CREATE OR REPLACE FUNCTION crm_stage_permissions_cleanup() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'lead_stages' THEN
    DELETE FROM crm_role_stage_permissions WHERE tenant_id = OLD.tenant_id AND entity = 'lead' AND stage = OLD.code;
  ELSIF TG_TABLE_NAME = 'document_stages' THEN
    DELETE FROM crm_role_stage_permissions WHERE tenant_id = OLD.tenant_id AND entity = OLD.kind AND stage = OLD.id::text;
  ELSE
    DELETE FROM crm_role_stage_permissions WHERE pipeline_id = OLD.pipeline_id AND stage = OLD.id::text;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION crm_stage_permissions_cleanup() FROM PUBLIC;
CREATE OR REPLACE TRIGGER lead_stages_role_permissions AFTER DELETE ON lead_stages FOR EACH ROW EXECUTE FUNCTION crm_stage_permissions_cleanup();
CREATE OR REPLACE TRIGGER document_stages_role_permissions AFTER DELETE ON document_stages FOR EACH ROW EXECUTE FUNCTION crm_stage_permissions_cleanup();
CREATE OR REPLACE TRIGGER pipeline_stages_role_permissions AFTER DELETE ON pipeline_stages FOR EACH ROW EXECUTE FUNCTION crm_stage_permissions_cleanup();

-- ---- Working out a person's levels ---------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION crm_level_rank(p_level TEXT) RETURNS INTEGER LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_level WHEN 'all' THEN 3 WHEN 'shared' THEN 2 WHEN 'own' THEN 1 ELSE 0 END $$;
CREATE OR REPLACE FUNCTION crm_level_from_rank(p_rank INTEGER) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_rank WHEN 3 THEN 'all' WHEN 2 THEN 'shared' WHEN 1 THEN 'own' ELSE 'none' END $$;

-- The stage a deal counts as being in: a closed deal is in its pipeline's Won or Lost, whatever stage it was closed from.
CREATE OR REPLACE FUNCTION crm_deal_stage_key(p_status TEXT, p_stage UUID, p_pipeline UUID) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_status = 'open' THEN p_stage::text ELSE p_pipeline::text || ':' || p_status END $$;

-- The roles a person holds: the ones given to them, else the company's default role.
CREATE OR REPLACE FUNCTION crm_role_ids(p_tenant UUID, p_user UUID) RETURNS UUID[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(
    (SELECT array_agg(m.role_id) FROM crm_role_members m WHERE m.tenant_id = p_tenant AND m.user_id = p_user),
    (SELECT array_agg(r.id) FROM crm_roles r WHERE r.tenant_id = p_tenant AND r.is_default),
    '{}'::uuid[])
$$;
REVOKE ALL ON FUNCTION crm_role_ids(UUID, UUID) FROM PUBLIC;

-- The person's level for an action on a kind of record, leaving out what differs per pipeline and per stage: what the row policies of
-- leads, quotes and invoices start from.
CREATE OR REPLACE FUNCTION crm_base_level(p_entity TEXT, p_action TEXT) RETURNS TEXT
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_user UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_role TEXT;
  v_roles UUID[];
  v_best INTEGER;
BEGIN
  IF current_setting('app.system', true) = 'on' THEN RETURN 'all'; END IF;
  IF v_tenant IS NULL OR v_user IS NULL THEN RETURN 'none'; END IF;
  SELECT role INTO v_role FROM memberships WHERE tenant_id = v_tenant AND user_id = v_user AND status = 'active';
  IF v_role IS NULL THEN RETURN 'none'; END IF;
  IF v_role IN ('owner', 'admin') THEN RETURN 'all'; END IF;
  v_roles := crm_role_ids(v_tenant, v_user);
  IF p_action = 'move' THEN
    SELECT max(crm_level_rank(COALESCE(p.level, e.level))) INTO v_best
      FROM unnest(v_roles) AS my(role_id)
      LEFT JOIN crm_role_permissions p ON p.role_id = my.role_id AND p.entity = p_entity AND p.action = 'move'
      LEFT JOIN crm_role_permissions e ON e.role_id = my.role_id AND e.entity = p_entity AND e.action = 'edit';
  ELSIF p_action = 'automation' THEN
    SELECT max(crm_level_rank(COALESCE(p.level, CASE WHEN (r.rights ->> 'automation')::boolean THEN 'all' END))) INTO v_best
      FROM crm_roles r
      LEFT JOIN crm_role_permissions p ON p.role_id = r.id AND p.entity = p_entity AND p.action = 'automation'
     WHERE r.id = ANY (v_roles);
  ELSE
    SELECT max(crm_level_rank(p.level)) INTO v_best
      FROM crm_role_permissions p
     WHERE p.role_id = ANY (v_roles) AND p.entity = p_entity AND p.action = p_action;
  END IF;
  RETURN crm_level_from_rank(v_best);
END $$;
REVOKE ALL ON FUNCTION crm_base_level(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_base_level(TEXT, TEXT) TO crm_app;

-- The person's levels at the stages where one of their roles differs, as {stage: level}, or NULL when none does: which is always so for
-- the owner, admins, the system, and everybody until an admin sets a stage rule. 'document' answers for quotes and invoices together
-- (their stage ids never clash). At a stage, each role counts with its own rule, else its pipeline's, else its general level.
CREATE OR REPLACE FUNCTION crm_stage_levels(p_entity TEXT, p_action TEXT) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_user UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_entities TEXT[] := CASE p_entity WHEN 'document' THEN ARRAY['quote', 'invoice'] ELSE ARRAY[p_entity] END;
  -- Moving into a stage starts from what the role may move at all.
  v_base TEXT := CASE p_action WHEN 'enter' THEN 'move' ELSE p_action END;
  v_role TEXT;
  v_roles UUID[];
  v_out JSONB;
BEGIN
  IF current_setting('app.system', true) = 'on' OR v_tenant IS NULL OR v_user IS NULL THEN RETURN NULL; END IF;
  -- Nearly every company has no stage rules at all: say so with one look.
  IF NOT EXISTS (SELECT 1 FROM crm_role_stage_permissions s WHERE s.tenant_id = v_tenant AND s.entity = ANY (v_entities)) THEN RETURN NULL; END IF;
  SELECT role INTO v_role FROM memberships WHERE tenant_id = v_tenant AND user_id = v_user AND status = 'active';
  IF v_role IS NULL OR v_role IN ('owner', 'admin') THEN RETURN NULL; END IF;
  v_roles := crm_role_ids(v_tenant, v_user);
  SELECT jsonb_object_agg(x.stage, x.level) INTO v_out
    FROM (
      SELECT t.stage,
             crm_level_from_rank(max(crm_level_rank(COALESCE(s.level, o.level, g.level, CASE WHEN v_base = 'move' THEN COALESCE(oe.level, ge.level) END)))) AS level
        FROM (SELECT DISTINCT d.entity, d.stage, d.pipeline_id FROM crm_role_stage_permissions d WHERE d.role_id = ANY (v_roles) AND d.entity = ANY (v_entities) AND d.action = p_action) t
       CROSS JOIN unnest(v_roles) AS my(role_id)
        LEFT JOIN crm_role_stage_permissions s ON s.role_id = my.role_id AND s.entity = t.entity AND s.stage = t.stage AND s.action = p_action
        LEFT JOIN crm_role_pipeline_permissions o ON o.role_id = my.role_id AND o.pipeline_id = t.pipeline_id AND o.action = v_base
        LEFT JOIN crm_role_permissions g ON g.role_id = my.role_id AND g.entity = t.entity AND g.action = v_base
        LEFT JOIN crm_role_pipeline_permissions oe ON oe.role_id = my.role_id AND oe.pipeline_id = t.pipeline_id AND oe.action = 'edit'
        LEFT JOIN crm_role_permissions ge ON ge.role_id = my.role_id AND ge.entity = t.entity AND ge.action = 'edit'
       GROUP BY t.stage
    ) x;
  RETURN v_out;
END $$;
REVOKE ALL ON FUNCTION crm_stage_levels(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_stage_levels(TEXT, TEXT) TO crm_app;

-- The person's level in every pipeline (052, 053), now also for "move": the pipeline's own, else the general one, else what the role may edit.
CREATE OR REPLACE FUNCTION crm_deal_levels(p_action TEXT) RETURNS TABLE (pipeline_id UUID, level TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_user UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_role TEXT;
BEGIN
  IF current_setting('app.system', true) = 'on' THEN
    RETURN QUERY SELECT p.id, 'all'::text FROM pipelines p WHERE v_tenant IS NULL OR p.tenant_id = v_tenant;
    RETURN;
  END IF;
  IF v_tenant IS NULL OR v_user IS NULL THEN RETURN; END IF;
  SELECT m.role INTO v_role FROM memberships m WHERE m.tenant_id = v_tenant AND m.user_id = v_user AND m.status = 'active';
  IF v_role IS NULL THEN RETURN; END IF;
  IF v_role IN ('owner', 'admin') THEN
    RETURN QUERY SELECT p.id, 'all'::text FROM pipelines p WHERE p.tenant_id = v_tenant;
    RETURN;
  END IF;
  IF p_action = 'move' THEN
    RETURN QUERY
    SELECT p.id, crm_level_from_rank(max(crm_level_rank(COALESCE(o.level, b.level, oe.level, be.level))))
      FROM pipelines p
     CROSS JOIN unnest(crm_role_ids(v_tenant, v_user)) AS my(role_id)
      LEFT JOIN crm_role_pipeline_permissions o ON o.role_id = my.role_id AND o.pipeline_id = p.id AND o.action = 'move'
      LEFT JOIN crm_role_permissions b ON b.role_id = my.role_id AND b.entity = 'deal' AND b.action = 'move'
      LEFT JOIN crm_role_pipeline_permissions oe ON oe.role_id = my.role_id AND oe.pipeline_id = p.id AND oe.action = 'edit'
      LEFT JOIN crm_role_permissions be ON be.role_id = my.role_id AND be.entity = 'deal' AND be.action = 'edit'
     WHERE p.tenant_id = v_tenant
     GROUP BY p.id;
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
END $$;

-- The person's level on every record type (110), now also for "move" (else what the role may edit) and "automation" (else its general right).
CREATE OR REPLACE FUNCTION crm_item_levels(p_action TEXT) RETURNS TABLE (record_type_id UUID, level TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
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
  IF p_action IN ('move', 'automation') THEN
    RETURN QUERY
    SELECT t.id, crm_level_from_rank(max(crm_level_rank(COALESCE(o.level, CASE p_action WHEN 'move' THEN e.level ELSE CASE WHEN (r.rights ->> 'automation')::boolean THEN 'all' END END))))
      FROM crm_record_types t
     CROSS JOIN unnest(crm_role_ids(v_tenant, v_user)) AS my(role_id)
      JOIN crm_roles r ON r.id = my.role_id
      LEFT JOIN crm_role_type_permissions o ON o.role_id = my.role_id AND o.record_type_id = t.id AND o.action = p_action
      LEFT JOIN crm_role_type_permissions e ON e.role_id = my.role_id AND e.record_type_id = t.id AND e.action = 'edit'
     WHERE t.tenant_id = v_tenant
     GROUP BY t.id;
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
END $$;

-- The first gate, before any row is looked at ("may this person see deals at all?"): the highest level the person has anywhere, general,
-- in one pipeline or at one stage. Never use it to decide about a row of leads, deals, quotes or invoices: it would let a level that holds
-- at one stage reach the others.
CREATE OR REPLACE FUNCTION crm_level(p_entity TEXT, p_action TEXT) RETURNS TEXT
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_level TEXT := crm_base_level(p_entity, p_action);
  v_best INTEGER;
BEGIN
  IF v_level = 'all' OR p_entity NOT IN ('lead', 'deal', 'quote', 'invoice') THEN RETURN v_level; END IF;
  v_best := crm_level_rank(v_level);
  IF p_entity = 'deal' THEN
    v_best := GREATEST(v_best, (SELECT max(crm_level_rank(l.level)) FROM crm_deal_levels(p_action) l));
  END IF;
  IF p_action IN ('read', 'edit', 'delete', 'move') THEN
    v_best := GREATEST(v_best, (SELECT max(crm_level_rank(s.value)) FROM jsonb_each_text(crm_stage_levels(p_entity, p_action)) s));
  END IF;
  -- A role that lets observers in lets them through this gate, to reach the leads they observe.
  IF p_entity = 'lead' AND p_action IN ('read', 'edit') AND crm_base_level('lead', 'observer') = 'all' THEN v_best := GREATEST(v_best, 1); END IF;
  RETURN crm_level_from_rank(v_best);
END $$;

-- Rights: people arrange their own forms unless an admin says no, and "automation" is now "for any kind of record" (which kind a rule or
-- a workflow may be changed for is decided by crm_automation_allowed, in the policies of their tables).
CREATE OR REPLACE FUNCTION crm_right(p_right TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_user UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_role TEXT;
  v_roles UUID[];
BEGIN
  IF current_setting('app.system', true) = 'on' THEN RETURN true; END IF;
  IF v_tenant IS NULL OR v_user IS NULL THEN RETURN false; END IF;
  SELECT role INTO v_role FROM memberships WHERE tenant_id = v_tenant AND user_id = v_user AND status = 'active';
  IF v_role IS NULL THEN RETURN false; END IF;
  IF v_role IN ('owner', 'admin') THEN RETURN true; END IF;
  v_roles := crm_role_ids(v_tenant, v_user);
  IF p_right = 'automation' THEN
    RETURN EXISTS (
      SELECT 1 FROM crm_roles r
       CROSS JOIN unnest(ARRAY['lead', 'deal', 'contact', 'company', 'quote', 'invoice']) AS k(entity)
        LEFT JOIN crm_role_permissions p ON p.role_id = r.id AND p.entity = k.entity AND p.action = 'automation'
       WHERE r.id = ANY (v_roles) AND COALESCE(p.level = 'all', (r.rights ->> 'automation')::boolean, false)
    ) OR EXISTS (SELECT 1 FROM crm_item_levels('automation') l WHERE l.level = 'all');
  END IF;
  RETURN EXISTS (SELECT 1 FROM crm_roles r WHERE r.id = ANY (v_roles) AND COALESCE((r.rights ->> p_right)::boolean, p_right = 'own_layout'));
END $$;

-- A set of roles' level for moving a record out of a stage ('move') or into one ('enter'): the highest of them, each with its rule for the
-- stage, else for the pipeline, else its general level, else what it may edit. p_group is a deal's pipeline or an item's record type.
CREATE OR REPLACE FUNCTION crm_move_level(p_roles UUID[], p_entity TEXT, p_group UUID, p_stage TEXT, p_action TEXT) RETURNS TEXT
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_best INTEGER;
BEGIN
  IF p_entity = 'item' THEN
    SELECT max(crm_level_rank(COALESCE(m.level, e.level))) INTO v_best
      FROM unnest(p_roles) AS my(role_id)
      LEFT JOIN crm_role_type_permissions m ON m.role_id = my.role_id AND m.record_type_id = p_group AND m.action = 'move'
      LEFT JOIN crm_role_type_permissions e ON e.role_id = my.role_id AND e.record_type_id = p_group AND e.action = 'edit';
  ELSE
    SELECT max(crm_level_rank(COALESCE(s.level, o.level, g.level, oe.level, ge.level))) INTO v_best
      FROM unnest(p_roles) AS my(role_id)
      LEFT JOIN crm_role_stage_permissions s ON s.role_id = my.role_id AND s.entity = p_entity AND s.stage = p_stage AND s.action = p_action
      LEFT JOIN crm_role_pipeline_permissions o ON o.role_id = my.role_id AND o.pipeline_id = p_group AND o.action = 'move'
      LEFT JOIN crm_role_permissions g ON g.role_id = my.role_id AND g.entity = p_entity AND g.action = 'move'
      LEFT JOIN crm_role_pipeline_permissions oe ON oe.role_id = my.role_id AND oe.pipeline_id = p_group AND oe.action = 'edit'
      LEFT JOIN crm_role_permissions ge ON ge.role_id = my.role_id AND ge.entity = p_entity AND ge.action = 'edit';
  END IF;
  RETURN crm_level_from_rank(v_best);
END $$;
REVOKE ALL ON FUNCTION crm_move_level(UUID[], TEXT, UUID, TEXT, TEXT) FROM PUBLIC;

-- What people call a stage, for the guard's messages.
CREATE OR REPLACE FUNCTION crm_stage_name(p_tenant UUID, p_entity TEXT, p_stage TEXT) RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(
    CASE
      WHEN p_entity = 'lead' THEN (SELECT s.name FROM lead_stages s WHERE s.tenant_id = p_tenant AND s.code = p_stage)
      WHEN p_entity = 'deal' AND p_stage LIKE '%:won' THEN 'Won'
      WHEN p_entity = 'deal' AND p_stage LIKE '%:lost' THEN 'Lost'
      WHEN p_entity = 'deal' THEN (SELECT s.name FROM pipeline_stages s WHERE s.id::text = p_stage)
      WHEN p_entity = 'item' THEN (SELECT s.name FROM crm_record_type_stages s WHERE s.id::text = p_stage)
      ELSE (SELECT s.name FROM document_stages s WHERE s.id::text = p_stage) END,
    'that stage')
$$;
REVOKE ALL ON FUNCTION crm_stage_name(UUID, TEXT, TEXT) FROM PUBLIC;

-- Whether the person may change the rules, triggers and workflows of a kind of record. An item's kind is its record type (p_group).
CREATE OR REPLACE FUNCTION crm_automation_allowed(p_entity TEXT, p_group UUID DEFAULT NULL) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_entity = 'item' THEN crm_item_level(p_group, 'automation') ELSE crm_base_level(p_entity, 'automation') END = 'all'
$$;
REVOKE ALL ON FUNCTION crm_automation_allowed(TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_automation_allowed(TEXT, UUID) TO crm_app;

-- A new record type starts with each role's deal levels (110). A role with its own setting for moving deals, or for their automation, starts
-- with that too; otherwise both follow the rule for "no row" above.
CREATE OR REPLACE FUNCTION crm_record_type_seed_permissions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO crm_role_type_permissions (role_id, tenant_id, record_type_id, action, level)
  SELECT r.id, r.tenant_id, NEW.id, a.action, COALESCE(p.level, 'none')
    FROM crm_roles r
   CROSS JOIN unnest(ARRAY['read', 'add', 'edit', 'delete', 'export', 'import']) AS a(action)
    LEFT JOIN crm_role_permissions p ON p.role_id = r.id AND p.entity = 'deal' AND p.action = a.action
   WHERE r.tenant_id = NEW.tenant_id
  ON CONFLICT DO NOTHING;
  INSERT INTO crm_role_type_permissions (role_id, tenant_id, record_type_id, action, level)
  SELECT p.role_id, p.tenant_id, NEW.id, p.action, p.level
    FROM crm_role_permissions p
   WHERE p.tenant_id = NEW.tenant_id AND p.entity = 'deal' AND p.action IN ('move', 'automation')
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;

-- ---- Copying a pipeline ----------------------------------------------------------------------------------------------------------------

-- The roles' rules for a pipeline's stages, for the copy of the pipeline (CRM-36): the copy's stage in the same place, and Won and Lost.
CREATE OR REPLACE FUNCTION crm_copy_stage_permissions(p_from UUID, p_to UUID) RETURNS void LANGUAGE sql AS $$
  INSERT INTO crm_role_stage_permissions (role_id, tenant_id, entity, pipeline_id, stage, action, level)
  SELECT s.role_id, s.tenant_id, 'deal', p_to, COALESCE(b.id::text, replace(s.stage, p_from::text, p_to::text)), s.action, s.level
    FROM crm_role_stage_permissions s
    LEFT JOIN pipeline_stages a ON a.id::text = s.stage
    LEFT JOIN pipeline_stages b ON b.pipeline_id = p_to AND b.position = a.position
   WHERE s.pipeline_id = p_from AND (a.id IS NULL OR b.id IS NOT NULL)
  ON CONFLICT DO NOTHING
$$;
REVOKE ALL ON FUNCTION crm_copy_stage_permissions(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_copy_stage_permissions(UUID, UUID) TO crm_app;
-- ---- Change history ------------------------------------------------------------------------------------------------------------------

-- Settings, Change history (the right "See the full change history") reads the newest lines of the whole company, 50 at a time. Those of
-- deals have an index for that (deal_activities_tenant, 003); those of leads and of the other records did not.
CREATE INDEX IF NOT EXISTS lead_activities_recent ON lead_activities (tenant_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS crm_history_recent ON crm_history (tenant_id, created_at DESC, id DESC);
