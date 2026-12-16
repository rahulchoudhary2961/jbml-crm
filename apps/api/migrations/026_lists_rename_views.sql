-- Renaming a source must also reach people's saved views (CRM-27). Saved views are private to one
-- person by row-level security, so an admin's session cannot see them: this function does the one
-- rewrite, for the current company only (it reads app.tenant_id, never a parameter).
CREATE OR REPLACE FUNCTION crm_rename_view_source(p_old TEXT[], p_new TEXT[])
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  t UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  n integer;
BEGIN
  IF t IS NULL THEN RETURN 0; END IF;
  UPDATE saved_views v
     SET filters = jsonb_set(v.filters, '{source}', to_jsonb(m.new_name))
    FROM (SELECT unnest(p_old) AS old_name, unnest(p_new) AS new_name) m
   WHERE v.tenant_id = t AND lower(v.filters ->> 'source') = lower(m.old_name);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION crm_rename_view_source(TEXT[], TEXT[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_rename_view_source(TEXT[], TEXT[]) TO crm_app;
