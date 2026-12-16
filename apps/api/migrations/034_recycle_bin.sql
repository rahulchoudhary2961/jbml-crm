-- Recycle bin (CRM-29), after Bitrix24's CRM Recycle Bin: deleting a lead, deal, contact, company or quote hides
-- it for 30 days instead of destroying it, with its timeline, products and links intact. After 30 days it is purged.
--
-- How: each table gets deleted_at, and a RESTRICTIVE row-level security policy hides deleted rows from every query,
-- so no existing query needs to learn about the bin. The few that must see deleted rows (the bin itself, and things
-- that would otherwise break a foreign key, like removing a stage) switch app.show_deleted on for their transaction.
-- A row-level security UPDATE cannot make a row invisible to the same session, so the delete runs with it on too.

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['leads', 'deals', 'contacts', 'companies', 'invoices'] LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ', t);
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS deleted_by UUID REFERENCES users(id) ON DELETE SET NULL', t);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I (tenant_id, deleted_at) WHERE deleted_at IS NOT NULL', t || '_in_bin', t);
    EXECUTE format($p$CREATE POLICY %I ON %I AS RESTRICTIVE FOR ALL
      USING (deleted_at IS NULL OR current_setting('app.show_deleted', true) = 'on') WITH CHECK (true)$p$, t || '_hide_deleted', t);
  END LOOP;
END $$;

-- A deleted lead or contact no longer counts as a duplicate: its match keys go with it and come back on restore.
CREATE OR REPLACE FUNCTION sync_point_keys() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  restored BOOLEAN := TG_OP = 'UPDATE' AND OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL;
BEGIN
  IF NEW.deleted_at IS NOT NULL THEN
    IF TG_TABLE_NAME = 'leads' THEN DELETE FROM lead_point_keys WHERE lead_id = NEW.id;
    ELSE DELETE FROM contact_point_keys WHERE contact_id = NEW.id; END IF;
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND NOT restored AND NEW.phones IS NOT DISTINCT FROM OLD.phones AND NEW.emails IS NOT DISTINCT FROM OLD.emails THEN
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

-- After 30 days in the bin a record is destroyed for good, in every company. The API runs this on a timer and when a bin is opened.
CREATE OR REPLACE FUNCTION crm_purge_recycle_bin() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  n integer := 0;
  c integer;
BEGIN
  DELETE FROM leads WHERE deleted_at < now() - interval '30 days';
  GET DIAGNOSTICS c = ROW_COUNT; n := n + c;
  DELETE FROM deals WHERE deleted_at < now() - interval '30 days';
  GET DIAGNOSTICS c = ROW_COUNT; n := n + c;
  DELETE FROM contacts WHERE deleted_at < now() - interval '30 days';
  GET DIAGNOSTICS c = ROW_COUNT; n := n + c;
  DELETE FROM companies WHERE deleted_at < now() - interval '30 days';
  GET DIAGNOSTICS c = ROW_COUNT; n := n + c;
  DELETE FROM invoices WHERE deleted_at < now() - interval '30 days';
  GET DIAGNOSTICS c = ROW_COUNT; n := n + c;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION crm_purge_recycle_bin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_purge_recycle_bin() TO crm_app;
