-- Full person fields (CRM-28), after Bitrix24's lead and contact forms: salutation, first and last
-- name, several phone numbers and emails each with a type, address, source description and
-- "visible to everyone".
--
-- Phones and emails: `phones` and `emails` hold every entry as [{value, type}]. The first entry is the
-- primary one and stays mirrored in the old `phone`/`email` columns, so every query and writer that
-- already uses those keeps working. `phone_norms` and `email_norms` hold every entry in match form, so
-- duplicate checks find a person by any of their numbers. A trigger keeps all of these in step no matter
-- who writes: the API, an import, the public web form's SQL function or a merge.

CREATE OR REPLACE FUNCTION norm_phone(p TEXT) RETURNS TEXT
LANGUAGE plpgsql IMMUTABLE
AS $$
DECLARE d TEXT;
BEGIN
  IF p IS NULL THEN RETURN NULL; END IF;
  d := regexp_replace(p, '\D', '', 'g');
  IF length(d) = 11 AND left(d, 1) = '0' THEN d := substr(d, 2); END IF;
  IF length(d) = 10 THEN RETURN '+91' || d; END IF;
  IF length(d) = 12 AND left(d, 2) = '91' THEN RETURN '+' || d; END IF;
  RETURN NULL;
END;
$$;

ALTER TABLE leads ADD COLUMN IF NOT EXISTS first_name TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS last_name TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS address TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS source_description TEXT;
-- Bitrix24's "Available to everyone" is on by default. It only takes effect once roles (ADM-05) limit what people see.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS visible_to_all BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS source TEXT;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS source_description TEXT;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS visible_to_all BOOLEAN NOT NULL DEFAULT true;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['leads', 'contacts'] LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS phones JSONB NOT NULL DEFAULT ''[]''::jsonb CHECK (jsonb_typeof(phones) = ''array'')', t);
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS emails JSONB NOT NULL DEFAULT ''[]''::jsonb CHECK (jsonb_typeof(emails) = ''array'')', t);
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS phone_norms TEXT[] NOT NULL DEFAULT ''{}''', t);
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS email_norms TEXT[] NOT NULL DEFAULT ''{}''', t);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I USING gin (phone_norms)', t || '_phone_norms', t);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I USING gin (email_norms)', t || '_email_norms', t);
  END LOOP;
END $$;

-- Keeps phone/email (the primary entry), phones/emails (all entries) and the match keys in step.
-- The list wins when it changed; otherwise a change to the old single column replaces the primary entry.
CREATE OR REPLACE FUNCTION sync_contact_points() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  cur JSONB;
BEGIN
  -- Phones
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
  NEW.phone_norms := COALESCE((SELECT array_agg(DISTINCT n) FROM (SELECT norm_phone(e ->> 'value') AS n FROM jsonb_array_elements(cur) e) x WHERE n IS NOT NULL), '{}');

  -- Emails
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
  NEW.email_norms := COALESCE((SELECT array_agg(DISTINCT n) FROM (SELECT lower(trim(e ->> 'value')) AS n FROM jsonb_array_elements(cur) e) x WHERE n IS NOT NULL AND n <> ''), '{}');
  RETURN NEW;
END;
$$;

-- A lead keeps `name` (the full name every list and message shows) in step with first and last name.
-- Writers that only know `name` (imports, the web form, merges) get it split; writers that send the parts
-- get `name` built from them. If both changed, the parts win.
CREATE OR REPLACE FUNCTION sync_lead_names() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  full_name TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NULLIF(trim(COALESCE(NEW.first_name, '')), '') IS NOT NULL OR NULLIF(trim(COALESCE(NEW.last_name, '')), '') IS NOT NULL THEN
      NEW.name := trim(COALESCE(NEW.first_name, '') || ' ' || COALESCE(NEW.last_name, ''));
    ELSE
      full_name := regexp_replace(trim(NEW.name), '\s+', ' ', 'g');
      NEW.first_name := split_part(full_name, ' ', 1);
      NEW.last_name := NULLIF(trim(substr(full_name, length(split_part(full_name, ' ', 1)) + 1)), '');
    END IF;
  ELSE
    IF NEW.first_name IS DISTINCT FROM OLD.first_name OR NEW.last_name IS DISTINCT FROM OLD.last_name THEN
      NEW.name := trim(COALESCE(NEW.first_name, '') || ' ' || COALESCE(NEW.last_name, ''));
    ELSIF NEW.name IS DISTINCT FROM OLD.name THEN
      full_name := regexp_replace(trim(NEW.name), '\s+', ' ', 'g');
      NEW.first_name := split_part(full_name, ' ', 1);
      NEW.last_name := NULLIF(trim(substr(full_name, length(split_part(full_name, ' ', 1)) + 1)), '');
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS leads_sync_names ON leads;
CREATE TRIGGER leads_sync_names BEFORE INSERT OR UPDATE ON leads FOR EACH ROW EXECUTE FUNCTION sync_lead_names();
DROP TRIGGER IF EXISTS leads_sync_points ON leads;
CREATE TRIGGER leads_sync_points BEFORE INSERT OR UPDATE ON leads FOR EACH ROW EXECUTE FUNCTION sync_contact_points();
DROP TRIGGER IF EXISTS contacts_sync_points ON contacts;
CREATE TRIGGER contacts_sync_points BEFORE INSERT OR UPDATE ON contacts FOR EACH ROW EXECUTE FUNCTION sync_contact_points();

-- Existing records: split names, and turn each single phone and email into a one-entry list.
UPDATE leads SET first_name = split_part(regexp_replace(trim(name), '\s+', ' ', 'g'), ' ', 1),
                 last_name = NULLIF(trim(substr(regexp_replace(trim(name), '\s+', ' ', 'g'), length(split_part(regexp_replace(trim(name), '\s+', ' ', 'g'), ' ', 1)) + 1)), '')
WHERE first_name IS NULL;
UPDATE leads SET phones = jsonb_build_array(jsonb_build_object('value', trim(phone), 'type', 'work'))
WHERE NULLIF(trim(COALESCE(phone, '')), '') IS NOT NULL AND phones = '[]'::jsonb;
UPDATE leads SET emails = jsonb_build_array(jsonb_build_object('value', trim(email), 'type', 'work'))
WHERE NULLIF(trim(COALESCE(email, '')), '') IS NOT NULL AND emails = '[]'::jsonb;
UPDATE contacts SET phones = jsonb_build_array(jsonb_build_object('value', trim(phone), 'type', 'work'))
WHERE NULLIF(trim(COALESCE(phone, '')), '') IS NOT NULL AND phones = '[]'::jsonb;
UPDATE contacts SET emails = jsonb_build_array(jsonb_build_object('value', trim(email), 'type', 'work'))
WHERE NULLIF(trim(COALESCE(email, '')), '') IS NOT NULL AND emails = '[]'::jsonb;
-- Contacts that only had a normalised number (no phone text) keep it as their phone.
UPDATE contacts SET phone = phone_normalized WHERE phone IS NULL AND phone_normalized IS NOT NULL;
