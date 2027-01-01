-- Access permissions for tasks as in Bitrix24 (TSK-14; docs/TASKS-GAPS.md, part A).
--
-- * Task roles are their own, apart from the CRM roles: three standard ones in every company, and any number made by it. A role is given to a
--   person, a department, a project or a predefined group; with several roles the most permissive one holds.
-- * "Employee" always holds for everyone and "Supervisor" for every head of a department, so they need no members.
-- * Checklists are the creator's to change until a role says otherwise; whoever works on a task ticks their items.
-- * Employees see their own tasks only, unless a role says otherwise. Heads always see and change their people's tasks.
-- * Who sees a task is worked out from sets that are made once per query, not per row.

CREATE TABLE task_roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  system_key TEXT CHECK (system_key IN ('full', 'supervisor', 'employee')),
  rights JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(rights) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, system_key)
);
CREATE UNIQUE INDEX task_roles_name ON task_roles (tenant_id, lower(name));
CREATE TABLE task_role_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  role_id UUID NOT NULL,
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  department_id UUID,
  project_id UUID,
  group_key TEXT CHECK (group_key IN ('supervisors', 'everyone')),
  CHECK (num_nonnulls(user_id, department_id, project_id, group_key) = 1),
  UNIQUE NULLS NOT DISTINCT (role_id, user_id, department_id, project_id, group_key),
  FOREIGN KEY (tenant_id, role_id) REFERENCES task_roles (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, department_id) REFERENCES departments (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX task_role_members_role ON task_role_members (tenant_id, role_id);

CREATE FUNCTION task_roles_seed(p_tenant UUID) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO task_roles (tenant_id, name, system_key, rights) VALUES
    (p_tenant, 'Full access', 'full', '{}'),
    (p_tenant, 'Supervisor', 'supervisor', '{"assignee_edit":true,"assignee_delegate":true,"assignee_participants":true,"assignee_change":true,"assignee_checklist_edit":true,"assignee_checklist_add":true,
      "creator_edit_done":true,"creator_delete":true,"dept_assign":true,"dept_assign_head":true,"dept_view":true,"dept_edit":true,"dept_edit_done":true,"dept_delete":true,
      "other_assign":true,"other_assign_head":true,"tasks_export":true,"tasks_import":true,"tpl_create":true,"tpl_dept_view":true,"tpl_dept_edit":true,"task_flows":true,"task_automation":true}'),
    (p_tenant, 'Employee', 'employee', '{"assignee_delegate":true,"assignee_participants":true,"assignee_change":true,"creator_edit_done":true,"creator_delete":true,
      "dept_assign":true,"dept_assign_head":true,"other_assign":true,"other_assign_head":true,"tasks_export":true,"tasks_import":true,"tpl_create":true,"task_flows":true,"task_automation":true}')
  ON CONFLICT DO NOTHING
$$;
SELECT task_roles_seed(id) FROM tenants;
CREATE FUNCTION tenants_task_roles() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM task_roles_seed(NEW.id);
  RETURN NULL;
END $$;
CREATE TRIGGER tenants_task_roles AFTER INSERT ON tenants FOR EACH ROW EXECUTE FUNCTION tenants_task_roles();

-- ---------------------------------------------------------------- the person's rights
CREATE FUNCTION task_heads_any(p_user UUID) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM departments WHERE head_id = p_user AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
$$;
-- The roles that hold for the person now.
CREATE FUNCTION my_task_roles() RETURNS SETOF task_roles LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH me AS (SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid AS t, NULLIF(current_setting('app.user_id', true), '')::uuid AS u)
  SELECT r.* FROM task_roles r, me WHERE r.tenant_id = me.t AND (
    r.system_key = 'employee'
    OR (r.system_key = 'supervisor' AND task_heads_any(me.u))
    OR EXISTS (SELECT 1 FROM task_role_members m WHERE m.role_id = r.id AND (
         m.user_id = me.u OR m.group_key = 'everyone' OR (m.group_key = 'supervisors' AND task_heads_any(me.u))
         OR m.department_id IN (SELECT d.department_id FROM department_members d WHERE d.user_id = me.u AND d.tenant_id = me.t)
         OR m.department_id IN (SELECT d.id FROM departments d WHERE d.head_id = me.u AND d.tenant_id = me.t)
         OR m.project_id IN (SELECT p.project_id FROM project_members p WHERE p.user_id = me.u))))
$$;
-- The second argument is kept for its callers; a right that no role has is not there. Changing departments stays with the CRM roles (144).
CREATE OR REPLACE FUNCTION task_right(p_right TEXT, p_default BOOLEAN) RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_role TEXT;
BEGIN
  IF current_setting('app.system', true) = 'on' THEN RETURN true; END IF;
  SELECT role INTO v_role FROM memberships WHERE tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid AND status = 'active';
  IF v_role IS NULL THEN RETURN false; END IF;
  IF v_role IN ('owner', 'admin') THEN RETURN true; END IF;
  IF p_right = 'departments_edit' THEN
    RETURN EXISTS (SELECT 1 FROM crm_roles r JOIN memberships me ON me.tenant_id = r.tenant_id
      WHERE r.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND me.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
        AND (r.system_key IS NOT DISTINCT FROM 'administrator' OR (r.rights ->> p_right)::boolean)
        AND (EXISTS (SELECT 1 FROM crm_role_members m WHERE m.role_id = r.id AND m.user_id = me.user_id)
             OR (r.is_default AND NOT EXISTS (SELECT 1 FROM crm_role_members m WHERE m.tenant_id = r.tenant_id AND m.user_id = me.user_id))));
  END IF;
  RETURN EXISTS (SELECT 1 FROM my_task_roles() r WHERE r.system_key IS NOT DISTINCT FROM 'full' OR (r.rights ->> p_right)::boolean);
END $$;

-- Where a person works: their department and the ones they head.
CREATE FUNCTION task_departments_of(p_user UUID) RETURNS UUID[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(array_agg(x.id), '{}') FROM (
    SELECT department_id AS id FROM department_members WHERE user_id = p_user AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    UNION SELECT id FROM departments WHERE head_id = p_user AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid) x
$$;
-- Whether someone works in the person's own department, or under them. People in no department are in one together: the company itself.
CREATE FUNCTION task_own_department(p_user UUID) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.d && b.d OR (a.d = '{}' AND b.d = '{}') OR task_is_head_of(p_user)
    FROM (SELECT task_departments_of(p_user) AS d) a, (SELECT task_departments_of(NULLIF(current_setting('app.user_id', true), '')::uuid) AS d) b
$$;
-- The people whose tasks the person sees because of a role or because they head them. NULL means everyone's.
CREATE FUNCTION task_people() RETURNS UUID[] LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_me UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_own BOOLEAN := task_right('dept_view', false);
  v_other BOOLEAN := task_right('other_view', false);
  v_mine UUID[] := task_departments_of(v_me);
  v_out UUID[];
BEGIN
  IF v_own AND v_other THEN RETURN NULL; END IF;
  WITH RECURSIVE down AS (
    SELECT id, 1 AS n FROM departments WHERE tenant_id = v_tenant AND head_id = v_me
    UNION SELECT d.id, down.n + 1 FROM down JOIN departments d ON d.parent_id = down.id AND d.tenant_id = v_tenant WHERE down.n < 20
  ), works AS (
    SELECT user_id, department_id FROM department_members WHERE tenant_id = v_tenant
    UNION SELECT head_id, id FROM departments WHERE tenant_id = v_tenant AND head_id IS NOT NULL
  ), side AS (
    SELECT p.user_id, bool_or(w.department_id IN (SELECT id FROM down)) AS under,
           CASE WHEN bool_and(w.department_id IS NULL) THEN v_mine = '{}' ELSE bool_or(w.department_id = ANY (v_mine)) END AS own
      FROM memberships p LEFT JOIN works w ON w.user_id = p.user_id WHERE p.tenant_id = v_tenant GROUP BY p.user_id
  )
  SELECT COALESCE(array_agg(user_id), '{}') INTO v_out FROM side WHERE under OR (CASE WHEN own OR under THEN v_own ELSE v_other END);
  RETURN v_out;
END $$;

-- A person may give work to this colleague: by the rights for their own department or for others, or as fellow members of the project.
CREATE FUNCTION task_can_assign(p_user UUID, p_project UUID) RETURNS BOOLEAN LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE me UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF p_user = me OR task_is_admin() THEN RETURN true; END IF;
  IF p_project IS NOT NULL AND (SELECT count(*) FROM project_members WHERE project_id = p_project AND user_id IN (me, p_user)) = 2 THEN RETURN true; END IF;
  IF task_is_head_of(p_user) THEN RETURN true; END IF;
  RETURN task_right(CASE WHEN task_own_department(p_user) THEN 'dept_assign' ELSE 'other_assign' END || CASE WHEN task_heads_any(p_user) THEN '_head' ELSE '' END, false);
END $$;

-- ---------------------------------------------------------------- projects
-- The content of a public project is open to every employee; of a private one to its members.
CREATE OR REPLACE FUNCTION project_can(p_project UUID, p_action TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_role TEXT;
  v_need TEXT;
BEGIN
  IF NOT can_see_project(p_project) THEN RETURN false; END IF;
  IF task_is_admin() THEN RETURN true; END IF;
  SELECT role INTO v_role FROM project_members WHERE project_id = p_project AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid;
  IF v_role = 'owner' THEN RETURN true; END IF;
  IF p_action = 'permissions' THEN RETURN false; END IF;
  IF p_action = 'settings' THEN RETURN COALESCE(v_role = 'moderator', false); END IF;
  SELECT COALESCE(permissions ->> p_action, CASE WHEN p_action IN ('view', 'create', 'move') THEN 'all' ELSE 'moderators' END) INTO v_need FROM projects WHERE id = p_project;
  IF v_role IS NULL THEN RETURN p_action = 'view' AND v_need = 'all'; END IF;
  RETURN v_need = 'all' OR (v_need = 'moderators' AND v_role = 'moderator');
END $$;

-- ---------------------------------------------------------------- who sees a task
-- Tasks the person takes part in, those of flows they run or that wait for someone of the flow to take them, and what is under the tasks they made, do or take part in. Not under a task in a private project they are outside of.
CREATE FUNCTION my_task_parts() RETURNS SETOF UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH RECURSIVE me AS (SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid AS t, NULLIF(current_setting('app.user_id', true), '')::uuid AS u),
  parts AS (
    SELECT p.task_id AS id FROM task_participants p, me WHERE p.user_id = me.u AND p.tenant_id = me.t
    UNION SELECT t.id FROM me, tasks t JOIN task_flows f ON f.id = t.flow_id WHERE t.tenant_id = me.t
      AND (f.owner_id = me.u OR (t.flow_waiting AND EXISTS (SELECT 1 FROM task_flow_members m WHERE m.flow_id = f.id AND m.user_id = me.u)))
  ),
  under AS (
    SELECT s.id, s.project_id, 1 AS n FROM me, tasks s JOIN tasks p ON p.id = s.parent_task_id
     WHERE s.tenant_id = me.t AND s.parent_task_id IS NOT NULL AND (p.responsible_id = me.u OR p.created_by = me.u OR p.id IN (SELECT id FROM parts))
    UNION SELECT s.id, s.project_id, under.n + 1 FROM under JOIN tasks s ON s.parent_task_id = under.id WHERE under.n < 20
  )
  SELECT id FROM parts UNION SELECT id FROM under WHERE can_see_project(project_id)
$$;
CREATE FUNCTION task_projects_open() RETURNS SETOF UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p.id FROM projects p WHERE p.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_project(p.id)
$$;
-- Whoever takes part in a task sees that task, also in a private project they are not in; the project itself stays closed to them.
CREATE OR REPLACE FUNCTION task_visible(p_id UUID, p_project UUID, p_responsible UUID, p_creator UUID) RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  me UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_people UUID[];
BEGIN
  IF current_setting('app.system', true) = 'on' THEN RETURN true; END IF;
  IF p_responsible = me OR p_creator = me OR p_id IN (SELECT my_task_parts()) THEN RETURN true; END IF;
  IF NOT can_see_project(p_project) THEN RETURN false; END IF;
  IF p_project IS NOT NULL AND project_can(p_project, 'view') THEN RETURN true; END IF;
  v_people := task_people();
  RETURN v_people IS NULL OR p_responsible = ANY (v_people) OR p_creator = ANY (v_people);
END $$;
-- The project no longer decides alone: a person reads, and works on, the one task they take part in.
DROP POLICY tasks_all ON tasks;
CREATE POLICY tasks_all ON tasks FOR ALL USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tasks_into ON tasks AS RESTRICTIVE FOR INSERT WITH CHECK (can_see_project(project_id));
CREATE POLICY tasks_upd ON tasks AS RESTRICTIVE FOR UPDATE USING (can_see_project(project_id) OR task_visible(id, project_id, responsible_id, created_by))
  WITH CHECK (can_see_project(project_id) OR task_visible(id, project_id, responsible_id, created_by));
CREATE POLICY tasks_del ON tasks AS RESTRICTIVE FOR DELETE USING (can_see_project(project_id) OR task_visible(id, project_id, responsible_id, created_by));
DROP POLICY tasks_visible ON tasks;
CREATE POLICY tasks_visible ON tasks AS RESTRICTIVE FOR SELECT USING (
  responsible_id = NULLIF(current_setting('app.user_id', true), '')::uuid OR created_by = NULLIF(current_setting('app.user_id', true), '')::uuid
  OR project_id IN (SELECT task_projects_in_view())
  OR ((project_id IS NULL OR project_id IN (SELECT task_projects_open()))
      AND ((SELECT task_people() IS NULL) OR responsible_id = ANY ((SELECT task_people())::uuid[]) OR created_by = ANY ((SELECT task_people())::uuid[])))
  OR id IN (SELECT my_task_parts())
  OR current_setting('app.system', true) = 'on');

-- Everything the person may do with one task.
CREATE OR REPLACE FUNCTION task_rights(p_task UUID) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  t RECORD;
  me UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_admin BOOLEAN := task_is_admin();
  v_creator BOOLEAN; v_resp BOOLEAN; v_helper BOOLEAN; v_head BOOLEAN; v_own BOOLEAN; v_edit BOOLEAN; v_approve BOOLEAN; v_done BOOLEAN; v_exempt BOOLEAN;
  v_side TEXT;
BEGIN
  SELECT * INTO t FROM tasks WHERE id = p_task AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_creator := COALESCE(t.created_by = me, false);
  v_resp := COALESCE(t.responsible_id = me, false);
  v_done := t.status = 'done';
  v_helper := EXISTS (SELECT 1 FROM task_participants x WHERE x.task_id = t.id AND x.user_id = me AND x.role = 'helper');
  v_head := task_is_head_of(t.responsible_id) OR task_is_head_of(t.created_by);
  v_own := task_own_department(t.responsible_id) OR task_own_department(t.created_by);
  v_side := CASE WHEN v_own THEN 'dept' ELSE 'other' END;
  v_approve := v_admin OR v_creator OR v_head;
  v_edit := v_admin OR v_head
    OR (v_creator AND (NOT v_done OR task_right('creator_edit_done', false)))
    OR task_right(v_side || CASE WHEN v_done THEN '_edit_done' ELSE '_edit' END, false)
    OR (t.project_id IS NOT NULL AND project_can(t.project_id, 'edit'))
    OR (v_resp AND NOT v_done AND task_right('assignee_edit', false));
  -- A required summary is not asked of an admin, the creator, or a supervisor of the creator, the assignee or a participant.
  v_exempt := v_approve OR EXISTS (SELECT 1 FROM task_participants x WHERE x.task_id = t.id AND x.role = 'helper' AND task_is_head_of(x.user_id));
  RETURN jsonb_build_object(
    'admin', v_admin, 'creator', v_creator, 'responsible', v_resp, 'helper', v_helper, 'head', v_head, 'edit', v_edit, 'approve', v_approve, 'no_summary', v_exempt,
    'pass', v_edit OR (v_resp AND (task_right('assignee_delegate', false) OR task_right('assignee_change', false))),
    'delegate', v_resp AND task_right('assignee_delegate', false),
    'people', v_edit OR (v_resp AND task_right('assignee_participants', false)),
    'checklist_edit', v_edit OR ((v_resp OR v_helper) AND task_right('assignee_checklist_edit', false)),
    'checklist_add', v_edit OR ((v_resp OR v_helper) AND (task_right('assignee_checklist_edit', false) OR task_right('assignee_checklist_add', false))),
    'delete', v_admin OR (v_creator AND task_right('creator_delete', false)) OR task_right(v_side || '_delete', false) OR (t.project_id IS NOT NULL AND project_can(t.project_id, 'delete')),
    'work', v_edit OR v_approve OR v_resp OR v_helper OR (t.project_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM project_members m WHERE m.project_id = t.project_id AND m.user_id = me) AND project_can(t.project_id, 'move')));
END $$;

-- ---------------------------------------------------------------- templates: who may use and who may change each one (20883624)
CREATE TABLE task_template_access (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  template_id UUID NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('full', 'read')),
  everyone BOOLEAN,
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  department_id UUID,
  project_id UUID,
  CHECK (num_nonnulls(everyone, user_id, department_id, project_id) = 1),
  UNIQUE NULLS NOT DISTINCT (template_id, everyone, user_id, department_id, project_id),
  FOREIGN KEY (tenant_id, template_id) REFERENCES task_templates (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, department_id) REFERENCES departments (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE
);
-- Everyone could use every template until now, and still can.
INSERT INTO task_template_access (tenant_id, template_id, level, everyone) SELECT tenant_id, id, 'read', true FROM task_templates;

-- 'full', 'read' or NULL.
CREATE FUNCTION task_template_level(p_template UUID, p_author UUID) RETURNS TEXT LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  me UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_side TEXT;
  v_level TEXT;
BEGIN
  IF p_author = me OR task_is_admin() THEN RETURN 'full'; END IF;
  v_side := CASE WHEN task_own_department(p_author) THEN 'tpl_dept' ELSE 'tpl_other' END;
  IF task_right(v_side || '_edit', false) THEN RETURN 'full'; END IF;
  SELECT min(a.level) INTO v_level FROM task_template_access a WHERE a.template_id = p_template AND (a.everyone OR a.user_id = me
    OR a.department_id IN (SELECT d.department_id FROM department_members d WHERE d.user_id = me) OR a.department_id IN (SELECT d.id FROM departments d WHERE d.head_id = me)
    OR a.project_id IN (SELECT p.project_id FROM project_members p WHERE p.user_id = me));
  RETURN COALESCE(v_level, CASE WHEN task_right(v_side || '_view', false) THEN 'read' END);
END $$;
DROP POLICY task_templates_see ON task_templates;
DROP POLICY task_templates_upd ON task_templates;
DROP POLICY task_templates_del ON task_templates;
CREATE POLICY task_templates_see ON task_templates AS RESTRICTIVE FOR SELECT
  USING (created_by = NULLIF(current_setting('app.user_id', true), '')::uuid OR (can_see_project(NULLIF(data ->> 'project_id', '')::uuid) AND task_template_level(id, created_by) IS NOT NULL));
CREATE POLICY task_templates_ins ON task_templates AS RESTRICTIVE FOR INSERT WITH CHECK ((SELECT task_right('tpl_create', false)));
CREATE POLICY task_templates_upd ON task_templates AS RESTRICTIVE FOR UPDATE USING (task_template_level(id, created_by) = 'full');
CREATE POLICY task_templates_del ON task_templates AS RESTRICTIVE FOR DELETE USING (task_template_level(id, created_by) = 'full' OR (SELECT task_right('tpl_delete', false)));

-- ---------------------------------------------------------------- policies
DO $$
DECLARE
  t TEXT;
  mine CONSTANT TEXT := $q$tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid$q$;
  may CONSTANT TEXT := $q$(SELECT task_right('task_access', false))$q$;
BEGIN
  FOREACH t IN ARRAY ARRAY['task_roles', 'task_role_members', 'task_template_access'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL USING (%s) WITH CHECK (%s)', t || '_tenant', t, mine, mine);
    CONTINUE WHEN t = 'task_template_access';
    EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR INSERT WITH CHECK (%s)', t || '_ins', t, may);
    EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR UPDATE USING (%s)', t || '_upd', t, may);
    EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR DELETE USING (%s)', t || '_del', t, may);
  END LOOP;
END $$;
-- Only whoever may change a template says who else may.
CREATE POLICY task_template_access_see ON task_template_access AS RESTRICTIVE FOR ALL USING (EXISTS (SELECT 1 FROM task_templates x WHERE x.id = template_id))
  WITH CHECK (EXISTS (SELECT 1 FROM task_templates x WHERE x.id = template_id AND task_template_level(x.id, x.created_by) = 'full'));
GRANT SELECT, INSERT, UPDATE, DELETE ON task_roles, task_role_members, task_template_access TO crm_app;
DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['task_heads_any(uuid)', 'my_task_roles()', 'task_departments_of(uuid)', 'task_own_department(uuid)', 'task_people()', 'task_can_assign(uuid, uuid)', 'my_task_parts()', 'task_projects_open()', 'task_template_level(uuid, uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO crm_app', f);
  END LOOP;
  REVOKE ALL ON FUNCTION task_roles_seed(UUID) FROM PUBLIC;
END $$;
