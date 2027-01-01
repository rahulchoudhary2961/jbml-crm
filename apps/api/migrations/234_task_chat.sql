-- The task chat as in Bitrix24 (TSK-05, 25844487; docs/TASKS-GAPS.md, part D). Comments become its messages; the history gives the changes.

ALTER TABLE task_comments ADD CONSTRAINT task_comments_tenant_id UNIQUE (tenant_id, id);
ALTER TABLE task_comments ADD COLUMN parent_id UUID, ADD COLUMN edited_at TIMESTAMPTZ, ADD COLUMN deleted_at TIMESTAMPTZ, ADD COLUMN pinned_at TIMESTAMPTZ, ADD COLUMN pinned_by UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE task_comments ADD FOREIGN KEY (tenant_id, parent_id) REFERENCES task_comments (tenant_id, id) ON DELETE SET NULL (parent_id);
-- A message may be files only.
ALTER TABLE task_comments DROP CONSTRAINT task_comments_body_check;
ALTER TABLE task_files ADD COLUMN comment_id UUID, ADD FOREIGN KEY (tenant_id, comment_id) REFERENCES task_comments (tenant_id, id) ON DELETE SET NULL (comment_id);
CREATE INDEX task_files_comment ON task_files (comment_id) WHERE comment_id IS NOT NULL;

-- Messages a person keeps at hand. Nobody else sees which.
CREATE TABLE task_comment_favourites (
  tenant_id UUID NOT NULL,
  comment_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, comment_id),
  FOREIGN KEY (tenant_id, comment_id) REFERENCES task_comments (tenant_id, id) ON DELETE CASCADE
);
ALTER TABLE task_comment_favourites ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_comment_favourites_own ON task_comment_favourites FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
    AND EXISTS (SELECT 1 FROM task_comments c WHERE c.id = comment_id AND can_see_task(c.task_id)));
GRANT SELECT, INSERT, DELETE ON task_comment_favourites TO crm_app;

-- A new observer's chat is quiet until they write in it: they still hear what observers hear. Muting by hand silences everything but mentions.
ALTER TABLE task_user_state ADD COLUMN auto_muted BOOLEAN NOT NULL DEFAULT false;
-- Whoever joins a task starts reading from that moment: what came before is not new to them.
CREATE FUNCTION task_join(p_tenant UUID, p_task UUID, p_user UUID, p_quiet BOOLEAN) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO task_user_state AS s (tenant_id, task_id, user_id, last_read_at, muted, auto_muted) VALUES (p_tenant, p_task, p_user, now() - interval '1 millisecond', p_quiet, p_quiet)
  ON CONFLICT (task_id, user_id) DO UPDATE SET last_read_at = COALESCE(s.last_read_at, EXCLUDED.last_read_at),
    muted = CASE WHEN s.auto_muted AND NOT p_quiet THEN false ELSE s.muted END, auto_muted = s.auto_muted AND p_quiet
$$;
REVOKE ALL ON FUNCTION task_join(UUID, UUID, UUID, BOOLEAN) FROM PUBLIC;
CREATE FUNCTION task_participants_join() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE me UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  PERFORM task_join(NEW.tenant_id, NEW.task_id, NEW.user_id, NEW.role = 'watcher' AND NEW.user_id IS DISTINCT FROM me
    AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = NEW.task_id AND NEW.user_id IN (t.created_by, t.responsible_id)));
  RETURN NULL;
END $$;
CREATE TRIGGER task_participants_join AFTER INSERT ON task_participants FOR EACH ROW EXECUTE FUNCTION task_participants_join();
CREATE FUNCTION tasks_join() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.responsible_id <> OLD.responsible_id THEN PERFORM task_join(NEW.tenant_id, NEW.id, NEW.responsible_id, false); END IF;
  IF TG_OP = 'INSERT' OR NEW.created_by <> OLD.created_by THEN PERFORM task_join(NEW.tenant_id, NEW.id, NEW.created_by, false); END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER tasks_join AFTER INSERT OR UPDATE OF responsible_id, created_by ON tasks FOR EACH ROW EXECUTE FUNCTION tasks_join();
-- Tasks made before this start read, except where a comment is still waiting.
INSERT INTO task_user_state AS s (tenant_id, task_id, user_id, last_read_at)
  SELECT x.tenant_id, x.id, x.u, now() FROM (
    SELECT tenant_id, id, responsible_id AS u FROM tasks UNION SELECT tenant_id, id, created_by FROM tasks UNION SELECT tenant_id, task_id, user_id FROM task_participants) x
   WHERE NOT EXISTS (SELECT 1 FROM task_comments c LEFT JOIN task_user_state o ON o.task_id = c.task_id AND o.user_id = x.u WHERE c.task_id = x.id AND c.author_id <> x.u AND c.created_at > COALESCE(o.last_read_at, '-infinity'))
  ON CONFLICT (task_id, user_id) DO UPDATE SET last_read_at = now();

-- What a person is told of a task, by their part in it: the assignee and participants every change, the creator its completion, a finished checklist
-- and summaries, observers its status.
CREATE FUNCTION task_event_for(p_field TEXT, p_works BOOLEAN, p_creator BOOLEAN, p_watches BOOLEAN) RETURNS BOOLEAN LANGUAGE sql IMMUTABLE AS $$
  SELECT p_works OR (p_creator AND p_field IN ('status', 'result_added', 'checklist_complete')) OR (p_watches AND p_field IN ('created', 'status'))
$$;
DROP FUNCTION my_unread();
-- New messages and changes by others, for each task of the person. `loud` leaves out what is muted; a mention is always loud.
CREATE FUNCTION my_unread() RETURNS TABLE (task_id UUID, n INT, loud INT) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH me AS (SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid AS t, NULLIF(current_setting('app.user_id', true), '')::uuid AS u),
  parts AS (
    SELECT t.id, t.responsible_id = me.u AS works, t.created_by = me.u AS creator, false AS watches FROM me, tasks t WHERE t.tenant_id = me.t AND t.deleted_at IS NULL AND (t.responsible_id = me.u OR t.created_by = me.u)
    UNION ALL SELECT p.task_id, p.role = 'helper', false, p.role = 'watcher' FROM me, task_participants p WHERE p.tenant_id = me.t AND p.user_id = me.u
  ),
  mine AS (
    SELECT p.id, bool_or(p.works) AS works, bool_or(p.creator) AS creator, bool_or(p.watches) AS watches, COALESCE(min(s.last_read_at), '-infinity') AS since, COALESCE(bool_or(s.muted), false) AS muted, COALESCE(bool_or(s.auto_muted), false) AS auto
      FROM parts p LEFT JOIN task_user_state s ON s.task_id = p.id AND s.user_id = (SELECT u FROM me) GROUP BY p.id
  ),
  news AS (
    SELECT c.task_id, NOT m.muted OR me.u = ANY (c.mentions) AS loud FROM me, mine m JOIN task_comments c ON c.task_id = m.id WHERE c.author_id <> me.u AND c.deleted_at IS NULL AND c.created_at > m.since
    -- A mention reaches also those who take no part.
    UNION ALL SELECT c.task_id, true FROM me, task_comments c LEFT JOIN task_user_state s ON s.task_id = c.task_id AND s.user_id = (SELECT u FROM me)
      WHERE c.tenant_id = me.t AND c.mentions @> ARRAY[me.u] AND c.author_id <> me.u AND c.deleted_at IS NULL AND c.created_at > COALESCE(s.last_read_at, '-infinity') AND NOT EXISTS (SELECT 1 FROM mine m WHERE m.id = c.task_id)
    UNION ALL SELECT h.task_id, NOT m.muted OR m.auto FROM me, mine m JOIN task_history h ON h.task_id = m.id WHERE h.actor_id <> me.u AND h.created_at > m.since AND task_event_for(h.field, m.works, m.creator, m.watches)
  )
  SELECT news.task_id, count(*)::int, count(*) FILTER (WHERE news.loud)::int FROM news GROUP BY news.task_id
$$;
CREATE INDEX task_comments_mentions ON task_comments USING gin (mentions);

-- Who of these people is not to be told: of a message, everyone who muted the task; of anything else, only those who muted it by hand.
DROP FUNCTION task_muted_by(UUID, UUID[]);
CREATE FUNCTION task_muted_by(p_task UUID, p_users UUID[], p_message BOOLEAN DEFAULT false) RETURNS TABLE (user_id UUID) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.user_id FROM task_user_state s WHERE s.task_id = p_task AND s.muted AND (p_message OR NOT s.auto_muted) AND s.user_id = ANY (p_users)
    AND s.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;
-- Tells the people a change is for. Several changes in a row stay one line of their notifications until it is read.
CREATE FUNCTION task_announce(p_task UUID, p_field TEXT, p_title TEXT, p_told UUID[] DEFAULT '{}') RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_me UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  r RECORD;
BEGIN
  FOR r IN
    SELECT x.u FROM (SELECT p.u, bool_or(p.works) AS works, bool_or(p.creator) AS creator, bool_or(p.watches) AS watches FROM (
        SELECT responsible_id AS u, true AS works, false AS creator, false AS watches FROM tasks WHERE id = p_task AND tenant_id = v_tenant
        UNION ALL SELECT created_by, false, true, false FROM tasks WHERE id = p_task AND tenant_id = v_tenant
        UNION ALL SELECT user_id, role = 'helper', false, role = 'watcher' FROM task_participants WHERE task_id = p_task AND tenant_id = v_tenant) p GROUP BY p.u) x
      JOIN memberships m ON m.user_id = x.u AND m.tenant_id = v_tenant AND m.status = 'active'
     WHERE x.u IS DISTINCT FROM v_me AND x.u <> ALL (p_told) AND task_event_for(p_field, x.works, x.creator, x.watches)
       AND NOT EXISTS (SELECT 1 FROM task_user_state s WHERE s.task_id = p_task AND s.user_id = x.u AND s.muted AND NOT s.auto_muted)
  LOOP
    UPDATE notifications SET title = left(p_title, 300), actor_id = v_me, created_at = now() WHERE id = (
      SELECT id FROM notifications WHERE tenant_id = v_tenant AND user_id = r.u AND type = 'task_changed' AND link = '/tasks/' || p_task AND read_at IS NULL ORDER BY created_at DESC LIMIT 1);
    IF NOT FOUND THEN INSERT INTO notifications (tenant_id, user_id, actor_id, type, title, link) VALUES (v_tenant, r.u, v_me, 'task_changed', left(p_title, 300), '/tasks/' || p_task); END IF;
  END LOOP;
END $$;
