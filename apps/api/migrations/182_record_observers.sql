-- Observers and a discussion chat on every kind of record (CRM-25, ADM-05, COL-03), after Bitrix24's "Observers in CRM": contacts,
-- companies, deals, invoices and the company's own record types, besides leads (023). Quotes have none, as there.
--   * An observer may open the record, as long as a role of theirs reads that kind of record at all. Changing it still follows the
--     levels, unless a role has "edit as observer" (137), which now exists for every one of these kinds.
--   * Only someone who may change the record chooses who observes it, because that now decides who can open it.
--   * A record has at most one chat. Whoever is made an observer joins it; whoever stops being one leaves it.

CREATE TABLE crm_observers (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  record_type TEXT NOT NULL CHECK (record_type IN ('deal', 'contact', 'company', 'invoice', 'item')),
  record_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, user_id)
);
CREATE INDEX crm_observers_user ON crm_observers (tenant_id, user_id, record_type);
ALTER TABLE crm_observers ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_observers_tenant ON crm_observers FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, DELETE ON crm_observers TO crm_app;

ALTER TABLE crm_role_type_permissions DROP CONSTRAINT crm_role_type_permissions_action_check;
ALTER TABLE crm_role_type_permissions ADD CONSTRAINT crm_role_type_permissions_action_check
  CHECK (action IN ('read', 'add', 'edit', 'delete', 'export', 'import', 'move', 'automation', 'observer'));

-- ---- Row rules -----------------------------------------------------------------------------------------------------------------------

-- "May they at all?" (common/access.ts crmLevel): "edit as observer" opens this gate, to reach the records they observe.
CREATE OR REPLACE FUNCTION crm_level(p_entity text, p_action text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_level TEXT := crm_base_level(p_entity, p_action);
  v_best INTEGER;
BEGIN
  IF v_level = 'all' THEN RETURN v_level; END IF;
  v_best := crm_level_rank(v_level);
  IF p_entity = 'deal' THEN
    v_best := GREATEST(v_best, (SELECT max(crm_level_rank(l.level)) FROM crm_deal_levels(p_action) l));
  END IF;
  IF p_entity IN ('lead', 'deal', 'quote', 'invoice') AND p_action IN ('read', 'edit', 'delete', 'move') THEN
    v_best := GREATEST(v_best, (SELECT max(crm_level_rank(s.value)) FROM jsonb_each_text(crm_stage_levels(p_entity, p_action)) s));
  END IF;
  IF p_entity <> 'quote' AND p_action IN ('read', 'edit') AND crm_base_level(p_entity, 'observer') = 'all' THEN v_best := GREATEST(v_best, 1); END IF;
  RETURN crm_level_from_rank(v_best);
END $$;

-- The rules of 035, 110 and 138 stay as they are; each is taken from the table and gets the observers' way in beside it, so a rule written
-- there cannot get lost here. A contact's and a company's were asked through crm_level, which the switch above now lifts: crm_base_level is
-- the same answer without it.
DO $do$
DECLARE
  k RECORD;
  v_old TEXT;
  v_mine TEXT;
  v_may TEXT;
  v_action TEXT;
BEGIN
  FOR k IN SELECT * FROM (VALUES ('leads', 'lead'), ('deals', 'deal'), ('contacts', 'contact'), ('companies', 'company'), ('invoices', 'invoice'), ('crm_items', 'item')) AS x(tbl, kind) LOOP
    v_mine := CASE k.kind
      WHEN 'lead' THEN 'id IN (SELECT o.lead_id FROM lead_observers o WHERE o.user_id = crm_uid())'
      ELSE format('id IN (SELECT o.record_id FROM crm_observers o WHERE o.record_type = %L AND o.user_id = crm_uid())', k.kind) END;
    IF k.kind = 'invoice' THEN v_mine := 'invoice_type <> ''quote'' AND ' || v_mine; END IF;
    FOREACH v_action IN ARRAY ARRAY['read', 'edit'] LOOP
      SELECT qual INTO STRICT v_old FROM pg_policies WHERE schemaname = 'public' AND tablename = k.tbl AND policyname = k.tbl || '_scope_' || v_action;
      IF k.kind IN ('contact', 'company') THEN v_old := replace(v_old, 'crm_level(', 'crm_base_level('); END IF;
      v_may := CASE
        WHEN k.kind = 'item' AND v_action = 'read' THEN $q$record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('read') l WHERE l.level <> 'none' UNION SELECT l.record_type_id FROM crm_item_levels('observer') l WHERE l.level = 'all')$q$
        WHEN k.kind = 'item' THEN $q$record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('observer') l WHERE l.level = 'all')$q$
        WHEN v_action = 'read' THEN format($q$(SELECT crm_level(%L, 'read') <> 'none')$q$, k.kind)
        ELSE format($q$(SELECT crm_base_level(%L, 'observer') = 'all')$q$, k.kind) END;
      EXECUTE format('DROP POLICY %I ON %I', k.tbl || '_scope_' || v_action, k.tbl);
      EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR %s USING ((%s) OR CASE WHEN %s THEN %s ELSE false END)%s',
        k.tbl || '_scope_' || v_action, k.tbl, CASE v_action WHEN 'read' THEN 'SELECT' ELSE 'UPDATE' END, v_old, v_may, v_mine,
        CASE v_action WHEN 'edit' THEN ' WITH CHECK (true)' ELSE '' END);
    END LOOP;
  END LOOP;

  -- Product lines may be changed exactly when their deal or item may.
  FOR k IN SELECT policyname, cmd, COALESCE(qual, with_check) AS rule FROM pg_policies WHERE schemaname = 'public' AND tablename = 'record_products' AND policyname IN ('record_products_edit_ins', 'record_products_edit_upd', 'record_products_edit_del') LOOP
    v_old := format($q$(%s) OR CASE
      WHEN deal_id IS NOT NULL AND (SELECT crm_base_level('deal', 'observer') = 'all') THEN deal_id IN (SELECT o.record_id FROM crm_observers o WHERE o.record_type = 'deal' AND o.user_id = crm_uid())
      WHEN item_id IS NOT NULL THEN EXISTS (SELECT 1 FROM crm_items p JOIN crm_observers o ON o.record_id = p.id AND o.record_type = 'item' AND o.user_id = crm_uid()
        WHERE p.id = record_products.item_id AND p.record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('observer') l WHERE l.level = 'all'))
      ELSE false END$q$, k.rule);
    EXECUTE format('DROP POLICY %I ON record_products', k.policyname);
    EXECUTE format('CREATE POLICY %I ON record_products AS RESTRICTIVE FOR %s %s (%s)', k.policyname, k.cmd, CASE k.cmd WHEN 'INSERT' THEN 'WITH CHECK' ELSE 'USING' END, v_old);
  END LOOP;
END $do$;

-- ---- Who may choose the observers ----------------------------------------------------------------------------------------------------

-- Runs as the person, not as the database's owner: locking the row asks the table's own edit rule, so this can never differ from it.
DROP TRIGGER lead_observers_guard ON lead_observers;
DROP FUNCTION crm_guard_observer();
CREATE FUNCTION crm_guard_observer() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_kind TEXT := CASE WHEN TG_TABLE_NAME = 'lead_observers' THEN 'lead' ELSE to_jsonb(NEW) ->> 'record_type' END;
  v_id UUID := COALESCE(to_jsonb(NEW) ->> 'lead_id', to_jsonb(NEW) ->> 'record_id')::uuid;
  v_ok INTEGER;
BEGIN
  IF NULLIF(current_setting('app.user_id', true), '') IS NULL OR current_setting('app.system', true) = 'on' THEN RETURN NEW; END IF;
  CASE v_kind
    WHEN 'lead' THEN SELECT 1 INTO v_ok FROM leads WHERE id = v_id AND tenant_id = NEW.tenant_id FOR NO KEY UPDATE;
    WHEN 'deal' THEN SELECT 1 INTO v_ok FROM deals WHERE id = v_id AND tenant_id = NEW.tenant_id FOR NO KEY UPDATE;
    WHEN 'contact' THEN SELECT 1 INTO v_ok FROM contacts WHERE id = v_id AND tenant_id = NEW.tenant_id FOR NO KEY UPDATE;
    WHEN 'company' THEN SELECT 1 INTO v_ok FROM companies WHERE id = v_id AND tenant_id = NEW.tenant_id FOR NO KEY UPDATE;
    WHEN 'invoice' THEN SELECT 1 INTO v_ok FROM invoices WHERE id = v_id AND tenant_id = NEW.tenant_id AND invoice_type <> 'quote' FOR NO KEY UPDATE;
    ELSE SELECT 1 INTO v_ok FROM crm_items WHERE id = v_id AND tenant_id = NEW.tenant_id FOR NO KEY UPDATE;
  END CASE;
  IF v_ok IS NULL THEN
    RAISE EXCEPTION 'Your role does not let you change this %, so you cannot choose who observes it.', CASE v_kind WHEN 'item' THEN 'record' ELSE v_kind END USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lead_observers_guard BEFORE INSERT ON lead_observers FOR EACH ROW EXECUTE FUNCTION crm_guard_observer();
CREATE TRIGGER crm_observers_guard BEFORE INSERT ON crm_observers FOR EACH ROW EXECUTE FUNCTION crm_guard_observer();

-- ---- One chat for each record --------------------------------------------------------------------------------------------------------

ALTER TABLE chats ADD COLUMN record_type TEXT CHECK (record_type IN ('lead', 'deal', 'contact', 'company', 'invoice', 'item'));
ALTER TABLE chats ADD COLUMN record_id UUID;
ALTER TABLE chats ADD CONSTRAINT chats_record_check CHECK ((record_type IS NULL) = (record_id IS NULL) AND (record_id IS NULL OR kind = 'group'));
CREATE UNIQUE INDEX chats_record ON chats (tenant_id, record_id) WHERE record_id IS NOT NULL;
-- Someone added without the history sees only what is written from then on.
ALTER TABLE chat_members ADD COLUMN history_from TIMESTAMPTZ;

CREATE FUNCTION chat_visible_from(p_chat_id uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(m.history_from, '-infinity') FROM chat_members m
   WHERE m.chat_id = p_chat_id
     AND m.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
     AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
$$;
REVOKE ALL ON FUNCTION chat_visible_from(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION chat_visible_from(uuid) TO crm_app;
-- For no member there is no row, so nothing is seen: the same as is_chat_member, asked once per chat.
CREATE POLICY messages_history ON messages AS RESTRICTIVE FOR SELECT USING (created_at >= chat_visible_from(chat_id));

-- The chat of a record the person can see, if there is one. They may not be in it, and chats show themselves to members only.
CREATE FUNCTION crm_record_chat(p_type text, p_id uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT (CASE p_type
    WHEN 'lead' THEN EXISTS (SELECT 1 FROM leads WHERE id = p_id)
    WHEN 'deal' THEN EXISTS (SELECT 1 FROM deals WHERE id = p_id)
    WHEN 'contact' THEN EXISTS (SELECT 1 FROM contacts WHERE id = p_id)
    WHEN 'company' THEN EXISTS (SELECT 1 FROM companies WHERE id = p_id)
    WHEN 'invoice' THEN EXISTS (SELECT 1 FROM invoices WHERE id = p_id AND invoice_type <> 'quote')
    WHEN 'item' THEN EXISTS (SELECT 1 FROM crm_items WHERE id = p_id)
    ELSE false END) THEN RETURN NULL; END IF;
  RETURN crm_record_chat_id(p_id);
END $$;
CREATE FUNCTION crm_record_chat_id(p_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT id FROM chats WHERE record_id = p_id AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

-- Puts the person who asks into the chat of a record they can see. crm_record_chat answers only for such a record.
CREATE FUNCTION crm_join_record_chat(p_type text, p_id uuid) RETURNS uuid
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_chat UUID := crm_record_chat(p_type, p_id);
BEGIN
  IF v_chat IS NOT NULL THEN PERFORM crm_add_to_chat(v_chat, crm_uid(), p_id); END IF;
  RETURN v_chat;
END $$;
CREATE FUNCTION crm_add_to_chat(p_chat uuid, p_user uuid, p_record uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO chat_members (tenant_id, chat_id, user_id)
  SELECT c.tenant_id, c.id, p_user FROM chats c
   WHERE c.id = p_chat AND c.record_id = p_record AND c.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
     AND p_user = NULLIF(current_setting('app.user_id', true), '')::uuid
  ON CONFLICT DO NOTHING
$$;

-- The list of observers leads, the chat follows, whichever screen, bulk action, rule or merge changed it. The responsible person stays.
CREATE FUNCTION crm_observer_chat() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r JSONB := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  v_id UUID := COALESCE(r ->> 'lead_id', r ->> 'record_id')::uuid;
  v_user UUID := (r ->> 'user_id')::uuid;
  v_chat UUID;
  v_owner UUID;
BEGIN
  SELECT id INTO v_chat FROM chats WHERE record_id = v_id AND tenant_id = (r ->> 'tenant_id')::uuid;
  IF v_chat IS NULL THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO chat_members (tenant_id, chat_id, user_id) VALUES ((r ->> 'tenant_id')::uuid, v_chat, v_user) ON CONFLICT DO NOTHING;
  ELSE
    SELECT COALESCE((SELECT owner_id FROM leads WHERE id = v_id), (SELECT owner_id FROM deals WHERE id = v_id), (SELECT owner_id FROM contacts WHERE id = v_id),
                    (SELECT owner_id FROM companies WHERE id = v_id), (SELECT owner_id FROM invoices WHERE id = v_id), (SELECT owner_id FROM crm_items WHERE id = v_id)) INTO v_owner;
    DELETE FROM chat_members WHERE chat_id = v_chat AND user_id = v_user AND user_id IS DISTINCT FROM v_owner;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER lead_observers_chat AFTER INSERT OR DELETE ON lead_observers FOR EACH ROW EXECUTE FUNCTION crm_observer_chat();
CREATE TRIGGER crm_observers_chat AFTER INSERT OR DELETE ON crm_observers FOR EACH ROW EXECUTE FUNCTION crm_observer_chat();

-- A record deleted for good takes its observers along. Its chat stays, as an ordinary group chat of the people who wrote in it.
CREATE FUNCTION crm_forget_observers() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE chats SET record_type = NULL, record_id = NULL WHERE record_id = OLD.id AND tenant_id = OLD.tenant_id;
  DELETE FROM crm_observers WHERE record_id = OLD.id AND tenant_id = OLD.tenant_id;
  RETURN NULL;
END $$;
CREATE TRIGGER leads_forget_observers AFTER DELETE ON leads FOR EACH ROW EXECUTE FUNCTION crm_forget_observers();
CREATE TRIGGER deals_forget_observers AFTER DELETE ON deals FOR EACH ROW EXECUTE FUNCTION crm_forget_observers();
CREATE TRIGGER contacts_forget_observers AFTER DELETE ON contacts FOR EACH ROW EXECUTE FUNCTION crm_forget_observers();
CREATE TRIGGER companies_forget_observers AFTER DELETE ON companies FOR EACH ROW EXECUTE FUNCTION crm_forget_observers();
CREATE TRIGGER invoices_forget_observers AFTER DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION crm_forget_observers();
CREATE TRIGGER crm_items_forget_observers AFTER DELETE ON crm_items FOR EACH ROW EXECUTE FUNCTION crm_forget_observers();

REVOKE ALL ON FUNCTION crm_observer_chat(), crm_forget_observers(), crm_guard_observer(), crm_record_chat(text, uuid), crm_record_chat_id(uuid), crm_join_record_chat(text, uuid), crm_add_to_chat(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_guard_observer(), crm_record_chat(text, uuid), crm_record_chat_id(uuid), crm_join_record_chat(text, uuid), crm_add_to_chat(uuid, uuid, uuid) TO crm_app;
