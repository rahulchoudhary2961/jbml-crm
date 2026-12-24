-- Choosing the built-in "Sent" stage makes a quote or an invoice sent (CRM-39). It was taken for a stage the company added, because Sent may
-- be removed, so a viewed or overdue document put in Sent kept saying viewed or overdue, while setting the status "sent" by name changed it.
-- Now both give the same. A stage the company added still keeps the status of a document that is already sent. Existing documents do not change.
CREATE OR REPLACE FUNCTION invoices_sync_stage() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  st document_stages%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.stage_id IS NOT NULL AND OLD.stage_id IS NOT NULL AND NEW.stage_id IS DISTINCT FROM OLD.stage_id
     AND NEW.status IS NOT DISTINCT FROM OLD.status AND NEW.invoice_type IS NOT DISTINCT FROM OLD.invoice_type THEN
    -- A stage was chosen: the status follows it.
    SELECT * INTO st FROM document_stages WHERE id = NEW.stage_id;
    IF NOT FOUND OR st.tenant_id <> NEW.tenant_id OR st.kind <> NEW.invoice_type THEN
      RAISE EXCEPTION 'That stage does not belong to this kind of document' USING ERRCODE = '23514';
    END IF;
    IF st.semantic = 'open' AND NOT st.is_system AND st.status = 'sent' AND st.code <> 'sent' THEN
      -- A stage the company added: a document that is already sent or viewed keeps that.
      NEW.status := CASE WHEN OLD.status IN ('sent', 'viewed', 'overdue') THEN OLD.status ELSE 'sent' END;
    ELSE
      NEW.status := st.status;
    END IF;
    IF NEW.status = 'sent' AND NEW.sent_at IS NULL THEN NEW.sent_at := now(); END IF;
  ELSIF TG_OP = 'INSERT' AND NEW.stage_id IS NOT NULL THEN
    SELECT * INTO st FROM document_stages WHERE id = NEW.stage_id;
    IF NOT FOUND OR st.tenant_id <> NEW.tenant_id OR st.kind <> NEW.invoice_type THEN
      RAISE EXCEPTION 'That stage does not belong to this kind of document' USING ERRCODE = '23514';
    END IF;
  ELSIF TG_OP = 'INSERT' OR NEW.stage_id IS NULL OR NEW.status IS DISTINCT FROM OLD.status OR NEW.invoice_type IS DISTINCT FROM OLD.invoice_type THEN
    -- The status changed (or there is no stage yet): the stage follows it. A document already in a stage that sets this status stays in it.
    IF TG_OP = 'UPDATE' AND NEW.stage_id IS NOT NULL AND NEW.invoice_type IS NOT DISTINCT FROM OLD.invoice_type AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
      RETURN NEW;
    END IF;
    NEW.stage_id := document_stage_for(NEW.tenant_id, NEW.invoice_type, COALESCE(NEW.status, 'draft'));
  END IF;
  RETURN NEW;
END;
$$;
