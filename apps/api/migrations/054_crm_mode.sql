-- CRM mode (CRM-38), as Bitrix24's "Classic CRM" and "Simple CRM": a company either works with leads (classic, the default), or
-- without them, where every enquiry becomes a deal with a contact. Switching changes nothing that is stored: leads already there stay
-- (hidden while the mode is "simple") and come back when the company switches again.
ALTER TABLE crm_settings ADD COLUMN IF NOT EXISTS crm_mode TEXT NOT NULL DEFAULT 'classic' CHECK (crm_mode IN ('classic', 'simple'));

-- The web form, in either mode (041 plus the "simple" branch).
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
  v_mode TEXT;
  v_name TEXT;
  v_pipeline UUID;
  v_stage UUID;
  v_prob INTEGER;
  v_deal UUID;
  v_known BOOLEAN;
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

  -- Without leads (CRM-38): every enquiry is a deal with a contact. A known client's enquiry goes onto their open deal when the company chose
  -- that over a repeat record; otherwise it is a new deal for the client (the deal trigger works out repeat enquiry or repeat deal). A
  -- company with no pipeline yet has nowhere to put a deal, so its enquiry still becomes a lead and is not lost.
  v_mode := COALESCE((SELECT s.crm_mode FROM crm_settings s WHERE s.tenant_id = v_tenant), 'classic');
  IF v_mode = 'simple' THEN
    IF v_contact IS NOT NULL AND NOT v_repeat THEN
      SELECT d.id, d.owner_id INTO v_open FROM deals d
       WHERE d.tenant_id = v_tenant AND d.deleted_at IS NULL AND d.status = 'open'
         AND (d.contact_id = v_contact OR (v_company IS NOT NULL AND d.company_id = v_company))
       ORDER BY d.updated_at DESC, d.id LIMIT 1;
      IF FOUND THEN
        INSERT INTO deal_activities (tenant_id, deal_id, activity_type, new_value, body) VALUES (v_tenant, v_open.id, 'enquiry', v_source, v_note);
        INSERT INTO crm_activities (tenant_id, deal_id, kind, incoming_kind, subject, description, responsible_id)
        VALUES (v_tenant, v_open.id, 'incoming', 'enquiry', left('New enquiry from ' || trim(p_name), 200), v_note, crm_active_or_owner(v_tenant, v_open.owner_id));
        UPDATE deals SET updated_at = now() WHERE id = v_open.id;
        RETURN QUERY SELECT NULL::uuid, v_tenant, 'deal_enquiry'::text, v_open.id, crm_active_or_owner(v_tenant, v_open.owner_id), v_contact;
        RETURN;
      END IF;
    END IF;
    SELECT p.id, s.id, s.win_probability INTO v_pipeline, v_stage, v_prob
      FROM pipelines p JOIN pipeline_stages s ON s.pipeline_id = p.id
     WHERE p.tenant_id = v_tenant ORDER BY p.is_default DESC, p.created_at, s.position LIMIT 1;
    IF v_pipeline IS NOT NULL THEN
      v_known := v_contact IS NOT NULL;
      v_name := left(trim(p_name), 200);
      IF v_contact IS NULL THEN
        INSERT INTO contacts (tenant_id, first_name, last_name, email, email_lower, phone, phone_normalized, phones, emails, source)
        VALUES (v_tenant,
                CASE WHEN position(' ' IN v_name) > 0 THEN left(substring(v_name FROM '^(.*) [^ ]+$'), 100) ELSE left(v_name, 100) END,
                CASE WHEN position(' ' IN v_name) > 0 THEN left(substring(v_name FROM '([^ ]+)$'), 100) END,
                NULLIF(trim(p_email), ''), v_email, NULLIF(trim(p_phone), ''), v_phone,
                CASE WHEN v_phone IS NOT NULL THEN jsonb_build_array(jsonb_build_object('value', trim(p_phone), 'type', 'mobile')) ELSE '[]'::jsonb END,
                CASE WHEN v_email IS NOT NULL THEN jsonb_build_array(jsonb_build_object('value', trim(p_email), 'type', 'work')) ELSE '[]'::jsonb END,
                v_source)
        RETURNING id INTO v_contact;
      END IF;
      INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, value, win_probability, contact_id, company_id, source, status, custom)
      VALUES (v_tenant, left('Enquiry from ' || v_name, 200), v_pipeline, v_stage, 0, COALESCE(v_prob, 0), v_contact, v_company, v_source, 'open', '{}')
      RETURNING id INTO v_deal;
      INSERT INTO deal_activities (tenant_id, deal_id, activity_type, new_value) VALUES (v_tenant, v_deal, 'created', left('Enquiry from ' || v_name, 200));
      INSERT INTO deal_activities (tenant_id, deal_id, activity_type, new_value, body) VALUES (v_tenant, v_deal, 'enquiry', v_source, v_note);
      INSERT INTO crm_activities (tenant_id, deal_id, kind, incoming_kind, subject, description, responsible_id)
      VALUES (v_tenant, v_deal, 'incoming', 'enquiry', left('New enquiry from ' || v_name, 200), v_note, crm_active_or_owner(v_tenant, NULL));
      RETURN QUERY SELECT NULL::uuid, v_tenant, CASE WHEN v_known THEN 'repeat_deal' ELSE 'deal' END, v_deal, NULL::uuid, v_contact;
      RETURN;
    END IF;
  END IF;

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
