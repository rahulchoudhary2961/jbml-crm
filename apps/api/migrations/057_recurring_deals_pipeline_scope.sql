-- A new database runs 052 before the recurring deals table exists (055), so the per-pipeline rules of 052 are given to it here.
-- A database that already has them is left as it is: later migrations have refined them there.
DO $recurring$
BEGIN
IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'deal_recurring' AND policyname = 'deal_recurring_scope_add'
           AND with_check LIKE '%crm_deal_levels%') THEN
  RETURN;
END IF;
  DROP POLICY deal_recurring_scope_read ON deal_recurring;
  DROP POLICY deal_recurring_scope_edit ON deal_recurring;
  DROP POLICY deal_recurring_scope_add ON deal_recurring;
  CREATE POLICY deal_recurring_scope_read ON deal_recurring AS RESTRICTIVE FOR SELECT USING (
    CASE WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('read') l WHERE l.level IN ('all', 'shared')) THEN true
         WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('read') l WHERE l.level = 'own') THEN owner_id = crm_uid()
         ELSE false END);
  CREATE POLICY deal_recurring_scope_edit ON deal_recurring AS RESTRICTIVE FOR UPDATE USING (
    CASE WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level IN ('all', 'shared')) THEN true
         WHEN pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = 'own') THEN owner_id = crm_uid()
         ELSE false END) WITH CHECK (true);
  CREATE POLICY deal_recurring_scope_add ON deal_recurring AS RESTRICTIVE FOR INSERT WITH CHECK (
    pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('add') l WHERE l.level <> 'none'));
END
$recurring$;
