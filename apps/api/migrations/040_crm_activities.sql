-- Activities on CRM records (CRM-31), as in Bitrix24: calls, meetings, to-dos and logged emails with a deadline and
-- reminders, plus "incoming" items (an enquiry, a payment, later a missed call) that have no deadline and stay open
-- until someone deals with them.
--
-- * Its own table. lead_activities and deal_activities are history (old value, new value); an activity has state
--   (open or done), a deadline and reminders. Tasks (the Tasks module) stay as they are.
-- * One real foreign key per kind of parent, so a purged or merged parent takes its activities with it (or the
--   merge moves them first) and the parent's own row-level security applies to them: an activity is visible exactly
--   when its parent record is.
-- * Reminders are rows swept by crm_send_due_reminders(), run every 30 seconds by the API. Each is claimed once.

CREATE TABLE crm_activities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id UUID REFERENCES leads(id) ON DELETE CASCADE,
  deal_id UUID REFERENCES deals(id) ON DELETE CASCADE,
  contact_id UUID REFERENCES contacts(id) ON DELETE CASCADE,
  company_id UUID REFERENCES companies(id) ON DELETE CASCADE,
  invoice_id UUID REFERENCES invoices(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('call', 'meeting', 'todo', 'email', 'incoming')),
  incoming_kind TEXT CHECK (incoming_kind IN ('missed_call', 'email', 'chat', 'payment', 'enquiry')),
  subject TEXT NOT NULL DEFAULT 'Contact customer' CHECK (length(trim(subject)) > 0 AND length(subject) <= 200),
  description TEXT CHECK (description IS NULL OR length(description) <= 5000),
  deadline TIMESTAMPTZ,
  responsible_id UUID NOT NULL REFERENCES users(id),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  completed_at TIMESTAMPTZ,
  completed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  color TEXT NOT NULL DEFAULT 'none' CHECK (color IN ('none', 'red', 'orange', 'green', 'blue')),
  add_to_calendar BOOLEAN NOT NULL DEFAULT false,
  location TEXT CHECK (location IS NULL OR length(location) <= 300),
  video_link TEXT CHECK (video_link IS NULL OR length(video_link) <= 500),
  auto_complete BOOLEAN NOT NULL DEFAULT false,
  customer_ids UUID[] NOT NULL DEFAULT '{}',
  invitee_ids UUID[] NOT NULL DEFAULT '{}',
  postponed_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(lead_id, deal_id, contact_id, company_id, invoice_id) = 1),
  CHECK ((kind = 'incoming') = (incoming_kind IS NOT NULL)),
  CHECK (kind = 'incoming' OR deadline IS NOT NULL)
);
CREATE INDEX crm_activities_lead ON crm_activities (lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX crm_activities_deal ON crm_activities (deal_id) WHERE deal_id IS NOT NULL;
CREATE INDEX crm_activities_contact ON crm_activities (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX crm_activities_company ON crm_activities (company_id) WHERE company_id IS NOT NULL;
CREATE INDEX crm_activities_invoice ON crm_activities (invoice_id) WHERE invoice_id IS NOT NULL;
CREATE INDEX crm_activities_open_by_person ON crm_activities (tenant_id, responsible_id, deadline) WHERE completed_at IS NULL;

CREATE TABLE crm_activity_reminders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  activity_id UUID NOT NULL REFERENCES crm_activities(id) ON DELETE CASCADE,
  offset_minutes INTEGER NOT NULL CHECK (offset_minutes BETWEEN 0 AND 43200),
  remind_at TIMESTAMPTZ NOT NULL,
  sent_at TIMESTAMPTZ
);
CREATE INDEX crm_activity_reminders_activity ON crm_activity_reminders (activity_id);
CREATE INDEX crm_activity_reminders_due ON crm_activity_reminders (remind_at) WHERE sent_at IS NULL;

ALTER TABLE crm_activities ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_activities_tenant ON crm_activities FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- Visible exactly when the parent record is: the parent's own policies (role scope, recycle bin) apply inside.
CREATE POLICY crm_activities_parent ON crm_activities AS RESTRICTIVE FOR ALL
  USING (
    CASE
      WHEN lead_id IS NOT NULL THEN EXISTS (SELECT 1 FROM leads p WHERE p.id = lead_id)
      WHEN deal_id IS NOT NULL THEN EXISTS (SELECT 1 FROM deals p WHERE p.id = deal_id)
      WHEN contact_id IS NOT NULL THEN EXISTS (SELECT 1 FROM contacts p WHERE p.id = contact_id)
      WHEN company_id IS NOT NULL THEN EXISTS (SELECT 1 FROM companies p WHERE p.id = company_id)
      ELSE EXISTS (SELECT 1 FROM invoices p WHERE p.id = invoice_id)
    END)
  WITH CHECK (
    CASE
      WHEN lead_id IS NOT NULL THEN EXISTS (SELECT 1 FROM leads p WHERE p.id = lead_id)
      WHEN deal_id IS NOT NULL THEN EXISTS (SELECT 1 FROM deals p WHERE p.id = deal_id)
      WHEN contact_id IS NOT NULL THEN EXISTS (SELECT 1 FROM contacts p WHERE p.id = contact_id)
      WHEN company_id IS NOT NULL THEN EXISTS (SELECT 1 FROM companies p WHERE p.id = company_id)
      ELSE EXISTS (SELECT 1 FROM invoices p WHERE p.id = invoice_id)
    END);

ALTER TABLE crm_activity_reminders ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_activity_reminders_tenant ON crm_activity_reminders FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY crm_activity_reminders_activity ON crm_activity_reminders AS RESTRICTIVE FOR ALL
  USING (EXISTS (SELECT 1 FROM crm_activities a WHERE a.id = activity_id))
  WITH CHECK (EXISTS (SELECT 1 FROM crm_activities a WHERE a.id = activity_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON crm_activities, crm_activity_reminders TO crm_app;

-- Activity lines on a lead's timeline.
ALTER TABLE lead_activities DROP CONSTRAINT IF EXISTS lead_activities_activity_type_check;
ALTER TABLE lead_activities ADD CONSTRAINT lead_activities_activity_type_check
  CHECK (activity_type IN ('created', 'status_change', 'owner_change', 'updated', 'note', 'merged', 'converted', 'enquiry', 'activity'));

-- Reminders: claim each due reminder once (SKIP LOCKED, so two API instances never both send it), then tell the
-- responsible person as they are NOW. Nothing is sent for a finished activity, a deleted or binned record, or someone
-- no longer in the company, and a reminder more than a week late is dropped. Returns how many people were told.
CREATE OR REPLACE FUNCTION crm_send_due_reminders() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  n integer;
BEGIN
  WITH due AS (
    SELECT r.id FROM crm_activity_reminders r
     WHERE r.sent_at IS NULL AND r.remind_at <= now()
     ORDER BY r.remind_at LIMIT 500 FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE crm_activity_reminders r SET sent_at = now() FROM due WHERE r.id = due.id
    RETURNING r.activity_id, r.remind_at
  ), sent AS (
    INSERT INTO notifications (tenant_id, user_id, actor_id, type, title, link)
    SELECT a.tenant_id, a.responsible_id, NULL, 'activity_reminder',
           left('Reminder: ' || a.subject || ' (due ' || to_char(a.deadline AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY, HH24:MI') || ')', 300),
           CASE WHEN a.lead_id IS NOT NULL THEN '/leads?open=' || a.lead_id
                WHEN a.deal_id IS NOT NULL THEN '/deals/' || a.deal_id
                WHEN a.contact_id IS NOT NULL THEN '/contacts?open=' || a.contact_id
                WHEN a.company_id IS NOT NULL THEN '/contacts?company=' || a.company_id
                ELSE '/invoices' END
      FROM claimed c JOIN crm_activities a ON a.id = c.activity_id
     WHERE a.completed_at IS NULL AND a.deadline IS NOT NULL AND c.remind_at > now() - interval '7 days'
       AND EXISTS (SELECT 1 FROM memberships m WHERE m.tenant_id = a.tenant_id AND m.user_id = a.responsible_id AND m.status = 'active')
       AND (a.lead_id IS NULL OR EXISTS (SELECT 1 FROM leads p WHERE p.id = a.lead_id AND p.deleted_at IS NULL))
       AND (a.deal_id IS NULL OR EXISTS (SELECT 1 FROM deals p WHERE p.id = a.deal_id AND p.deleted_at IS NULL))
       AND (a.contact_id IS NULL OR EXISTS (SELECT 1 FROM contacts p WHERE p.id = a.contact_id AND p.deleted_at IS NULL))
       AND (a.company_id IS NULL OR EXISTS (SELECT 1 FROM companies p WHERE p.id = a.company_id AND p.deleted_at IS NULL))
       AND (a.invoice_id IS NULL OR EXISTS (SELECT 1 FROM invoices p WHERE p.id = a.invoice_id AND p.deleted_at IS NULL))
    RETURNING 1
  )
  SELECT count(*) INTO n FROM sent;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION crm_send_due_reminders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_send_due_reminders() TO crm_app;

-- "Complete automatically when the stage changes": done here, not in the API, so a bulk move, a board drag, a
-- merge and (later) an automation rule all get it. The change is written on the record's timeline.
CREATE OR REPLACE FUNCTION crm_complete_on_stage_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'leads' THEN
    WITH done AS (
      UPDATE crm_activities SET completed_at = now(), completed_by = crm_uid(), updated_at = now()
       WHERE lead_id = NEW.id AND completed_at IS NULL AND auto_complete AND kind <> 'incoming'
       RETURNING tenant_id, subject
    )
    INSERT INTO lead_activities (tenant_id, lead_id, activity_type, body, user_id)
    SELECT tenant_id, NEW.id, 'activity', 'Completed automatically because the stage changed: ' || subject, crm_uid() FROM done;
  ELSE
    WITH done AS (
      UPDATE crm_activities SET completed_at = now(), completed_by = crm_uid(), updated_at = now()
       WHERE deal_id = NEW.id AND completed_at IS NULL AND auto_complete AND kind <> 'incoming'
       RETURNING tenant_id, subject
    )
    INSERT INTO deal_activities (tenant_id, deal_id, activity_type, body, user_id)
    SELECT tenant_id, NEW.id, 'activity', 'Completed automatically because the stage changed: ' || subject, crm_uid() FROM done;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION crm_complete_on_stage_change() FROM PUBLIC;
DROP TRIGGER IF EXISTS leads_complete_activities ON leads;
CREATE TRIGGER leads_complete_activities AFTER UPDATE OF status ON leads
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION crm_complete_on_stage_change();
DROP TRIGGER IF EXISTS deals_complete_activities ON deals;
CREATE TRIGGER deals_complete_activities AFTER UPDATE OF stage_id, status ON deals
  FOR EACH ROW WHEN (OLD.stage_id IS DISTINCT FROM NEW.stage_id OR OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION crm_complete_on_stage_change();

-- A payment arriving is an incoming item on its invoice, for the invoice's owner (else the company owner).
CREATE OR REPLACE FUNCTION crm_payment_activity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  inv RECORD;
  who UUID;
BEGIN
  SELECT i.id, i.tenant_id, i.owner_id, i.invoice_number INTO inv FROM invoices i WHERE i.id = NEW.invoice_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  who := COALESCE(inv.owner_id, (SELECT m.user_id FROM memberships m WHERE m.tenant_id = inv.tenant_id AND m.status = 'active' ORDER BY (m.role = 'owner') DESC, m.created_at LIMIT 1));
  IF who IS NULL THEN RETURN NULL; END IF;
  INSERT INTO crm_activities (tenant_id, invoice_id, kind, incoming_kind, subject, description, responsible_id)
  VALUES (inv.tenant_id, inv.id, 'incoming', 'payment',
          left('Payment received: ₹' || to_char(NEW.amount_in_paise / 100.0, 'FM99,99,99,999.00') || COALESCE(' on ' || inv.invoice_number, ''), 200),
          NULLIF(trim(COALESCE(NEW.notes, '')), ''), who);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION crm_payment_activity() FROM PUBLIC;
DROP TRIGGER IF EXISTS invoice_payments_activity ON invoice_payments;
CREATE TRIGGER invoice_payments_activity AFTER INSERT ON invoice_payments FOR EACH ROW EXECUTE FUNCTION crm_payment_activity();

-- The public web form (CRM-30), now leaving an incoming item when an enquiry is added to an open deal or lead.
CREATE OR REPLACE FUNCTION public_form_submit(
  p_key TEXT, p_name TEXT, p_email TEXT, p_phone TEXT, p_phone_normalized TEXT,
  p_email_lower TEXT, p_message TEXT
)
RETURNS TABLE (out_lead_id UUID, out_tenant_id UUID, out_kind TEXT, out_deal_id UUID, out_owner_id UUID, out_contact_id UUID)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_form RECORD;
  v_lead UUID;
  v_tenant UUID;
  v_contact UUID;
  v_company UUID;
  v_repeat BOOLEAN;
  v_open RECORD;
  v_who UUID;
  v_phone TEXT := norm_phone(NULLIF(trim(p_phone), ''));
  v_email TEXT := lower(NULLIF(trim(p_email), ''));
  v_source TEXT;
  v_note TEXT := NULLIF(left(trim(p_message), 2000), '');
BEGIN
  SELECT * INTO v_form FROM lead_forms WHERE key = p_key AND is_active FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This form is not available' USING ERRCODE = 'P0002';
  END IF;
  v_tenant := v_form.tenant_id;
  v_source := 'Web form: ' || v_form.name;
  UPDATE lead_forms SET submissions = submissions + 1 WHERE id = v_form.id;

  SELECT c.id, co.id INTO v_contact, v_company
    FROM contacts c LEFT JOIN companies co ON co.id = c.company_id AND co.deleted_at IS NULL
   WHERE c.tenant_id = v_tenant AND c.deleted_at IS NULL
     AND c.id IN (SELECT k.contact_id FROM contact_point_keys k
                   WHERE k.tenant_id = v_tenant
                     AND ((k.kind = 'phone' AND k.key = v_phone) OR (k.kind = 'email' AND k.key = v_email)))
   ORDER BY c.updated_at DESC, c.id
   LIMIT 1;

  SELECT COALESCE((SELECT s.repeat_sales FROM crm_settings s WHERE s.tenant_id = v_tenant), true) INTO v_repeat;

  IF v_contact IS NOT NULL AND NOT v_repeat THEN
    -- Whoever should hear about it when the record has no owner: the company owner.
    v_who := (SELECT m.user_id FROM memberships m WHERE m.tenant_id = v_tenant AND m.status = 'active' ORDER BY (m.role = 'owner') DESC, m.created_at LIMIT 1);
    SELECT d.id, d.owner_id INTO v_open FROM deals d
     WHERE d.tenant_id = v_tenant AND d.deleted_at IS NULL AND d.status = 'open'
       AND (d.contact_id = v_contact OR (v_company IS NOT NULL AND d.company_id = v_company))
     ORDER BY d.updated_at DESC, d.id LIMIT 1;
    IF FOUND THEN
      INSERT INTO deal_activities (tenant_id, deal_id, activity_type, new_value, body)
      VALUES (v_tenant, v_open.id, 'enquiry', v_source, v_note);
      INSERT INTO crm_activities (tenant_id, deal_id, kind, incoming_kind, subject, description, responsible_id)
      VALUES (v_tenant, v_open.id, 'incoming', 'enquiry', left('New enquiry from ' || trim(p_name), 200), v_note, COALESCE(v_open.owner_id, v_who));
      UPDATE deals SET updated_at = now() WHERE id = v_open.id;
      RETURN QUERY SELECT NULL::uuid, v_tenant, 'deal_enquiry'::text, v_open.id, v_open.owner_id, v_contact;
      RETURN;
    END IF;
    SELECT l.id, l.owner_id INTO v_open FROM leads l
     WHERE l.tenant_id = v_tenant AND l.deleted_at IS NULL
       AND (l.contact_id = v_contact OR (v_company IS NOT NULL AND l.company_id = v_company))
       AND l.status IN (SELECT s.code FROM lead_stages s WHERE s.tenant_id = v_tenant AND s.semantic = 'open')
     ORDER BY l.updated_at DESC, l.id LIMIT 1;
    IF FOUND THEN
      INSERT INTO lead_activities (tenant_id, lead_id, activity_type, new_value, body)
      VALUES (v_tenant, v_open.id, 'enquiry', v_source, v_note);
      INSERT INTO crm_activities (tenant_id, lead_id, kind, incoming_kind, subject, description, responsible_id)
      VALUES (v_tenant, v_open.id, 'incoming', 'enquiry', left('New enquiry from ' || trim(p_name), 200), v_note, COALESCE(v_open.owner_id, v_who));
      UPDATE leads SET updated_at = now() WHERE id = v_open.id;
      RETURN QUERY SELECT v_open.id, v_tenant, 'lead_enquiry'::text, NULL::uuid, v_open.owner_id, v_contact;
      RETURN;
    END IF;
    v_contact := NULL;
    v_company := NULL;
  END IF;

  INSERT INTO leads (tenant_id, name, email, phone, phone_normalized, email_lower, source, status, notes, contact_id, company_id)
  VALUES (v_tenant, left(trim(p_name), 200), NULLIF(trim(p_email), ''), NULLIF(trim(p_phone), ''),
          p_phone_normalized, p_email_lower, v_source, 'new', v_note, v_contact, v_company)
  RETURNING id INTO v_lead;
  RETURN QUERY SELECT v_lead, v_tenant, CASE WHEN v_contact IS NULL THEN 'lead' ELSE 'repeat_lead' END, NULL::uuid, NULL::uuid, v_contact;
END;
$$;
