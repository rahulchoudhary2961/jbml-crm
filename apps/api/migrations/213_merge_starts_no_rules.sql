-- Merging records (212) starts no rules and no workflows for what only moves to the kept record (CRM-01, CRM-22): one merge would otherwise
-- raise a "changed" event for every linked deal, lead and invoice, and rules that write to customers would run for all of them. MergeService
-- sets app.moving_links while crm_merge_links runs. The change of the kept record itself, and the others going to the bin, are told as always.
-- Both functions are as they were in 120 and 125, with the one line added.

CREATE OR REPLACE FUNCTION public.crm_workflow_emit(p_tenant uuid, p_entity text, p_record uuid, p_event text, p_fields text[], p_actor uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  listening BOOLEAN;
BEGIN
  IF p_tenant IS NULL OR p_record IS NULL THEN RETURN false; END IF;
  IF COALESCE(current_setting('app.moving_links', true), '') = 'on' THEN RETURN false; END IF;
  listening := EXISTS (
    SELECT 1 FROM workflow_definitions d
     WHERE d.tenant_id = p_tenant AND d.entity = p_entity AND d.enabled AND d.deleted_at IS NULL
       AND d.start_mode = CASE WHEN p_event = 'removed' THEN d.start_mode ELSE p_event END
  ) OR EXISTS (SELECT 1 FROM workflow_runs r WHERE r.tenant_id = p_tenant AND r.record_id = p_record AND r.status = 'active');
  IF NOT listening THEN RETURN false; END IF;
  INSERT INTO crm_jobs (tenant_id, kind, payload, run_at, idempotency_key)
  VALUES (p_tenant, 'workflow.event',
          jsonb_build_object('event', p_event, 'entity', p_entity, 'record_id', p_record, 'fields', COALESCE(to_jsonb(p_fields), '[]'::jsonb),
                              'actor', p_actor, 'at', clock_timestamp(),
                              'chain', COALESCE(to_jsonb(string_to_array(NULLIF(current_setting('app.chain', true), ''), ',')), '[]'::jsonb),
                              'by', NULLIF(current_setting('app.chain_by', true), '')),
          '-infinity', 'workflow-event:' || gen_random_uuid())
  ON CONFLICT (tenant_id, idempotency_key) DO NOTHING;
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.crm_automation_emit(p_tenant uuid, p_entity text, p_record uuid, p_event text, p_data jsonb DEFAULT '{}'::jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  listening BOOLEAN;
BEGIN
  IF p_tenant IS NULL OR p_record IS NULL THEN RETURN false; END IF;
  IF COALESCE(current_setting('app.moving_links', true), '') = 'on' THEN RETURN false; END IF;
  IF p_event IN ('entered', 'removed') THEN
    listening := EXISTS (SELECT 1 FROM automation_rules r WHERE r.tenant_id = p_tenant AND r.entity = p_entity AND r.kind = 'rule' AND r.enabled)
              OR EXISTS (SELECT 1 FROM automation_runs a WHERE a.tenant_id = p_tenant AND a.record_id = p_record AND a.status = 'active');
  ELSE
    listening := EXISTS (SELECT 1 FROM automation_rules r WHERE r.tenant_id = p_tenant AND r.entity = p_entity AND r.kind = 'trigger' AND r.type = p_event AND r.enabled);
  END IF;
  IF NOT listening THEN RETURN false; END IF;
  INSERT INTO crm_jobs (tenant_id, kind, payload, run_at, idempotency_key)
  VALUES (p_tenant, 'automation.event',
          jsonb_build_object('event', p_event, 'entity', p_entity, 'record_id', p_record, 'data', COALESCE(p_data, '{}'::jsonb),
                             'actor', NULLIF(current_setting('app.user_id', true), ''), 'at', clock_timestamp(),
                             'chain', COALESCE(to_jsonb(string_to_array(NULLIF(current_setting('app.chain', true), ''), ',')), '[]'::jsonb)),
          -- Due at once, oldest first, whatever the sweeping server's clock says.
          '-infinity', 'event:' || gen_random_uuid())
  ON CONFLICT (tenant_id, idempotency_key) DO NOTHING;
  RETURN true;
END;
$function$;
