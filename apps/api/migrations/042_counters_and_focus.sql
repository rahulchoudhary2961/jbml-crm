-- Counters and focus (CRM-32), after Bitrix24's "My items" chips and its focus mode.
--
-- * Counters: incoming (an open incoming item), planned (an open to-do that is overdue or due within a window),
--   overdue, due today, pending (a to-do for later) and idle (nothing open). The window is a company setting.
--   The "planned" chip of CRM-21 meant "has a to-do for later"; that is now "pending", and a saved view that holds the
--   old id is rewritten below.
-- * Focus: a lead or deal with a new incoming item, or a note from someone other than its owner, gets attention_at set and
--   moves to the top of its list and column. It is cleared when the owner responds: finishes or deletes the last open
--   incoming item, or writes a note or an activity of their own.

ALTER TABLE crm_settings ADD COLUMN IF NOT EXISTS planned_window_minutes INTEGER NOT NULL DEFAULT 15
  CHECK (planned_window_minutes BETWEEN 1 AND 1440);

ALTER TABLE leads ADD COLUMN IF NOT EXISTS attention_at TIMESTAMPTZ;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS attention_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS leads_attention ON leads (tenant_id, attention_at DESC) WHERE attention_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS deals_attention ON deals (tenant_id, attention_at DESC) WHERE attention_at IS NOT NULL;

-- Saved views and links that held the old meaning of "planned".
UPDATE saved_views SET filters = jsonb_set(filters, '{counter}', '"pending"') WHERE filters ->> 'counter' = 'planned';

-- A new incoming item puts its record in focus; the owner scheduling something of their own takes it out.
CREATE OR REPLACE FUNCTION crm_activity_attention() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.kind = 'incoming' THEN
    IF NEW.lead_id IS NOT NULL THEN UPDATE leads SET attention_at = now() WHERE id = NEW.lead_id;
    ELSIF NEW.deal_id IS NOT NULL THEN UPDATE deals SET attention_at = now() WHERE id = NEW.deal_id;
    END IF;
  ELSIF NEW.created_by IS NOT NULL THEN
    IF NEW.lead_id IS NOT NULL THEN UPDATE leads SET attention_at = NULL WHERE id = NEW.lead_id AND owner_id = NEW.created_by AND attention_at IS NOT NULL;
    ELSIF NEW.deal_id IS NOT NULL THEN UPDATE deals SET attention_at = NULL WHERE id = NEW.deal_id AND owner_id = NEW.created_by AND attention_at IS NOT NULL;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION crm_activity_attention() FROM PUBLIC;
DROP TRIGGER IF EXISTS crm_activities_attention ON crm_activities;
CREATE TRIGGER crm_activities_attention AFTER INSERT ON crm_activities FOR EACH ROW EXECUTE FUNCTION crm_activity_attention();

-- Finishing or deleting the last open incoming item takes the record out of focus.
CREATE OR REPLACE FUNCTION crm_incoming_handled() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  r crm_activities;
BEGIN
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  IF r.lead_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM crm_activities a WHERE a.lead_id = r.lead_id AND a.kind = 'incoming' AND a.completed_at IS NULL AND a.id <> r.id) THEN
    UPDATE leads SET attention_at = NULL WHERE id = r.lead_id AND attention_at IS NOT NULL;
  ELSIF r.deal_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM crm_activities a WHERE a.deal_id = r.deal_id AND a.kind = 'incoming' AND a.completed_at IS NULL AND a.id <> r.id) THEN
    UPDATE deals SET attention_at = NULL WHERE id = r.deal_id AND attention_at IS NOT NULL;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION crm_incoming_handled() FROM PUBLIC;
DROP TRIGGER IF EXISTS crm_activities_incoming_done ON crm_activities;
CREATE TRIGGER crm_activities_incoming_done AFTER UPDATE OF completed_at ON crm_activities
  FOR EACH ROW WHEN (NEW.kind = 'incoming' AND OLD.completed_at IS NULL AND NEW.completed_at IS NOT NULL) EXECUTE FUNCTION crm_incoming_handled();
DROP TRIGGER IF EXISTS crm_activities_incoming_deleted ON crm_activities;
CREATE TRIGGER crm_activities_incoming_deleted AFTER DELETE ON crm_activities
  FOR EACH ROW WHEN (OLD.kind = 'incoming' AND OLD.completed_at IS NULL) EXECUTE FUNCTION crm_incoming_handled();

-- A note from someone other than the owner puts the record in focus; the owner's own note takes it out.
CREATE OR REPLACE FUNCTION crm_note_attention() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'lead_activities' THEN
    UPDATE leads SET attention_at = CASE WHEN owner_id IS NOT NULL AND owner_id = NEW.user_id THEN NULL ELSE now() END WHERE id = NEW.lead_id;
  ELSE
    UPDATE deals SET attention_at = CASE WHEN owner_id IS NOT NULL AND owner_id = NEW.user_id THEN NULL ELSE now() END WHERE id = NEW.deal_id;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION crm_note_attention() FROM PUBLIC;
DROP TRIGGER IF EXISTS lead_activities_attention ON lead_activities;
CREATE TRIGGER lead_activities_attention AFTER INSERT ON lead_activities
  FOR EACH ROW WHEN (NEW.activity_type = 'note') EXECUTE FUNCTION crm_note_attention();
DROP TRIGGER IF EXISTS deal_activities_attention ON deal_activities;
CREATE TRIGGER deal_activities_attention AFTER INSERT ON deal_activities
  FOR EACH ROW WHEN (NEW.activity_type = 'note') EXECUTE FUNCTION crm_note_attention();
