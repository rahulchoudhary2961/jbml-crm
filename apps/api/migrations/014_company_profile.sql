-- Company profile for invoices (SET-01) and customer company details (CRM-08).

-- Our own company: GST state decides CGST+SGST vs IGST on every invoice.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS address TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS pan TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS bank_details TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS invoice_terms TEXT;

-- Customer companies: state (from the GSTIN's first two digits) and addresses.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS state_code TEXT CHECK (state_code ~ '^[0-9]{2}$');
ALTER TABLE companies ADD COLUMN IF NOT EXISTS billing_address TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS shipping_address TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS state_code TEXT CHECK (state_code ~ '^[0-9]{2}$');

-- The owner or an admin updates the company profile. tenants has no UPDATE policy
-- for crm_app, so this is the only way in, and it checks the caller's role.
CREATE OR REPLACE FUNCTION company_update_profile(
  p_name TEXT, p_gstin TEXT, p_state TEXT, p_address TEXT, p_phone TEXT, p_email TEXT,
  p_pan TEXT, p_bank TEXT, p_terms TEXT
)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_actor UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM memberships WHERE tenant_id = v_tenant AND user_id = v_actor
                 AND status = 'active' AND role IN ('owner', 'admin')) THEN
    RAISE EXCEPTION 'Only the owner or an admin can change the company profile' USING ERRCODE = '42501';
  END IF;
  UPDATE tenants SET name = COALESCE(NULLIF(trim(p_name), ''), name), gstin = p_gstin, state = p_state,
         address = p_address, phone = p_phone, email = p_email, pan = p_pan,
         bank_details = p_bank, invoice_terms = p_terms, updated_at = now()
   WHERE id = v_tenant;
END;
$$;
REVOKE ALL ON FUNCTION company_update_profile(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION company_update_profile(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO crm_app;
