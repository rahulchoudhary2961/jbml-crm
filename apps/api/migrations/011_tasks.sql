-- Tasks and projects (TSK-01 to TSK-05).
--
-- Every table carries tenant_id and is protected by row-level security.
-- Foreign keys between task tables include tenant_id, because FK checks bypass
-- RLS: without it, one company could point a task at another company's project.
-- Private projects (TSK-03) are enforced in RLS too, using app.user_id.

-- People in the current company. users/memberships are only visible to their own
-- user under RLS, so this SECURITY DEFINER function is the one way to list colleagues.
-- It reads the tenant from the request context, never from a parameter.
CREATE OR REPLACE FUNCTION tenant_members()
RETURNS TABLE (id UUID, email TEXT, role TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT u.id, u.email, m.role
  FROM memberships m
  JOIN users u ON u.id = m.user_id
  WHERE m.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  ORDER BY u.email;
$$;
REVOKE ALL ON FUNCTION tenant_members() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenant_members() TO crm_app;

CREATE TABLE projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  description TEXT,
  is_private BOOLEAN NOT NULL DEFAULT false,
  due_date DATE,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE project_members (
  tenant_id UUID NOT NULL,
  project_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE
);

-- Board columns (TSK-04). Each column maps to a task status so moving a card
-- changes the status; teams can rename and add columns.
CREATE TABLE project_stages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  project_id UUID NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  status TEXT NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('new', 'in_progress', 'waiting', 'review', 'done')),
  position INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE
);

-- Per-company task numbers ("Task #214").
CREATE TABLE task_counters (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  last_number INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  project_id UUID,
  stage_id UUID,
  parent_task_id UUID,
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  description TEXT,
  status TEXT NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'in_progress', 'waiting', 'review', 'done')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
  responsible_id UUID NOT NULL REFERENCES users(id),
  created_by UUID NOT NULL REFERENCES users(id),
  deadline TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  tags TEXT[] NOT NULL DEFAULT '{}',
  -- Link to a CRM record (TSK-01 "links to records").
  related_type TEXT CHECK (related_type IN ('lead', 'deal', 'contact', 'company', 'invoice')),
  related_id UUID,
  board_position DOUBLE PRECISION NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, stage_id) REFERENCES project_stages (tenant_id, id) ON DELETE SET NULL (stage_id),
  FOREIGN KEY (tenant_id, parent_task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE,
  CHECK ((related_type IS NULL) = (related_id IS NULL))
);
CREATE INDEX tasks_tenant_responsible ON tasks (tenant_id, responsible_id) WHERE completed_at IS NULL;
CREATE INDEX tasks_tenant_project ON tasks (tenant_id, project_id);
CREATE INDEX tasks_parent ON tasks (tenant_id, parent_task_id);

-- Helpers ("participants") and watchers ("observers").
CREATE TABLE task_participants (
  tenant_id UUID NOT NULL,
  task_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('helper', 'watcher')),
  PRIMARY KEY (task_id, user_id, role),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX task_participants_user ON task_participants (tenant_id, user_id, role);

CREATE TABLE task_checklist_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  task_id UUID NOT NULL,
  text TEXT NOT NULL CHECK (length(trim(text)) > 0),
  is_done BOOLEAN NOT NULL DEFAULT false,
  assignee_id UUID REFERENCES users(id) ON DELETE SET NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX task_checklist_task ON task_checklist_items (tenant_id, task_id);

CREATE TABLE task_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  task_id UUID NOT NULL,
  author_id UUID NOT NULL REFERENCES users(id),
  body TEXT NOT NULL CHECK (length(trim(body)) > 0),
  mentions UUID[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX task_comments_task ON task_comments (tenant_id, task_id, created_at);

-- Full change history (TSK-05): who changed which field, from what, to what, when.
CREATE TABLE task_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  task_id UUID NOT NULL,
  actor_id UUID NOT NULL REFERENCES users(id),
  field TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX task_history_task ON task_history (tenant_id, task_id, created_at);

-- Can the current user see this project? Public projects: everyone in the company.
-- Private projects: members only. SECURITY DEFINER so policies on tasks can call it
-- without recursing through project_members' own policy.
CREATE OR REPLACE FUNCTION can_see_project(p_project_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT p_project_id IS NULL OR EXISTS (
    SELECT 1 FROM projects p
    WHERE p.id = p_project_id
      AND p.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
      AND (
        NOT p.is_private
        OR p.created_by = NULLIF(current_setting('app.user_id', true), '')::uuid
        OR EXISTS (
          SELECT 1 FROM project_members m
          WHERE m.project_id = p.id
            AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
        )
      )
  );
$$;
REVOKE ALL ON FUNCTION can_see_project(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION can_see_project(UUID) TO crm_app;

CREATE OR REPLACE FUNCTION can_see_task(p_task_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM tasks t
    WHERE t.id = p_task_id
      AND t.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
      AND can_see_project(t.project_id)
  );
$$;
REVOKE ALL ON FUNCTION can_see_task(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION can_see_task(UUID) TO crm_app;

ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_stages ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_checklist_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_history ENABLE ROW LEVEL SECURITY;

-- Projects: same company; private ones only for their members (and creator).
CREATE POLICY projects_select ON projects FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_project(id));
CREATE POLICY projects_insert ON projects FOR INSERT
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY projects_update ON projects FOR UPDATE
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_project(id))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY projects_delete ON projects FOR DELETE
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_project(id));

-- Members and stages follow their project.
CREATE POLICY project_members_all ON project_members FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_project(project_id))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY project_stages_all ON project_stages FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_project(project_id))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_project(project_id));

CREATE POLICY task_counters_all ON task_counters FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Tasks: same company, and the project (if any) must be visible.
CREATE POLICY tasks_all ON tasks FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_project(project_id))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_project(project_id));

-- Task children follow their task.
CREATE POLICY task_participants_all ON task_participants FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_task(task_id))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_task(task_id));
CREATE POLICY task_checklist_all ON task_checklist_items FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_task(task_id))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_task(task_id));
CREATE POLICY task_comments_all ON task_comments FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_task(task_id))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_task(task_id));
CREATE POLICY task_history_all ON task_history FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_task(task_id))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_task(task_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON projects, project_members, project_stages, task_counters,
  tasks, task_participants, task_checklist_items, task_comments, task_history TO crm_app;
