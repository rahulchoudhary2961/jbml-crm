-- Timeline fixes (CRM-34).
-- * A contact's company change stores the company ids, not names: the trigger runs as its owner and could read a company the person
--   reading the timeline may not see. Names are looked up when the timeline is read, under that person's own reach.
-- * Moving a record to the recycle bin leaves a "deleted" line, so "restored" has something before it.

ALTER TABLE crm_history DROP CONSTRAINT crm_history_kind_check;
ALTER TABLE crm_history ADD CONSTRAINT crm_history_kind_check
  CHECK (kind IN ('created', 'field', 'owner_change', 'status_change', 'payment', 'deleted', 'restored', 'note', 'call', 'meeting', 'email', 'whatsapp', 'activity'));

CREATE OR REPLACE FUNCTION crm_history_contact() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  f record;
BEGIN
  IF current_setting('app.skip_history', true) = 'on' THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO crm_history (tenant_id, contact_id, kind, new_value, user_id) VALUES (NEW.tenant_id, NEW.id, 'created', NEW.source, crm_uid());
    RETURN NULL;
  END IF;
  IF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL THEN
    INSERT INTO crm_history (tenant_id, contact_id, kind, user_id) VALUES (NEW.tenant_id, NEW.id, 'restored', crm_uid());
    RETURN NULL;
  END IF;
  IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
    INSERT INTO crm_history (tenant_id, contact_id, kind, user_id) VALUES (NEW.tenant_id, NEW.id, 'deleted', crm_uid());
    RETURN NULL;
  END IF;
  IF NEW.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    INSERT INTO crm_history (tenant_id, contact_id, kind, old_value, new_value, user_id) VALUES (NEW.tenant_id, NEW.id, 'owner_change', OLD.owner_id::text, NEW.owner_id::text, crm_uid());
  END IF;
  FOR f IN
    SELECT k AS field, o AS old_value, n AS new_value FROM (VALUES
      ('First name', OLD.first_name, NEW.first_name), ('Last name', OLD.last_name, NEW.last_name), ('Email', OLD.email, NEW.email),
      ('Phone', OLD.phone, NEW.phone), ('Job title', OLD.title, NEW.title), ('Department', OLD.department, NEW.department),
      ('Source', OLD.source, NEW.source), ('Type', OLD.contact_type, NEW.contact_type), ('State', OLD.state_code, NEW.state_code),
      ('Company', OLD.company_id::text, NEW.company_id::text)
    ) AS t(k, o, n) WHERE o IS DISTINCT FROM n
  LOOP
    INSERT INTO crm_history (tenant_id, contact_id, kind, field, old_value, new_value, user_id) VALUES (NEW.tenant_id, NEW.id, 'field', f.field, left(f.old_value, 1000), left(f.new_value, 1000), crm_uid());
  END LOOP;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION crm_history_company() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  f record;
BEGIN
  IF current_setting('app.skip_history', true) = 'on' THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO crm_history (tenant_id, company_id, kind, user_id) VALUES (NEW.tenant_id, NEW.id, 'created', crm_uid());
    RETURN NULL;
  END IF;
  IF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL THEN
    INSERT INTO crm_history (tenant_id, company_id, kind, user_id) VALUES (NEW.tenant_id, NEW.id, 'restored', crm_uid());
    RETURN NULL;
  END IF;
  IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
    INSERT INTO crm_history (tenant_id, company_id, kind, user_id) VALUES (NEW.tenant_id, NEW.id, 'deleted', crm_uid());
    RETURN NULL;
  END IF;
  IF NEW.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    INSERT INTO crm_history (tenant_id, company_id, kind, old_value, new_value, user_id) VALUES (NEW.tenant_id, NEW.id, 'owner_change', OLD.owner_id::text, NEW.owner_id::text, crm_uid());
  END IF;
  FOR f IN
    SELECT k AS field, o AS old_value, n AS new_value FROM (VALUES
      ('Name', OLD.name, NEW.name), ('GSTIN', OLD.gstin, NEW.gstin), ('PAN', OLD.pan, NEW.pan), ('Website', OLD.website, NEW.website),
      ('Industry', OLD.industry, NEW.industry), ('Phone', OLD.phone, NEW.phone), ('Type', OLD.company_type, NEW.company_type),
      ('Size', OLD.company_size, NEW.company_size), ('State', OLD.state_code, NEW.state_code), ('Employees', OLD.employee_count::text, NEW.employee_count::text)
    ) AS t(k, o, n) WHERE o IS DISTINCT FROM n
  LOOP
    INSERT INTO crm_history (tenant_id, company_id, kind, field, old_value, new_value, user_id) VALUES (NEW.tenant_id, NEW.id, 'field', f.field, left(f.old_value, 1000), left(f.new_value, 1000), crm_uid());
  END LOOP;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION crm_history_invoice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  f record;
BEGIN
  IF current_setting('app.skip_history', true) = 'on' THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO crm_history (tenant_id, invoice_id, kind, user_id) VALUES (NEW.tenant_id, NEW.id, 'created', crm_uid());
    RETURN NULL;
  END IF;
  IF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL THEN
    INSERT INTO crm_history (tenant_id, invoice_id, kind, user_id) VALUES (NEW.tenant_id, NEW.id, 'restored', crm_uid());
    RETURN NULL;
  END IF;
  IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
    INSERT INTO crm_history (tenant_id, invoice_id, kind, user_id) VALUES (NEW.tenant_id, NEW.id, 'deleted', crm_uid());
    RETURN NULL;
  END IF;
  IF NEW.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    INSERT INTO crm_history (tenant_id, invoice_id, kind, old_value, new_value, user_id) VALUES (NEW.tenant_id, NEW.id, 'owner_change', OLD.owner_id::text, NEW.owner_id::text, crm_uid());
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO crm_history (tenant_id, invoice_id, kind, field, old_value, new_value, user_id) VALUES (NEW.tenant_id, NEW.id, 'status_change', 'Status', OLD.status, NEW.status, crm_uid());
  END IF;
  IF NEW.payment_status IS DISTINCT FROM OLD.payment_status THEN
    INSERT INTO crm_history (tenant_id, invoice_id, kind, field, old_value, new_value, user_id) VALUES (NEW.tenant_id, NEW.id, 'status_change', 'Payment', OLD.payment_status, NEW.payment_status, crm_uid());
  END IF;
  FOR f IN
    SELECT k AS field, o AS old_value, n AS new_value FROM (VALUES
      ('Customer', OLD.bill_to_name, NEW.bill_to_name), ('Invoice date', OLD.invoice_date::text, NEW.invoice_date::text), ('Due date', OLD.due_date::text, NEW.due_date::text),
      ('Place of supply', OLD.place_of_supply, NEW.place_of_supply)
    ) AS t(k, o, n) WHERE o IS DISTINCT FROM n
  LOOP
    INSERT INTO crm_history (tenant_id, invoice_id, kind, field, old_value, new_value, user_id) VALUES (NEW.tenant_id, NEW.id, 'field', f.field, left(f.old_value, 1000), left(f.new_value, 1000), crm_uid());
  END LOOP;
  RETURN NULL;
END $$;
