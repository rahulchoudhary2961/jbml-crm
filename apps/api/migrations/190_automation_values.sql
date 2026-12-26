-- Variables and constants for automation rules and workflows (CRM-44, CRM-46): a value with a name, kept once for the company and used in many
-- rules. A constant (a tax rate, the chief accountant) is changed only by hand; a variable also by the rules "Edit variable" and "Math operations".
CREATE TABLE automation_values (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('variable', 'constant')),
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  type TEXT NOT NULL CHECK (type IN ('text', 'number', 'integer', 'money', 'date', 'datetime', 'person', 'bool')),
  multiple BOOLEAN NOT NULL DEFAULT false,
  -- One value, or a list of them when it is multiple. JSON null: no value yet. Amounts are in paise, dates as YYYY-MM-DD.
  value JSONB NOT NULL DEFAULT 'null' CHECK (length(value::text) <= 20000),
  -- Where it can be used. crm: leads, deals, contacts, companies, quotes and invoices. everywhere: the company's own record types as well.
  visibility TEXT NOT NULL CHECK (visibility IN ('everywhere', 'crm', 'lead', 'deal', 'contact', 'company', 'quote', 'invoice', 'item')),
  record_type_id UUID REFERENCES crm_record_types(id) ON DELETE CASCADE,
  description TEXT CHECK (description IS NULL OR length(description) <= 1000),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((visibility = 'item') = (record_type_id IS NOT NULL)),
  CHECK (value = 'null'::jsonb OR (jsonb_typeof(value) = 'array') = multiple)
);
CREATE UNIQUE INDEX automation_values_name ON automation_values (tenant_id, kind, lower(btrim(name)));

-- Who may add, change or delete one: whoever may manage the automation of everything it can be used in.
CREATE FUNCTION crm_automation_value_allowed(p_visibility TEXT, p_type UUID) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN p_visibility = 'item' THEN crm_automation_allowed('item', p_type)
    WHEN p_visibility IN ('everywhere', 'crm') THEN
      crm_automation_allowed('lead') AND crm_automation_allowed('deal') AND crm_automation_allowed('contact')
      AND crm_automation_allowed('company') AND crm_automation_allowed('quote') AND crm_automation_allowed('invoice')
    ELSE crm_automation_allowed(p_visibility) END
$$;
REVOKE ALL ON FUNCTION crm_automation_value_allowed(TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_automation_value_allowed(TEXT, UUID) TO crm_app;

-- What rules were built on must not change under them: kind, type, multiple and visibility stay as they were made. And no rule or workflow
-- (app.chain, 125) changes a constant.
CREATE FUNCTION crm_automation_value_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (NEW.kind, NEW.type, NEW.multiple, NEW.visibility, NEW.record_type_id, NEW.tenant_id) IS DISTINCT FROM
     (OLD.kind, OLD.type, OLD.multiple, OLD.visibility, OLD.record_type_id, OLD.tenant_id) THEN
    RAISE EXCEPTION 'The type, multiple and visibility of a variable or constant cannot be changed' USING ERRCODE = '23514';
  END IF;
  IF NEW.kind = 'constant' AND NEW.value IS DISTINCT FROM OLD.value AND COALESCE(current_setting('app.chain', true), '') <> '' THEN
    RAISE EXCEPTION 'A constant is changed only by hand' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER automation_values_guard BEFORE UPDATE ON automation_values FOR EACH ROW EXECUTE FUNCTION crm_automation_value_guard();

ALTER TABLE automation_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_values FORCE ROW LEVEL SECURITY;
CREATE POLICY automation_values_tenant ON automation_values FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY automation_values_add ON automation_values AS RESTRICTIVE FOR INSERT WITH CHECK (crm_automation_value_allowed(visibility, record_type_id));
CREATE POLICY automation_values_edit ON automation_values AS RESTRICTIVE FOR UPDATE USING (crm_automation_value_allowed(visibility, record_type_id)) WITH CHECK (true);
CREATE POLICY automation_values_remove ON automation_values AS RESTRICTIVE FOR DELETE USING (crm_automation_value_allowed(visibility, record_type_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON automation_values TO crm_app;
