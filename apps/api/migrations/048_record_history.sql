-- Timelines for contacts, companies, quotes and invoices (CRM-34), as leads and deals already have (CRM-20, CRM-06).
--
-- * One table with a real foreign key per kind of parent (exactly one is set), like crm_activities: a purged parent takes its history
--   with it, a binned parent hides it (and brings it back on restore), and a line is visible exactly when its parent is, because the
--   parent's own row-level security (role scope, recycle bin) applies inside the restrictive policy.
-- * Lines about changes are written here by triggers, not by the API: bulk assign, team hand-over, import and the services all go
--   through SQL, and none of them can forget. The actor is crm_uid(); nobody (a job, the system) is shown as "the system".
-- * History is never edited or deleted by the app: it holds SELECT and INSERT only.

CREATE TABLE crm_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contact_id UUID REFERENCES contacts(id) ON DELETE CASCADE,
  company_id UUID REFERENCES companies(id) ON DELETE CASCADE,
  invoice_id UUID REFERENCES invoices(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('created', 'field', 'owner_change', 'status_change', 'payment', 'restored', 'note', 'call', 'meeting', 'email', 'whatsapp', 'activity')),
  field TEXT CHECK (field IS NULL OR length(field) <= 60),
  old_value TEXT CHECK (old_value IS NULL OR length(old_value) <= 1000),
  new_value TEXT CHECK (new_value IS NULL OR length(new_value) <= 1000),
  body TEXT CHECK (body IS NULL OR length(body) <= 5000),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(contact_id, company_id, invoice_id) = 1)
);
CREATE INDEX crm_history_contact ON crm_history (contact_id, created_at DESC, id) WHERE contact_id IS NOT NULL;
CREATE INDEX crm_history_company ON crm_history (company_id, created_at DESC, id) WHERE company_id IS NOT NULL;
CREATE INDEX crm_history_invoice ON crm_history (invoice_id, created_at DESC, id) WHERE invoice_id IS NOT NULL;

ALTER TABLE crm_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_history_tenant ON crm_history FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY crm_history_parent ON crm_history AS RESTRICTIVE FOR ALL
  USING (
    CASE
      WHEN contact_id IS NOT NULL THEN EXISTS (SELECT 1 FROM contacts p WHERE p.id = contact_id)
      WHEN company_id IS NOT NULL THEN EXISTS (SELECT 1 FROM companies p WHERE p.id = company_id)
      ELSE EXISTS (SELECT 1 FROM invoices p WHERE p.id = invoice_id)
    END)
  WITH CHECK (
    CASE
      WHEN contact_id IS NOT NULL THEN EXISTS (SELECT 1 FROM contacts p WHERE p.id = contact_id)
      WHEN company_id IS NOT NULL THEN EXISTS (SELECT 1 FROM companies p WHERE p.id = company_id)
      ELSE EXISTS (SELECT 1 FROM invoices p WHERE p.id = invoice_id)
    END);
GRANT SELECT, INSERT ON crm_history TO crm_app;

-- One trigger function per table. SECURITY DEFINER so a line is written even when the change takes the record out of the
-- writer's own reach (handing a contact to someone else). A session may switch it off with app.skip_history = 'on'.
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
  IF NEW.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    INSERT INTO crm_history (tenant_id, contact_id, kind, old_value, new_value, user_id) VALUES (NEW.tenant_id, NEW.id, 'owner_change', OLD.owner_id::text, NEW.owner_id::text, crm_uid());
  END IF;
  FOR f IN
    SELECT k AS field, o AS old_value, n AS new_value FROM (VALUES
      ('First name', OLD.first_name, NEW.first_name), ('Last name', OLD.last_name, NEW.last_name), ('Email', OLD.email, NEW.email),
      ('Phone', OLD.phone, NEW.phone), ('Job title', OLD.title, NEW.title), ('Department', OLD.department, NEW.department),
      ('Source', OLD.source, NEW.source), ('Type', OLD.contact_type, NEW.contact_type), ('State', OLD.state_code, NEW.state_code),
      ('Company', (SELECT name FROM companies WHERE id = OLD.company_id), (SELECT name FROM companies WHERE id = NEW.company_id))
    ) AS t(k, o, n) WHERE o IS DISTINCT FROM n
  LOOP
    INSERT INTO crm_history (tenant_id, contact_id, kind, field, old_value, new_value, user_id) VALUES (NEW.tenant_id, NEW.id, 'field', f.field, left(f.old_value, 1000), left(f.new_value, 1000), crm_uid());
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER contacts_history AFTER INSERT OR UPDATE ON contacts FOR EACH ROW EXECUTE FUNCTION crm_history_contact();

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
CREATE TRIGGER companies_history AFTER INSERT OR UPDATE ON companies FOR EACH ROW EXECUTE FUNCTION crm_history_company();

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
CREATE TRIGGER invoices_history AFTER INSERT OR UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION crm_history_invoice();

-- A payment is a line of its own: the amount in paise and how it was paid.
CREATE OR REPLACE FUNCTION crm_history_payment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_setting('app.skip_history', true) = 'on' THEN RETURN NULL; END IF;
  INSERT INTO crm_history (tenant_id, invoice_id, kind, new_value, body, user_id)
  SELECT i.tenant_id, i.id, 'payment', NEW.amount_in_paise::text, NEW.payment_method, crm_uid() FROM invoices i WHERE i.id = NEW.invoice_id;
  RETURN NULL;
END $$;
CREATE TRIGGER invoice_payments_history AFTER INSERT ON invoice_payments FOR EACH ROW EXECUTE FUNCTION crm_history_payment();

-- Existing records start their timeline with when they came in.
INSERT INTO crm_history (tenant_id, contact_id, kind, new_value, created_at) SELECT tenant_id, id, 'created', source, created_at FROM contacts;
INSERT INTO crm_history (tenant_id, company_id, kind, created_at) SELECT tenant_id, id, 'created', created_at FROM companies;
INSERT INTO crm_history (tenant_id, invoice_id, kind, created_at) SELECT tenant_id, id, 'created', created_at FROM invoices;
