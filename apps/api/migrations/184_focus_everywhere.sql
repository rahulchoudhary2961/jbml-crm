-- Focus (CRM-32, 042) for invoices and the company's own records too, and for a to-do whose time has come, after Bitrix24's "Focus mode in
-- CRM": it works in deals, leads, SPAs and invoices, and starts some minutes before an activity's deadline. Quotes share the invoices' table.
-- The minutes are the company's "planned" window (crm_settings.planned_window_minutes, 15 unless changed), so the counter and the focus agree.
ALTER TABLE invoices ADD COLUMN attention_at TIMESTAMPTZ;
ALTER TABLE crm_items ADD COLUMN attention_at TIMESTAMPTZ;

/* Until when a deadline counts as "now". Asked once per query. */
CREATE FUNCTION crm_focus_until() RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT now() + make_interval(mins => COALESCE((SELECT s.planned_window_minutes FROM crm_settings s WHERE s.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid), 15))
$$;

CREATE OR REPLACE FUNCTION crm_activity_attention() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.kind = 'incoming' THEN
    IF NEW.lead_id IS NOT NULL THEN UPDATE leads SET attention_at = now() WHERE id = NEW.lead_id;
    ELSIF NEW.deal_id IS NOT NULL THEN UPDATE deals SET attention_at = now() WHERE id = NEW.deal_id;
    ELSIF NEW.invoice_id IS NOT NULL THEN UPDATE invoices SET attention_at = now() WHERE id = NEW.invoice_id;
    ELSIF NEW.item_id IS NOT NULL THEN UPDATE crm_items SET attention_at = now() WHERE id = NEW.item_id;
    END IF;
  ELSIF NEW.created_by IS NOT NULL THEN
    IF NEW.lead_id IS NOT NULL THEN UPDATE leads SET attention_at = NULL WHERE id = NEW.lead_id AND owner_id = NEW.created_by AND attention_at IS NOT NULL;
    ELSIF NEW.deal_id IS NOT NULL THEN UPDATE deals SET attention_at = NULL WHERE id = NEW.deal_id AND owner_id = NEW.created_by AND attention_at IS NOT NULL;
    ELSIF NEW.invoice_id IS NOT NULL THEN UPDATE invoices SET attention_at = NULL WHERE id = NEW.invoice_id AND owner_id = NEW.created_by AND attention_at IS NOT NULL;
    ELSIF NEW.item_id IS NOT NULL THEN UPDATE crm_items SET attention_at = NULL WHERE id = NEW.item_id AND owner_id = NEW.created_by AND attention_at IS NOT NULL;
    END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION crm_incoming_handled() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r crm_activities;
BEGIN
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  IF EXISTS (SELECT 1 FROM crm_activities a WHERE a.kind = 'incoming' AND a.completed_at IS NULL AND a.id <> r.id
               AND (a.lead_id = r.lead_id OR a.deal_id = r.deal_id OR a.invoice_id = r.invoice_id OR a.item_id = r.item_id)) THEN RETURN NULL; END IF;
  IF r.lead_id IS NOT NULL THEN UPDATE leads SET attention_at = NULL WHERE id = r.lead_id AND attention_at IS NOT NULL;
  ELSIF r.deal_id IS NOT NULL THEN UPDATE deals SET attention_at = NULL WHERE id = r.deal_id AND attention_at IS NOT NULL;
  ELSIF r.invoice_id IS NOT NULL THEN UPDATE invoices SET attention_at = NULL WHERE id = r.invoice_id AND attention_at IS NOT NULL;
  ELSIF r.item_id IS NOT NULL THEN UPDATE crm_items SET attention_at = NULL WHERE id = r.item_id AND attention_at IS NOT NULL;
  END IF;
  RETURN NULL;
END $$;

-- Comments on invoices and own records are in crm_history. One written by nobody (the system) asks for no attention.
CREATE FUNCTION crm_history_attention() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF current_setting('app.skip_attention', true) = 'on' THEN RETURN NULL; END IF;
  IF NEW.invoice_id IS NOT NULL THEN
    UPDATE invoices SET attention_at = CASE WHEN owner_id = NEW.user_id THEN NULL ELSE now() END WHERE id = NEW.invoice_id;
  ELSE
    UPDATE crm_items SET attention_at = CASE WHEN owner_id = NEW.user_id THEN NULL ELSE now() END WHERE id = NEW.item_id;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION crm_history_attention() FROM PUBLIC;
CREATE TRIGGER crm_history_attention AFTER INSERT ON crm_history
  FOR EACH ROW WHEN (NEW.kind = 'note' AND NEW.user_id IS NOT NULL AND (NEW.invoice_id IS NOT NULL OR NEW.item_id IS NOT NULL)) EXECUTE FUNCTION crm_history_attention();
