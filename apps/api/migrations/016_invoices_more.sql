-- Quotes and invoices (CRM-09, CRM-11): HSN/SAC and unit on each line, a snapshot of
-- the customer as billed, quote-to-invoice links, cancelling instead of deleting
-- (invoice numbers must stay consecutive), and a UPI ID for payment links.

ALTER TABLE invoice_line_items ADD COLUMN IF NOT EXISTS hsn_sac_code VARCHAR(10);
ALTER TABLE invoice_line_items ADD COLUMN IF NOT EXISTS unit VARCHAR(20);
ALTER TABLE invoice_line_items ADD COLUMN IF NOT EXISTS position INTEGER NOT NULL DEFAULT 0;

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS bill_to_name TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS bill_to_address TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS bill_to_gstin TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS bill_to_phone TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS bill_to_email TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS source_quote_id UUID REFERENCES invoices(id) ON DELETE SET NULL;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ;

UPDATE invoices SET status = 'draft' WHERE status IS NULL
   OR status NOT IN ('draft', 'sent', 'viewed', 'accepted', 'rejected', 'paid', 'overdue', 'cancelled');
ALTER TABLE invoices ADD CONSTRAINT invoices_status_check
  CHECK (status IN ('draft', 'sent', 'viewed', 'accepted', 'rejected', 'paid', 'overdue', 'cancelled'));
ALTER TABLE invoices ADD CONSTRAINT invoices_type_check CHECK (invoice_type IN ('quote', 'invoice'));
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS notes TEXT;

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS upi_id TEXT;

-- company_update_profile gains the UPI ID.
DROP FUNCTION IF EXISTS company_update_profile(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT);
CREATE FUNCTION company_update_profile(
  p_name TEXT, p_gstin TEXT, p_state TEXT, p_address TEXT, p_phone TEXT, p_email TEXT,
  p_pan TEXT, p_bank TEXT, p_terms TEXT, p_upi TEXT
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
         bank_details = p_bank, invoice_terms = p_terms, upi_id = p_upi, updated_at = now()
   WHERE id = v_tenant;
END;
$$;
REVOKE ALL ON FUNCTION company_update_profile(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION company_update_profile(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO crm_app;
