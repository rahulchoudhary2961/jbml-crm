-- Planned dates, dependencies and the Gantt chart (TSK-09), and Scrum (TSK-10).
CREATE TABLE sprints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  project_id UUID NOT NULL,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  goal TEXT CHECK (length(goal) <= 1000),
  start_date DATE,
  end_date DATE,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'active', 'completed')),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  -- Kept when the sprint closes, because its unfinished tasks leave it: {committed, done, stories, days: [{date, left}]}
  summary JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  CHECK (end_date >= start_date)
);
CREATE INDEX sprints_project ON sprints (tenant_id, project_id, created_at);
CREATE UNIQUE INDEX sprints_one_active ON sprints (project_id) WHERE status = 'active';

ALTER TABLE tasks
  ADD COLUMN plan_start DATE,
  ADD COLUMN plan_end DATE,
  ADD COLUMN is_milestone BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN story_points INTEGER CHECK (story_points BETWEEN 0 AND 1000),
  ADD COLUMN sprint_id UUID,
  -- In a Scrum backlog or sprint.
  ADD COLUMN in_scrum BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT tasks_plan_order CHECK (plan_end >= plan_start),
  ADD CONSTRAINT tasks_sprint FOREIGN KEY (tenant_id, sprint_id) REFERENCES sprints (tenant_id, id) ON DELETE SET NULL (sprint_id);
CREATE INDEX tasks_sprint_idx ON tasks (sprint_id) WHERE sprint_id IS NOT NULL;

-- kind: finish_start (the usual), start_start, finish_finish, start_finish.
CREATE TABLE task_dependencies (
  tenant_id UUID NOT NULL,
  predecessor_id UUID NOT NULL,
  successor_id UUID NOT NULL,
  kind TEXT NOT NULL DEFAULT 'finish_start' CHECK (kind IN ('finish_start', 'start_start', 'finish_finish', 'start_finish')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (predecessor_id, successor_id),
  CHECK (predecessor_id <> successor_id),
  FOREIGN KEY (tenant_id, predecessor_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, successor_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX task_dependencies_successor ON task_dependencies (successor_id);

ALTER TABLE sprints ENABLE ROW LEVEL SECURITY;
CREATE POLICY sprints_all ON sprints FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_project(project_id))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_project(project_id));
ALTER TABLE task_dependencies ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_dependencies_all ON task_dependencies FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_task(predecessor_id) AND can_see_task(successor_id))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_task(predecessor_id) AND can_see_task(successor_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON sprints, task_dependencies TO crm_app;
