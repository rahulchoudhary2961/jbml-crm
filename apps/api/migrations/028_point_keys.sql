-- Duplicate checks by any phone or email (CRM-28), done so they stay fast. Array operators (&&, @>)
-- cannot use an index once row-level security is on, and matching 3,000 leads against each other that
-- way took 13 seconds. A plain lookup table of match keys, compared with =, takes milliseconds.
-- It replaces the phone_norms and email_norms arrays that 027 added.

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
      ELSIF jsonb_array_length(cur) = 0 THEN
        cur := jsonb_build_array(jsonb_build_object('value', trim(NEW.phone), 'type', 'work'));
      ELSE
        cur := jsonb_set(cur, '{0,value}', to_jsonb(trim(NEW.phone)));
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
      ELSIF jsonb_array_length(cur) = 0 THEN
        cur := jsonb_build_array(jsonb_build_object('value', trim(NEW.email), 'type', 'work'));
      ELSE
        cur := jsonb_set(cur, '{0,value}', to_jsonb(trim(NEW.email)));
      END IF;
    END IF;
  END IF;
  NEW.emails := cur;
  NEW.email := NULLIF(trim(COALESCE(cur -> 0 ->> 'value', '')), '');
  NEW.email_lower := lower(NEW.email);
  RETURN NEW;
END;
$$;

DROP INDEX IF EXISTS leads_phone_norms;
DROP INDEX IF EXISTS leads_email_norms;
DROP INDEX IF EXISTS contacts_phone_norms;
DROP INDEX IF EXISTS contacts_email_norms;
ALTER TABLE leads DROP COLUMN IF EXISTS phone_norms, DROP COLUMN IF EXISTS email_norms;
ALTER TABLE contacts DROP COLUMN IF EXISTS phone_norms, DROP COLUMN IF EXISTS email_norms;

CREATE TABLE lead_point_keys (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('phone', 'email')),
  key TEXT NOT NULL,
  PRIMARY KEY (lead_id, kind, key)
);
CREATE INDEX lead_point_keys_lookup ON lead_point_keys (tenant_id, kind, key);
CREATE TABLE contact_point_keys (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('phone', 'email')),
  key TEXT NOT NULL,
  PRIMARY KEY (contact_id, kind, key)
);
CREATE INDEX contact_point_keys_lookup ON contact_point_keys (tenant_id, kind, key);

ALTER TABLE lead_point_keys ENABLE ROW LEVEL SECURITY;
CREATE POLICY lead_point_keys_tenant ON lead_point_keys FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE contact_point_keys ENABLE ROW LEVEL SECURITY;
CREATE POLICY contact_point_keys_tenant ON contact_point_keys FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, DELETE ON lead_point_keys, contact_point_keys TO crm_app;

-- After a lead or contact is saved, its keys are rebuilt from its phones and emails if those changed.
-- SECURITY DEFINER so that writers outside a company session (the public web form's function) still index their rows.
CREATE OR REPLACE FUNCTION sync_point_keys() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.phones IS NOT DISTINCT FROM OLD.phones AND NEW.emails IS NOT DISTINCT FROM OLD.emails THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'leads' THEN
    DELETE FROM lead_point_keys WHERE lead_id = NEW.id;
    INSERT INTO lead_point_keys (tenant_id, lead_id, kind, key)
    SELECT DISTINCT NEW.tenant_id, NEW.id, k.kind, k.key FROM (
      SELECT 'phone' AS kind, norm_phone(e ->> 'value') AS key FROM jsonb_array_elements(NEW.phones) e
      UNION ALL
      SELECT 'email', lower(trim(e ->> 'value')) FROM jsonb_array_elements(NEW.emails) e
    ) k WHERE k.key IS NOT NULL AND k.key <> '';
  ELSE
    DELETE FROM contact_point_keys WHERE contact_id = NEW.id;
    INSERT INTO contact_point_keys (tenant_id, contact_id, kind, key)
    SELECT DISTINCT NEW.tenant_id, NEW.id, k.kind, k.key FROM (
      SELECT 'phone' AS kind, norm_phone(e ->> 'value') AS key FROM jsonb_array_elements(NEW.phones) e
      UNION ALL
      SELECT 'email', lower(trim(e ->> 'value')) FROM jsonb_array_elements(NEW.emails) e
    ) k WHERE k.key IS NOT NULL AND k.key <> '';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION sync_point_keys() FROM PUBLIC;

DROP TRIGGER IF EXISTS leads_point_keys ON leads;
CREATE TRIGGER leads_point_keys AFTER INSERT OR UPDATE ON leads FOR EACH ROW EXECUTE FUNCTION sync_point_keys();
DROP TRIGGER IF EXISTS contacts_point_keys ON contacts;
CREATE TRIGGER contacts_point_keys AFTER INSERT OR UPDATE ON contacts FOR EACH ROW EXECUTE FUNCTION sync_point_keys();

-- Existing records.
INSERT INTO lead_point_keys (tenant_id, lead_id, kind, key)
SELECT DISTINCT l.tenant_id, l.id, k.kind, k.key FROM leads l,
  LATERAL (SELECT 'phone' AS kind, norm_phone(e ->> 'value') AS key FROM jsonb_array_elements(l.phones) e
           UNION ALL SELECT 'email', lower(trim(e ->> 'value')) FROM jsonb_array_elements(l.emails) e) k
WHERE k.key IS NOT NULL AND k.key <> '';
INSERT INTO contact_point_keys (tenant_id, contact_id, kind, key)
SELECT DISTINCT c.tenant_id, c.id, k.kind, k.key FROM contacts c,
  LATERAL (SELECT 'phone' AS kind, norm_phone(e ->> 'value') AS key FROM jsonb_array_elements(c.phones) e
           UNION ALL SELECT 'email', lower(trim(e ->> 'value')) FROM jsonb_array_elements(c.emails) e) k
WHERE k.key IS NOT NULL AND k.key <> '';
