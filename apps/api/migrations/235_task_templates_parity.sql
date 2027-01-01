-- Task templates as in Bitrix24 (TSK-07; 20883624, 25859627; docs/TASKS-GAPS.md, part E).
ALTER TABLE task_templates
  -- A subtask template belongs to a main one: a task made from the main one can bring it along.
  ADD COLUMN parent_id UUID,
  -- Every new employee gets a task from it. Chosen when the template is made, and then it stays.
  ADD COLUMN for_new_users BOOLEAN NOT NULL DEFAULT false,
  ADD CHECK (parent_id IS DISTINCT FROM id),
  ADD CHECK (NOT for_new_users OR (repeat IS NULL AND parent_id IS NULL)),
  ADD FOREIGN KEY (tenant_id, parent_id) REFERENCES task_templates (tenant_id, id) ON DELETE SET NULL (parent_id);
CREATE INDEX task_templates_parent ON task_templates (parent_id) WHERE parent_id IS NOT NULL;

CREATE TABLE task_template_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  template_id UUID NOT NULL,
  file_id UUID NOT NULL UNIQUE REFERENCES stored_files(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  content_type TEXT NOT NULL CHECK (length(content_type) <= 100),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, template_id) REFERENCES task_templates (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX task_template_files_template ON task_template_files (template_id, created_at);
CREATE TRIGGER task_template_files_cleanup AFTER DELETE ON task_template_files FOR EACH ROW EXECUTE FUNCTION crm_activity_files_delete_bytes();
ALTER TABLE task_template_files ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_template_files_see ON task_template_files FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND EXISTS (SELECT 1 FROM task_templates t WHERE t.id = template_id));
CREATE POLICY task_template_files_ins ON task_template_files FOR INSERT
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND EXISTS (SELECT 1 FROM task_templates t WHERE t.id = template_id AND task_template_level(t.id, t.created_by) = 'full'));
CREATE POLICY task_template_files_del ON task_template_files FOR DELETE
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND EXISTS (SELECT 1 FROM task_templates t WHERE t.id = template_id AND task_template_level(t.id, t.created_by) = 'full'));
GRANT SELECT, INSERT, DELETE ON task_template_files TO crm_app;

-- People who have just joined and whose tasks are still to be made. Only the task timer reads this.
CREATE TABLE task_newcomers (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);
ALTER TABLE task_newcomers ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_newcomers_system ON task_newcomers FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND current_setting('app.system', true) = 'on');
GRANT SELECT, UPDATE, DELETE ON task_newcomers TO crm_app;
CREATE FUNCTION task_newcomer() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM task_templates t WHERE t.tenant_id = NEW.tenant_id AND t.for_new_users) THEN
    INSERT INTO task_newcomers (tenant_id, user_id) VALUES (NEW.tenant_id, NEW.user_id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER memberships_task_newcomer AFTER INSERT ON memberships FOR EACH ROW EXECUTE FUNCTION task_newcomer();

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
$$;
