-- The role switches the plan promised (ADM-05), part two: the row rules and guards that make the switches of 137 count, for every screen,
-- list, count, board, report, export, bulk action and API call alike.

-- ---- Leads, deals, quotes and invoices: read, edit and delete, stage by stage ----------------------------------------------------------
-- The same rule for the three actions, and for product lines (which may be changed exactly when their lead or deal may): so they are written
-- from one text. canEditSql in the API's common/access.ts says the edit rule again, to show which rows a list lets a person change.

DO $do$
DECLARE
  -- What a level reaches: %1$s the level, %2$s the table's alias.
  c_reach CONSTANT TEXT := $q$CASE %1$s
    WHEN 'all' THEN true
    WHEN 'shared' THEN (%2$sowner_id = crm_uid() OR %2$svisible_to_all)
    WHEN 'own' THEN %2$sowner_id = crm_uid()
    ELSE false END$q$;
  -- The level that holds for a row: %1$s the action, %2$s the table's alias. The stage's, if a role has a rule for it, else the general one.
  c_lead CONSTANT TEXT := $q$COALESCE((SELECT crm_stage_levels('lead', '%1$s')) ->> %2$sstatus, (SELECT crm_base_level('lead', '%1$s')))$q$;
  c_deal CONSTANT TEXT := $q$COALESCE(
      CASE WHEN (SELECT crm_stage_levels('deal', '%1$s')) IS NOT NULL
           THEN (SELECT crm_stage_levels('deal', '%1$s')) ->> crm_deal_stage_key(%2$sstatus, %2$sstage_id, %2$spipeline_id) END,
      CASE WHEN %2$spipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('%1$s') l WHERE l.level = 'all') THEN 'all'
           WHEN %2$spipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('%1$s') l WHERE l.level = 'shared') THEN 'shared'
           WHEN %2$spipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('%1$s') l WHERE l.level = 'own') THEN 'own'
           ELSE 'none' END)$q$;
  c_document CONSTANT TEXT := $q$COALESCE(
      CASE WHEN (SELECT crm_stage_levels('document', '%1$s')) IS NOT NULL THEN (SELECT crm_stage_levels('document', '%1$s')) ->> %2$sstage_id::text END,
      CASE WHEN %2$sinvoice_type = 'quote' THEN (SELECT crm_base_level('quote', '%1$s')) ELSE (SELECT crm_base_level('invoice', '%1$s')) END)$q$;
  -- A role may let the people who follow a lead see and change it, whatever its levels say.
  c_observer CONSTANT TEXT := $q$CASE WHEN (SELECT crm_base_level('lead', 'observer') = 'all')
    THEN %1$sid IN (SELECT o.lead_id FROM lead_observers o WHERE o.user_id = crm_uid()) ELSE false END$q$;
  v_action TEXT;
  v_rule TEXT;
  v_line TEXT;
BEGIN
  FOREACH v_action IN ARRAY ARRAY['read', 'edit', 'delete'] LOOP
    -- Leads.
    v_rule := format(c_reach, format(c_lead, v_action, ''), '');
    IF v_action <> 'delete' THEN v_rule := v_rule || ' OR ' || format(c_observer, ''); END IF;
    EXECUTE format('DROP POLICY IF EXISTS leads_scope_%s ON leads', v_action);
    EXECUTE format('CREATE POLICY leads_scope_%s ON leads AS RESTRICTIVE FOR %s USING (%s)%s', v_action,
      CASE v_action WHEN 'read' THEN 'SELECT' WHEN 'edit' THEN 'UPDATE' ELSE 'DELETE' END, v_rule, CASE v_action WHEN 'edit' THEN ' WITH CHECK (true)' ELSE '' END);
    -- Deals.
    v_rule := format(c_reach, format(c_deal, v_action, ''), '');
    EXECUTE format('DROP POLICY IF EXISTS deals_scope_%s ON deals', v_action);
    EXECUTE format('CREATE POLICY deals_scope_%s ON deals AS RESTRICTIVE FOR %s USING (%s)%s', v_action,
      CASE v_action WHEN 'read' THEN 'SELECT' WHEN 'edit' THEN 'UPDATE' ELSE 'DELETE' END, v_rule, CASE v_action WHEN 'edit' THEN ' WITH CHECK (true)' ELSE '' END);
    -- Quotes and invoices.
    v_rule := format(c_reach, format(c_document, v_action, ''), '');
    EXECUTE format('DROP POLICY IF EXISTS invoices_scope_%s ON invoices', v_action);
    EXECUTE format('CREATE POLICY invoices_scope_%s ON invoices AS RESTRICTIVE FOR %s USING (%s)%s', v_action,
      CASE v_action WHEN 'read' THEN 'SELECT' WHEN 'edit' THEN 'UPDATE' ELSE 'DELETE' END, v_rule, CASE v_action WHEN 'edit' THEN ' WITH CHECK (true)' ELSE '' END);
  END LOOP;

  -- Product lines (075, 111): the edit rule of the lead, the deal or the item they are on. An item's is as it was.
  v_line := format($q$CASE
    WHEN item_id IS NOT NULL THEN EXISTS (SELECT 1 FROM crm_items p WHERE p.id = record_products.item_id AND
      CASE WHEN p.record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('edit') l WHERE l.level = 'all') THEN true
           WHEN p.record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('edit') l WHERE l.level = 'shared') THEN (p.owner_id = crm_uid() OR p.visible_to_all)
           WHEN p.record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('edit') l WHERE l.level = 'own') THEN COALESCE(p.owner_id = crm_uid(), false)
           ELSE false END)
    WHEN lead_id IS NOT NULL THEN EXISTS (SELECT 1 FROM leads p WHERE p.id = record_products.lead_id AND (%s OR %s))
    ELSE EXISTS (SELECT 1 FROM deals p WHERE p.id = record_products.deal_id AND %s) END$q$,
    format(c_reach, format(c_lead, 'edit', 'p.'), 'p.'), format(c_observer, 'p.'), format(c_reach, format(c_deal, 'edit', 'p.'), 'p.'));
  EXECUTE 'DROP POLICY IF EXISTS record_products_edit_ins ON record_products';
  EXECUTE 'DROP POLICY IF EXISTS record_products_edit_upd ON record_products';
  EXECUTE 'DROP POLICY IF EXISTS record_products_edit_del ON record_products';
  EXECUTE format('CREATE POLICY record_products_edit_ins ON record_products AS RESTRICTIVE FOR INSERT WITH CHECK (%s)', v_line);
  EXECUTE format('CREATE POLICY record_products_edit_upd ON record_products AS RESTRICTIVE FOR UPDATE USING (%s)', v_line);
  EXECUTE format('CREATE POLICY record_products_edit_del ON record_products AS RESTRICTIVE FOR DELETE USING (%s)', v_line);
END $do$;

-- Moving a record to the recycle bin is an UPDATE, so its delete level is checked here (037, 052), now at the record's stage.
CREATE OR REPLACE FUNCTION crm_guard_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_level TEXT;
  v_ok BOOLEAN;
BEGIN
  IF NEW.deleted_at IS NULL OR OLD.deleted_at IS NOT NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'leads' THEN
    v_level := COALESCE(crm_stage_levels('lead', 'delete') ->> OLD.status, crm_base_level('lead', 'delete'));
  ELSIF TG_TABLE_NAME = 'deals' THEN
    v_level := COALESCE(crm_stage_levels('deal', 'delete') ->> crm_deal_stage_key(OLD.status, OLD.stage_id, OLD.pipeline_id),
                        (SELECT l.level FROM crm_deal_levels('delete') l WHERE l.pipeline_id = OLD.pipeline_id));
  ELSIF TG_TABLE_NAME = 'contacts' THEN
    v_level := crm_base_level('contact', 'delete');
  ELSIF TG_TABLE_NAME = 'companies' THEN
    v_level := crm_base_level('company', 'delete');
  ELSE
    v_level := COALESCE(crm_stage_levels('document', 'delete') ->> OLD.stage_id::text,
                        crm_base_level(CASE WHEN OLD.invoice_type = 'quote' THEN 'quote' ELSE 'invoice' END, 'delete'));
  END IF;
  v_ok := CASE v_level
    WHEN 'all' THEN true
    WHEN 'shared' THEN OLD.owner_id = crm_uid() OR OLD.visible_to_all
    WHEN 'own' THEN OLD.owner_id = crm_uid()
    ELSE false END;
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'You do not have permission to delete this' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

-- ---- Move to stage -------------------------------------------------------------------------------------------------------------------

-- Refuses a move to another stage that the person's roles do not allow, whichever screen, bulk action, import or API call makes it.
-- It judges people. Work that is not a person's own choice passes: the system's (timers, web forms, removing a stage in the settings),
-- a rule's or a workflow's (app.chain: the company set it up to move records, whoever it acts as), and what follows from other work
-- (an invoice paid by its payments, a quote accepted by the invoice made from it).
-- A person's change is often written company-wide, because it can take the record out of their reach; app.for_person marks those
-- (withCompanyWide in the API's common/access.ts), so they are judged like any other.
-- Fires last ("zz"): by then a quote's or an invoice's stage and status have been brought in line (invoices_stage_sync).
CREATE OR REPLACE FUNCTION crm_guard_move() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_adding BOOLEAN := TG_OP = 'INSERT';
  v_role TEXT;
  v_roles UUID[];
  v_entity TEXT;
  v_from TEXT;
  v_to TEXT;
  v_from_group UUID;
  v_to_group UUID;
  v_owner UUID;
  v_visible BOOLEAN;
  v_level TEXT;
  v_what TEXT;
  v_stage TEXT;
  v_first BOOLEAN;
BEGIN
  IF v_user IS NULL OR COALESCE(current_setting('app.chain', true), '') <> ''
     OR (current_setting('app.system', true) = 'on' AND COALESCE(current_setting('app.for_person', true), '') <> 'on') THEN
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'leads' THEN
    v_entity := 'lead';
    v_what := NEW.name;
    v_to := NEW.status;
    IF NOT v_adding THEN v_from := OLD.status; END IF;
  ELSIF TG_TABLE_NAME = 'deals' THEN
    v_entity := 'deal';
    v_what := NEW.name;
    v_to := crm_deal_stage_key(NEW.status, NEW.stage_id, NEW.pipeline_id);
    v_to_group := NEW.pipeline_id;
    IF NOT v_adding THEN
      v_from := crm_deal_stage_key(OLD.status, OLD.stage_id, OLD.pipeline_id);
      v_from_group := OLD.pipeline_id;
    END IF;
  ELSIF TG_TABLE_NAME = 'crm_items' THEN
    v_entity := 'item';
    v_what := NEW.title;
    v_to := NEW.stage_id::text;
    v_to_group := NEW.record_type_id;
    IF NOT v_adding THEN
      v_from := OLD.stage_id::text;
      v_from_group := OLD.record_type_id;
    END IF;
  ELSE
    v_entity := CASE WHEN NEW.invoice_type = 'quote' THEN 'quote' ELSE 'invoice' END;
    v_what := NEW.invoice_number;
    v_to := NEW.stage_id::text;
    IF NOT v_adding THEN
      v_from := OLD.stage_id::text;
      IF NEW.status = 'paid' AND NEW.payment_status = 'paid' AND OLD.payment_status IS DISTINCT FROM 'paid' THEN RETURN NEW; END IF;
      IF v_entity = 'quote' AND NEW.status = 'accepted' AND EXISTS (SELECT 1 FROM invoices i WHERE i.source_quote_id = NEW.id AND i.status <> 'cancelled') THEN RETURN NEW; END IF;
    END IF;
  END IF;

  IF v_adding THEN
    -- Adding follows the "add" right. Only a rule about moving into one stage also stops a new record from being put straight into it,
    -- and never into the stage where records of that kind start.
    IF NOT EXISTS (SELECT 1 FROM crm_role_stage_permissions s WHERE s.tenant_id = NEW.tenant_id AND s.entity = v_entity AND s.stage = v_to AND s.action = 'enter') THEN RETURN NEW; END IF;
    v_first := CASE v_entity
      WHEN 'lead' THEN v_to = 'new'
      WHEN 'deal' THEN v_to = (SELECT s.id::text FROM pipeline_stages s WHERE s.pipeline_id = v_to_group ORDER BY s.position LIMIT 1)
      ELSE EXISTS (SELECT 1 FROM document_stages s WHERE s.id::text = v_to AND s.code = 'draft') END;
    IF v_first THEN RETURN NEW; END IF;
    v_owner := NEW.owner_id;
    v_visible := NEW.visible_to_all;
  ELSE
    IF v_from IS NOT DISTINCT FROM v_to THEN RETURN NEW; END IF;
    v_owner := OLD.owner_id;
    v_visible := OLD.visible_to_all;
  END IF;

  SELECT role INTO v_role FROM memberships WHERE tenant_id = NEW.tenant_id AND user_id = v_user AND status = 'active';
  IF v_role IN ('owner', 'admin') THEN RETURN NEW; END IF;
  v_roles := CASE WHEN v_role IS NULL THEN '{}'::uuid[] ELSE crm_role_ids(NEW.tenant_id, v_user) END;

  -- Out of the stage it is in, then into the one it goes to.
  IF NOT v_adding THEN
    v_level := crm_move_level(v_roles, v_entity, v_from_group, v_from, 'move');
    IF (CASE v_level WHEN 'all' THEN true WHEN 'shared' THEN v_owner = v_user OR v_visible WHEN 'own' THEN v_owner = v_user ELSE false END) IS NOT TRUE THEN
      v_stage := crm_stage_name(NEW.tenant_id, v_entity, v_from);
      RAISE EXCEPTION 'Your role does not let you move “%” out of “%”. Ask an admin if you need to.', v_what, v_stage USING ERRCODE = '42501';
    END IF;
  END IF;
  v_level := crm_move_level(v_roles, v_entity, v_to_group, v_to, 'enter');
  IF (CASE v_level WHEN 'all' THEN true WHEN 'shared' THEN v_owner = v_user OR v_visible WHEN 'own' THEN v_owner = v_user ELSE false END) IS NOT TRUE THEN
    v_stage := crm_stage_name(NEW.tenant_id, v_entity, v_to);
    IF v_adding THEN
      RAISE EXCEPTION 'Your role does not let you add % straight into “%”. Add it in the first stage instead.', CASE v_entity WHEN 'invoice' THEN 'an invoice' ELSE 'a ' || v_entity END, v_stage USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Your role does not let you move “%” to “%”. Ask an admin if you need to.', v_what, v_stage USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION crm_guard_move() FROM PUBLIC;

CREATE OR REPLACE TRIGGER leads_zz_guard_move BEFORE UPDATE ON leads FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION crm_guard_move();
CREATE OR REPLACE TRIGGER deals_zz_guard_move BEFORE UPDATE ON deals FOR EACH ROW
  WHEN (OLD.stage_id IS DISTINCT FROM NEW.stage_id OR OLD.status IS DISTINCT FROM NEW.status OR OLD.pipeline_id IS DISTINCT FROM NEW.pipeline_id) EXECUTE FUNCTION crm_guard_move();
CREATE OR REPLACE TRIGGER invoices_zz_guard_move BEFORE UPDATE ON invoices FOR EACH ROW
  WHEN (OLD.stage_id IS DISTINCT FROM NEW.stage_id) EXECUTE FUNCTION crm_guard_move();
CREATE OR REPLACE TRIGGER crm_items_zz_guard_move BEFORE UPDATE ON crm_items FOR EACH ROW
  WHEN (OLD.stage_id IS DISTINCT FROM NEW.stage_id) EXECUTE FUNCTION crm_guard_move();
CREATE OR REPLACE TRIGGER leads_zz_guard_add BEFORE INSERT ON leads FOR EACH ROW WHEN (NEW.status <> 'new') EXECUTE FUNCTION crm_guard_move();
CREATE OR REPLACE TRIGGER deals_zz_guard_add BEFORE INSERT ON deals FOR EACH ROW EXECUTE FUNCTION crm_guard_move();
CREATE OR REPLACE TRIGGER invoices_zz_guard_add BEFORE INSERT ON invoices FOR EACH ROW EXECUTE FUNCTION crm_guard_move();

-- ---- Edit as observer ----------------------------------------------------------------------------------------------------------------

-- Anyone who can see a lead may choose who observes it. Once a role of the company lets observers change the leads they observe, that would
-- let a person who can only look make themselves (or a colleague) able to change it. So from then on it takes someone who may change the lead.
CREATE OR REPLACE FUNCTION crm_guard_observer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_lead RECORD;
  v_level TEXT;
BEGIN
  IF v_user IS NULL OR current_setting('app.system', true) = 'on' THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM crm_role_permissions p WHERE p.tenant_id = NEW.tenant_id AND p.entity = 'lead' AND p.action = 'observer' AND p.level = 'all') THEN RETURN NEW; END IF;
  SELECT status, owner_id, visible_to_all INTO v_lead FROM leads WHERE id = NEW.lead_id AND tenant_id = NEW.tenant_id;
  v_level := COALESCE(crm_stage_levels('lead', 'edit') ->> v_lead.status, crm_base_level('lead', 'edit'));
  IF (CASE v_level WHEN 'all' THEN true WHEN 'shared' THEN v_lead.owner_id = v_user OR v_lead.visible_to_all WHEN 'own' THEN v_lead.owner_id = v_user ELSE false END) IS TRUE THEN RETURN NEW; END IF;
  IF crm_base_level('lead', 'observer') = 'all' AND EXISTS (SELECT 1 FROM lead_observers o WHERE o.lead_id = NEW.lead_id AND o.user_id = v_user) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Your role does not let you change this lead, so you cannot choose who observes it.' USING ERRCODE = '42501';
END $$;
REVOKE ALL ON FUNCTION crm_guard_observer() FROM PUBLIC;
CREATE OR REPLACE TRIGGER lead_observers_guard BEFORE INSERT ON lead_observers FOR EACH ROW EXECUTE FUNCTION crm_guard_observer();

-- ---- Managing automation, per kind of record -------------------------------------------------------------------------------------------

DROP POLICY IF EXISTS automation_rules_add ON automation_rules;
DROP POLICY IF EXISTS automation_rules_edit ON automation_rules;
DROP POLICY IF EXISTS automation_rules_remove ON automation_rules;
CREATE POLICY automation_rules_add ON automation_rules AS RESTRICTIVE FOR INSERT WITH CHECK (crm_automation_allowed(entity, pipeline_id));
CREATE POLICY automation_rules_edit ON automation_rules AS RESTRICTIVE FOR UPDATE USING (crm_automation_allowed(entity, pipeline_id)) WITH CHECK (crm_automation_allowed(entity, pipeline_id));
CREATE POLICY automation_rules_remove ON automation_rules AS RESTRICTIVE FOR DELETE USING (crm_automation_allowed(entity, pipeline_id));

DROP POLICY IF EXISTS workflow_definitions_add ON workflow_definitions;
DROP POLICY IF EXISTS workflow_definitions_edit ON workflow_definitions;
DROP POLICY IF EXISTS workflow_definitions_remove ON workflow_definitions;
CREATE POLICY workflow_definitions_add ON workflow_definitions AS RESTRICTIVE FOR INSERT WITH CHECK (crm_automation_allowed(entity));
CREATE POLICY workflow_definitions_edit ON workflow_definitions AS RESTRICTIVE FOR UPDATE USING (crm_automation_allowed(entity)) WITH CHECK (crm_automation_allowed(entity));
CREATE POLICY workflow_definitions_remove ON workflow_definitions AS RESTRICTIVE FOR DELETE USING (crm_automation_allowed(entity));

-- ---- Own form layout -----------------------------------------------------------------------------------------------------------------

-- Without the right a person's own arrangement is as if it were not there, so every form falls back to the company's; it is kept, and is
-- back when the right is.
DROP POLICY IF EXISTS form_layouts_own ON form_layouts;
CREATE POLICY form_layouts_own ON form_layouts AS RESTRICTIVE FOR ALL
  USING (user_id IS NULL OR (SELECT crm_right('own_layout')))
  WITH CHECK (user_id IS NULL OR (SELECT crm_right('own_layout')));
