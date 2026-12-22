-- Units of measurement (CRM-42): an editable list per company that the catalogue and product lines pick from.
--
-- products.unit and record_products.unit stay text (the unit's code), so every unit already typed keeps working: the list is seeded
-- with the usual units plus every unit a company already uses, and a unit taken off the list stays on the products that have it.

CREATE TABLE crm_units (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL CHECK (length(trim(code)) > 0 AND length(code) <= 20),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 60),
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX crm_units_code ON crm_units (tenant_id, lower(code));
ALTER TABLE crm_units ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_units_tenant ON crm_units FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON crm_units TO crm_app;

CREATE OR REPLACE FUNCTION seed_units(p_tenant_id UUID) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  INSERT INTO crm_units (tenant_id, code, name, position)
  SELECT p_tenant_id, u.code, u.name, u.pos FROM (VALUES
    ('piece', 'Piece', 1), ('nos', 'Numbers', 2), ('kg', 'Kilogram', 3), ('g', 'Gram', 4), ('m', 'Metre', 5), ('sq ft', 'Square foot', 6),
    ('l', 'Litre', 7), ('hour', 'Hour', 8), ('day', 'Day', 9), ('month', 'Month', 10), ('box', 'Box', 11), ('set', 'Set', 12), ('pack', 'Pack', 13)
  ) AS u(code, name, pos)
  ON CONFLICT DO NOTHING;
$$;
REVOKE ALL ON FUNCTION seed_units(UUID) FROM PUBLIC;

CREATE OR REPLACE FUNCTION tenants_seed_units() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM seed_units(NEW.id);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION tenants_seed_units() FROM PUBLIC;
CREATE TRIGGER tenants_units AFTER INSERT ON tenants FOR EACH ROW EXECUTE FUNCTION tenants_seed_units();
SELECT seed_units(id) FROM tenants;

-- Units already in use stay valid choices.
INSERT INTO crm_units (tenant_id, code, name, position)
SELECT u.tenant_id, u.code, u.code, 100 FROM (
  SELECT tenant_id, trim(unit) AS code FROM products WHERE unit IS NOT NULL AND trim(unit) <> ''
  UNION SELECT tenant_id, trim(unit) FROM record_products WHERE unit IS NOT NULL AND trim(unit) <> ''
) u
ON CONFLICT DO NOTHING;
