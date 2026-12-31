-- Tasks after Bitrix24, phases 1 to 3 (docs/TASKS-PLAN.md): TSK-01 files, TSK-11, TSK-13 to TSK-18, ADM-07 (small form).
--
-- * Who sees a task is decided here, in row-level security: everyone in the company unless a role switches "see all tasks" off, and for a
--   project's tasks by the project. Who may change one is worked out by task_rights(), which the API asks before every change.
-- * Tasks go to the recycle bin like the CRM records (034): a restrictive policy hides them, with their subtasks.
-- * A timer stops by itself when its task is done, waiting or deleted, whoever or whatever did that.

-- ---------------------------------------------------------------- departments (ADM-07, small form)
CREATE TABLE departments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  parent_id UUID,
  head_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES departments (tenant_id, id) ON DELETE SET NULL (parent_id)
);
CREATE UNIQUE INDEX departments_name ON departments (tenant_id, lower(name));
-- One department per person.
CREATE TABLE department_members (
  tenant_id UUID NOT NULL,
  department_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (tenant_id, user_id),
  FOREIGN KEY (tenant_id, department_id) REFERENCES departments (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX department_members_department ON department_members (tenant_id, department_id);

-- ---------------------------------------------------------------- company-wide task settings
CREATE TABLE task_settings (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  -- Working days from today for a new task without a deadline; NULL switches it off.
  default_deadline_days INTEGER DEFAULT 5 CHECK (default_deadline_days BETWEEN 1 AND 365),
  -- Hours after the deadline when the assignee's department head is told; NULL switches it off.
  escalate_after_hours INTEGER DEFAULT 24 CHECK (escalate_after_hours BETWEEN 1 AND 720),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- tasks
ALTER TABLE tasks
  ADD COLUMN needs_approval BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN require_result BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN allow_deadline_change BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN deadline_reason_required BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN deadline_max_changes INTEGER CHECK (deadline_max_changes BETWEEN 1 AND 100),
  ADD COLUMN deadline_max_date TIMESTAMPTZ,
  -- How many times the assignee has moved it.
  ADD COLUMN deadline_changes INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN skip_weekends BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN auto_complete BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN track_time BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN time_estimate_minutes INTEGER CHECK (time_estimate_minutes BETWEEN 1 AND 600000),
  ADD COLUMN started_at TIMESTAMPTZ,
  ADD COLUMN completed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN custom JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(custom) = 'object'),
  ADD COLUMN deleted_at TIMESTAMPTZ,
  ADD COLUMN deleted_by UUID REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX tasks_in_bin ON tasks (tenant_id, deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX tasks_tenant_deadline ON tasks (tenant_id, deadline) WHERE status <> 'done' AND deleted_at IS NULL;

-- ---------------------------------------------------------------- projects
ALTER TABLE projects
  ADD COLUMN goal TEXT CHECK (length(goal) <= 1000),
  ADD COLUMN start_date DATE,
  ADD COLUMN tags TEXT[] NOT NULL DEFAULT '{}',
  -- view, create, move, edit, delete, invite: 'all' members, 'moderators' (and the owner), or the 'owner' only. Missing keys take the default.
  ADD COLUMN permissions JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(permissions) = 'object'),
  ADD COLUMN archived_at TIMESTAMPTZ;
ALTER TABLE project_members DROP CONSTRAINT project_members_role_check;
ALTER TABLE project_members ADD CONSTRAINT project_members_role_check CHECK (role IN ('owner', 'moderator', 'member'));
CREATE UNIQUE INDEX project_members_one_owner ON project_members (project_id) WHERE role = 'owner';

-- The project's own group chat. Its members follow the project's.
ALTER TABLE chats ADD COLUMN project_id UUID;
ALTER TABLE chats ADD CONSTRAINT chats_project FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE SET NULL (project_id);
CREATE UNIQUE INDEX chats_one_per_project ON chats (project_id) WHERE project_id IS NOT NULL;

-- The project's chat, also for a member who left it: they are put back by joining again, not by a second chat.
CREATE FUNCTION project_chat(p_project UUID) RETURNS UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT id FROM chats WHERE project_id = p_project AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE FUNCTION project_chat_members_sync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO chat_members (tenant_id, chat_id, user_id) SELECT c.tenant_id, c.id, NEW.user_id FROM chats c WHERE c.project_id = NEW.project_id ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM chat_members m USING chats c WHERE c.project_id = OLD.project_id AND m.chat_id = c.id AND m.user_id = OLD.user_id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER project_members_chat AFTER INSERT OR DELETE ON project_members FOR EACH ROW EXECUTE FUNCTION project_chat_members_sync();

-- ---------------------------------------------------------------- who may do what
-- A yes-or-no task right of the person's roles. Unlike crm_right(), a right nobody has set takes its default.
CREATE FUNCTION task_right(p_right TEXT, p_default BOOLEAN) RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_user UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_role TEXT;
  v_any BOOLEAN;
BEGIN
  IF current_setting('app.system', true) = 'on' THEN RETURN true; END IF;
  IF v_tenant IS NULL OR v_user IS NULL THEN RETURN false; END IF;
  SELECT role INTO v_role FROM memberships WHERE tenant_id = v_tenant AND user_id = v_user AND status = 'active';
  IF v_role IS NULL THEN RETURN false; END IF;
  IF v_role IN ('owner', 'admin') THEN RETURN true; END IF;
  SELECT bool_or(r.system_key IS NOT DISTINCT FROM 'administrator' OR COALESCE((r.rights ->> p_right)::boolean, p_default)) INTO v_any FROM crm_roles r
   WHERE r.tenant_id = v_tenant
     AND (r.id IN (SELECT mm.role_id FROM crm_role_members mm WHERE mm.tenant_id = v_tenant AND mm.user_id = v_user)
          OR (r.is_default AND NOT EXISTS (SELECT 1 FROM crm_role_members x WHERE x.tenant_id = v_tenant AND x.user_id = v_user)));
  RETURN COALESCE(v_any, p_default);
END $$;

CREATE FUNCTION task_is_admin() RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(current_setting('app.system', true) = 'on', false) OR EXISTS (
    SELECT 1 FROM memberships WHERE tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
      AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid AND status = 'active' AND role IN ('owner', 'admin'))
$$;

-- The heads over a person, nearest first: of their department, then of the ones above it. Never the person themselves.
CREATE FUNCTION department_heads(p_user UUID) RETURNS TABLE (user_id UUID, depth INTEGER)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH RECURSIVE up AS (
    SELECT d.id, d.parent_id, d.head_id, 1 AS depth FROM department_members m JOIN departments d ON d.id = m.department_id
     WHERE m.user_id = p_user AND m.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    UNION ALL
    SELECT d.id, d.parent_id, d.head_id, up.depth + 1 FROM up JOIN departments d ON d.id = up.parent_id WHERE up.depth < 20
  )
  SELECT up.head_id, min(up.depth) FROM up WHERE up.head_id IS NOT NULL AND up.head_id <> p_user GROUP BY up.head_id ORDER BY 2
$$;
CREATE FUNCTION task_is_head_of(p_user UUID) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM department_heads(p_user) h WHERE h.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
$$;

-- Private projects: members only. Work of the system sees every project.
CREATE OR REPLACE FUNCTION can_see_project(p_project_id UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p_project_id IS NULL OR EXISTS (
    SELECT 1 FROM projects p
    WHERE p.id = p_project_id
      AND p.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
      AND (NOT p.is_private
        OR current_setting('app.system', true) = 'on'
        OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid))
  )
$$;

-- What the person may do in a project: view, create, move, edit, delete, invite; 'settings' and 'permissions' are the owner's and the moderators'.
CREATE FUNCTION project_can(p_project UUID, p_action TEXT) RETURNS BOOLEAN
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
  -- A public project's tasks are open to colleagues outside it, unless their role keeps other people's tasks from them.
  IF v_role IS NULL THEN RETURN p_action = 'view' AND v_need = 'all' AND task_right('tasks_view', true); END IF;
  RETURN v_need = 'all' OR (v_need = 'moderators' AND v_role = 'moderator');
END $$;

CREATE FUNCTION task_visible(p_id UUID, p_project UUID, p_responsible UUID, p_creator UUID) RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  me UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF current_setting('app.system', true) = 'on' THEN RETURN true; END IF;
  IF NOT can_see_project(p_project) THEN RETURN false; END IF;
  IF p_responsible = me OR p_creator = me THEN RETURN true; END IF;
  IF p_project IS NULL THEN IF task_right('tasks_view', true) THEN RETURN true; END IF;
  ELSIF project_can(p_project, 'view') THEN RETURN true; END IF;
  RETURN EXISTS (SELECT 1 FROM task_participants t WHERE t.task_id = p_id AND t.user_id = me) OR task_is_head_of(p_responsible) OR task_is_head_of(p_creator);
END $$;

CREATE OR REPLACE FUNCTION can_see_task(p_task_id UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM tasks t WHERE t.id = p_task_id AND t.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
      AND (t.deleted_at IS NULL OR current_setting('app.show_deleted', true) = 'on')
      AND task_visible(t.id, t.project_id, t.responsible_id, t.created_by))
$$;

-- The projects whose tasks the person may see, so a long list asks once and not for every row.
CREATE FUNCTION task_projects_in_view() RETURNS SETOF UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p.id FROM projects p WHERE p.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND project_can(p.id, 'view')
$$;
CREATE POLICY tasks_visible ON tasks AS RESTRICTIVE FOR SELECT
  USING ((project_id IS NULL AND (SELECT task_right('tasks_view', true))) OR project_id IN (SELECT task_projects_in_view())
    OR task_visible(id, project_id, responsible_id, created_by));
CREATE POLICY tasks_hide_deleted ON tasks AS RESTRICTIVE FOR ALL
  USING (deleted_at IS NULL OR current_setting('app.show_deleted', true) = 'on') WITH CHECK (true);

-- Everything the person may do with one task. edit: every field. work: its status, checklist ticks and time. approve: accept or send back.
CREATE FUNCTION task_rights(p_task UUID) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  t RECORD;
  me UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_admin BOOLEAN := task_is_admin();
  v_helper BOOLEAN;
  v_head BOOLEAN;
  v_edit BOOLEAN;
  v_approve BOOLEAN;
BEGIN
  SELECT * INTO t FROM tasks WHERE id = p_task AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_helper := EXISTS (SELECT 1 FROM task_participants x WHERE x.task_id = t.id AND x.user_id = me AND x.role = 'helper');
  v_head := task_is_head_of(t.responsible_id) OR task_is_head_of(t.created_by);
  v_approve := v_admin OR COALESCE(t.created_by = me, false) OR v_head;
  v_edit := v_approve OR task_right('tasks_edit', false)
    OR (t.project_id IS NOT NULL AND project_can(t.project_id, 'edit'))
    OR (COALESCE(t.responsible_id = me, false) AND task_right('tasks_assignee_edit', false));
  RETURN jsonb_build_object(
    'admin', v_admin, 'creator', COALESCE(t.created_by = me, false), 'responsible', COALESCE(t.responsible_id = me, false), 'helper', v_helper, 'head', v_head,
    'edit', v_edit, 'approve', v_approve,
    'delete', v_admin OR COALESCE(t.created_by = me, false) OR task_right('tasks_delete', false) OR (t.project_id IS NOT NULL AND project_can(t.project_id, 'delete')),
    'work', v_edit OR COALESCE(t.responsible_id = me, false) OR v_helper OR (t.project_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM project_members m WHERE m.project_id = t.project_id AND m.user_id = me) AND project_can(t.project_id, 'move')));
END $$;

-- ---------------------------------------------------------------- recycle bin
-- Subtasks go to the bin with their task and come back with it: the ones that went at the same moment.
CREATE FUNCTION tasks_bin_children() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.deleted_at IS NOT NULL THEN
    UPDATE tasks SET deleted_at = NEW.deleted_at, deleted_by = NEW.deleted_by WHERE parent_task_id = NEW.id AND tenant_id = NEW.tenant_id AND deleted_at IS NULL;
  ELSE
    UPDATE tasks SET deleted_at = NULL, deleted_by = NULL WHERE parent_task_id = NEW.id AND tenant_id = NEW.tenant_id AND deleted_at = OLD.deleted_at;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER tasks_bin AFTER UPDATE OF deleted_at ON tasks FOR EACH ROW WHEN (OLD.deleted_at IS DISTINCT FROM NEW.deleted_at) EXECUTE FUNCTION tasks_bin_children();

-- The to-do counters of leads and deals leave out tasks in the bin.
CREATE OR REPLACE FUNCTION crm_item_summary(p_type TEXT, p_id UUID)
RETURNS TABLE (deadlines TIMESTAMPTZ[], undated INTEGER, incoming INTEGER)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(array_agg(i.deadline ORDER BY i.deadline) FILTER (WHERE NOT i.incoming AND i.deadline IS NOT NULL), '{}'::timestamptz[]),
         (count(*) FILTER (WHERE NOT i.incoming AND i.deadline IS NULL))::integer,
         (count(*) FILTER (WHERE i.incoming))::integer
    FROM (
      SELECT t.deadline, false AS incoming FROM tasks t WHERE t.related_type = p_type AND t.related_id = p_id AND t.status <> 'done' AND t.deleted_at IS NULL
      UNION ALL
      SELECT a.deadline, (a.kind = 'incoming') FROM crm_activities a WHERE p_type = 'lead' AND a.lead_id = p_id AND a.completed_at IS NULL
      UNION ALL
      SELECT a.deadline, (a.kind = 'incoming') FROM crm_activities a WHERE p_type = 'deal' AND a.deal_id = p_id AND a.completed_at IS NULL
    ) i
$$;
DROP TRIGGER tasks_items_update ON tasks;
CREATE TRIGGER tasks_items_update AFTER UPDATE OF status, deadline, related_type, related_id, deleted_at ON tasks
  FOR EACH ROW WHEN (OLD.related_type IN ('lead', 'deal') OR NEW.related_type IN ('lead', 'deal')) EXECUTE FUNCTION crm_tasks_refresh_items();

CREATE OR REPLACE FUNCTION crm_purge_recycle_bin() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  t TEXT;
  n integer := 0;
  c integer;
BEGIN
  FOREACH t IN ARRAY ARRAY['leads', 'deals', 'contacts', 'companies', 'invoices', 'crm_items', 'tasks'] LOOP
    EXECUTE format('DELETE FROM %I WHERE deleted_at < now() - interval ''30 days''', t);
    GET DIAGNOSTICS c = ROW_COUNT; n := n + c;
  END LOOP;
  RETURN n;
END;
$$;

-- ---------------------------------------------------------------- checklists (TSK-15)
CREATE TABLE task_checklists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  task_id UUID NOT NULL,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX task_checklists_task ON task_checklists (tenant_id, task_id, position);
ALTER TABLE task_checklist_items
  ADD COLUMN checklist_id UUID,
  ADD COLUMN parent_item_id UUID,
  ADD COLUMN is_important BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD CONSTRAINT task_checklist_items_key UNIQUE (tenant_id, id);
INSERT INTO task_checklists (tenant_id, task_id, name) SELECT DISTINCT tenant_id, task_id, 'Checklist' FROM task_checklist_items;
UPDATE task_checklist_items i SET checklist_id = c.id FROM task_checklists c WHERE c.task_id = i.task_id;
ALTER TABLE task_checklist_items
  ALTER COLUMN checklist_id SET NOT NULL,
  ADD FOREIGN KEY (tenant_id, checklist_id) REFERENCES task_checklists (tenant_id, id) ON DELETE CASCADE,
  ADD FOREIGN KEY (tenant_id, parent_item_id) REFERENCES task_checklist_items (tenant_id, id) ON DELETE CASCADE;

-- ---------------------------------------------------------------- status summaries, files, time, each person's own marks
CREATE TABLE task_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  task_id UUID NOT NULL,
  author_id UUID NOT NULL REFERENCES users(id),
  body TEXT NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 10000),
  -- The comment it was made from. The text is a copy, so it does not follow the comment.
  comment_id UUID REFERENCES task_comments(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX task_results_task ON task_results (tenant_id, task_id, created_at);

CREATE TABLE task_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  task_id UUID NOT NULL,
  result_id UUID,
  file_id UUID NOT NULL UNIQUE REFERENCES stored_files(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  content_type TEXT NOT NULL CHECK (length(content_type) <= 100),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, result_id) REFERENCES task_results (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX task_files_task ON task_files (tenant_id, task_id, created_at);
CREATE TRIGGER task_files_cleanup AFTER DELETE ON task_files FOR EACH ROW EXECUTE FUNCTION crm_activity_files_delete_bytes();

CREATE TABLE task_time_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  task_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id),
  source TEXT NOT NULL CHECK (source IN ('timer', 'manual')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- NULL while the timer runs.
  ended_at TIMESTAMPTZ,
  seconds INTEGER NOT NULL DEFAULT 0 CHECK (seconds >= 0),
  comment TEXT CHECK (length(comment) <= 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE,
  CHECK (source = 'timer' OR ended_at IS NOT NULL)
);
CREATE INDEX task_time_task ON task_time_entries (tenant_id, task_id, started_at);
CREATE INDEX task_time_user ON task_time_entries (tenant_id, user_id, started_at);
-- One running timer per person in a company.
CREATE UNIQUE INDEX task_time_one_running ON task_time_entries (tenant_id, user_id) WHERE ended_at IS NULL;

CREATE FUNCTION tasks_stop_timers() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE task_time_entries SET ended_at = clock_timestamp(), seconds = GREATEST(0, extract(epoch FROM clock_timestamp() - started_at))::integer
   WHERE tenant_id = NEW.tenant_id AND task_id = NEW.id AND ended_at IS NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER tasks_timers AFTER UPDATE OF status, deleted_at ON tasks FOR EACH ROW
  WHEN (NEW.status IN ('done', 'waiting') OR NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION tasks_stop_timers();

CREATE TABLE task_user_state (
  tenant_id UUID NOT NULL,
  task_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_at TIMESTAMPTZ,
  favourite BOOLEAN NOT NULL DEFAULT false,
  muted BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (task_id, user_id),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX task_user_state_user ON task_user_state (tenant_id, user_id);
-- Who among these people has muted the task: a notification may ask, though each person's marks are their own.
CREATE FUNCTION task_muted_by(p_task UUID, p_users UUID[]) RETURNS TABLE (user_id UUID)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.user_id FROM task_user_state s WHERE s.task_id = p_task AND s.muted AND s.user_id = ANY (p_users)
    AND s.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

-- ---------------------------------------------------------------- policies
DO $$
DECLARE
  t TEXT;
  mine CONSTANT TEXT := $q$tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid$q$;
BEGIN
  FOREACH t IN ARRAY ARRAY['task_checklists', 'task_results', 'task_files', 'task_time_entries', 'task_user_state'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL USING (%s AND can_see_task(task_id)) WITH CHECK (%s AND can_see_task(task_id))', t || '_all', t, mine, mine);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['departments', 'department_members', 'task_settings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL USING (%s) WITH CHECK (%s)', t || '_tenant', t, mine, mine);
    EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR INSERT WITH CHECK (task_is_admin())', t || '_ins', t);
    EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR UPDATE USING (task_is_admin())', t || '_upd', t);
    EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR DELETE USING (task_is_admin())', t || '_del', t);
  END LOOP;
END $$;
CREATE POLICY task_user_state_own ON task_user_state AS RESTRICTIVE FOR ALL
  USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid) WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON departments, department_members, task_settings, task_checklists, task_results, task_files, task_time_entries, task_user_state TO crm_app;

-- Custom fields and saved views for tasks.
DO $$
DECLARE t TEXT; def TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['custom_fields', 'saved_views'] LOOP
    SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conname = t || '_entity_check';
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_entity_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (entity = %L OR %s)', t, t || '_entity_check', CASE t WHEN 'custom_fields' THEN 'task' ELSE 'tasks' END, substr(def, 7));
  END LOOP;
END $$;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['task_right(text, boolean)', 'task_is_admin()', 'department_heads(uuid)', 'task_is_head_of(uuid)', 'task_projects_in_view()', 'project_can(uuid, text)',
    'task_visible(uuid, uuid, uuid, uuid)', 'task_rights(uuid)', 'task_muted_by(uuid, uuid[])', 'project_chat(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO crm_app', f);
  END LOOP;
END $$;
