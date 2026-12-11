-- Deals (CRM-06, CRM-07): editable pipelines and stages, required fields per stage,
-- win probability per stage, won/lost reasons, and notes on the deal timeline.

-- Stages follow their pipeline's company (pipelines are already tenant-scoped by RLS).
CREATE POLICY pipeline_stages_insert ON pipeline_stages FOR INSERT
  WITH CHECK (pipeline_id IN (SELECT id FROM pipelines));
CREATE POLICY pipeline_stages_update ON pipeline_stages FOR UPDATE
  USING (pipeline_id IN (SELECT id FROM pipelines))
  WITH CHECK (pipeline_id IN (SELECT id FROM pipelines));
CREATE POLICY pipeline_stages_delete ON pipeline_stages FOR DELETE
  USING (pipeline_id IN (SELECT id FROM pipelines));
CREATE POLICY pipelines_delete ON pipelines FOR DELETE
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE pipeline_stages ADD COLUMN IF NOT EXISTS win_probability INTEGER
  CHECK (win_probability BETWEEN 0 AND 100);
UPDATE pipeline_stages s SET win_probability = CASE s.position WHEN 1 THEN 10 WHEN 2 THEN 25 WHEN 3 THEN 50 WHEN 4 THEN 75 ELSE 90 END
 WHERE win_probability IS NULL;

ALTER TABLE deals ADD COLUMN IF NOT EXISTS lost_reason TEXT;
-- Clean up rows written before these rules existed.
UPDATE deals SET status = 'open' WHERE status NOT IN ('open', 'won', 'lost');
UPDATE deals SET value = 0 WHERE value < 0;
UPDATE deals SET win_probability = LEAST(GREATEST(COALESCE(win_probability, 0), 0), 100)
 WHERE win_probability IS NULL OR win_probability NOT BETWEEN 0 AND 100;
ALTER TABLE deals ADD CONSTRAINT deals_status_check CHECK (status IN ('open', 'won', 'lost'));
ALTER TABLE deals ADD CONSTRAINT deals_value_check CHECK (value IS NULL OR value >= 0);
ALTER TABLE deals ADD CONSTRAINT deals_probability_check CHECK (win_probability BETWEEN 0 AND 100);

-- Notes and logged calls, meetings, emails and WhatsApp messages on the timeline.
ALTER TABLE deal_activities ADD COLUMN IF NOT EXISTS body TEXT;
CREATE INDEX IF NOT EXISTS deal_activities_deal ON deal_activities (tenant_id, deal_id, created_at DESC);
CREATE INDEX IF NOT EXISTS invoices_deal ON invoices (tenant_id, deal_id);
CREATE INDEX IF NOT EXISTS tasks_related ON tasks (tenant_id, related_type, related_id);
