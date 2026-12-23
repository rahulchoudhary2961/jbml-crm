-- Wires custom record types (CRM-47) into automation (CRM-44/45/36): a rule or trigger can now sit on a stage of a company's own
-- record type, exactly as one sits on a lead stage or a deal pipeline's stage, and crm_items gets the same "database sees every
-- write path" event trigger that leads, deals and invoices already have (090).
--
-- automation_rules.pipeline_id (and automation_runs.pipeline_id) already hold "which pipeline, for a deal". For an item they hold
-- "which record type", the same per-entity sub-group a stage belongs to. The column keeps its name (renaming it is not worth a
-- rewrite of every query that already says "pipeline_id IS NOT DISTINCT FROM $n"), but it can no longer be a foreign key straight
-- to pipelines, since it now also holds a crm_record_types id. Application code enforces that the id is a real pipeline (deal) or a
-- real record type (item); deleting a pipeline or a record type that still has rules on it leaves them orphaned (inert, matching no
-- record) rather than cascading, which is a deliberate trade for not touching automation.service.ts's query shapes.
DO $$
DECLARE c TEXT;
BEGIN
  SELECT conname INTO c FROM pg_constraint WHERE conrelid = 'automation_rules'::regclass AND confrelid = 'pipelines'::regclass AND contype = 'f';
  IF c IS NOT NULL THEN EXECUTE format('ALTER TABLE automation_rules DROP CONSTRAINT %I', c); END IF;
END $$;

ALTER TABLE automation_rules DROP CONSTRAINT automation_rules_entity_check;
ALTER TABLE automation_rules ADD CONSTRAINT automation_rules_entity_check CHECK (entity IN ('lead', 'deal', 'quote', 'invoice', 'item'));
ALTER TABLE automation_rules DROP CONSTRAINT automation_rules_check;
ALTER TABLE automation_rules ADD CONSTRAINT automation_rules_check CHECK ((entity IN ('deal', 'item')) = (pipeline_id IS NOT NULL));

ALTER TABLE automation_runs DROP CONSTRAINT automation_runs_entity_check;
ALTER TABLE automation_runs ADD CONSTRAINT automation_runs_entity_check CHECK (entity IN ('lead', 'deal', 'quote', 'invoice', 'item'));

-- Runs and steps are visible exactly when their record is: items join the same way leads, deals and invoices already do (090).
DROP POLICY automation_runs_parent ON automation_runs;
CREATE POLICY automation_runs_parent ON automation_runs AS RESTRICTIVE FOR SELECT USING (
  CASE entity WHEN 'lead' THEN EXISTS (SELECT 1 FROM leads p WHERE p.id = record_id)
              WHEN 'deal' THEN EXISTS (SELECT 1 FROM deals p WHERE p.id = record_id)
              WHEN 'item' THEN EXISTS (SELECT 1 FROM crm_items p WHERE p.id = record_id)
              ELSE EXISTS (SELECT 1 FROM invoices p WHERE p.id = record_id) END);

-- The same "entered / removed / owner_changed / field_changed" events leads, deals and invoices raise (090's crm_automation_record_events),
-- adapted for crm_items: its stage is stage_id (not a lead status code or a won/lost status) and its sub-group is record_type_id.
CREATE OR REPLACE FUNCTION crm_automation_item_events() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_cols TEXT[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.deleted_at IS NULL THEN
      PERFORM crm_automation_emit(NEW.tenant_id, 'item', NEW.id, 'entered', jsonb_build_object('stage', NEW.stage_id::text, 'pipeline_id', NEW.record_type_id, 'created', true));
    END IF;
    RETURN NULL;
  END IF;

  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    PERFORM crm_automation_emit(NEW.tenant_id, 'item', NEW.id, 'removed', '{}'::jsonb);
    RETURN NULL;
  END IF;
  IF NEW.deleted_at IS NOT NULL THEN RETURN NULL; END IF;

  IF NEW.stage_id IS DISTINCT FROM OLD.stage_id THEN
    PERFORM crm_automation_emit(NEW.tenant_id, 'item', NEW.id, 'entered',
      jsonb_build_object('stage', NEW.stage_id::text, 'from', OLD.stage_id::text, 'pipeline_id', NEW.record_type_id, 'from_pipeline', OLD.record_type_id));
  END IF;
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    PERFORM crm_automation_emit(NEW.tenant_id, 'item', NEW.id, 'owner_changed', jsonb_build_object('from', OLD.owner_id, 'to', NEW.owner_id));
  END IF;
  IF EXISTS (SELECT 1 FROM automation_rules r WHERE r.tenant_id = NEW.tenant_id AND r.entity = 'item' AND r.kind = 'trigger' AND r.type = 'field_changed' AND r.enabled) THEN
    v_cols := crm_changed_columns(to_jsonb(OLD), to_jsonb(NEW));
    IF cardinality(v_cols) > 0 THEN
      PERFORM crm_automation_emit(NEW.tenant_id, 'item', NEW.id, 'field_changed', jsonb_build_object('fields', to_jsonb(v_cols)));
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER crm_items_automation AFTER INSERT OR UPDATE ON crm_items FOR EACH ROW EXECUTE FUNCTION crm_automation_item_events();
