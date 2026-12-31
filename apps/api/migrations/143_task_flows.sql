-- Flows (TSK-20) and rules on the stages of a project board (TSK-21).
CREATE TABLE task_flows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  description TEXT CHECK (length(description) <= 2000),
  project_id UUID,
  -- Runs the flow, and gets its tasks first when they are given out by hand.
  owner_id UUID NOT NULL REFERENCES users(id),
  distribution TEXT NOT NULL DEFAULT 'queue' CHECK (distribution IN ('queue', 'manual', 'self')),
  planned_days INTEGER NOT NULL DEFAULT 1 CHECK (planned_days BETWEEN 1 AND 365),
  -- Below this share of tasks on time the flow is shown in red.
  min_efficiency INTEGER NOT NULL DEFAULT 80 CHECK (min_efficiency BETWEEN 1 AND 100),
  active BOOLEAN NOT NULL DEFAULT true,
  last_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE SET NULL (project_id)
);
CREATE UNIQUE INDEX task_flows_name ON task_flows (tenant_id, lower(name));
CREATE TABLE task_flow_members (
  tenant_id UUID NOT NULL,
  flow_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (flow_id, user_id),
  FOREIGN KEY (tenant_id, flow_id) REFERENCES task_flows (tenant_id, id) ON DELETE CASCADE
);
ALTER TABLE tasks ADD COLUMN flow_id UUID, ADD COLUMN flow_waiting BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT tasks_flow FOREIGN KEY (tenant_id, flow_id) REFERENCES task_flows (tenant_id, id) ON DELETE SET NULL (flow_id);
CREATE INDEX tasks_flow_idx ON tasks (flow_id) WHERE flow_id IS NOT NULL;

CREATE TABLE project_stage_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  project_id UUID NOT NULL,
  stage_id UUID NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('assign', 'observe', 'notify', 'subtask', 'deadline')),
  config JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config) = 'object'),
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, stage_id) REFERENCES project_stages (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX project_stage_rules_stage ON project_stage_rules (stage_id, position);

DO $$
DECLARE
  t TEXT;
  mine CONSTANT TEXT := $q$tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid$q$;
BEGIN
  FOREACH t IN ARRAY ARRAY['task_flows', 'task_flow_members', 'project_stage_rules'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL USING (%s %s) WITH CHECK (%s %s)', t || '_all', t,
      mine, CASE WHEN t = 'project_stage_rules' THEN 'AND can_see_project(project_id)' ELSE '' END, mine, CASE WHEN t = 'project_stage_rules' THEN 'AND can_see_project(project_id)' ELSE '' END);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON task_flows, task_flow_members, project_stage_rules TO crm_app;
