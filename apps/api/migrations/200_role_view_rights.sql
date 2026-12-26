-- Two rights split in two (ADM-05), as in Bitrix24's CRM access permissions: seeing the exceptions list and changing it, and seeing the whole
-- sales plan and setting it. Whoever may change something may see it, so every role keeps exactly the access it had: a role that had the
-- old right still has both halves, and one that did not has neither until someone ticks "see" for it.
CREATE OR REPLACE FUNCTION crm_right(p_right TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_user UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_role TEXT;
  v_roles UUID[];
BEGIN
  IF current_setting('app.system', true) = 'on' THEN RETURN true; END IF;
  IF v_tenant IS NULL OR v_user IS NULL THEN RETURN false; END IF;
  SELECT role INTO v_role FROM memberships WHERE tenant_id = v_tenant AND user_id = v_user AND status = 'active';
  IF v_role IS NULL THEN RETURN false; END IF;
  IF v_role IN ('owner', 'admin') THEN RETURN true; END IF;
  v_roles := crm_role_ids(v_tenant, v_user);
  IF p_right = 'automation' THEN
    RETURN EXISTS (
      SELECT 1 FROM crm_roles r
       CROSS JOIN unnest(ARRAY['lead', 'deal', 'contact', 'company', 'quote', 'invoice']) AS k(entity)
        LEFT JOIN crm_role_permissions p ON p.role_id = r.id AND p.entity = k.entity AND p.action = 'automation'
       WHERE r.id = ANY (v_roles) AND COALESCE(p.level = 'all', (r.rights ->> 'automation')::boolean, false)
    ) OR EXISTS (SELECT 1 FROM crm_item_levels('automation') l WHERE l.level = 'all');
  END IF;
  IF p_right IN ('exceptions_view', 'sales_plan_view') THEN
    RETURN EXISTS (
      SELECT 1 FROM crm_roles r
       WHERE r.id = ANY (v_roles)
         AND (COALESCE((r.rights ->> p_right)::boolean, false) OR COALESCE((r.rights ->> left(p_right, -5))::boolean, false)));
  END IF;
  RETURN EXISTS (SELECT 1 FROM crm_roles r WHERE r.id = ANY (v_roles) AND COALESCE((r.rights ->> p_right)::boolean, p_right = 'own_layout'));
END $$;
