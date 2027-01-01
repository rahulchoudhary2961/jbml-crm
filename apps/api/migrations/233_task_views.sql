-- Views, search and filters of tasks as in Bitrix24 (TSK-02, TSK-16; docs/TASKS-GAPS.md, part C).

-- The list opens on what changed last. Every change writes a history row and every message a comment, so they keep the moment.
ALTER TABLE tasks ADD COLUMN activity_at TIMESTAMPTZ NOT NULL DEFAULT now();
UPDATE tasks t SET activity_at = GREATEST(t.created_at, (SELECT max(h.created_at) FROM task_history h WHERE h.task_id = t.id), (SELECT max(c.created_at) FROM task_comments c WHERE c.task_id = t.id));
CREATE INDEX tasks_activity ON tasks (tenant_id, activity_at DESC) WHERE deleted_at IS NULL;
CREATE FUNCTION task_touch() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE tasks SET activity_at = NEW.created_at WHERE id = NEW.task_id AND tenant_id = NEW.tenant_id AND activity_at < NEW.created_at;
  RETURN NULL;
END $$;
CREATE TRIGGER task_history_touch AFTER INSERT ON task_history FOR EACH ROW EXECUTE FUNCTION task_touch();
CREATE TRIGGER task_comments_touch AFTER INSERT ON task_comments FOR EACH ROW EXECUTE FUNCTION task_touch();

-- The Planner: stages of each person's own, and where they put each task. Nobody else sees it and no deadline moves.
CREATE TABLE task_planner_stages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  color TEXT CHECK (color IN ('info', 'success', 'warning', 'danger', 'ai', 'amber', 'neutral')),
  position INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id, id)
);
CREATE TABLE task_planner_places (
  tenant_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id UUID NOT NULL,
  stage_id UUID NOT NULL,
  moved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, task_id),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, user_id, stage_id) REFERENCES task_planner_stages (tenant_id, user_id, id) ON DELETE CASCADE
);
CREATE INDEX task_planner_places_stage ON task_planner_places (stage_id);
CREATE INDEX task_planner_places_task ON task_planner_places (tenant_id, task_id);
DO $$
DECLARE t TEXT; own CONSTANT TEXT := $q$tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid$q$;
BEGIN
  FOREACH t IN ARRAY ARRAY['task_planner_stages', 'task_planner_places'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL USING (%s) WITH CHECK (%s)', t || '_own', t, own, own);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON task_planner_stages, task_planner_places TO crm_app;

-- The Planner can be a saved view's layout, and an admin can give a saved view to everyone.
ALTER TABLE saved_views DROP CONSTRAINT saved_views_layout_check;
ALTER TABLE saved_views ADD CONSTRAINT saved_views_layout_check CHECK (layout IN ('list', 'board', 'activities', 'planner', 'calendar'));
ALTER TABLE saved_views ADD COLUMN is_public BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX saved_views_public ON saved_views (tenant_id, entity) WHERE is_public;
DROP POLICY saved_views_own ON saved_views;
CREATE POLICY saved_views_read ON saved_views FOR SELECT USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  AND (is_public OR user_id = NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE POLICY saved_views_ins ON saved_views FOR INSERT WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid AND (NOT is_public OR task_is_admin()));
CREATE POLICY saved_views_upd ON saved_views FOR UPDATE USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    AND CASE WHEN is_public THEN task_is_admin() ELSE user_id = NULLIF(current_setting('app.user_id', true), '')::uuid END)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND CASE WHEN is_public THEN task_is_admin() ELSE true END);
CREATE POLICY saved_views_del ON saved_views FOR DELETE USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  AND CASE WHEN is_public THEN task_is_admin() ELSE user_id = NULLIF(current_setting('app.user_id', true), '')::uuid END);

-- The list now opens on every role of the person. A view saved without one meant "I'm responsible".
UPDATE saved_views SET filters = filters || '{"view":"responsible"}' WHERE entity = 'tasks' AND COALESCE(filters ->> 'view', '') = '';

-- Whether the person takes part in one task: their part in it, a flow they run or may take it from, or a part in a task above it. The same answer
-- as my_task_parts() for a single task, without working out all of theirs: comments, files and checklists ask for every row.
CREATE FUNCTION my_part_in(p_task UUID) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH RECURSIVE me AS (SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid AS t, NULLIF(current_setting('app.user_id', true), '')::uuid AS u),
  up AS (
    SELECT t.id, t.parent_task_id, t.flow_id, t.flow_waiting, t.responsible_id, t.created_by, 0 AS n FROM me, tasks t WHERE t.id = p_task AND t.tenant_id = me.t
    UNION SELECT t.id, t.parent_task_id, t.flow_id, t.flow_waiting, t.responsible_id, t.created_by, up.n + 1 FROM up JOIN tasks t ON t.id = up.parent_task_id WHERE up.n < 20
  )
  SELECT EXISTS (SELECT 1 FROM up, me WHERE (up.n = 0 OR can_see_project((SELECT project_id FROM tasks WHERE id = p_task))) AND (
    (up.n > 0 AND (up.responsible_id = me.u OR up.created_by = me.u))
    OR EXISTS (SELECT 1 FROM task_participants p WHERE p.task_id = up.id AND p.user_id = me.u)
    OR EXISTS (SELECT 1 FROM task_flows f WHERE f.id = up.flow_id AND (f.owner_id = me.u OR (up.flow_waiting AND EXISTS (SELECT 1 FROM task_flow_members m WHERE m.flow_id = f.id AND m.user_id = me.u))))))
$$;
CREATE OR REPLACE FUNCTION task_visible(p_id UUID, p_project UUID, p_responsible UUID, p_creator UUID) RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  me UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_people UUID[];
BEGIN
  IF current_setting('app.system', true) = 'on' THEN RETURN true; END IF;
  IF p_responsible = me OR p_creator = me THEN RETURN true; END IF;
  IF can_see_project(p_project) THEN
    IF p_project IS NOT NULL AND project_can(p_project, 'view') THEN RETURN true; END IF;
    v_people := task_people();
    IF v_people IS NULL OR p_responsible = ANY (v_people) OR p_creator = ANY (v_people) THEN RETURN true; END IF;
  END IF;
  RETURN my_part_in(p_id);
END $$;

-- For lists: the person's own parts, and how many messages of others they have not read, asked once and not for every task.
CREATE FUNCTION my_parts() RETURNS TABLE (task_id UUID, role TEXT) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p.task_id, p.role FROM task_participants p WHERE p.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND p.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
$$;
CREATE FUNCTION my_unread() RETURNS TABLE (task_id UUID, n INT) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH me AS (SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid AS t, NULLIF(current_setting('app.user_id', true), '')::uuid AS u),
  mine AS (
    SELECT t.id FROM me, tasks t WHERE t.tenant_id = me.t AND t.deleted_at IS NULL AND (t.responsible_id = me.u OR t.created_by = me.u)
    UNION SELECT p.task_id FROM me, task_participants p WHERE p.tenant_id = me.t AND p.user_id = me.u
    UNION SELECT s.task_id FROM me, task_user_state s WHERE s.tenant_id = me.t AND s.user_id = me.u AND s.last_read_at IS NOT NULL
  )
  SELECT c.task_id, count(*)::int FROM me, mine JOIN tasks t ON t.id = mine.id JOIN task_comments c ON c.task_id = t.id LEFT JOIN task_user_state s ON s.task_id = t.id AND s.user_id = (SELECT u FROM me)
   WHERE c.tenant_id = me.t AND c.author_id <> me.u AND c.created_at > COALESCE(s.last_read_at, t.created_at) GROUP BY c.task_id
$$;
