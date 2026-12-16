-- A new lead or contact has no keys to delete, and the DELETE scanned the whole key table for every
-- inserted row when the table had no statistics yet (a 20,000-row import took over 25 seconds).
CREATE OR REPLACE FUNCTION sync_point_keys() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.phones IS NOT DISTINCT FROM OLD.phones AND NEW.emails IS NOT DISTINCT FROM OLD.emails THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'leads' THEN
    IF TG_OP = 'UPDATE' THEN DELETE FROM lead_point_keys WHERE lead_id = NEW.id; END IF;
    INSERT INTO lead_point_keys (tenant_id, lead_id, kind, key)
    SELECT DISTINCT NEW.tenant_id, NEW.id, k.kind, k.key FROM (
      SELECT 'phone' AS kind, norm_phone(e ->> 'value') AS key FROM jsonb_array_elements(NEW.phones) e
      UNION ALL
      SELECT 'email', lower(trim(e ->> 'value')) FROM jsonb_array_elements(NEW.emails) e
    ) k WHERE k.key IS NOT NULL AND k.key <> '';
  ELSE
    IF TG_OP = 'UPDATE' THEN DELETE FROM contact_point_keys WHERE contact_id = NEW.id; END IF;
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
