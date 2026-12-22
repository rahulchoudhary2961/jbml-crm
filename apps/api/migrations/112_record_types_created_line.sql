-- Custom record types (CRM-47), part 3. An item's "created" line carries no value: the timeline reads a created line's value as the
-- record's source ("Created (source: …)"), and an item has no source. Lines already written are cleared too.

CREATE OR REPLACE FUNCTION crm_history_item() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  f record;
  d custom_fields;
BEGIN
  IF current_setting('app.skip_history', true) = 'on' THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO crm_history (tenant_id, item_id, kind, user_id) VALUES (NEW.tenant_id, NEW.id, 'created', crm_uid());
    RETURN NULL;
  END IF;
  IF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL THEN
    INSERT INTO crm_history (tenant_id, item_id, kind, user_id) VALUES (NEW.tenant_id, NEW.id, 'restored', crm_uid());
    RETURN NULL;
  END IF;
  IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
    INSERT INTO crm_history (tenant_id, item_id, kind, user_id) VALUES (NEW.tenant_id, NEW.id, 'deleted', crm_uid());
    RETURN NULL;
  END IF;
  IF NEW.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    INSERT INTO crm_history (tenant_id, item_id, kind, old_value, new_value, user_id) VALUES (NEW.tenant_id, NEW.id, 'owner_change', OLD.owner_id::text, NEW.owner_id::text, crm_uid());
  END IF;
  IF NEW.stage_id IS DISTINCT FROM OLD.stage_id THEN
    INSERT INTO crm_history (tenant_id, item_id, kind, field, old_value, new_value, user_id)
    VALUES (NEW.tenant_id, NEW.id, 'status_change', 'Stage',
            (SELECT s.name FROM crm_record_type_stages s WHERE s.id = OLD.stage_id), (SELECT s.name FROM crm_record_type_stages s WHERE s.id = NEW.stage_id), crm_uid());
  END IF;
  FOR f IN
    SELECT k AS field, o AS old_value, n AS new_value FROM (VALUES
      ('Title', OLD.title, NEW.title),
      ('Visible to everyone', CASE WHEN OLD.visible_to_all THEN 'Yes' ELSE 'No' END, CASE WHEN NEW.visible_to_all THEN 'Yes' ELSE 'No' END),
      ('Amount', '₹' || to_char(OLD.amount_in_paise / 100.0, 'FM99,99,99,99,999.00'), '₹' || to_char(NEW.amount_in_paise / 100.0, 'FM99,99,99,99,999.00'))
    ) AS t(k, o, n) WHERE o IS DISTINCT FROM n
  LOOP
    INSERT INTO crm_history (tenant_id, item_id, kind, field, old_value, new_value, user_id) VALUES (NEW.tenant_id, NEW.id, 'field', f.field, left(f.old_value, 1000), left(f.new_value, 1000), crm_uid());
  END LOOP;
  IF NEW.custom IS DISTINCT FROM OLD.custom THEN
    FOR d IN
      SELECT cf.* FROM custom_fields cf
       WHERE cf.tenant_id = NEW.tenant_id AND cf.record_type_id = NEW.record_type_id
         AND (OLD.custom -> cf.code) IS DISTINCT FROM (NEW.custom -> cf.code)
       ORDER BY cf.position, cf.created_at
    LOOP
      IF d.visible_to IS NOT NULL OR d.type IN ('person', 'record') THEN
        INSERT INTO crm_history (tenant_id, item_id, kind, field, user_id) VALUES (NEW.tenant_id, NEW.id, 'field', left(d.label, 60), crm_uid());
      ELSE
        INSERT INTO crm_history (tenant_id, item_id, kind, field, old_value, new_value, user_id)
        VALUES (NEW.tenant_id, NEW.id, 'field', left(d.label, 60), crm_item_custom_text(d, OLD.custom -> d.code), crm_item_custom_text(d, NEW.custom -> d.code), crm_uid());
      END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END $$;

UPDATE crm_history SET new_value = NULL WHERE item_id IS NOT NULL AND kind = 'created';
