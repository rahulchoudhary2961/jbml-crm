-- Projects as in Bitrix24 (TSK-03, TSK-18, COL-03; 25991003, 25977611, 24633004, 26002835, 25990819; docs/TASKS-GAPS.md, part F): a main chat in every
-- project, more chats inside it, messages that delete themselves, a picture, departments as members, and who may do what in all of it.

-- ---------------------------------------------------------------- chats of a project
ALTER TABLE chats
  ADD COLUMN project_main BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN auto_delete_hours INTEGER CHECK (auto_delete_hours BETWEEN 1 AND 8760);
UPDATE chats SET project_main = true WHERE project_id IS NOT NULL;
DROP INDEX chats_one_per_project;
CREATE UNIQUE INDEX chats_one_per_project ON chats (project_id) WHERE project_main;
CREATE INDEX chats_project ON chats (project_id) WHERE project_id IS NOT NULL;
-- Whoever made a project is not therefore in its main chat for ever, nor whoever made a chat inside one they can no longer see.
ALTER POLICY chats_select ON chats USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  AND (is_chat_member(id) OR (created_by = NULLIF(current_setting('app.user_id', true), '')::uuid AND NOT project_main AND can_see_project(project_id))));

-- An event is a line the system writes: who joined, a task that was added. It holds ids, and each reader sees the names they may see.
ALTER TABLE messages
  ADD COLUMN kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'event')),
  ADD COLUMN event JSONB,
  ADD COLUMN expires_at TIMESTAMPTZ;
ALTER TABLE messages DROP CONSTRAINT messages_body_check;
ALTER TABLE messages ADD CONSTRAINT messages_body_check CHECK (length(body) <= 10000 AND (length(btrim(body)) > 0 OR kind = 'event') AND (kind = 'event') = (event IS NOT NULL));
CREATE INDEX messages_expiring ON messages (expires_at) WHERE expires_at IS NOT NULL;
-- A reply outlives a message that has deleted itself.
ALTER TABLE messages DROP CONSTRAINT messages_tenant_id_parent_id_fkey;
ALTER TABLE messages ADD CONSTRAINT messages_tenant_id_parent_id_fkey FOREIGN KEY (tenant_id, parent_id) REFERENCES messages (tenant_id, id) ON DELETE SET NULL (parent_id);
CREATE INDEX messages_parent ON messages (parent_id) WHERE parent_id IS NOT NULL;

-- ---------------------------------------------------------------- projects
ALTER TABLE projects
  ADD COLUMN avatar_file_id UUID REFERENCES stored_files (id) ON DELETE SET NULL,
  ADD COLUMN default_tool TEXT NOT NULL DEFAULT 'chat' CHECK (default_tool IN ('chat', 'tasks', 'files', 'calendar', 'feed')),
  ADD COLUMN history_for_new BOOLEAN NOT NULL DEFAULT true,
  -- Which events are written in the main chat: members, task_created, task_done, meetings, posts. A missing one is on.
  ADD COLUMN notify JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(notify) = 'object');
CREATE FUNCTION project_avatar_cleanup() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM stored_files WHERE id = OLD.avatar_file_id;
  RETURN NULL;
END $$;
CREATE TRIGGER projects_avatar_changed AFTER UPDATE OF avatar_file_id ON projects FOR EACH ROW WHEN (OLD.avatar_file_id IS NOT NULL AND OLD.avatar_file_id IS DISTINCT FROM NEW.avatar_file_id) EXECUTE FUNCTION project_avatar_cleanup();
CREATE TRIGGER projects_avatar_gone AFTER DELETE ON projects FOR EACH ROW WHEN (OLD.avatar_file_id IS NOT NULL) EXECUTE FUNCTION project_avatar_cleanup();

-- Departments that are members as a whole: whoever joins one later joins the project too. Whoever leaves the department stays.
CREATE TABLE project_departments (
  tenant_id UUID NOT NULL,
  project_id UUID NOT NULL,
  department_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, department_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, department_id) REFERENCES departments (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX project_departments_department ON project_departments (department_id);
ALTER TABLE project_departments ENABLE ROW LEVEL SECURITY;
CREATE POLICY project_departments_all ON project_departments FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_project(project_id))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND project_can(project_id, 'invite'));
GRANT SELECT, INSERT, DELETE ON project_departments TO crm_app;

-- Who may do what. PROJECT_ACTIONS in projects.service.ts holds the same defaults. People outside a public project can only look.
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
  SELECT COALESCE(permissions ->> p_action, CASE WHEN p_action IN ('edit', 'delete', 'invite', 'post_hide', 'post_moderate', 'comment_moderate', 'calendar_edit', 'files_delete') THEN 'moderators' ELSE 'all' END)
    INTO v_need FROM projects WHERE id = p_project;
  IF v_role IS NULL THEN RETURN p_action IN ('view', 'post_view', 'comment_view', 'calendar_view', 'files_view') AND v_need = 'all'; END IF;
  RETURN v_need = 'all' OR (v_need = 'moderators' AND v_role = 'moderator');
END $$;

-- "View tasks where the user is an assignee" taken away: members then see neither the tasks of the project nor the ones they work on there, only those they made.
CREATE FUNCTION task_projects_blind() RETURNS SETOF UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p.id FROM projects p JOIN project_members m ON m.project_id = p.id AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
   WHERE p.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND p.permissions ->> 'view_own' IN ('moderators', 'owner')
     AND COALESCE(current_setting('app.system', true), '') <> 'on' AND NOT project_can(p.id, 'view_own') AND NOT project_can(p.id, 'view')
$$;
CREATE POLICY tasks_blind ON tasks AS RESTRICTIVE FOR SELECT
  USING (project_id IS NULL OR created_by = NULLIF(current_setting('app.user_id', true), '')::uuid OR project_id NOT IN (SELECT task_projects_blind()));
CREATE OR REPLACE FUNCTION task_visible(p_id UUID, p_project UUID, p_responsible UUID, p_creator UUID) RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  me UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_people UUID[];
BEGIN
  IF current_setting('app.system', true) = 'on' THEN RETURN true; END IF;
  IF p_creator = me THEN RETURN true; END IF;
  IF p_project IS NOT NULL AND p_project IN (SELECT task_projects_blind()) THEN RETURN false; END IF;
  IF p_responsible = me THEN RETURN true; END IF;
  IF can_see_project(p_project) THEN
    IF p_project IS NOT NULL AND project_can(p_project, 'view') THEN RETURN true; END IF;
    v_people := task_people();
    IF v_people IS NULL OR p_responsible = ANY (v_people) OR p_creator = ANY (v_people) THEN RETURN true; END IF;
  END IF;
  RETURN my_part_in(p_id);
END $$;

-- ---------------------------------------------------------------- what is written in a chat
CREATE FUNCTION chat_may_write(p_chat UUID) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE((SELECT NOT c.project_main OR project_can(c.project_id, 'write') FROM chats c WHERE c.id = p_chat AND c.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid), false)
$$;
ALTER POLICY messages_insert ON messages WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND is_chat_member(chat_id)
  AND author_id = NULLIF(current_setting('app.user_id', true), '')::uuid AND kind = 'text' AND chat_may_write(chat_id));
ALTER POLICY messages_update ON messages USING (author_id = NULLIF(current_setting('app.user_id', true), '')::uuid AND is_chat_member(chat_id) AND kind = 'text')
  WITH CHECK (author_id = NULLIF(current_setting('app.user_id', true), '')::uuid AND kind = 'text');
CREATE POLICY messages_expired ON messages AS RESTRICTIVE FOR SELECT USING (expires_at IS NULL OR expires_at > now());

-- A message keeps the period its chat had when it was written.
CREATE FUNCTION message_expiry() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  SELECT now() + make_interval(hours => c.auto_delete_hours) INTO NEW.expires_at FROM chats c WHERE c.id = NEW.chat_id;
  RETURN NEW;
END $$;
CREATE TRIGGER messages_expiry BEFORE INSERT ON messages FOR EACH ROW EXECUTE FUNCTION message_expiry();
CREATE FUNCTION messages_sweep() RETURNS INTEGER LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH gone AS (DELETE FROM messages WHERE expires_at <= now() RETURNING 1) SELECT count(*)::int FROM gone
$$;

-- Writes an event. Several people who come or go in one step make one line.
CREATE FUNCTION chat_event(p_chat UUID, p_event JSONB) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c chats;
  v_actor UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_last messages;
BEGIN
  SELECT * INTO c FROM chats WHERE id = p_chat;
  IF NOT FOUND THEN RETURN; END IF;
  IF p_event ? 'users' THEN
    SELECT * INTO v_last FROM messages WHERE chat_id = p_chat AND created_at = now() AND kind = 'event' AND event ->> 'type' = p_event ->> 'type' AND event ? 'users' LIMIT 1;
    IF FOUND THEN
      UPDATE messages SET event = jsonb_set(event, '{users}', (event -> 'users') || (p_event -> 'users')) WHERE id = v_last.id;
      RETURN;
    END IF;
  END IF;
  INSERT INTO messages (tenant_id, chat_id, author_id, body, kind, event) VALUES (c.tenant_id, p_chat, COALESCE(v_actor, c.created_by), '', 'event', p_event || jsonb_build_object('by_system', v_actor IS NULL));
  UPDATE chats SET last_message_at = now() WHERE id = p_chat;
END $$;
-- The same in the main chat of a project, when its owner wants to read about such things there.
CREATE FUNCTION project_event(p_project UUID, p_kind TEXT, p_event JSONB) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_chat UUID;
BEGIN
  SELECT c.id INTO v_chat FROM projects p JOIN chats c ON c.project_id = p.id AND c.project_main
   WHERE p.id = p_project AND COALESCE((p.notify ->> p_kind)::boolean, true);
  IF v_chat IS NOT NULL THEN PERFORM chat_event(v_chat, p_event); END IF;
END $$;

CREATE FUNCTION chat_auto_delete_said() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM chat_event(NEW.id, jsonb_build_object('type', 'auto_delete', 'hours', NEW.auto_delete_hours));
  RETURN NULL;
END $$;
CREATE TRIGGER chats_auto_delete AFTER UPDATE OF auto_delete_hours ON chats FOR EACH ROW WHEN (OLD.auto_delete_hours IS DISTINCT FROM NEW.auto_delete_hours) EXECUTE FUNCTION chat_auto_delete_said();

-- Who may set or change it: either person of a one-to-one chat, whoever made a group, those who run the project, and admins.
CREATE FUNCTION chat_may_expire(p_chat UUID) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE((SELECT (is_chat_member(c.id) AND (c.kind = 'direct' OR (NOT c.project_main AND c.created_by = NULLIF(current_setting('app.user_id', true), '')::uuid) OR task_is_admin())) OR (c.project_id IS NOT NULL AND (c.project_main OR is_chat_member(c.id)) AND project_can(c.project_id, 'settings'))
    FROM chats c WHERE c.id = p_chat AND c.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid), false)
$$;
CREATE FUNCTION chat_set_auto_delete(p_chat UUID, p_hours INTEGER) RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT chat_may_expire(p_chat) THEN RETURN false; END IF;
  UPDATE chats SET auto_delete_hours = p_hours WHERE id = p_chat;
  RETURN true;
END $$;

-- ---------------------------------------------------------------- the main chat, and who is in the chats of a project
CREATE OR REPLACE FUNCTION project_chat(p_project UUID) RETURNS UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT id FROM chats WHERE project_id = p_project AND project_main AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;
CREATE FUNCTION project_chat_make() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO chats (tenant_id, kind, name, created_by, project_id, project_main) VALUES (NEW.tenant_id, 'group', left(NEW.name, 100), NEW.created_by, NEW.id, true);
  ELSIF NEW.name <> OLD.name THEN
    UPDATE chats SET name = left(NEW.name, 100) WHERE project_id = NEW.id AND project_main;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER projects_chat AFTER INSERT OR UPDATE OF name ON projects FOR EACH ROW EXECUTE FUNCTION project_chat_make();
-- When a project is deleted its chats stay with the people in them, as groups of their own.
CREATE FUNCTION project_chats_release() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE chats SET project_main = false, project_id = NULL WHERE project_id = OLD.id;
  RETURN OLD;
END $$;
CREATE TRIGGER projects_chats_release BEFORE DELETE ON projects FOR EACH ROW EXECUTE FUNCTION project_chats_release();

CREATE OR REPLACE FUNCTION project_chat_members_sync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE p projects;
BEGIN
  SELECT * INTO p FROM projects WHERE id = COALESCE(NEW.project_id, OLD.project_id);
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO chat_members (tenant_id, chat_id, user_id, history_from) SELECT c.tenant_id, c.id, NEW.user_id, CASE WHEN p.history_for_new THEN NULL ELSE now() END
      FROM chats c WHERE c.project_id = NEW.project_id AND c.project_main ON CONFLICT DO NOTHING;
    -- The people a project starts with are no news.
    IF p.created_at < now() THEN PERFORM project_event(p.id, 'members', jsonb_build_object('type', 'joined', 'users', jsonb_build_array(NEW.user_id))); END IF;
  ELSE
    DELETE FROM chat_members m USING chats c WHERE c.project_id = OLD.project_id AND m.chat_id = c.id AND m.user_id = OLD.user_id;
    PERFORM project_event(p.id, 'members', jsonb_build_object('type', 'left', 'users', jsonb_build_array(OLD.user_id)));
  END IF;
  RETURN NULL;
END $$;
-- Nobody is in a chat of a project without being in the project.
CREATE FUNCTION chat_members_of_project() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM chats c WHERE c.id = NEW.chat_id AND c.project_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = c.project_id AND m.user_id = NEW.user_id)) THEN
    RAISE EXCEPTION 'Only people of the project can be in its chats' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER chat_members_of_project BEFORE INSERT ON chat_members FOR EACH ROW EXECUTE FUNCTION chat_members_of_project();

-- Projects made before this.
INSERT INTO chats (tenant_id, kind, name, created_by, project_id, project_main)
  SELECT p.tenant_id, 'group', left(p.name, 100), p.created_by, p.id, true FROM projects p WHERE NOT EXISTS (SELECT 1 FROM chats c WHERE c.project_id = p.id AND c.project_main);
INSERT INTO chat_members (tenant_id, chat_id, user_id) SELECT m.tenant_id, c.id, m.user_id FROM project_members m JOIN chats c ON c.project_id = m.project_id AND c.project_main ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------- tasks in the main chat
CREATE FUNCTION project_task_said() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.project_id IS NULL OR NEW.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' OR OLD.project_id IS DISTINCT FROM NEW.project_id THEN
    PERFORM project_event(NEW.project_id, 'task_created', jsonb_build_object('type', 'task_created', 'task_id', NEW.id));
  ELSIF NEW.status = 'done' AND OLD.status <> 'done' THEN
    PERFORM project_event(NEW.project_id, 'task_done', jsonb_build_object('type', 'task_done', 'task_id', NEW.id));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER tasks_project_said AFTER INSERT OR UPDATE OF project_id, status ON tasks FOR EACH ROW EXECUTE FUNCTION project_task_said();

-- ---------------------------------------------------------------- departments as members
-- The active people of a department and of those below it.
CREATE FUNCTION department_people(p_department UUID) RETURNS SETOF UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH RECURSIVE down AS (
    SELECT id, 1 AS n FROM departments WHERE id = p_department AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    UNION SELECT d.id, down.n + 1 FROM down JOIN departments d ON d.parent_id = down.id WHERE down.n < 20)
  SELECT DISTINCT m.user_id FROM down JOIN department_members m ON m.department_id = down.id JOIN memberships s ON s.user_id = m.user_id AND s.tenant_id = m.tenant_id AND s.status = 'active'
$$;
CREATE FUNCTION department_member_joins() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    WITH RECURSIVE up AS (SELECT id, parent_id, 1 AS n FROM departments WHERE id = NEW.department_id UNION SELECT d.id, d.parent_id, up.n + 1 FROM up JOIN departments d ON d.id = up.parent_id WHERE up.n < 20)
    SELECT DISTINCT p.id, p.name FROM up JOIN project_departments x ON x.department_id = up.id JOIN projects p ON p.id = x.project_id
     WHERE p.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = NEW.user_id)
  LOOP
    INSERT INTO project_members (tenant_id, project_id, user_id, role) VALUES (NEW.tenant_id, r.id, NEW.user_id, 'member') ON CONFLICT DO NOTHING;
    INSERT INTO notifications (tenant_id, user_id, actor_id, type, title, link)
      VALUES (NEW.tenant_id, NEW.user_id, NULLIF(current_setting('app.user_id', true), '')::uuid, 'project_added', left('You were added to the project: ' || r.name, 300), '/projects/' || r.id);
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER department_members_project AFTER INSERT OR UPDATE OF department_id ON department_members FOR EACH ROW EXECUTE FUNCTION department_member_joins();

-- ---------------------------------------------------------------- the owner
-- The owner, a moderator or an admin names another owner; an admin also in a private project they are not in, for example when its owner has left.
CREATE FUNCTION project_hand_over(p_project UUID, p_user UUID) RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM projects WHERE id = p_project AND tenant_id = v_tenant) OR NOT (task_is_admin() OR project_can(p_project, 'settings')) THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM memberships WHERE tenant_id = v_tenant AND user_id = p_user AND status = 'active') THEN RETURN false; END IF;
  PERFORM 1 FROM projects WHERE id = p_project FOR UPDATE;
  UPDATE project_members SET role = 'moderator' WHERE project_id = p_project AND role = 'owner' AND user_id <> p_user;
  INSERT INTO project_members (tenant_id, project_id, user_id, role) VALUES (v_tenant, p_project, p_user, 'owner') ON CONFLICT (project_id, user_id) DO UPDATE SET role = 'owner';
  RETURN true;
END $$;
-- For admins: the private projects they are not in, by name and owner only.
CREATE FUNCTION projects_closed() RETURNS TABLE (id UUID, name TEXT, owner_id UUID) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p.id, p.name, (SELECT m.user_id FROM project_members m WHERE m.project_id = p.id AND m.role = 'owner') FROM projects p
   WHERE task_is_admin() AND p.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND NOT can_see_project(p.id) ORDER BY lower(p.name)
$$;

DO $do$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['task_projects_blind()', 'chat_may_write(uuid)', 'messages_sweep()', 'chat_may_expire(uuid)', 'chat_set_auto_delete(uuid, integer)', 'department_people(uuid)', 'project_hand_over(uuid, uuid)', 'projects_closed()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO crm_app', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['chat_event(uuid, jsonb)', 'project_event(uuid, text, jsonb)'] LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f); END LOOP;
END $do$;
