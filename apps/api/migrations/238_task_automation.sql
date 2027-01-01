-- Automation of tasks as in the documents (TSK-21; 18034564, 21051536): rules and triggers on the stages of a project, on the stages of a
-- person's own Planner and on the statuses of the tasks a person takes part in, with a condition, a delay and an order.
CREATE TABLE task_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK (scope IN ('project', 'planner', 'status')),
  kind TEXT NOT NULL CHECK (kind IN ('rule', 'trigger')),
  project_id UUID,
  -- Whose Planner or whose tasks. Such a rule acts with this person's rights, never more.
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  stage_id UUID,
  planner_stage_id UUID,
  status TEXT CHECK (status IN ('new', 'in_progress', 'waiting', 'review', 'done')),
  type TEXT NOT NULL,
  config JSONB NOT NULL DEFAULT '{}',
  conditions JSONB NOT NULL DEFAULT '[]',
  timing JSONB NOT NULL DEFAULT '{"kind":"now"}',
  after_previous BOOLEAN NOT NULL DEFAULT true,
  -- A trigger only moves a task forward, unless this is on.
  allow_back BOOLEAN NOT NULL DEFAULT false,
  position INT NOT NULL DEFAULT 0,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (CASE scope WHEN 'project' THEN project_id IS NOT NULL AND stage_id IS NOT NULL AND user_id IS NULL AND planner_stage_id IS NULL AND status IS NULL
                    WHEN 'planner' THEN user_id IS NOT NULL AND planner_stage_id IS NOT NULL AND project_id IS NULL AND stage_id IS NULL AND status IS NULL
                    ELSE user_id IS NOT NULL AND status IS NOT NULL AND project_id IS NULL AND stage_id IS NULL AND planner_stage_id IS NULL END),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, stage_id) REFERENCES project_stages (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, user_id, planner_stage_id) REFERENCES task_planner_stages (tenant_id, user_id, id) ON DELETE CASCADE
);
CREATE INDEX task_rules_project ON task_rules (project_id) WHERE project_id IS NOT NULL;
CREATE INDEX task_rules_user ON task_rules (tenant_id, user_id) WHERE user_id IS NOT NULL;
CREATE INDEX task_rules_deadlines ON task_rules (tenant_id) WHERE type IN ('overdue', 'deadline_soon');

-- Each time a rule ran, waits to run, or was passed over, with the reason.
CREATE TABLE task_rule_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  rule_id UUID NOT NULL,
  task_id UUID NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('waiting', 'due', 'done', 'skipped', 'failed', 'cancelled')),
  run_at TIMESTAMPTZ,
  after_run UUID REFERENCES task_rule_runs(id) ON DELETE SET NULL,
  -- What a trigger on a deadline already answered to.
  event_key TEXT,
  note TEXT,
  made_task_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  finished_at TIMESTAMPTZ,
  FOREIGN KEY (tenant_id, rule_id) REFERENCES task_rules (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX task_rule_runs_due ON task_rule_runs (run_at) WHERE state = 'due';
CREATE INDEX task_rule_runs_task ON task_rule_runs (task_id, rule_id, created_at);
CREATE INDEX task_rule_runs_rule ON task_rule_runs (rule_id, created_at DESC);
CREATE INDEX task_rule_runs_after ON task_rule_runs (after_run) WHERE after_run IS NOT NULL;
CREATE INDEX task_rule_runs_made ON task_rule_runs (made_task_id) WHERE made_task_id IS NOT NULL;
CREATE UNIQUE INDEX task_rule_runs_event ON task_rule_runs (rule_id, task_id, event_key) WHERE event_key IS NOT NULL;

DO $$
DECLARE
  mine CONSTANT TEXT := $q$tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid$q$;
  seen CONSTANT TEXT := $q$(current_setting('app.system', true) = 'on' OR user_id = NULLIF(current_setting('app.user_id', true), '')::uuid OR (project_id IS NOT NULL AND can_see_project(project_id)))$q$;
BEGIN
  EXECUTE 'ALTER TABLE task_rules ENABLE ROW LEVEL SECURITY';
  EXECUTE format('CREATE POLICY task_rules_mine ON task_rules FOR ALL USING (%s AND %s) WITH CHECK (%s AND %s)', mine, seen, mine, seen);
  EXECUTE 'ALTER TABLE task_rule_runs ENABLE ROW LEVEL SECURITY';
  -- Read by whoever sees both the rule and the task; written by the engine.
  EXECUTE format($p$CREATE POLICY task_rule_runs_read ON task_rule_runs FOR SELECT USING (%s AND (current_setting('app.system', true) = 'on' OR (EXISTS (SELECT 1 FROM task_rules r WHERE r.id = rule_id) AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = task_id))))$p$, mine);
  EXECUTE format($p$CREATE POLICY task_rule_runs_write ON task_rule_runs FOR ALL USING (%s AND current_setting('app.system', true) = 'on') WITH CHECK (%s AND current_setting('app.system', true) = 'on')$p$, mine, mine);
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON task_rules, task_rule_runs TO crm_app;

-- The rules boards already had go on as they were: at once, each by itself.
INSERT INTO task_rules (tenant_id, scope, kind, project_id, stage_id, type, config, after_previous, position, created_by, created_at)
SELECT r.tenant_id, 'project', 'rule', r.project_id, r.stage_id,
       CASE r.action WHEN 'observe' THEN 'observers' ELSE r.action END,
       CASE r.action WHEN 'observe' THEN jsonb_build_object('people', jsonb_build_array(r.config -> 'user_id'))
                     WHEN 'notify' THEN jsonb_build_object('people', jsonb_build_array(COALESCE(r.config -> 'to', r.config -> 'user_id')), 'message', COALESCE(r.config -> 'message', 'null'::jsonb))
                     WHEN 'assign' THEN jsonb_build_object('person', r.config -> 'user_id')
                     WHEN 'subtask' THEN jsonb_build_object('title', r.config -> 'title', 'person', COALESCE(r.config -> 'user_id', '"responsible"'::jsonb))
                     ELSE r.config END,
       false, r.position, p.created_by, r.created_at
  FROM project_stage_rules r JOIN projects p ON p.id = r.project_id;
DROP TABLE project_stage_rules;

CREATE OR REPLACE FUNCTION task_timer_tenants(p_now TIMESTAMPTZ) RETURNS TABLE (tenant_id UUID)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.tenant_id FROM task_templates t WHERE t.next_run_at <= p_now AND NOT t.paused
  UNION
  SELECT n.tenant_id FROM task_newcomers n
  UNION
  SELECT r.tenant_id FROM task_reminders r JOIN tasks t ON t.id = r.task_id
   WHERE r.sent_at IS NULL AND t.status <> 'done' AND t.deleted_at IS NULL AND COALESCE(r.remind_at, t.deadline - make_interval(mins => r.before_minutes)) <= p_now
  UNION
  SELECT t.tenant_id FROM tasks t WHERE t.status <> 'done' AND t.deleted_at IS NULL AND t.deadline < p_now
     AND NOT EXISTS (SELECT 1 FROM task_overdues o WHERE o.task_id = t.id AND o.deadline = t.deadline AND o.escalated_at IS NOT NULL)
  UNION
  SELECT x.tenant_id FROM task_rule_runs x WHERE x.state = 'due' AND x.run_at <= p_now
  UNION
  SELECT r.tenant_id FROM task_rules r WHERE r.type IN ('overdue', 'deadline_soon')
$$;
