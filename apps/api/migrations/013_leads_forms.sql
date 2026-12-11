-- Leads: which rule assigned a lead (CRM-04) and public web forms (CRM-01).

ALTER TABLE leads ADD COLUMN IF NOT EXISTS assigned_rule TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS notes TEXT;
CREATE INDEX IF NOT EXISTS leads_tenant_phone ON leads (tenant_id, phone_normalized);
CREATE INDEX IF NOT EXISTS leads_tenant_email ON leads (tenant_id, email_lower);

-- A public form posts leads into one company. The key in the URL is random;
-- anyone with the link can submit, which is the point of a web form.
CREATE TABLE lead_forms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  thank_you TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  submissions INTEGER NOT NULL DEFAULT 0,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE lead_forms ENABLE ROW LEVEL SECURITY;
CREATE POLICY lead_forms_tenant ON lead_forms FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON lead_forms TO crm_app;

-- What the public form page shows (no sign-in).
CREATE OR REPLACE FUNCTION public_form_info(p_key TEXT)
RETURNS TABLE (company TEXT, form_name TEXT, thank_you TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT t.name, f.name, f.thank_you FROM lead_forms f JOIN tenants t ON t.id = f.tenant_id
  WHERE f.key = p_key AND f.is_active;
$$;

-- A submission becomes a lead in the form's company. Returns the company so the
-- API can run that company's assignment rules under its own tenant context.
CREATE OR REPLACE FUNCTION public_form_submit(
  p_key TEXT, p_name TEXT, p_email TEXT, p_phone TEXT, p_phone_normalized TEXT,
  p_email_lower TEXT, p_message TEXT
)
RETURNS TABLE (out_lead_id UUID, out_tenant_id UUID)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_form RECORD;
  v_lead UUID;
BEGIN
  SELECT * INTO v_form FROM lead_forms WHERE key = p_key AND is_active FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This form is not available' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO leads (tenant_id, name, email, phone, phone_normalized, email_lower, source, status, notes)
  VALUES (v_form.tenant_id, left(trim(p_name), 200), NULLIF(trim(p_email), ''), NULLIF(trim(p_phone), ''),
          p_phone_normalized, p_email_lower, 'Web form: ' || v_form.name, 'new', NULLIF(left(trim(p_message), 2000), ''))
  RETURNING id INTO v_lead;
  UPDATE lead_forms SET submissions = submissions + 1 WHERE id = v_form.id;
  RETURN QUERY SELECT v_lead, v_form.tenant_id;
END;
$$;

REVOKE ALL ON FUNCTION public_form_info(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public_form_submit(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_form_info(TEXT) TO crm_app;
GRANT EXECUTE ON FUNCTION public_form_submit(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO crm_app;
