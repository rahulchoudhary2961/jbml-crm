-- Stored summaries of a record's open items, for the counters (CRM-32).
--
-- The counters ask, for every lead or deal in a list, "does it have an overdue to-do, an incoming item...". Asked directly, each
-- question reads tasks and activities and runs the nested row-level-security checks of both, per record: at 10,000 leads and
-- 20,000 activities the list took 0.6 to 0.9 s and the per-person table 1.3 to 1.7 s, against about 35 ms before activities.
-- So each record keeps what the counters need, kept current by triggers on tasks and activities:
--
--   todo_deadlines  the deadlines of its open to-dos (open tasks linked to it, open non-incoming activities), earliest first
--   todo_undated    how many open to-dos have no deadline
--   incoming_count  how many open incoming items it has
--
-- "Overdue" is then todo_deadlines[1] < now(), "planned" is todo_deadlines[1] <= now() + the window, "idle" is all three empty.
-- Time still decides the answer when the list runs, so nothing here goes stale as the clock moves.

ALTER TABLE leads ADD COLUMN IF NOT EXISTS todo_deadlines TIMESTAMPTZ[] NOT NULL DEFAULT '{}';
ALTER TABLE leads ADD COLUMN IF NOT EXISTS todo_undated INTEGER NOT NULL DEFAULT 0;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS incoming_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS todo_deadlines TIMESTAMPTZ[] NOT NULL DEFAULT '{}';
ALTER TABLE deals ADD COLUMN IF NOT EXISTS todo_undated INTEGER NOT NULL DEFAULT 0;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS incoming_count INTEGER NOT NULL DEFAULT 0;

-- The summary of one record, read from the source tables.
CREATE OR REPLACE FUNCTION crm_item_summary(p_type TEXT, p_id UUID)
RETURNS TABLE (deadlines TIMESTAMPTZ[], undated INTEGER, incoming INTEGER)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(array_agg(i.deadline ORDER BY i.deadline) FILTER (WHERE NOT i.incoming AND i.deadline IS NOT NULL), '{}'::timestamptz[]),
         (count(*) FILTER (WHERE NOT i.incoming AND i.deadline IS NULL))::integer,
         (count(*) FILTER (WHERE i.incoming))::integer
    FROM (
      SELECT t.deadline, false AS incoming FROM tasks t WHERE t.related_type = p_type AND t.related_id = p_id AND t.status <> 'done'
      UNION ALL
      SELECT a.deadline, (a.kind = 'incoming') FROM crm_activities a WHERE p_type = 'lead' AND a.lead_id = p_id AND a.completed_at IS NULL
      UNION ALL
      SELECT a.deadline, (a.kind = 'incoming') FROM crm_activities a WHERE p_type = 'deal' AND a.deal_id = p_id AND a.completed_at IS NULL
    ) i
$$;
REVOKE ALL ON FUNCTION crm_item_summary(TEXT, UUID) FROM PUBLIC;

-- Recompute one record's summary. The record is locked first, and read afterwards in a new statement, so two changes at once
-- cannot each miss the other's (each waits for the other to finish, then sees it).
CREATE OR REPLACE FUNCTION crm_refresh_items(p_type TEXT, p_id UUID) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  s RECORD;
BEGIN
  IF p_id IS NULL THEN RETURN; END IF;
  IF p_type = 'lead' THEN PERFORM 1 FROM leads WHERE id = p_id FOR UPDATE;
  ELSE PERFORM 1 FROM deals WHERE id = p_id FOR UPDATE;
  END IF;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO s FROM crm_item_summary(p_type, p_id);
  IF p_type = 'lead' THEN
    UPDATE leads SET todo_deadlines = s.deadlines, todo_undated = s.undated, incoming_count = s.incoming
     WHERE id = p_id AND (todo_deadlines, todo_undated, incoming_count) IS DISTINCT FROM (s.deadlines, s.undated, s.incoming);
  ELSE
    UPDATE deals SET todo_deadlines = s.deadlines, todo_undated = s.undated, incoming_count = s.incoming
     WHERE id = p_id AND (todo_deadlines, todo_undated, incoming_count) IS DISTINCT FROM (s.deadlines, s.undated, s.incoming);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION crm_refresh_items(TEXT, UUID) FROM PUBLIC;

CREATE OR REPLACE FUNCTION crm_activities_refresh_items() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM crm_refresh_items('lead', NEW.lead_id);
    PERFORM crm_refresh_items('deal', NEW.deal_id);
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM crm_refresh_items('lead', OLD.lead_id);
    PERFORM crm_refresh_items('deal', OLD.deal_id);
  ELSE
    -- The record it was on (now in its new state), and the one it moved to, if it moved (a merge, a convert).
    PERFORM crm_refresh_items('lead', OLD.lead_id);
    PERFORM crm_refresh_items('deal', OLD.deal_id);
    IF NEW.lead_id IS DISTINCT FROM OLD.lead_id THEN PERFORM crm_refresh_items('lead', NEW.lead_id); END IF;
    IF NEW.deal_id IS DISTINCT FROM OLD.deal_id THEN PERFORM crm_refresh_items('deal', NEW.deal_id); END IF;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION crm_activities_refresh_items() FROM PUBLIC;
DROP TRIGGER IF EXISTS crm_activities_items_insert ON crm_activities;
CREATE TRIGGER crm_activities_items_insert AFTER INSERT ON crm_activities FOR EACH ROW EXECUTE FUNCTION crm_activities_refresh_items();
DROP TRIGGER IF EXISTS crm_activities_items_update ON crm_activities;
CREATE TRIGGER crm_activities_items_update AFTER UPDATE OF completed_at, deadline, kind, lead_id, deal_id ON crm_activities
  FOR EACH ROW EXECUTE FUNCTION crm_activities_refresh_items();
DROP TRIGGER IF EXISTS crm_activities_items_delete ON crm_activities;
CREATE TRIGGER crm_activities_items_delete AFTER DELETE ON crm_activities FOR EACH ROW EXECUTE FUNCTION crm_activities_refresh_items();

CREATE OR REPLACE FUNCTION crm_tasks_refresh_items() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.related_type IN ('lead', 'deal') THEN
    PERFORM crm_refresh_items(OLD.related_type, OLD.related_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.related_type IN ('lead', 'deal')
     AND (TG_OP = 'INSERT' OR NEW.related_type IS DISTINCT FROM OLD.related_type OR NEW.related_id IS DISTINCT FROM OLD.related_id) THEN
    PERFORM crm_refresh_items(NEW.related_type, NEW.related_id);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION crm_tasks_refresh_items() FROM PUBLIC;
DROP TRIGGER IF EXISTS tasks_items_insert ON tasks;
CREATE TRIGGER tasks_items_insert AFTER INSERT ON tasks FOR EACH ROW WHEN (NEW.related_type IN ('lead', 'deal')) EXECUTE FUNCTION crm_tasks_refresh_items();
DROP TRIGGER IF EXISTS tasks_items_update ON tasks;
CREATE TRIGGER tasks_items_update AFTER UPDATE OF status, deadline, related_type, related_id ON tasks
  FOR EACH ROW WHEN (OLD.related_type IN ('lead', 'deal') OR NEW.related_type IN ('lead', 'deal')) EXECUTE FUNCTION crm_tasks_refresh_items();
DROP TRIGGER IF EXISTS tasks_items_delete ON tasks;
CREATE TRIGGER tasks_items_delete AFTER DELETE ON tasks FOR EACH ROW WHEN (OLD.related_type IN ('lead', 'deal')) EXECUTE FUNCTION crm_tasks_refresh_items();

-- Existing records, in one pass each.
WITH items AS (
  SELECT t.related_id AS id, t.deadline, false AS incoming FROM tasks t WHERE t.related_type = 'lead' AND t.status <> 'done'
  UNION ALL SELECT a.lead_id, a.deadline, (a.kind = 'incoming') FROM crm_activities a WHERE a.lead_id IS NOT NULL AND a.completed_at IS NULL
), agg AS (
  SELECT id, COALESCE(array_agg(deadline ORDER BY deadline) FILTER (WHERE NOT incoming AND deadline IS NOT NULL), '{}'::timestamptz[]) AS dl,
         (count(*) FILTER (WHERE NOT incoming AND deadline IS NULL))::integer AS und, (count(*) FILTER (WHERE incoming))::integer AS inc
    FROM items GROUP BY id
)
UPDATE leads l SET todo_deadlines = agg.dl, todo_undated = agg.und, incoming_count = agg.inc FROM agg WHERE agg.id = l.id;

WITH items AS (
  SELECT t.related_id AS id, t.deadline, false AS incoming FROM tasks t WHERE t.related_type = 'deal' AND t.status <> 'done'
  UNION ALL SELECT a.deal_id, a.deadline, (a.kind = 'incoming') FROM crm_activities a WHERE a.deal_id IS NOT NULL AND a.completed_at IS NULL
), agg AS (
  SELECT id, COALESCE(array_agg(deadline ORDER BY deadline) FILTER (WHERE NOT incoming AND deadline IS NOT NULL), '{}'::timestamptz[]) AS dl,
         (count(*) FILTER (WHERE NOT incoming AND deadline IS NULL))::integer AS und, (count(*) FILTER (WHERE incoming))::integer AS inc
    FROM items GROUP BY id
)
UPDATE deals d SET todo_deadlines = agg.dl, todo_undated = agg.und, incoming_count = agg.inc FROM agg WHERE agg.id = d.id;
