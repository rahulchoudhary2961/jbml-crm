-- Product lines: the company setting, the purchase price and who may see it, and the product table's columns per person (CRM-09).

-- May a line be typed in without a catalogue product? On by default; when off, every line needs a product.
ALTER TABLE crm_settings ADD COLUMN IF NOT EXISTS allow_free_product_lines BOOLEAN NOT NULL DEFAULT true;

-- What the product costs the company. Only people with the "purchase_price" right see or set it.
ALTER TABLE products ADD COLUMN IF NOT EXISTS purchase_price_in_paise BIGINT CHECK (purchase_price_in_paise IS NULL OR purchase_price_in_paise >= 0);

-- The new right: Administrator roles get it; owners and admins have every right anyway.
UPDATE crm_roles SET rights = rights || '{"purchase_price": true}'::jsonb WHERE system_key = 'administrator';
CREATE OR REPLACE FUNCTION crm_seed_roles(p_tenant UUID) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  r_admin UUID; r_mgr UUID; r_emp UUID;
  e TEXT; a TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM crm_roles WHERE tenant_id = p_tenant) THEN RETURN; END IF;
  INSERT INTO crm_roles (tenant_id, name, system_key, rights) VALUES
    (p_tenant, 'Administrator', 'administrator', '{"pipelines":true,"stages":true,"fields":true,"delete_fields":true,"layout":true,"automation":true,"crm_settings":true,"exceptions":true,"sales_plan":true,"history":true,"stage_totals":true,"purchase_price":true}')
    RETURNING id INTO r_admin;
  INSERT INTO crm_roles (tenant_id, name, system_key, rights) VALUES
    (p_tenant, 'Sales manager', 'sales_manager', '{"automation":true,"sales_plan":true,"history":true,"stage_totals":true}')
    RETURNING id INTO r_mgr;
  INSERT INTO crm_roles (tenant_id, name, system_key, is_default, rights) VALUES
    (p_tenant, 'Employee', 'employee', true, '{}')
    RETURNING id INTO r_emp;
  FOREACH e IN ARRAY ARRAY['lead', 'deal', 'contact', 'company', 'quote', 'invoice'] LOOP
    FOREACH a IN ARRAY ARRAY['read', 'add', 'edit', 'delete', 'export', 'import'] LOOP
      INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES
        (r_admin, p_tenant, e, a, 'all'),
        (r_mgr, p_tenant, e, a, 'all'),
        (r_emp, p_tenant, e, a,
          CASE
            WHEN a = 'add' THEN 'all'
            WHEN a IN ('read', 'edit') THEN 'own'
            WHEN a = 'delete' AND e IN ('lead', 'deal', 'quote') THEN 'own'
            ELSE 'none'
          END);
    END LOOP;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION crm_seed_roles(UUID) FROM PUBLIC;

-- Which columns the product table shows and in what order. A row with user_id NULL is the company's layout; a row with a user is
-- that person's own (like form_layouts). A person sees their own row, else the company's, else the built-in columns.
-- "Apply to everyone" saves the company row and removes everyone's own rows.
CREATE TABLE product_columns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  columns JSONB NOT NULL CHECK (jsonb_typeof(columns) = 'array'),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX product_columns_scope ON product_columns (tenant_id, COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid));
ALTER TABLE product_columns ENABLE ROW LEVEL SECURITY;
CREATE POLICY product_columns_tenant ON product_columns FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
         AND (user_id IS NULL OR user_id = NULLIF(current_setting('app.user_id', true), '')::uuid))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
              AND (user_id IS NULL OR user_id = NULLIF(current_setting('app.user_id', true), '')::uuid));
-- The company row is changed by people with the layout right; "apply to everyone" also clears other people's own rows, so it runs
-- through this function.
CREATE OR REPLACE FUNCTION crm_apply_product_columns(p_columns JSONB) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
BEGIN
  IF v_tenant IS NULL OR NOT crm_right('layout') THEN
    RAISE EXCEPTION 'No permission' USING ERRCODE = '42501';
  END IF;
  INSERT INTO product_columns (tenant_id, user_id, columns) VALUES (v_tenant, NULL, p_columns)
  ON CONFLICT (tenant_id, COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid)) DO UPDATE SET columns = EXCLUDED.columns, updated_at = now();
  DELETE FROM product_columns WHERE tenant_id = v_tenant AND user_id IS NOT NULL;
END;
$$;
REVOKE ALL ON FUNCTION crm_apply_product_columns(JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_apply_product_columns(JSONB) TO crm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON product_columns TO crm_app;
