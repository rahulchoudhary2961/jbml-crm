-- Converting a lead copies its history onto the new deal as notes, written by the people who wrote them. Those copies are not
-- someone else commenting, so the convert switches the focus rule off for its own transaction (app.skip_attention).
CREATE OR REPLACE FUNCTION crm_note_attention() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_setting('app.skip_attention', true) = 'on' THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME = 'lead_activities' THEN
    UPDATE leads SET attention_at = CASE WHEN owner_id IS NOT NULL AND owner_id = NEW.user_id THEN NULL ELSE now() END WHERE id = NEW.lead_id;
  ELSE
    UPDATE deals SET attention_at = CASE WHEN owner_id IS NOT NULL AND owner_id = NEW.user_id THEN NULL ELSE now() END WHERE id = NEW.deal_id;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION crm_note_attention() FROM PUBLIC;
