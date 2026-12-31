-- CRM settings: how a person's name is written on screen (CRM-28). The stored name never changes, and matching, exports,
-- emails and printed documents keep the full name.
ALTER TABLE crm_settings
  ADD COLUMN IF NOT EXISTS name_format TEXT NOT NULL DEFAULT 'first_last' CHECK (name_format IN ('first_last', 'salutation_last', 'last_first'));

-- "Mr. Smith" needs both a salutation and a last name; a person without one of them keeps the full name.
CREATE OR REPLACE FUNCTION crm_person_name(p_first TEXT, p_last TEXT, p_salutation TEXT) RETURNS TEXT
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT NULLIF(btrim(CASE (SELECT s.name_format FROM crm_settings s WHERE s.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WHEN 'salutation_last' THEN CASE WHEN btrim(COALESCE(p_salutation, '')) <> '' AND btrim(COALESCE(p_last, '')) <> ''
      THEN btrim(p_salutation) || ' ' || btrim(p_last) ELSE concat_ws(' ', p_first, p_last) END
    WHEN 'last_first' THEN concat_ws(' ', NULLIF(btrim(p_last), ''), p_first)
    ELSE concat_ws(' ', p_first, p_last) END), '')
$$;

-- A lead's name is one text that may also be a business: a lead named after its company is left as it is.
CREATE OR REPLACE FUNCTION crm_lead_name(p_name TEXT, p_first TEXT, p_last TEXT, p_salutation TEXT, p_company TEXT) RETURNS TEXT
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT CASE WHEN lower(btrim(p_name)) = lower(btrim(COALESCE(p_company, ''))) THEN p_name
    ELSE COALESCE(crm_person_name(p_first, p_last, p_salutation), p_name) END
$$;
GRANT EXECUTE ON FUNCTION crm_person_name(TEXT, TEXT, TEXT), crm_lead_name(TEXT, TEXT, TEXT, TEXT, TEXT) TO crm_app;
