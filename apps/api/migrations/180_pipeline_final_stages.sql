-- Pipelines as the Bitrix24 pages describe them (CRM-06, CRM-36): final stages with names, several lost stages, and an order of their own.
--
-- * A deal's outcome stays its status (open, won, lost) and stage_id stays the last working stage it was in, so the stage history, the funnel
--   reports, role rules and automation keyed "won" / "lost" read as before. No deal is changed here.
-- * Every pipeline has one won stage and one main lost stage: their names and colours are on the pipeline. Any further lost stage is a row of
--   pipeline_lost_stages; a lost deal in one of them names it in lost_stage_id, and a lost deal with none is in the main one.
-- * Removing a further lost stage puts its deals in the main one. They stay lost.

ALTER TABLE pipelines
  ADD COLUMN IF NOT EXISTS position INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS won_name TEXT NOT NULL DEFAULT 'Deal won' CHECK (length(trim(won_name)) BETWEEN 1 AND 200),
  ADD COLUMN IF NOT EXISTS won_color TEXT CHECK (won_color IS NULL OR won_color IN ('info', 'success', 'warning', 'danger', 'ai', 'neutral', 'amber')),
  ADD COLUMN IF NOT EXISTS lost_name TEXT NOT NULL DEFAULT 'Deal lost' CHECK (length(trim(lost_name)) BETWEEN 1 AND 200),
  ADD COLUMN IF NOT EXISTS lost_color TEXT CHECK (lost_color IS NULL OR lost_color IN ('info', 'success', 'warning', 'danger', 'ai', 'neutral', 'amber'));

-- The order people see today: the default pipeline, then by name.
UPDATE pipelines p SET position = o.n
  FROM (SELECT id, row_number() OVER (PARTITION BY tenant_id ORDER BY is_default DESC, name, id) AS n FROM pipelines) o
 WHERE o.id = p.id;

-- A new pipeline goes last, however it is made.
CREATE OR REPLACE FUNCTION crm_pipeline_last() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.position = 0 THEN
    SELECT COALESCE(max(position), 0) + 1 INTO NEW.position FROM pipelines WHERE tenant_id = NEW.tenant_id;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION crm_pipeline_last() FROM PUBLIC;
DROP TRIGGER IF EXISTS pipelines_last ON pipelines;
CREATE TRIGGER pipelines_last BEFORE INSERT ON pipelines FOR EACH ROW EXECUTE FUNCTION crm_pipeline_last();

CREATE TABLE IF NOT EXISTS pipeline_lost_stages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pipeline_id UUID NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  position INTEGER NOT NULL,
  color TEXT CHECK (color IS NULL OR color IN ('info', 'success', 'warning', 'danger', 'ai', 'neutral', 'amber')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pipeline_lost_stages_pipeline ON pipeline_lost_stages (pipeline_id, position);
ALTER TABLE pipeline_lost_stages ENABLE ROW LEVEL SECURITY;
ALTER TABLE pipeline_lost_stages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pipeline_lost_stages_tenant ON pipeline_lost_stages;
CREATE POLICY pipeline_lost_stages_tenant ON pipeline_lost_stages
  USING (pipeline_id IN (SELECT id FROM pipelines WHERE tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (pipeline_id IN (SELECT id FROM pipelines WHERE tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid));
GRANT SELECT, INSERT, UPDATE, DELETE ON pipeline_lost_stages TO crm_app;

ALTER TABLE deals ADD COLUMN IF NOT EXISTS lost_stage_id UUID REFERENCES pipeline_lost_stages(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS deals_lost_stage ON deals (lost_stage_id) WHERE lost_stage_id IS NOT NULL;

-- Only a lost deal of the same pipeline is in a lost stage, whichever way it was changed.
CREATE OR REPLACE FUNCTION crm_deal_lost_stage() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.lost_stage_id IS NOT NULL AND (NEW.status <> 'lost'
     OR NOT EXISTS (SELECT 1 FROM pipeline_lost_stages s WHERE s.id = NEW.lost_stage_id AND s.pipeline_id = NEW.pipeline_id)) THEN
    NEW.lost_stage_id := NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION crm_deal_lost_stage() FROM PUBLIC;
DROP TRIGGER IF EXISTS deals_lost_stage ON deals;
CREATE TRIGGER deals_lost_stage BEFORE INSERT OR UPDATE OF status, lost_stage_id, pipeline_id ON deals FOR EACH ROW EXECUTE FUNCTION crm_deal_lost_stage();

-- A lost stage of its own has its own automation: reaching it is entering that stage, not the main "lost" one.
DO $$
DECLARE v TEXT := pg_get_functiondef('crm_automation_record_events'::regproc); w TEXT;
BEGIN
  IF v NOT LIKE '%lost_stage_id%' THEN
    w := replace(v, 'CASE WHEN NEW.status IN (''won'', ''lost'') THEN NEW.status ELSE', 'CASE WHEN NEW.status = ''lost'' AND NEW.lost_stage_id IS NOT NULL THEN NEW.lost_stage_id::text WHEN NEW.status IN (''won'', ''lost'') THEN NEW.status ELSE');
    w := replace(w, 'CASE WHEN OLD.status IN (''won'', ''lost'') THEN OLD.status ELSE', 'CASE WHEN OLD.status = ''lost'' AND OLD.lost_stage_id IS NOT NULL THEN OLD.lost_stage_id::text WHEN OLD.status IN (''won'', ''lost'') THEN OLD.status ELSE');
    IF (length(w) - length(replace(w, 'lost_stage_id::text', ''))) / length('lost_stage_id::text') <> 2 THEN
      RAISE EXCEPTION '180: crm_automation_record_events is not as expected';
    END IF;
    EXECUTE w;
  END IF;
END $$;
