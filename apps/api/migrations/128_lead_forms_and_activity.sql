-- Leads: the list filtered by web form, the last activity of every lead, and one message for a group action sent in parts
-- (CRM-01, CRM-03, CRM-20, CRM-25).
--
-- 1. Filter leads by web form
--    A lead can come from more than one form: the first makes it, later ones add an enquiry to it. form_submissions holds all of
--    them, so the filter asks that table. Forms still on the old four-field page wrote no row there until now: the server writes one
--    from now on, and the leads and enquiries they made before get theirs here, read from the text those forms left ("Web form: name").
--    Such a row names its form only when the company has exactly one form of that name; otherwise the lead is found under "Any web
--    form". No automation starts for them: they are not new submissions.
--
-- 2. Last activity
--    The newest moment something happened on a lead: a line on its timeline (added, edited, moved, a note, an enquiry, merged,
--    converted), an activity added or finished, a call, a message in or out, or a linked task added or finished. A deadline that is
--    still ahead is not an activity. It only moves forward: deleting something does not bring an older time back.
--    It is stored on the lead. Measured at 10,000 leads: the sort took 12 s when looked up per lead (0.4 s for timeline lines alone),
--    and 0.03 s from the column. It has no index on purpose: a small update of a row without a change to an indexed column is far cheaper, and the sort
--    of one company's leads needs none.
--    It is not a change of the lead: it starts no "lead changed" workflow and does not make its writer "the last person who changed
--    it". The two other stored summaries, todo_undated and incoming_count, had the same fault (a to-do without a date or an incoming
--    call started "changed" workflows) and are left out as well, as todo_deadlines already was.
--
-- 3. Group actions in parts
--    800 leads given to a colleague go in batches, so that the person can stop half-way. The colleague gets one message whose number
--    grows, not one for every batch.

-- 1 ---------------------------------------------------------------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS form_submissions_record ON form_submissions (tenant_id, record_type, record_id, form_id) WHERE record_id IS NOT NULL;
-- When leads are merged, their submissions go to the lead that is kept.
GRANT UPDATE (record_id) ON form_submissions TO crm_app;

ALTER TABLE form_submissions DISABLE TRIGGER form_submissions_automation;
INSERT INTO form_submissions (tenant_id, form_id, form_name, record_type, record_id, outcome, created_at)
SELECT o.tenant_id,
       (SELECT CASE WHEN count(*) = 1 THEN min(f.id::text)::uuid END FROM lead_forms f WHERE f.tenant_id = o.tenant_id AND f.name = o.form_name),
       o.form_name, 'lead', o.lead_id, CASE WHEN bool_or(o.made_it) THEN 'lead' ELSE 'lead_enquiry' END, min(o.at)
  FROM (
    SELECT l.tenant_id, l.id AS lead_id, substr(l.source, 11) AS form_name, true AS made_it, l.created_at AS at
      FROM leads l WHERE l.source LIKE 'Web form: _%'
    UNION ALL
    SELECT a.tenant_id, a.lead_id, substr(a.new_value, 11), false, a.created_at
      FROM lead_activities a WHERE a.activity_type = 'enquiry' AND a.new_value LIKE 'Web form: _%'
  ) o
 WHERE NOT EXISTS (SELECT 1 FROM form_submissions s
                    WHERE s.tenant_id = o.tenant_id AND s.record_type = 'lead' AND s.record_id = o.lead_id AND s.form_name = o.form_name)
 GROUP BY o.tenant_id, o.lead_id, o.form_name;
ALTER TABLE form_submissions ENABLE TRIGGER form_submissions_automation;

-- 2 ---------------------------------------------------------------------------------------------------------------------------------

-- What counts as a change of a record, for "changed" workflows and the "field changed" trigger: stored summaries do not.
CREATE OR REPLACE FUNCTION crm_changed_columns(p_old JSONB, p_new JSONB) RETURNS TEXT[] LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(array_agg(k ORDER BY k), '{}') FROM (
    SELECT n.key AS k FROM jsonb_each(p_new) n
     WHERE n.value IS DISTINCT FROM (p_old -> n.key)
       AND n.key NOT IN ('updated_at', 'updated_by', 'attention_at', 'todo_deadlines', 'todo_undated', 'incoming_count', 'last_activity_at',
                         'status_updated_at', 'assigned_at', 'search_vector', 'phone_normalized', 'email_lower', 'repeat_kind', 'win_probability')
    UNION ALL
    SELECT 'custom.' || c.key FROM (
      SELECT jsonb_object_keys(CASE WHEN jsonb_typeof(p_new -> 'custom') = 'object' THEN p_new -> 'custom' ELSE '{}'::jsonb END) AS key
      UNION
      SELECT jsonb_object_keys(CASE WHEN jsonb_typeof(p_old -> 'custom') = 'object' THEN p_old -> 'custom' ELSE '{}'::jsonb END)
    ) c
     WHERE (p_new -> 'custom' -> c.key) IS DISTINCT FROM (p_old -> 'custom' -> c.key)
  ) x
$$;

CREATE OR REPLACE FUNCTION crm_lead_authors() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  noise TEXT[] := ARRAY['updated_at', 'updated_by', 'attention_at', 'todo_deadlines', 'todo_undated', 'incoming_count', 'last_activity_at',
                        'deleted_at', 'deleted_by', 'phone_normalized', 'email_lower'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := COALESCE(NEW.created_by, crm_uid());
    NEW.updated_by := COALESCE(NEW.updated_by, NEW.created_by);
  ELSIF crm_uid() IS NOT NULL AND (to_jsonb(NEW) - noise) IS DISTINCT FROM (to_jsonb(OLD) - noise) THEN
    NEW.updated_by := crm_uid();
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE leads ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Filling it is not a change of any lead: no trigger runs.
ALTER TABLE leads DISABLE TRIGGER USER;
UPDATE leads l
   SET last_activity_at = LEAST(now(), GREATEST(x.created_at, lines.at, acts.at, talks.at, chats.at, todo.at))
  FROM leads x
  LEFT JOIN (SELECT lead_id, max(created_at) AS at FROM lead_activities GROUP BY lead_id) lines ON lines.lead_id = x.id
  LEFT JOIN (SELECT lead_id, max(GREATEST(created_at, completed_at)) AS at FROM crm_activities WHERE lead_id IS NOT NULL GROUP BY lead_id) acts ON acts.lead_id = x.id
  LEFT JOIN (SELECT lead_id, max(started_at) AS at FROM calls WHERE lead_id IS NOT NULL GROUP BY lead_id) talks ON talks.lead_id = x.id
  LEFT JOIN (SELECT lead_id, max(last_message_at) AS at FROM conversations WHERE lead_id IS NOT NULL GROUP BY lead_id) chats ON chats.lead_id = x.id
  LEFT JOIN (SELECT related_id, max(GREATEST(created_at, completed_at)) AS at FROM tasks WHERE related_type = 'lead' GROUP BY related_id) todo ON todo.related_id = x.id
 WHERE x.id = l.id;
ALTER TABLE leads ENABLE TRIGGER USER;

-- Timeline lines, a whole statement at a time: a group action writes many at once.
CREATE OR REPLACE FUNCTION crm_lead_lines_active() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE leads l SET last_activity_at = n.at
    FROM (SELECT tenant_id, lead_id, LEAST(max(created_at), clock_timestamp()) AS at FROM fresh GROUP BY tenant_id, lead_id) n
   WHERE l.id = n.lead_id AND l.tenant_id = n.tenant_id AND l.last_activity_at < n.at;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS lead_activities_active ON lead_activities;
CREATE TRIGGER lead_activities_active AFTER INSERT ON lead_activities
  REFERENCING NEW TABLE AS fresh FOR EACH STATEMENT EXECUTE FUNCTION crm_lead_lines_active();

-- Everything else that happens on a lead. Each kind of row is read in its own branch, as the tables do not share their columns.
CREATE OR REPLACE FUNCTION crm_lead_active() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_lead UUID;
  v_at TIMESTAMPTZ;
BEGIN
  IF TG_TABLE_NAME = 'crm_activities' THEN
    v_lead := NEW.lead_id;
    v_at := GREATEST(NEW.created_at, NEW.completed_at);
  ELSIF TG_TABLE_NAME = 'calls' THEN
    v_lead := NEW.lead_id;
    v_at := NEW.started_at;
  ELSIF TG_TABLE_NAME = 'conversations' THEN
    v_lead := NEW.lead_id;
    v_at := NEW.last_message_at;
  ELSE
    v_lead := NEW.related_id;
    v_at := GREATEST(NEW.created_at, NEW.completed_at);
  END IF;
  v_at := LEAST(v_at, clock_timestamp());
  UPDATE leads SET last_activity_at = v_at WHERE id = v_lead AND tenant_id = NEW.tenant_id AND last_activity_at < v_at;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS crm_activities_lead_active ON crm_activities;
CREATE TRIGGER crm_activities_lead_active AFTER INSERT OR UPDATE OF completed_at, lead_id ON crm_activities
  FOR EACH ROW WHEN (NEW.lead_id IS NOT NULL) EXECUTE FUNCTION crm_lead_active();
DROP TRIGGER IF EXISTS calls_lead_active ON calls;
CREATE TRIGGER calls_lead_active AFTER INSERT OR UPDATE OF started_at, lead_id ON calls
  FOR EACH ROW WHEN (NEW.lead_id IS NOT NULL) EXECUTE FUNCTION crm_lead_active();
DROP TRIGGER IF EXISTS conversations_lead_active ON conversations;
CREATE TRIGGER conversations_lead_active AFTER INSERT OR UPDATE OF last_message_at, lead_id ON conversations
  FOR EACH ROW WHEN (NEW.lead_id IS NOT NULL) EXECUTE FUNCTION crm_lead_active();
DROP TRIGGER IF EXISTS tasks_lead_active ON tasks;
CREATE TRIGGER tasks_lead_active AFTER INSERT OR UPDATE OF completed_at, related_type, related_id ON tasks
  FOR EACH ROW WHEN (NEW.related_type = 'lead' AND NEW.related_id IS NOT NULL) EXECUTE FUNCTION crm_lead_active();

-- 3 ---------------------------------------------------------------------------------------------------------------------------------

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS run_id UUID;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS run_count INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS notifications_run ON notifications (tenant_id, user_id, run_id) WHERE run_id IS NOT NULL;

-- Tells people about one part of a group action. The first part makes the message, later parts raise its number and make it unread
-- again. A person may not change a colleague's messages, so this runs with the owner's rights, but only for the caller's own company,
-- for active colleagues, and only on a message the same person started with the same run and kind.
-- In p_one and p_many, {n} is replaced by the number.
CREATE OR REPLACE FUNCTION crm_notify_run(p_users UUID[], p_run UUID, p_type TEXT, p_count INTEGER, p_one TEXT, p_many TEXT, p_link TEXT)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO notifications AS n (tenant_id, user_id, actor_id, type, title, link, run_id, run_count)
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid, m.id, crm_uid(), p_type,
         left(replace(CASE WHEN p_count = 1 THEN p_one ELSE p_many END, '{n}', p_count::text), 300), p_link, p_run, p_count
    FROM tenant_members() m
   WHERE m.status = 'active' AND m.id = ANY(p_users) AND m.id IS DISTINCT FROM crm_uid() AND p_run IS NOT NULL AND p_count > 0
  ON CONFLICT (tenant_id, user_id, run_id) WHERE run_id IS NOT NULL
  DO UPDATE SET run_count = n.run_count + EXCLUDED.run_count,
                title = left(replace(p_many, '{n}', (n.run_count + EXCLUDED.run_count)::text), 300),
                read_at = NULL
          WHERE n.actor_id IS NOT DISTINCT FROM EXCLUDED.actor_id AND n.type = EXCLUDED.type
$$;
REVOKE ALL ON FUNCTION crm_notify_run(UUID[], UUID, TEXT, INTEGER, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_notify_run(UUID[], UUID, TEXT, INTEGER, TEXT, TEXT, TEXT) TO crm_app;
