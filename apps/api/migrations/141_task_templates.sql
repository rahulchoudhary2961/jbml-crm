-- Task templates, recurring tasks (TSK-07), reminders, overdue notices and escalation (TSK-08).
CREATE TABLE task_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 500),
  -- What every task made from it gets: the body of a new task, with deadline_days in place of a deadline.
  data JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(data) = 'object'),
  -- NULL: not recurring. Otherwise {kind: daily|weekly|monthly|yearly|on_close, every, weekdays, day, nth, weekday, month, time, start, end_kind, end_date, max_runs, days_off}
  repeat JSONB CHECK (repeat IS NULL OR jsonb_typeof(repeat) = 'object'),
  paused BOOLEAN NOT NULL DEFAULT false,
  next_run DATE,
  next_run_at TIMESTAMPTZ,
  last_error TEXT,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX task_templates_due ON task_templates (next_run_at) WHERE next_run_at IS NOT NULL AND NOT paused;
ALTER TABLE tasks ADD COLUMN template_id UUID;
ALTER TABLE tasks ADD CONSTRAINT tasks_template FOREIGN KEY (tenant_id, template_id) REFERENCES task_templates (tenant_id, id) ON DELETE SET NULL (template_id);
CREATE INDEX tasks_template_idx ON tasks (template_id) WHERE template_id IS NOT NULL;
-- One line per copy. run_key is the date, or the closed task for "when the last one closes", so nothing is made twice.
CREATE TABLE task_template_runs (
  tenant_id UUID NOT NULL,
  template_id UUID NOT NULL,
  run_key TEXT NOT NULL,
  task_id UUID REFERENCES tasks(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (template_id, run_key),
  FOREIGN KEY (tenant_id, template_id) REFERENCES task_templates (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE task_reminders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  task_id UUID NOT NULL,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient TEXT NOT NULL CHECK (recipient IN ('me', 'responsible', 'creator', 'helpers')),
  -- At a moment, or this long before the deadline (which follows the deadline when it moves).
  remind_at TIMESTAMPTZ,
  before_minutes INTEGER CHECK (before_minutes BETWEEN 5 AND 527040),
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE,
  CHECK ((remind_at IS NULL) <> (before_minutes IS NULL))
);
CREATE INDEX task_reminders_open ON task_reminders (task_id) WHERE sent_at IS NULL;

-- Each time a task passed its deadline while open: who had it, and when the deadline was moved or the task closed. Efficiency counts these (TSK-19).
CREATE TABLE task_overdues (
  tenant_id UUID NOT NULL,
  task_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  deadline TIMESTAMPTZ NOT NULL,
  escalated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, deadline),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX task_overdues_user ON task_overdues (tenant_id, user_id, deadline);

-- A deadline that moves makes its "before the deadline" reminders due again.
CREATE FUNCTION tasks_reminders_again() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE task_reminders SET sent_at = NULL WHERE task_id = NEW.id AND before_minutes IS NOT NULL AND sent_at IS NOT NULL AND NEW.deadline - make_interval(mins => before_minutes) > now();
  RETURN NULL;
END $$;
CREATE TRIGGER tasks_reminders AFTER UPDATE OF deadline ON tasks FOR EACH ROW WHEN (NEW.deadline IS DISTINCT FROM OLD.deadline AND NEW.deadline IS NOT NULL) EXECUTE FUNCTION tasks_reminders_again();

-- The companies with something for the task timer to do; each is then worked on in its own scope.
CREATE FUNCTION task_timer_tenants(p_now TIMESTAMPTZ) RETURNS TABLE (tenant_id UUID)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.tenant_id FROM task_templates t WHERE t.next_run_at <= p_now AND NOT t.paused
  UNION
  SELECT r.tenant_id FROM task_reminders r JOIN tasks t ON t.id = r.task_id
   WHERE r.sent_at IS NULL AND t.status <> 'done' AND t.deleted_at IS NULL AND COALESCE(r.remind_at, t.deadline - make_interval(mins => r.before_minutes)) <= p_now
  UNION
  SELECT t.tenant_id FROM tasks t WHERE t.status <> 'done' AND t.deleted_at IS NULL AND t.deadline < p_now
     AND NOT EXISTS (SELECT 1 FROM task_overdues o WHERE o.task_id = t.id AND o.deadline = t.deadline AND o.escalated_at IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION task_timer_tenants(TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION task_timer_tenants(TIMESTAMPTZ) TO crm_app;

DO $$
DECLARE
  t TEXT;
  mine CONSTANT TEXT := $q$tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid$q$;
BEGIN
  FOREACH t IN ARRAY ARRAY['task_reminders', 'task_overdues'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL USING (%s AND can_see_task(task_id)) WITH CHECK (%s AND can_see_task(task_id))', t || '_all', t, mine, mine);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['task_templates', 'task_template_runs'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL USING (%s) WITH CHECK (%s)', t || '_tenant', t, mine, mine);
  END LOOP;
END $$;
-- Reminders a person sets are theirs alone; the timer sees all.
CREATE POLICY task_reminders_own ON task_reminders AS RESTRICTIVE FOR ALL
  USING (current_setting('app.system', true) = 'on' OR created_by = NULLIF(current_setting('app.user_id', true), '')::uuid);
-- Templates: their author, admins and the roles that may edit templates change them. A template that puts tasks in a private project is for its members.
CREATE POLICY task_templates_see ON task_templates AS RESTRICTIVE FOR SELECT
  USING (can_see_project(NULLIF(data ->> 'project_id', '')::uuid) AND (created_by = NULLIF(current_setting('app.user_id', true), '')::uuid OR (SELECT task_right('tasks_view', true))));
CREATE POLICY task_templates_upd ON task_templates AS RESTRICTIVE FOR UPDATE
  USING (created_by = NULLIF(current_setting('app.user_id', true), '')::uuid OR (SELECT task_right('task_templates', false)));
CREATE POLICY task_templates_del ON task_templates AS RESTRICTIVE FOR DELETE
  USING (created_by = NULLIF(current_setting('app.user_id', true), '')::uuid OR (SELECT task_right('task_templates', false)));
CREATE POLICY task_template_runs_see ON task_template_runs AS RESTRICTIVE FOR SELECT USING (EXISTS (SELECT 1 FROM task_templates t WHERE t.id = template_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON task_templates, task_template_runs, task_reminders, task_overdues TO crm_app;
