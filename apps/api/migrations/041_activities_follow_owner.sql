-- Follow-ups to CRM-31 (activities).
--
-- 1. An "incoming" payment item means money arrived from outside (a client paying through a gateway). A payment a person
--    enters by hand is not news to anyone, and nobody could complete the item (invoices have no panel yet), so only
--    payments recorded with no person behind them leave one.
-- 2. An open activity belongs with whoever owns the record. When a record's owner changes (a hand-over, a bulk
--    assignment, an assignment rule, a merge that takes the other lead's owner), the open activities that were with the
--    old owner move to the new one. Otherwise the person who handed a lead over keeps its reminders and cannot open it.
-- 3. An incoming item goes to the record's owner only while that person is still in the company; otherwise to the
--    company owner.

-- The person if they are an active member, else the company owner (else any active member). Used only by the
-- functions below, which run as their owner, so the app's login cannot call it for another company.
CREATE OR REPLACE FUNCTION crm_active_or_owner(p_tenant UUID, p_user UUID) RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    (SELECT m.user_id FROM memberships m WHERE m.tenant_id = p_tenant AND m.user_id = p_user AND m.status = 'active'),
    (SELECT m.user_id FROM memberships m WHERE m.tenant_id = p_tenant AND m.status = 'active' ORDER BY (m.role = 'owner') DESC, m.created_at LIMIT 1)
  )
$$;
REVOKE ALL ON FUNCTION crm_active_or_owner(UUID, UUID) FROM PUBLIC;

CREATE OR REPLACE FUNCTION crm_payment_activity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  inv RECORD;
  who UUID;
BEGIN
  -- A person recorded it: nothing arrived.
  IF crm_uid() IS NOT NULL THEN RETURN NULL; END IF;
  SELECT i.id, i.tenant_id, i.owner_id, i.invoice_number INTO inv FROM invoices i WHERE i.id = NEW.invoice_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  who := crm_active_or_owner(inv.tenant_id, inv.owner_id);
  IF who IS NULL THEN RETURN NULL; END IF;
  INSERT INTO crm_activities (tenant_id, invoice_id, kind, incoming_kind, subject, description, responsible_id)
  VALUES (inv.tenant_id, inv.id, 'incoming', 'payment',
          left('Payment received: ₹' || to_char(NEW.amount_in_paise / 100.0, 'FM99,99,99,999.00') || COALESCE(' on ' || inv.invoice_number, ''), 200),
          NULLIF(trim(COALESCE(NEW.notes, '')), ''), who);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION crm_payment_activity() FROM PUBLIC;

CREATE OR REPLACE FUNCTION crm_activities_follow_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  -- Only activities that were with the old owner move; ones given to someone else stay with them.
  IF NEW.owner_id IS NULL OR OLD.owner_id IS NULL THEN RETURN NULL; END IF;
  EXECUTE format('UPDATE crm_activities SET responsible_id = $1, updated_at = now() WHERE %I = $2 AND completed_at IS NULL AND responsible_id = $3', TG_ARGV[0])
    USING NEW.owner_id, NEW.id, OLD.owner_id;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION crm_activities_follow_owner() FROM PUBLIC;
DROP TRIGGER IF EXISTS leads_activities_follow_owner ON leads;
CREATE TRIGGER leads_activities_follow_owner AFTER UPDATE OF owner_id ON leads
  FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id) EXECUTE FUNCTION crm_activities_follow_owner('lead_id');
DROP TRIGGER IF EXISTS deals_activities_follow_owner ON deals;
CREATE TRIGGER deals_activities_follow_owner AFTER UPDATE OF owner_id ON deals
  FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id) EXECUTE FUNCTION crm_activities_follow_owner('deal_id');
DROP TRIGGER IF EXISTS contacts_activities_follow_owner ON contacts;
CREATE TRIGGER contacts_activities_follow_owner AFTER UPDATE OF owner_id ON contacts
  FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id) EXECUTE FUNCTION crm_activities_follow_owner('contact_id');
DROP TRIGGER IF EXISTS companies_activities_follow_owner ON companies;
CREATE TRIGGER companies_activities_follow_owner AFTER UPDATE OF owner_id ON companies
  FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id) EXECUTE FUNCTION crm_activities_follow_owner('company_id');
DROP TRIGGER IF EXISTS invoices_activities_follow_owner ON invoices;
CREATE TRIGGER invoices_activities_follow_owner AFTER UPDATE OF owner_id ON invoices
  FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id) EXECUTE FUNCTION crm_activities_follow_owner('invoice_id');

-- The web form, with the owner check above.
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
    SELECT d.id, d.owner_id INTO v_open FROM deals d
     WHERE d.tenant_id = v_tenant AND d.deleted_at IS NULL AND d.status = 'open'
       AND (d.contact_id = v_contact OR (v_company IS NOT NULL AND d.company_id = v_company))
     ORDER BY d.updated_at DESC, d.id LIMIT 1;
    IF FOUND THEN
      INSERT INTO deal_activities (tenant_id, deal_id, activity_type, new_value, body)
      VALUES (v_tenant, v_open.id, 'enquiry', v_source, v_note);
      INSERT INTO crm_activities (tenant_id, deal_id, kind, incoming_kind, subject, description, responsible_id)
      VALUES (v_tenant, v_open.id, 'incoming', 'enquiry', left('New enquiry from ' || trim(p_name), 200), v_note, crm_active_or_owner(v_tenant, v_open.owner_id));
      UPDATE deals SET updated_at = now() WHERE id = v_open.id;
      RETURN QUERY SELECT NULL::uuid, v_tenant, 'deal_enquiry'::text, v_open.id, crm_active_or_owner(v_tenant, v_open.owner_id), v_contact;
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
      VALUES (v_tenant, v_open.id, 'incoming', 'enquiry', left('New enquiry from ' || trim(p_name), 200), v_note, crm_active_or_owner(v_tenant, v_open.owner_id));
      UPDATE leads SET updated_at = now() WHERE id = v_open.id;
      RETURN QUERY SELECT v_open.id, v_tenant, 'lead_enquiry'::text, NULL::uuid, crm_active_or_owner(v_tenant, v_open.owner_id), v_contact;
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
