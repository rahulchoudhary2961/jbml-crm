-- The company's own website (SET-01), printed on documents that ask for it.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS website TEXT CHECK (website IS NULL OR length(website) <= 200);

CREATE OR REPLACE FUNCTION company_set_website(p_website TEXT)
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
  UPDATE tenants SET website = NULLIF(trim(p_website), ''), updated_at = now() WHERE id = v_tenant;
END;
$$;
REVOKE ALL ON FUNCTION company_set_website(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION company_set_website(TEXT) TO crm_app;
