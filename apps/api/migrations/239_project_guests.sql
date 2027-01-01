-- Guests in projects (25990723, COL-10): people from outside the company who chat, work on tasks and join meetings inside the projects they
-- were invited to, and reach nothing else. Closed by default: every table is shut to guests here unless it is named as open below. A table
-- made by a later migration must say which it is; test/guest-access.spec.ts fails until it does.

ALTER TABLE memberships DROP CONSTRAINT memberships_role_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_role_check CHECK (role IN ('owner', 'admin', 'member', 'guest'));

-- ---------------------------------------------------------------- who is a guest
-- Work the system does in a guest's request (app.system) is not the guest's.
CREATE FUNCTION app_is_guest() RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(current_setting('app.system', true), '') <> 'on' AND EXISTS (
    SELECT 1 FROM memberships WHERE tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid AND role = 'guest')
$$;
CREATE FUNCTION my_projects() RETURNS SETOF UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT project_id FROM project_members WHERE tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
$$;
-- A guest who is not in this project (or no project at all): nothing of it may reach them.
CREATE FUNCTION guest_outside(p_tenant UUID, p_user UUID, p_project UUID) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM memberships WHERE tenant_id = p_tenant AND user_id = p_user AND role = 'guest')
     AND NOT EXISTS (SELECT 1 FROM project_members WHERE project_id = p_project AND user_id = p_user)
$$;

-- ---------------------------------------------------------------- everything is closed, except
ALTER TABLE stored_files ADD COLUMN created_by UUID DEFAULT NULLIF(current_setting('app.user_id', true), '')::uuid;

DO $$
DECLARE
  -- Their own policies keep these to the guest's projects, tasks, chats or own rows.
  v_open TEXT[] := ARRAY['tasks', 'task_participants', 'task_checklists', 'task_checklist_items', 'task_comments', 'task_comment_favourites', 'task_dependencies', 'task_files', 'task_history', 'task_overdues', 'task_reminders',
    'task_results', 'task_time_entries', 'task_user_state', 'task_planner_places', 'task_planner_stages', 'project_files', 'project_posts', 'project_post_comments', 'project_meeting_people', 'chats', 'chat_members', 'messages',
    'notifications', 'stored_files', 'project_members'];
  v_read TEXT[] := ARRAY['projects', 'project_stages', 'sprints', 'project_meetings', 'custom_fields', 'crm_work_schedule', 'crm_days_off', 'task_settings', 'users', 'memberships'];
  t TEXT;
BEGIN
  FOR t IN SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') AND relrowsecurity LOOP
    IF t = ANY (v_open) THEN CONTINUE; END IF;
    IF t = ANY (v_read) THEN
      EXECUTE format('CREATE POLICY guest_no_insert ON %I AS RESTRICTIVE FOR INSERT WITH CHECK (NOT (SELECT app_is_guest()))', t);
      EXECUTE format('CREATE POLICY guest_no_update ON %I AS RESTRICTIVE FOR UPDATE USING (NOT (SELECT app_is_guest()))', t);
      EXECUTE format('CREATE POLICY guest_no_delete ON %I AS RESTRICTIVE FOR DELETE USING (NOT (SELECT app_is_guest()))', t);
    ELSE
      EXECUTE format('CREATE POLICY guest_closed ON %I AS RESTRICTIVE USING (NOT (SELECT app_is_guest()))', t);
    END IF;
  END LOOP;
END $$;

-- Whatever part a guest has in a task, it is theirs to see only in a project they are in now.
CREATE POLICY tasks_guest ON tasks AS RESTRICTIVE USING (NOT (SELECT app_is_guest()) OR project_id IN (SELECT my_projects()));
CREATE POLICY chats_guest ON chats AS RESTRICTIVE USING (NOT (SELECT app_is_guest()) OR project_id IN (SELECT my_projects()));
CREATE POLICY chats_guest_insert ON chats AS RESTRICTIVE FOR INSERT WITH CHECK (NOT (SELECT app_is_guest()));
CREATE POLICY chat_members_guest_insert ON chat_members AS RESTRICTIVE FOR INSERT WITH CHECK (NOT (SELECT app_is_guest()));
CREATE POLICY chat_members_guest_delete ON chat_members AS RESTRICTIVE FOR DELETE USING (NOT (SELECT app_is_guest()) OR user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY custom_fields_guest ON custom_fields AS RESTRICTIVE FOR SELECT USING (NOT (SELECT app_is_guest()) OR entity = 'task');
CREATE POLICY project_members_guest_insert ON project_members AS RESTRICTIVE FOR INSERT WITH CHECK (NOT (SELECT app_is_guest()));
CREATE POLICY project_members_guest_update ON project_members AS RESTRICTIVE FOR UPDATE USING (NOT (SELECT app_is_guest()));
CREATE POLICY project_members_guest_delete ON project_members AS RESTRICTIVE FOR DELETE USING (NOT (SELECT app_is_guest()) OR user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);

-- The bytes of a file: of a task, a project's files or a project's picture the guest may open, or what they have just sent themselves.
CREATE FUNCTION guest_file_open(p_file UUID) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM task_files f WHERE f.file_id = p_file AND can_see_task(f.task_id))
      OR EXISTS (SELECT 1 FROM project_files f WHERE f.file_id = p_file AND project_can(f.project_id, 'files_view'))
      OR EXISTS (SELECT 1 FROM projects p WHERE p.avatar_file_id = p_file AND can_see_project(p.id))
$$;
-- What they sent themselves is theirs only until it hangs on something: after that it goes by that thing.
CREATE FUNCTION guest_file_loose(p_file UUID) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT NOT EXISTS (SELECT 1 FROM task_files WHERE file_id = p_file) AND NOT EXISTS (SELECT 1 FROM project_files WHERE file_id = p_file)
$$;
CREATE POLICY stored_files_guest ON stored_files AS RESTRICTIVE USING (
  NOT (SELECT app_is_guest()) OR guest_file_open(id) OR (created_by = NULLIF(current_setting('app.user_id', true), '')::uuid AND guest_file_loose(id)));

-- ---------------------------------------------------------------- what a guest sees of projects and tasks
CREATE OR REPLACE FUNCTION can_see_project(p_project_id UUID) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN p_project_id IS NULL THEN NOT app_is_guest() ELSE EXISTS (
    SELECT 1 FROM projects p
    WHERE p.id = p_project_id
      AND p.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
      AND (current_setting('app.system', true) = 'on'
        OR (NOT p.is_private AND NOT app_is_guest())
        OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid))) END
$$;

CREATE OR REPLACE FUNCTION task_can_assign(p_user UUID, p_project UUID) RETURNS BOOLEAN LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  me UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
BEGIN
  IF guest_outside(v_tenant, p_user, p_project) OR guest_outside(v_tenant, me, p_project) THEN RETURN false; END IF;
  IF p_user = me OR task_is_admin() THEN RETURN true; END IF;
  IF p_project IS NOT NULL AND (SELECT count(*) FROM project_members WHERE project_id = p_project AND user_id IN (me, p_user)) = 2 THEN RETURN true; END IF;
  IF app_is_guest() THEN RETURN false; END IF;
  IF task_is_head_of(p_user) THEN RETURN true; END IF;
  RETURN task_right(CASE WHEN task_own_department(p_user) THEN 'dept_assign' ELSE 'other_assign' END || CASE WHEN task_heads_any(p_user) THEN '_head' ELSE '' END, false);
END $$;

-- Small changes to functions that are long: the one place is replaced, and the migration stops if it is not there.
CREATE FUNCTION pg_temp.patch(p_function TEXT, p_find TEXT, p_put TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE v_def TEXT := pg_get_functiondef(p_function::regproc);
BEGIN
  IF strpos(v_def, p_find) = 0 THEN RAISE EXCEPTION 'In % there is no "%"', p_function, p_find; END IF;
  EXECUTE replace(v_def, p_find, p_put);
END $$;

SELECT pg_temp.patch('task_visible', 'IF p_creator = me THEN RETURN true; END IF;', 'IF app_is_guest() AND NOT can_see_project(p_project) THEN RETURN false; END IF;
  IF p_creator = me THEN RETURN true; END IF;');
SELECT pg_temp.patch('project_can', 'IF task_is_admin() THEN RETURN true; END IF;', 'IF task_is_admin() THEN RETURN true; END IF;
  -- Guests take part; who is in the project, how it is set up and its meetings are for employees.
  IF p_action IN (''invite'', ''settings'', ''permissions'', ''calendar_add'', ''calendar_edit'') AND app_is_guest() THEN RETURN false; END IF;');
SELECT pg_temp.patch('my_task_roles', 'WHERE r.tenant_id = me.t AND (', 'WHERE r.tenant_id = me.t AND NOT app_is_guest() AND (');
SELECT pg_temp.patch('my_unread', 'FROM news GROUP BY news.task_id', 'FROM news WHERE NOT (SELECT app_is_guest()) OR can_see_task(news.task_id) GROUP BY news.task_id');
SELECT pg_temp.patch('task_announce', 'AND task_event_for(p_field, x.works, x.creator, x.watches)', 'AND task_event_for(p_field, x.works, x.creator, x.watches)
       AND NOT (m.role = ''guest'' AND guest_outside(v_tenant, x.u, (SELECT project_id FROM tasks WHERE id = p_task)))');
-- No CRM role, default ones included, and no task role is for guests.
SELECT pg_temp.patch(f, 'IF v_role IS NULL THEN', 'IF v_role IS NULL OR v_role = ''guest'' THEN') FROM unnest(ARRAY['task_right', 'crm_right', 'crm_base_level', 'crm_deal_levels', 'crm_item_levels']) f;
SELECT pg_temp.patch('crm_guard_move', 'CASE WHEN v_role IS NULL THEN', 'CASE WHEN v_role IS NULL OR v_role = ''guest'' THEN');
SELECT pg_temp.patch('crm_active_or_owner', 'AND m.status = ''active''', 'AND m.status = ''active'' AND m.role <> ''guest''');
-- Guests take no seat, and are not among the company's people.
SELECT pg_temp.patch('tenant_seats_for', 'WHERE m.tenant_id = p_tenant_id AND m.status = ''active''),', 'WHERE m.tenant_id = p_tenant_id AND m.status = ''active'' AND m.role <> ''guest''),');
SELECT pg_temp.patch('team_update_member', 'IF v_target.role = ''owner'' THEN', 'IF v_target.role = ''guest'' THEN
    RAISE EXCEPTION ''A guest is changed in the project they were invited to'' USING ERRCODE = ''22023'';
  END IF;
  IF v_target.role = ''owner'' THEN');
SELECT pg_temp.patch('task_newcomer', 'IF EXISTS (', 'IF NEW.role <> ''guest'' AND EXISTS (');
CREATE TRIGGER memberships_guest_hired AFTER UPDATE OF role ON memberships FOR EACH ROW WHEN (OLD.role = 'guest' AND NEW.role <> 'guest') EXECUTE FUNCTION task_newcomer();
SELECT pg_temp.patch('project_hand_over', 'AND user_id = p_user AND status = ''active''', 'AND user_id = p_user AND status = ''active'' AND role <> ''guest''');
-- A chat that outlives its project is an ordinary group chat, and those are for employees.
SELECT pg_temp.patch('project_chats_release', 'UPDATE chats SET', 'DELETE FROM chat_members m USING chats c, memberships p WHERE c.project_id = OLD.id AND m.chat_id = c.id AND p.tenant_id = c.tenant_id AND p.user_id = m.user_id AND p.role = ''guest'';
  UPDATE chats SET');
SELECT pg_temp.patch('chat_members_of_project', 'RETURN NEW;', 'IF guest_outside(NEW.tenant_id, NEW.user_id, (SELECT c.project_id FROM chats c WHERE c.id = NEW.chat_id)) THEN
    RAISE EXCEPTION ''Guests can only be in the chats of their projects'' USING ERRCODE = ''42501'';
  END IF;
  RETURN NEW;');
SELECT pg_temp.patch('project_chat_members_sync', 'jsonb_build_object(''type'', ''joined'',', 'jsonb_build_object(''type'', CASE WHEN EXISTS (SELECT 1 FROM memberships g WHERE g.tenant_id = NEW.tenant_id AND g.user_id = NEW.user_id AND g.role = ''guest'') THEN ''guest_joined'' ELSE ''joined'' END,');

-- ---------------------------------------------------------------- the people
-- Everyone with a name in projects: employees and guests. `project_ids` is set where a person can only be chosen inside those projects. A guest
-- is given only the people of their own projects, without email addresses.
CREATE FUNCTION project_people() RETURNS TABLE (id UUID, email TEXT, role TEXT, full_name TEXT, status TEXT, joined_at TIMESTAMPTZ, project_ids UUID[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_me UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF app_is_guest() THEN
    RETURN QUERY SELECT u.id, CASE WHEN u.id = v_me THEN u.email ELSE '' END, CASE WHEN m.role = 'guest' THEN 'guest' ELSE 'member' END,
           COALESCE(NULLIF(trim(u.full_name), ''), initcap(regexp_replace(split_part(u.email, '@', 1), '[._+-]+', ' ', 'g'))), m.status, m.created_at,
           ARRAY(SELECT x.project_id FROM project_members x WHERE x.user_id = u.id AND x.project_id IN (SELECT my_projects()))
      FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.tenant_id = v_tenant AND (u.id = v_me OR EXISTS (SELECT 1 FROM project_members x WHERE x.user_id = u.id AND x.project_id IN (SELECT my_projects())))
     ORDER BY m.status, 4;
  ELSE
    RETURN QUERY SELECT u.id, u.email, m.role, u.full_name, m.status, m.created_at,
           CASE WHEN m.role = 'guest' THEN ARRAY(SELECT x.project_id FROM project_members x WHERE x.user_id = u.id AND x.tenant_id = v_tenant AND can_see_project(x.project_id)) END
      FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = v_tenant ORDER BY m.status, COALESCE(u.full_name, u.email);
  END IF;
END $$;
-- The company's own people, for everything that is not a project. To a guest: nobody.
CREATE OR REPLACE FUNCTION tenant_members() RETURNS TABLE (id UUID, email TEXT, role TEXT, full_name TEXT, status TEXT, joined_at TIMESTAMPTZ) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.id, u.email, m.role, u.full_name, m.status, m.created_at
  FROM memberships m
  JOIN users u ON u.id = m.user_id
  WHERE m.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND m.role <> 'guest' AND NOT (SELECT app_is_guest())
  ORDER BY m.status, COALESCE(u.full_name, u.email);
$$;

-- ---------------------------------------------------------------- what must hold, whoever writes
CREATE FUNCTION crm_guard_guest_task() RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF guest_outside(NEW.tenant_id, NEW.created_by, NEW.project_id) THEN RAISE EXCEPTION 'A guest can only add tasks to a project they are in' USING ERRCODE = '42501'; END IF;
  ELSIF NEW.responsible_id IS NOT DISTINCT FROM OLD.responsible_id AND NEW.project_id IS NOT DISTINCT FROM OLD.project_id THEN RETURN NEW;
  END IF;
  IF guest_outside(NEW.tenant_id, NEW.responsible_id, NEW.project_id) THEN RAISE EXCEPTION 'A guest can only have tasks in a project they are in. Choose another assignee.' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tasks_guest_guard BEFORE INSERT OR UPDATE OF project_id, responsible_id ON tasks FOR EACH ROW EXECUTE FUNCTION crm_guard_guest_task();
-- A task that leaves the project leaves its guests behind.
CREATE FUNCTION task_leaves_guests() RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM task_participants p WHERE p.task_id = NEW.id AND guest_outside(NEW.tenant_id, p.user_id, NEW.project_id);
  RETURN NULL;
END $$;
CREATE TRIGGER tasks_leave_guests AFTER UPDATE OF project_id ON tasks FOR EACH ROW WHEN (OLD.project_id IS DISTINCT FROM NEW.project_id) EXECUTE FUNCTION task_leaves_guests();

CREATE FUNCTION crm_guard_guest_part() RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF guest_outside(NEW.tenant_id, NEW.user_id, (SELECT project_id FROM tasks WHERE id = NEW.task_id)) THEN RAISE EXCEPTION 'A guest can only take part in tasks of a project they are in' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER task_participants_guest_guard BEFORE INSERT ON task_participants FOR EACH ROW EXECUTE FUNCTION crm_guard_guest_part();

CREATE FUNCTION crm_guard_guest_member() RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.role <> 'member' AND EXISTS (SELECT 1 FROM memberships WHERE tenant_id = NEW.tenant_id AND user_id = NEW.user_id AND role = 'guest') THEN
    RAISE EXCEPTION 'A guest cannot own or moderate a project' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER project_members_guest_guard BEFORE INSERT OR UPDATE OF role ON project_members FOR EACH ROW EXECUTE FUNCTION crm_guard_guest_member();

-- Out of a project, out of its tasks; out of the last one, out of the company.
CREATE FUNCTION guest_leaves_project() RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM memberships WHERE tenant_id = OLD.tenant_id AND user_id = OLD.user_id AND role = 'guest') THEN RETURN NULL; END IF;
  DELETE FROM task_participants p USING tasks t WHERE t.id = p.task_id AND t.project_id = OLD.project_id AND p.user_id = OLD.user_id;
  IF EXISTS (SELECT 1 FROM project_members WHERE tenant_id = OLD.tenant_id AND user_id = OLD.user_id) THEN RETURN NULL; END IF;
  UPDATE memberships SET status = 'deactivated', updated_at = now() WHERE tenant_id = OLD.tenant_id AND user_id = OLD.user_id;
  DELETE FROM sessions WHERE user_id = OLD.user_id AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = OLD.user_id AND m.status = 'active');
  RETURN NULL;
END $$;
CREATE TRIGGER project_members_guest_leaves AFTER DELETE ON project_members FOR EACH ROW EXECUTE FUNCTION guest_leaves_project();

-- ---------------------------------------------------------------- invitations
-- One link per project that many may use, until it is refreshed; or one invitation for one email address or phone number.
CREATE TABLE project_guest_invites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK (method IN ('link', 'email', 'phone')),
  target TEXT CHECK (length(target) <= 320),
  token_hash TEXT NOT NULL UNIQUE,
  -- Only the shared link is kept readable, so that it can be copied again. The others are shown once.
  token TEXT,
  invited_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  accepted_at TIMESTAMPTZ,
  accepted_by UUID REFERENCES users(id) ON DELETE SET NULL,
  CHECK ((method = 'link') = (target IS NULL)),
  CHECK (method = 'link' OR (token IS NULL AND expires_at IS NOT NULL))
);
CREATE UNIQUE INDEX project_guest_invites_link ON project_guest_invites (project_id) WHERE method = 'link' AND revoked_at IS NULL;
CREATE UNIQUE INDEX project_guest_invites_target ON project_guest_invites (project_id, method, target) WHERE method <> 'link' AND revoked_at IS NULL AND accepted_at IS NULL;
CREATE INDEX project_guest_invites_tenant ON project_guest_invites (tenant_id);
ALTER TABLE project_guest_invites ENABLE ROW LEVEL SECURITY;
CREATE POLICY project_guest_invites_all ON project_guest_invites USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND project_can(project_id, 'invite'));
CREATE POLICY guest_closed ON project_guest_invites AS RESTRICTIVE USING (NOT (SELECT app_is_guest()));
GRANT SELECT, INSERT, UPDATE ON project_guest_invites TO crm_app;

-- The mail log is open to people who set up the CRM; an invitation in it would let them into a project that is closed to them.
ALTER TABLE report_outbox ADD COLUMN is_private BOOLEAN NOT NULL DEFAULT false;

-- Marked green: guests are in it, or are invited.
CREATE FUNCTION project_has_guests(p_project UUID) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM project_members x JOIN memberships m ON m.tenant_id = x.tenant_id AND m.user_id = x.user_id AND m.role = 'guest' WHERE x.project_id = p_project AND x.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      OR EXISTS (SELECT 1 FROM project_guest_invites i WHERE i.project_id = p_project AND i.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
                  AND i.revoked_at IS NULL AND i.accepted_at IS NULL AND (i.expires_at IS NULL OR i.expires_at > now()))
$$;
-- Says in the main chat who invited and how; never whom, because everyone in the chat reads it.
CREATE FUNCTION project_guest_invited(p_project UUID, p_method TEXT, p_again BOOLEAN) RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT project_can(p_project, 'invite') THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  PERFORM chat_event(project_chat(p_project), jsonb_build_object('type', 'guest_invited', 'method', p_method, 'again', p_again));
END $$;

CREATE FUNCTION guest_invite_lookup(p_token_hash TEXT) RETURNS TABLE (method TEXT, email TEXT, company TEXT, project TEXT, invited_by TEXT, user_exists BOOLEAN, status TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT i.method, CASE WHEN i.method = 'email' THEN i.target END, t.name, p.name, COALESCE(u.full_name, 'Someone'),
         i.method = 'email' AND EXISTS (SELECT 1 FROM users x WHERE lower(x.email) = i.target),
         CASE WHEN i.revoked_at IS NOT NULL THEN 'revoked' WHEN i.accepted_at IS NOT NULL THEN 'accepted' WHEN i.expires_at <= now() THEN 'expired' WHEN p.archived_at IS NOT NULL THEN 'archived' ELSE 'open' END
    FROM project_guest_invites i JOIN tenants t ON t.id = i.tenant_id JOIN projects p ON p.id = i.project_id LEFT JOIN users u ON u.id = i.invited_by
   WHERE i.token_hash = p_token_hash
$$;

CREATE FUNCTION guest_invite_accept(p_token_hash TEXT, p_existing UUID, p_email TEXT, p_password_hash TEXT, p_full_name TEXT, p_session_hash TEXT, p_session_expires TIMESTAMPTZ)
RETURNS TABLE (out_user_id UUID, out_tenant_id UUID, out_project_id UUID) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  i project_guest_invites;
  p projects;
  m memberships;
  v_user UUID;
  v_email TEXT := lower(trim(p_email));
BEGIN
  SELECT * INTO i FROM project_guest_invites WHERE token_hash = p_token_hash FOR UPDATE;
  IF NOT FOUND OR i.revoked_at IS NOT NULL OR i.accepted_at IS NOT NULL OR i.expires_at <= now() THEN
    RAISE EXCEPTION 'This invitation is no longer valid. Ask for a new one.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO p FROM projects WHERE id = i.project_id;
  IF p.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This project is archived' USING ERRCODE = '22023'; END IF;
  IF i.method = 'email' AND v_email IS DISTINCT FROM i.target THEN RAISE EXCEPTION 'This invitation is for a different email address' USING ERRCODE = '22023'; END IF;

  IF p_existing IS NOT NULL THEN
    SELECT id INTO v_user FROM users WHERE id = p_existing AND lower(email) = v_email;
    IF v_user IS NULL THEN RAISE EXCEPTION 'This invitation is for a different email address' USING ERRCODE = '22023'; END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM users WHERE lower(email) = v_email) THEN RAISE EXCEPTION 'You already have an account. Enter its password to join.' USING ERRCODE = '22023'; END IF;
    INSERT INTO users (email, password_hash, full_name) VALUES (v_email, p_password_hash, NULLIF(trim(p_full_name), '')) RETURNING id INTO v_user;
  END IF;

  SELECT * INTO m FROM memberships WHERE tenant_id = i.tenant_id AND user_id = v_user FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO memberships (user_id, tenant_id, role, status) VALUES (v_user, i.tenant_id, 'guest', 'active');
  ELSIF m.role = 'guest' THEN
    UPDATE memberships SET status = 'active', updated_at = now() WHERE id = m.id AND status <> 'active';
  ELSIF m.status <> 'active' THEN
    -- Someone who was let go does not come back through a guest link.
    RAISE EXCEPTION 'Your access to this company has been turned off. Ask an admin.' USING ERRCODE = '22023';
  END IF;

  -- From here on it is the new person who acts, so that the chat names them.
  PERFORM set_config('app.tenant_id', i.tenant_id::text, true), set_config('app.user_id', v_user::text, true), set_config('app.system', 'off', true);
  INSERT INTO project_members (tenant_id, project_id, user_id, role) VALUES (i.tenant_id, i.project_id, v_user, 'member') ON CONFLICT (project_id, user_id) DO NOTHING;
  IF FOUND AND i.invited_by IS NOT NULL AND i.invited_by <> v_user AND EXISTS (SELECT 1 FROM project_members x JOIN memberships e ON e.tenant_id = x.tenant_id AND e.user_id = x.user_id AND e.status = 'active' WHERE x.project_id = i.project_id AND x.user_id = i.invited_by) THEN
    INSERT INTO notifications (tenant_id, user_id, actor_id, type, title, link)
      SELECT i.tenant_id, i.invited_by, v_user, 'guest_joined', left(COALESCE(u.full_name, u.email) || ' accepted your invitation to the project: ' || p.name, 300), '/projects/' || p.id FROM users u WHERE u.id = v_user;
  END IF;
  IF i.method <> 'link' THEN UPDATE project_guest_invites SET accepted_at = now(), accepted_by = v_user WHERE id = i.id; END IF;
  INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (v_user, p_session_hash, p_session_expires);
  RETURN QUERY SELECT v_user, i.tenant_id, i.project_id;
END $$;
