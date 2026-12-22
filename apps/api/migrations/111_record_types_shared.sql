-- Custom record types (CRM-47), part 2: items join the shared record machinery. Each change keeps the existing records working as
-- before; items are added as one more kind of parent.
--
--   custom_fields, form_layouts, saved_views  entity 'type:<record type id>' (plus record_type_id, so deleting a type cleans up)
--   crm_history       item_id (timeline lines), with triggers on crm_items for created, field, stage, owner, deleted and restored
--   crm_activities    item_id (activities), reminders link to the item, open activities follow the owner, auto-complete on stage
--   record_products   item_id (product lines), changed only by someone who may edit the item
--   recycle bin       crm_purge_recycle_bin() also destroys items 30 days after they were binned

-- ---------------------------------------------------------------- custom fields, form layouts, saved views
ALTER TABLE custom_fields DROP CONSTRAINT custom_fields_entity_check;
ALTER TABLE custom_fields ADD CONSTRAINT custom_fields_entity_check
  CHECK (entity IN ('lead', 'deal', 'contact', 'company', 'quote', 'invoice') OR entity ~ '^type:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
ALTER TABLE form_layouts DROP CONSTRAINT form_layouts_entity_check;
ALTER TABLE form_layouts ADD CONSTRAINT form_layouts_entity_check
  CHECK (entity IN ('lead', 'deal', 'contact', 'company') OR entity ~ '^type:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
ALTER TABLE saved_views DROP CONSTRAINT saved_views_entity_check;
ALTER TABLE saved_views ADD CONSTRAINT saved_views_entity_check
  CHECK (entity IN ('leads', 'deals', 'contacts', 'companies', 'quotes', 'invoices') OR entity ~ '^type:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');

ALTER TABLE custom_fields ADD COLUMN record_type_id UUID REFERENCES crm_record_types(id) ON DELETE CASCADE;
ALTER TABLE form_layouts ADD COLUMN record_type_id UUID REFERENCES crm_record_types(id) ON DELETE CASCADE;
ALTER TABLE saved_views ADD COLUMN record_type_id UUID REFERENCES crm_record_types(id) ON DELETE CASCADE;

-- The type is taken from the entity, and must be one of the row's own company (row security hides other companies' types).
CREATE OR REPLACE FUNCTION crm_entity_record_type() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.entity LIKE 'type:%' THEN
    NEW.record_type_id := substr(NEW.entity, 6)::uuid;
    IF NOT EXISTS (SELECT 1 FROM crm_record_types t WHERE t.id = NEW.record_type_id AND t.tenant_id = NEW.tenant_id) THEN
      RAISE EXCEPTION 'That record type does not exist' USING ERRCODE = '23503';
    END IF;
  ELSE
    NEW.record_type_id := NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER custom_fields_record_type BEFORE INSERT OR UPDATE OF entity ON custom_fields FOR EACH ROW EXECUTE FUNCTION crm_entity_record_type();
CREATE TRIGGER form_layouts_record_type BEFORE INSERT OR UPDATE OF entity ON form_layouts FOR EACH ROW EXECUTE FUNCTION crm_entity_record_type();
CREATE TRIGGER saved_views_record_type BEFORE INSERT OR UPDATE OF entity ON saved_views FOR EACH ROW EXECUTE FUNCTION crm_entity_record_type();

-- ---------------------------------------------------------------- timeline (crm_history)
ALTER TABLE crm_history ADD COLUMN item_id UUID REFERENCES crm_items(id) ON DELETE CASCADE;
ALTER TABLE crm_history DROP CONSTRAINT crm_history_check;
ALTER TABLE crm_history ADD CONSTRAINT crm_history_parent_check CHECK (num_nonnulls(contact_id, company_id, invoice_id, item_id) = 1);
CREATE INDEX crm_history_item ON crm_history (item_id, created_at DESC, id) WHERE item_id IS NOT NULL;

DROP POLICY crm_history_parent ON crm_history;
CREATE POLICY crm_history_parent ON crm_history AS RESTRICTIVE FOR ALL
  USING (
    CASE
      WHEN item_id IS NOT NULL THEN EXISTS (SELECT 1 FROM crm_items p WHERE p.id = item_id)
      WHEN contact_id IS NOT NULL THEN EXISTS (SELECT 1 FROM contacts p WHERE p.id = contact_id)
      WHEN company_id IS NOT NULL THEN EXISTS (SELECT 1 FROM companies p WHERE p.id = company_id)
      ELSE EXISTS (SELECT 1 FROM invoices p WHERE p.id = invoice_id)
    END)
  WITH CHECK (
    CASE
      WHEN item_id IS NOT NULL THEN EXISTS (SELECT 1 FROM crm_items p WHERE p.id = item_id)
      WHEN contact_id IS NOT NULL THEN EXISTS (SELECT 1 FROM contacts p WHERE p.id = contact_id)
      WHEN company_id IS NOT NULL THEN EXISTS (SELECT 1 FROM companies p WHERE p.id = company_id)
      ELSE EXISTS (SELECT 1 FROM invoices p WHERE p.id = invoice_id)
    END);

-- A custom value as a line of history reads it: choices by their names, money in rupees, yes or no. People and linked records are
-- written as "changed" with no value, and so is any field limited to some people, so the timeline never shows a value a reader of the
-- item may not see.
CREATE OR REPLACE FUNCTION crm_item_custom_text(p_field custom_fields, p_value JSONB) RETURNS TEXT
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_value IS NULL OR p_value = 'null'::jsonb THEN NULL
    WHEN p_field.type = 'list' THEN COALESCE((SELECT o ->> 'label' FROM jsonb_array_elements(p_field.options) o WHERE o ->> 'code' = p_value #>> '{}'), p_value #>> '{}')
    WHEN p_field.type = 'multilist' AND jsonb_typeof(p_value) = 'array' THEN
      (SELECT string_agg(COALESCE((SELECT o ->> 'label' FROM jsonb_array_elements(p_field.options) o WHERE o ->> 'code' = e), e), ', ') FROM jsonb_array_elements_text(p_value) e)
    WHEN p_field.type = 'money' THEN '₹' || to_char((p_value #>> '{}')::numeric / 100.0, 'FM99,99,99,99,999.00')
    WHEN p_field.type = 'boolean' THEN CASE WHEN (p_value #>> '{}')::boolean THEN 'Yes' ELSE 'No' END
    ELSE left(p_value #>> '{}', 1000)
  END
$$;

CREATE OR REPLACE FUNCTION crm_history_item() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  f record;
  d custom_fields;
BEGIN
  IF current_setting('app.skip_history', true) = 'on' THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO crm_history (tenant_id, item_id, kind, new_value, user_id)
    VALUES (NEW.tenant_id, NEW.id, 'created', (SELECT s.name FROM crm_record_type_stages s WHERE s.id = NEW.stage_id), crm_uid());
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
REVOKE ALL ON FUNCTION crm_history_item() FROM PUBLIC;
CREATE TRIGGER crm_items_history AFTER INSERT OR UPDATE ON crm_items FOR EACH ROW EXECUTE FUNCTION crm_history_item();

-- ---------------------------------------------------------------- activities (crm_activities)
ALTER TABLE crm_activities ADD COLUMN item_id UUID REFERENCES crm_items(id) ON DELETE CASCADE;
ALTER TABLE crm_activities DROP CONSTRAINT crm_activities_check;
ALTER TABLE crm_activities ADD CONSTRAINT crm_activities_parent_check CHECK (num_nonnulls(lead_id, deal_id, contact_id, company_id, invoice_id, item_id) = 1);
CREATE INDEX crm_activities_item ON crm_activities (item_id) WHERE item_id IS NOT NULL;

DROP POLICY crm_activities_parent ON crm_activities;
CREATE POLICY crm_activities_parent ON crm_activities AS RESTRICTIVE FOR ALL
  USING (
    CASE
      WHEN item_id IS NOT NULL THEN EXISTS (SELECT 1 FROM crm_items p WHERE p.id = item_id)
      WHEN lead_id IS NOT NULL THEN EXISTS (SELECT 1 FROM leads p WHERE p.id = lead_id)
      WHEN deal_id IS NOT NULL THEN EXISTS (SELECT 1 FROM deals p WHERE p.id = deal_id)
      WHEN contact_id IS NOT NULL THEN EXISTS (SELECT 1 FROM contacts p WHERE p.id = contact_id)
      WHEN company_id IS NOT NULL THEN EXISTS (SELECT 1 FROM companies p WHERE p.id = company_id)
      ELSE EXISTS (SELECT 1 FROM invoices p WHERE p.id = invoice_id)
    END)
  WITH CHECK (
    CASE
      WHEN item_id IS NOT NULL THEN EXISTS (SELECT 1 FROM crm_items p WHERE p.id = item_id)
      WHEN lead_id IS NOT NULL THEN EXISTS (SELECT 1 FROM leads p WHERE p.id = lead_id)
      WHEN deal_id IS NOT NULL THEN EXISTS (SELECT 1 FROM deals p WHERE p.id = deal_id)
      WHEN contact_id IS NOT NULL THEN EXISTS (SELECT 1 FROM contacts p WHERE p.id = contact_id)
      WHEN company_id IS NOT NULL THEN EXISTS (SELECT 1 FROM companies p WHERE p.id = company_id)
      ELSE EXISTS (SELECT 1 FROM invoices p WHERE p.id = invoice_id)
    END);

-- The reminder sweep (040), with items: the link opens the item, and nothing is sent for an item in the bin.
CREATE OR REPLACE FUNCTION crm_send_due_reminders() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  n integer;
BEGIN
  WITH due AS (
    SELECT r.id FROM crm_activity_reminders r
     WHERE r.sent_at IS NULL AND r.remind_at <= now()
     ORDER BY r.remind_at LIMIT 500 FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE crm_activity_reminders r SET sent_at = now() FROM due WHERE r.id = due.id
    RETURNING r.activity_id, r.remind_at
  ), sent AS (
    INSERT INTO notifications (tenant_id, user_id, actor_id, type, title, link)
    SELECT a.tenant_id, a.responsible_id, NULL, 'activity_reminder',
           left('Reminder: ' || a.subject || ' (due ' || to_char(a.deadline AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY, HH24:MI') || ')', 300),
           CASE WHEN a.lead_id IS NOT NULL THEN '/leads?open=' || a.lead_id
                WHEN a.deal_id IS NOT NULL THEN '/deals/' || a.deal_id
                WHEN a.contact_id IS NOT NULL THEN '/contacts?open=' || a.contact_id
                WHEN a.company_id IS NOT NULL THEN '/contacts?company=' || a.company_id
                WHEN a.item_id IS NOT NULL THEN '/records/item/' || a.item_id
                ELSE '/invoices' END
      FROM claimed c JOIN crm_activities a ON a.id = c.activity_id
     WHERE a.completed_at IS NULL AND a.deadline IS NOT NULL AND c.remind_at > now() - interval '7 days'
       AND EXISTS (SELECT 1 FROM memberships m WHERE m.tenant_id = a.tenant_id AND m.user_id = a.responsible_id AND m.status = 'active')
       AND (a.lead_id IS NULL OR EXISTS (SELECT 1 FROM leads p WHERE p.id = a.lead_id AND p.deleted_at IS NULL))
       AND (a.deal_id IS NULL OR EXISTS (SELECT 1 FROM deals p WHERE p.id = a.deal_id AND p.deleted_at IS NULL))
       AND (a.contact_id IS NULL OR EXISTS (SELECT 1 FROM contacts p WHERE p.id = a.contact_id AND p.deleted_at IS NULL))
       AND (a.company_id IS NULL OR EXISTS (SELECT 1 FROM companies p WHERE p.id = a.company_id AND p.deleted_at IS NULL))
       AND (a.invoice_id IS NULL OR EXISTS (SELECT 1 FROM invoices p WHERE p.id = a.invoice_id AND p.deleted_at IS NULL))
       AND (a.item_id IS NULL OR EXISTS (SELECT 1 FROM crm_items p WHERE p.id = a.item_id AND p.deleted_at IS NULL))
    RETURNING 1
  )
  SELECT count(*) INTO n FROM sent;
  RETURN n;
END;
$$;

-- Open activities that were with the old owner move to the new one (041's function, which takes the column name).
CREATE TRIGGER crm_items_activities_follow_owner AFTER UPDATE OF owner_id ON crm_items
  FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id) EXECUTE FUNCTION crm_activities_follow_owner('item_id');

-- "Complete automatically when the stage changes", for items (040's function is for leads and deals only).
CREATE OR REPLACE FUNCTION crm_item_complete_on_stage_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  WITH done AS (
    UPDATE crm_activities SET completed_at = now(), completed_by = crm_uid(), updated_at = now()
     WHERE item_id = NEW.id AND completed_at IS NULL AND auto_complete AND kind <> 'incoming'
     RETURNING tenant_id, subject
  )
  INSERT INTO crm_history (tenant_id, item_id, kind, body, user_id)
  SELECT tenant_id, NEW.id, 'activity', 'Completed automatically because the stage changed: ' || subject, crm_uid() FROM done;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION crm_item_complete_on_stage_change() FROM PUBLIC;
CREATE TRIGGER crm_items_complete_activities AFTER UPDATE OF stage_id ON crm_items
  FOR EACH ROW WHEN (OLD.stage_id IS DISTINCT FROM NEW.stage_id) EXECUTE FUNCTION crm_item_complete_on_stage_change();

-- ---------------------------------------------------------------- product lines (record_products)
ALTER TABLE record_products ADD COLUMN item_id UUID REFERENCES crm_items(id) ON DELETE CASCADE;
ALTER TABLE record_products DROP CONSTRAINT record_products_check;
ALTER TABLE record_products ADD CONSTRAINT record_products_parent_check CHECK (num_nonnulls(lead_id, deal_id, item_id) = 1);
CREATE INDEX record_products_item ON record_products (item_id, position) WHERE item_id IS NOT NULL;

DROP POLICY record_products_parent ON record_products;
DROP POLICY record_products_edit_ins ON record_products;
DROP POLICY record_products_edit_upd ON record_products;
DROP POLICY record_products_edit_del ON record_products;
CREATE POLICY record_products_parent ON record_products AS RESTRICTIVE FOR ALL
  USING (CASE WHEN item_id IS NOT NULL THEN EXISTS (SELECT 1 FROM crm_items p WHERE p.id = item_id)
              WHEN lead_id IS NOT NULL THEN EXISTS (SELECT 1 FROM leads p WHERE p.id = lead_id)
              ELSE EXISTS (SELECT 1 FROM deals p WHERE p.id = deal_id) END)
  WITH CHECK (CASE WHEN item_id IS NOT NULL THEN EXISTS (SELECT 1 FROM crm_items p WHERE p.id = item_id)
                   WHEN lead_id IS NOT NULL THEN EXISTS (SELECT 1 FROM leads p WHERE p.id = lead_id)
                   ELSE EXISTS (SELECT 1 FROM deals p WHERE p.id = deal_id) END);
-- Changed only by someone who may edit the parent (the same rule as the parent's own edit policy). The lead and deal branches are 075's.
DO $$
DECLARE
  rule TEXT := $r$
    CASE WHEN item_id IS NOT NULL THEN EXISTS (
           SELECT 1 FROM crm_items p WHERE p.id = item_id AND
             CASE WHEN p.record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('edit') l WHERE l.level = 'all') THEN true
                  WHEN p.record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('edit') l WHERE l.level = 'shared') THEN (p.owner_id = crm_uid() OR p.visible_to_all)
                  WHEN p.record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('edit') l WHERE l.level = 'own') THEN COALESCE(p.owner_id = crm_uid(), false)
                  ELSE false END)
         WHEN lead_id IS NOT NULL THEN EXISTS (
           SELECT 1 FROM leads p WHERE p.id = lead_id AND
             CASE (SELECT crm_level('lead', 'edit')) WHEN 'all' THEN true WHEN 'shared' THEN (p.owner_id = crm_uid() OR p.visible_to_all)
                  WHEN 'own' THEN COALESCE(p.owner_id = crm_uid(), false) ELSE false END)
         ELSE EXISTS (
           SELECT 1 FROM deals p WHERE p.id = deal_id AND
             CASE WHEN p.pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'all') THEN true
                  WHEN p.pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'shared') THEN (p.owner_id = crm_uid() OR p.visible_to_all)
                  WHEN p.pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'own') THEN COALESCE(p.owner_id = crm_uid(), false)
                  ELSE false END) END$r$;
BEGIN
  EXECUTE format('CREATE POLICY record_products_edit_ins ON record_products AS RESTRICTIVE FOR INSERT WITH CHECK (%s)', rule);
  EXECUTE format('CREATE POLICY record_products_edit_upd ON record_products AS RESTRICTIVE FOR UPDATE USING (%s)', rule);
  EXECUTE format('CREATE POLICY record_products_edit_del ON record_products AS RESTRICTIVE FOR DELETE USING (%s)', rule);
END $$;

-- ---------------------------------------------------------------- recycle bin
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
  DELETE FROM crm_items WHERE deleted_at < now() - interval '30 days';
  GET DIAGNOSTICS c = ROW_COUNT; n := n + c;
  RETURN n;
END;
$$;
