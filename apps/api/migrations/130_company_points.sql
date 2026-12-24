-- Several phone numbers and emails on a company (CRM-28, CRM-08), the way leads and contacts have had them since 027 to 030.
--
-- * `phones` and `emails` hold every entry as [{value, type}], up to ten each (the API checks that). The first entry is the primary one and
--   stays mirrored in `phone` and the new `email`, so everything that reads or writes those keeps working.
-- * `company_point_keys` holds the match form of every entry, for search and for the "already here" warning. A person sees a company's keys
--   exactly when they can see the company.
-- * The timeline names a new email, and the numbers and emails after the primary one; contacts get the same two lines.
-- * A saved form layout that places or hides the company's `phone` now does so with the two lists, in the same place.
-- Existing companies keep their number: it becomes the first entry, without a line in the timeline and without starting a workflow.

-- The form two phone numbers are compared in: +91 and ten digits for an Indian number, else its digits when it has six or more (toll-free
-- numbers, numbers abroad). Must match phoneKey() in common/contact-points.ts.
CREATE OR REPLACE FUNCTION phone_key(p TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE
AS $$
  SELECT COALESCE(norm_phone(p), CASE WHEN length(regexp_replace(p, '\D', '', 'g')) >= 6 THEN regexp_replace(p, '\D', '', 'g') END)
$$;

-- A list after its primary entry got a new value through the single phone or email column. When the value is already further down the list,
-- that entry moves to the front instead of standing there twice.
CREATE OR REPLACE FUNCTION crm_set_primary_point(list JSONB, v TEXT, is_phone BOOLEAN) RETURNS JSONB
LANGUAGE sql IMMUTABLE
AS $$
  WITH t AS (
    SELECT e, n, CASE WHEN is_phone THEN COALESCE(phone_key(e ->> 'value'), lower(trim(e ->> 'value'))) ELSE lower(trim(e ->> 'value')) END
                 = CASE WHEN is_phone THEN COALESCE(phone_key(v), lower(trim(v))) ELSE lower(trim(v)) END AS same
      FROM jsonb_array_elements(list) WITH ORDINALITY x(e, n)
  )
  SELECT jsonb_build_array(COALESCE((SELECT e FROM t WHERE n > 1 AND same ORDER BY n LIMIT 1), list -> 0, '{"type": "work"}'::jsonb) || jsonb_build_object('value', trim(v)))
         || COALESCE((SELECT jsonb_agg(e ORDER BY n) FROM t WHERE n > 1 AND same IS NOT TRUE), '[]'::jsonb)
$$;

-- The same rules as in 028, except that a primary value which is already on the list no longer appears twice.
CREATE OR REPLACE FUNCTION sync_contact_points() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  cur JSONB;
BEGIN
  -- Phones: the list wins when it changed; otherwise a change to the single column replaces the primary entry.
  cur := NEW.phones;
  IF TG_OP = 'INSERT' OR NEW.phones IS NOT DISTINCT FROM OLD.phones THEN
    IF TG_OP = 'INSERT' THEN
      IF jsonb_array_length(cur) = 0 AND NULLIF(trim(COALESCE(NEW.phone, '')), '') IS NOT NULL THEN
        cur := jsonb_build_array(jsonb_build_object('value', trim(NEW.phone), 'type', 'work'));
      END IF;
    ELSIF NEW.phone IS DISTINCT FROM OLD.phone THEN
      IF NULLIF(trim(COALESCE(NEW.phone, '')), '') IS NULL THEN
        cur := CASE WHEN jsonb_array_length(cur) > 0 THEN cur - 0 ELSE cur END;
      ELSE
        cur := crm_set_primary_point(cur, NEW.phone, true);
      END IF;
    END IF;
  END IF;
  NEW.phones := cur;
  NEW.phone := NULLIF(trim(COALESCE(cur -> 0 ->> 'value', '')), '');
  NEW.phone_normalized := norm_phone(NEW.phone);

  -- Emails, the same way.
  cur := NEW.emails;
  IF TG_OP = 'INSERT' OR NEW.emails IS NOT DISTINCT FROM OLD.emails THEN
    IF TG_OP = 'INSERT' THEN
      IF jsonb_array_length(cur) = 0 AND NULLIF(trim(COALESCE(NEW.email, '')), '') IS NOT NULL THEN
        cur := jsonb_build_array(jsonb_build_object('value', trim(NEW.email), 'type', 'work'));
      END IF;
    ELSIF NEW.email IS DISTINCT FROM OLD.email THEN
      IF NULLIF(trim(COALESCE(NEW.email, '')), '') IS NULL THEN
        cur := CASE WHEN jsonb_array_length(cur) > 0 THEN cur - 0 ELSE cur END;
      ELSE
        cur := crm_set_primary_point(cur, NEW.email, false);
      END IF;
    END IF;
  END IF;
  NEW.emails := cur;
  NEW.email := NULLIF(trim(COALESCE(cur -> 0 ->> 'value', '')), '');
  NEW.email_lower := lower(NEW.email);
  RETURN NEW;
END;
$$;

ALTER TABLE companies ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS phones JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(phones) = 'array');
ALTER TABLE companies ADD COLUMN IF NOT EXISTS emails JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(emails) = 'array');
ALTER TABLE companies ADD COLUMN IF NOT EXISTS phone_normalized TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS email_lower TEXT;

DROP TRIGGER IF EXISTS companies_sync_points ON companies;
CREATE TRIGGER companies_sync_points BEFORE INSERT OR UPDATE ON companies FOR EACH ROW EXECUTE FUNCTION sync_contact_points();

CREATE TABLE IF NOT EXISTS company_point_keys (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('phone', 'email')),
  key TEXT NOT NULL,
  PRIMARY KEY (company_id, kind, key)
);
CREATE INDEX IF NOT EXISTS company_point_keys_lookup ON company_point_keys (tenant_id, kind, key);
ALTER TABLE company_point_keys ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS company_point_keys_tenant ON company_point_keys;
CREATE POLICY company_point_keys_tenant ON company_point_keys FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
DROP POLICY IF EXISTS company_point_keys_parent ON company_point_keys;
CREATE POLICY company_point_keys_parent ON company_point_keys AS RESTRICTIVE FOR ALL
  USING (EXISTS (SELECT 1 FROM companies p WHERE p.id = company_id))
  WITH CHECK (EXISTS (SELECT 1 FROM companies p WHERE p.id = company_id));
-- Only the trigger below writes keys.
GRANT SELECT ON company_point_keys TO crm_app;

-- After a company is saved its keys are rebuilt if its phones or emails changed; a company in the recycle bin has none.
CREATE OR REPLACE FUNCTION sync_company_point_keys() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  restored BOOLEAN := TG_OP = 'UPDATE' AND OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL;
BEGIN
  IF NEW.deleted_at IS NOT NULL THEN
    DELETE FROM company_point_keys WHERE company_id = NEW.id;
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND NOT restored AND NEW.phones IS NOT DISTINCT FROM OLD.phones AND NEW.emails IS NOT DISTINCT FROM OLD.emails THEN
    RETURN NULL;
  END IF;
  -- A new company has no keys to delete (see 030).
  IF TG_OP = 'UPDATE' THEN DELETE FROM company_point_keys WHERE company_id = NEW.id; END IF;
  INSERT INTO company_point_keys (tenant_id, company_id, kind, key)
  SELECT DISTINCT NEW.tenant_id, NEW.id, k.kind, k.key FROM (
    SELECT 'phone' AS kind, phone_key(e ->> 'value') AS key FROM jsonb_array_elements(NEW.phones) e
    UNION ALL
    SELECT 'email', lower(trim(e ->> 'value')) FROM jsonb_array_elements(NEW.emails) e
  ) k WHERE k.key IS NOT NULL AND k.key <> '';
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION sync_company_point_keys() FROM PUBLIC;
DROP TRIGGER IF EXISTS companies_point_keys ON companies;
CREATE TRIGGER companies_point_keys AFTER INSERT OR UPDATE ON companies FOR EACH ROW EXECUTE FUNCTION sync_company_point_keys();

-- The entries after the primary one, as one line of the timeline.
CREATE OR REPLACE FUNCTION crm_other_points(list JSONB) RETURNS TEXT
LANGUAGE sql IMMUTABLE
AS $$
  SELECT string_agg(trim(e ->> 'value'), ', ' ORDER BY n)
    FROM jsonb_array_elements(COALESCE(list, '[]'::jsonb)) WITH ORDINALITY x(e, n)
   WHERE n > 1 AND trim(COALESCE(e ->> 'value', '')) <> ''
$$;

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
      ('Industry', OLD.industry, NEW.industry), ('Phone', OLD.phone, NEW.phone), ('Other phones', crm_other_points(OLD.phones), crm_other_points(NEW.phones)),
      ('Email', OLD.email, NEW.email), ('Other emails', crm_other_points(OLD.emails), crm_other_points(NEW.emails)), ('Type', OLD.company_type, NEW.company_type),
      ('Size', OLD.company_size, NEW.company_size), ('State', OLD.state_code, NEW.state_code), ('Employees', OLD.employee_count::text, NEW.employee_count::text)
    ) AS t(k, o, n) WHERE o IS DISTINCT FROM n
  LOOP
    INSERT INTO crm_history (tenant_id, company_id, kind, field, old_value, new_value, user_id) VALUES (NEW.tenant_id, NEW.id, 'field', f.field, left(f.old_value, 1000), left(f.new_value, 1000), crm_uid());
  END LOOP;
  RETURN NULL;
END $$;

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
      ('Other emails', crm_other_points(OLD.emails), crm_other_points(NEW.emails)), ('Phone', OLD.phone, NEW.phone),
      ('Other phones', crm_other_points(OLD.phones), crm_other_points(NEW.phones)), ('Job title', OLD.title, NEW.title), ('Department', OLD.department, NEW.department),
      ('Source', OLD.source, NEW.source), ('Type', OLD.contact_type, NEW.contact_type), ('State', OLD.state_code, NEW.state_code),
      ('Company', OLD.company_id::text, NEW.company_id::text)
    ) AS t(k, o, n) WHERE o IS DISTINCT FROM n
  LOOP
    INSERT INTO crm_history (tenant_id, contact_id, kind, field, old_value, new_value, user_id) VALUES (NEW.tenant_id, NEW.id, 'field', f.field, left(f.old_value, 1000), left(f.new_value, 1000), crm_uid());
  END LOOP;
  RETURN NULL;
END $$;

-- Existing companies: the number they have becomes the first entry of the list. The triggers above fill the match keys. No line in the
-- timeline (app.skip_history) and no workflow event: nobody changed anything.
SELECT set_config('app.skip_history', 'on', true);
ALTER TABLE companies DISABLE TRIGGER companies_workflow;
UPDATE companies SET phones = jsonb_build_array(jsonb_build_object('value', trim(phone), 'type', 'work'))
WHERE NULLIF(trim(COALESCE(phone, '')), '') IS NOT NULL AND phones = '[]'::jsonb;
ALTER TABLE companies ENABLE TRIGGER companies_workflow;
SELECT set_config('app.skip_history', '', true);

-- Saved company forms: `phone` becomes the two lists, in the same place, or stays hidden as both.
CREATE OR REPLACE FUNCTION pg_temp.phone_to_lists(fields JSONB) RETURNS JSONB
LANGUAGE sql IMMUTABLE
AS $$
  SELECT COALESCE(jsonb_agg(u.key ORDER BY t.n, u.m), '[]'::jsonb)
    FROM jsonb_array_elements_text(COALESCE(fields, '[]'::jsonb)) WITH ORDINALITY t(field, n),
         LATERAL unnest(CASE WHEN t.field = 'phone' THEN ARRAY['phones', 'emails'] ELSE ARRAY[t.field] END) WITH ORDINALITY u(key, m)
$$;
UPDATE form_layouts f
   SET layout = jsonb_set(
         jsonb_set(f.layout, '{hidden}', pg_temp.phone_to_lists(f.layout -> 'hidden')),
         '{sections}',
         (SELECT COALESCE(jsonb_agg(jsonb_set(s.section, '{fields}', pg_temp.phone_to_lists(s.section -> 'fields')) ORDER BY s.n), '[]'::jsonb)
            FROM jsonb_array_elements(COALESCE(f.layout -> 'sections', '[]'::jsonb)) WITH ORDINALITY s(section, n)))
 WHERE f.entity = 'company' AND f.layout IS NOT NULL
   AND (f.layout -> 'hidden' ? 'phone'
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(f.layout -> 'sections', '[]'::jsonb)) s WHERE s -> 'fields' ? 'phone'));

-- Big imports refresh the statistics (031) of companies and their keys too: the contact import adds companies.
ALTER TABLE companies SET (autovacuum_analyze_scale_factor = 0.02, autovacuum_analyze_threshold = 50);
ALTER TABLE company_point_keys SET (autovacuum_analyze_scale_factor = 0.02, autovacuum_analyze_threshold = 50);
CREATE OR REPLACE FUNCTION crm_analyze_people() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ ANALYZE leads, lead_point_keys, contacts, contact_point_keys, companies, company_point_keys; $$;
