-- crm_deal_levels (052) for work that belongs to the system. A background job or an administrator's session sets app.system and may
-- have no company in view at all (for example the recycle bin purge); it reaches every pipeline then, as crm_level() always did.
CREATE OR REPLACE FUNCTION crm_deal_levels(p_action TEXT) RETURNS TABLE (pipeline_id UUID, level TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_user UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_role TEXT;
BEGIN
  IF current_setting('app.system', true) = 'on' THEN
    RETURN QUERY SELECT p.id, 'all'::text FROM pipelines p WHERE v_tenant IS NULL OR p.tenant_id = v_tenant;
    RETURN;
  END IF;
  IF v_tenant IS NULL OR v_user IS NULL THEN RETURN; END IF;
  SELECT m.role INTO v_role FROM memberships m WHERE m.tenant_id = v_tenant AND m.user_id = v_user AND m.status = 'active';
  IF v_role IS NULL THEN RETURN; END IF;
  IF v_role IN ('owner', 'admin') THEN
    RETURN QUERY SELECT p.id, 'all'::text FROM pipelines p WHERE p.tenant_id = v_tenant;
    RETURN;
  END IF;
  RETURN QUERY
  SELECT p.id,
         CASE max(CASE COALESCE(o.level, b.level) WHEN 'all' THEN 3 WHEN 'shared' THEN 2 WHEN 'own' THEN 1 ELSE 0 END)
           WHEN 3 THEN 'all' WHEN 2 THEN 'shared' WHEN 1 THEN 'own' ELSE 'none' END
    FROM pipelines p
   CROSS JOIN (
           SELECT mm.role_id FROM crm_role_members mm WHERE mm.tenant_id = v_tenant AND mm.user_id = v_user
           UNION
           SELECT r.id FROM crm_roles r WHERE r.tenant_id = v_tenant AND r.is_default
              AND NOT EXISTS (SELECT 1 FROM crm_role_members x WHERE x.tenant_id = v_tenant AND x.user_id = v_user)
         ) my(role_id)
    LEFT JOIN crm_role_permissions b ON b.role_id = my.role_id AND b.entity = 'deal' AND b.action = p_action
    LEFT JOIN crm_role_pipeline_permissions o ON o.role_id = my.role_id AND o.pipeline_id = p.id AND o.action = p_action
   WHERE p.tenant_id = v_tenant
   GROUP BY p.id;
END;
$$;
