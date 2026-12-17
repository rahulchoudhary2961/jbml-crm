-- Repeat leads and deals (CRM-30), as in Bitrix24 "Repeat leads and deals in CRM" (helpdesk 17720892).
--
-- * A lead is a repeat lead when it is linked to an existing contact or company. That is a fact about
--   the row itself, so it is worked out from contact_id and company_id; no column here.
-- * A deal is a "repeat deal" when the client already had a won deal, and a "repeat enquiry" when it
--   came from a repeat lead and the client had no won deal yet. Whether the client has a won deal must
--   not depend on who is looking (an Employee cannot see other people's deals), so it is decided once,
--   company-wide, when the deal is saved, and stored.
-- * A web-form enquiry from a known phone number or email is linked to that contact. A company setting
--   chooses between a repeat lead (the default) and adding the enquiry to the client's open deal or lead.

-- Company CRM settings. One row per company; later phase 3 settings get columns here.
CREATE TABLE IF NOT EXISTS crm_settings (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  repeat_sales BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE crm_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS crm_settings_tenant ON crm_settings;
CREATE POLICY crm_settings_tenant ON crm_settings FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON crm_settings TO crm_app;

-- An enquiry added to an existing lead or deal goes on its timeline.
ALTER TABLE lead_activities DROP CONSTRAINT IF EXISTS lead_activities_activity_type_check;
ALTER TABLE lead_activities ADD CONSTRAINT lead_activities_activity_type_check
  CHECK (activity_type IN ('created', 'status_change', 'owner_change', 'updated', 'note', 'merged', 'converted', 'enquiry'));

ALTER TABLE deals ADD COLUMN IF NOT EXISTS repeat_kind TEXT CHECK (repeat_kind IN ('enquiry', 'deal'));
CREATE INDEX IF NOT EXISTS deals_repeat_kind ON deals (tenant_id, repeat_kind) WHERE repeat_kind IS NOT NULL;

-- What a deal is, from the client's deals created before it (so winning a later deal never relabels
-- an earlier one). SECURITY DEFINER so the answer is the same for everyone; filtered by company by hand.
CREATE OR REPLACE FUNCTION crm_deal_repeat_kind(p_tenant UUID, p_deal UUID, p_contact UUID, p_company UUID, p_lead UUID, p_created TIMESTAMPTZ)
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN (p_contact IS NOT NULL OR p_company IS NOT NULL) AND EXISTS (
      SELECT 1 FROM deals o
       WHERE o.tenant_id = p_tenant AND o.id IS DISTINCT FROM p_deal AND o.deleted_at IS NULL
         AND o.status = 'won' AND o.created_at <= p_created
         AND ((p_contact IS NOT NULL AND o.contact_id = p_contact) OR (p_company IS NOT NULL AND o.company_id = p_company))
    ) THEN 'deal'
    WHEN p_lead IS NOT NULL AND EXISTS (
      SELECT 1 FROM leads l WHERE l.id = p_lead AND l.tenant_id = p_tenant AND (l.contact_id IS NOT NULL OR l.company_id IS NOT NULL)
    ) THEN 'enquiry'
  END
$$;
REVOKE ALL ON FUNCTION crm_deal_repeat_kind(UUID, UUID, UUID, UUID, UUID, TIMESTAMPTZ) FROM PUBLIC;

-- The trigger runs as the owner too, so the helper above is never callable by the app's login
-- (it takes any company's ID, so it must not be).
CREATE OR REPLACE FUNCTION crm_set_deal_repeat_kind() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.contact_id IS DISTINCT FROM OLD.contact_id OR NEW.company_id IS DISTINCT FROM OLD.company_id THEN
    NEW.repeat_kind := crm_deal_repeat_kind(NEW.tenant_id, NEW.id, NEW.contact_id, NEW.company_id, NEW.lead_id, COALESCE(NEW.created_at, now()));
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS deals_repeat_kind ON deals;
CREATE TRIGGER deals_repeat_kind BEFORE INSERT OR UPDATE OF contact_id, company_id ON deals
  FOR EACH ROW EXECUTE FUNCTION crm_set_deal_repeat_kind();

-- Existing deals.
UPDATE deals d SET repeat_kind = k.kind
  FROM (SELECT id, crm_deal_repeat_kind(tenant_id, id, contact_id, company_id, lead_id, created_at) AS kind FROM deals) k
 WHERE k.id = d.id AND k.kind IS NOT NULL;

-- The public web form, now aware of known clients. Returns what it did:
--   'lead'        a new lead (no known client, or the setting is off and the client has nothing open)
--   'repeat_lead' a new lead linked to the known contact and its company
--   'deal_enquiry' / 'lead_enquiry'  the enquiry was added to the client's open deal or lead
DROP FUNCTION IF EXISTS public_form_submit(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT);
CREATE FUNCTION public_form_submit(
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

  -- A known client: a contact (not in the recycle bin) with this phone number or email.
  -- Several can match; the most recently changed one wins, so the choice is always the same.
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
    -- Setting off: the enquiry goes to the client's open deal, else its open lead.
    SELECT d.id, d.owner_id INTO v_open FROM deals d
     WHERE d.tenant_id = v_tenant AND d.deleted_at IS NULL AND d.status = 'open'
       AND (d.contact_id = v_contact OR (v_company IS NOT NULL AND d.company_id = v_company))
     ORDER BY d.updated_at DESC, d.id LIMIT 1;
    IF FOUND THEN
      INSERT INTO deal_activities (tenant_id, deal_id, activity_type, new_value, body)
      VALUES (v_tenant, v_open.id, 'enquiry', v_source, v_note);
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
      UPDATE leads SET updated_at = now() WHERE id = v_open.id;
      RETURN QUERY SELECT v_open.id, v_tenant, 'lead_enquiry'::text, NULL::uuid, v_open.owner_id, v_contact;
      RETURN;
    END IF;
    -- Nothing open: an ordinary new lead, not linked (Bitrix24 does the same with the setting off).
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
REVOKE ALL ON FUNCTION public_form_submit(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_form_submit(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO crm_app;
REVOKE ALL ON FUNCTION crm_set_deal_repeat_kind() FROM PUBLIC;
