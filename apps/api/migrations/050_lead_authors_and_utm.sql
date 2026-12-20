-- Who added a lead and who last changed it, and where it came from (UTM tags) (CRM-34, the lead items still open from CRM-03).
--
-- * created_by and updated_by are kept by a trigger from crm_uid(), so every way of adding or changing a lead (the form, import,
--   bulk actions, the web form, a rule) fills them without each caller remembering. A web form or a job has no person: created_by
--   stays empty and the list says so.
-- * updated_by moves only when the lead's own details change. Counters, focus flags, derived search keys and the recycle bin are
--   bookkeeping, and adding a to-do must not make someone the person who "modified" the lead.
-- * The five UTM tags are plain text (up to 200 characters) set when the lead is added, from a web form's link or by hand.

ALTER TABLE leads
  ADD COLUMN created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN utm_source TEXT CHECK (utm_source IS NULL OR length(utm_source) <= 200),
  ADD COLUMN utm_medium TEXT CHECK (utm_medium IS NULL OR length(utm_medium) <= 200),
  ADD COLUMN utm_campaign TEXT CHECK (utm_campaign IS NULL OR length(utm_campaign) <= 200),
  ADD COLUMN utm_content TEXT CHECK (utm_content IS NULL OR length(utm_content) <= 200),
  ADD COLUMN utm_term TEXT CHECK (utm_term IS NULL OR length(utm_term) <= 200);

-- Existing leads: the person on the lead's "created" line, and the last person who changed its details.
UPDATE leads l SET created_by = a.user_id
  FROM (SELECT DISTINCT ON (lead_id) lead_id, user_id FROM lead_activities
         WHERE activity_type = 'created' AND user_id IS NOT NULL ORDER BY lead_id, created_at, id) a
 WHERE a.lead_id = l.id;
UPDATE leads l SET updated_by = a.user_id
  FROM (SELECT DISTINCT ON (lead_id) lead_id, user_id FROM lead_activities
         WHERE activity_type IN ('status_change', 'owner_change', 'updated', 'merged', 'converted') AND user_id IS NOT NULL
         ORDER BY lead_id, created_at DESC, id DESC) a
 WHERE a.lead_id = l.id;

CREATE OR REPLACE FUNCTION crm_lead_authors() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  noise TEXT[] := ARRAY['updated_at', 'updated_by', 'attention_at', 'todo_deadlines', 'todo_undated', 'incoming_count',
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
CREATE TRIGGER leads_authors BEFORE INSERT OR UPDATE ON leads FOR EACH ROW EXECUTE FUNCTION crm_lead_authors();

CREATE INDEX leads_created_by ON leads (tenant_id, created_by) WHERE created_by IS NOT NULL;
CREATE INDEX leads_updated_by ON leads (tenant_id, updated_by) WHERE updated_by IS NOT NULL;
