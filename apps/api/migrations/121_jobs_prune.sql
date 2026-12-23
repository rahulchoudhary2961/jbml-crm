-- Finished jobs are only history; the runs and steps they drove keep their own record. Without this the queue table grows for ever.
-- Failed jobs stay longer, because their last_error is what explains a rule that never ran. Waiting and running jobs are never touched.
-- Keys name a step row or a random event id, so a pruned job cannot be enqueued a second time by the same work.
CREATE OR REPLACE FUNCTION crm_jobs_prune(p_now TIMESTAMPTZ, p_tenants UUID[] DEFAULT NULL)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  n INTEGER;
BEGIN
  DELETE FROM crm_jobs j
   WHERE ((j.status = 'done' AND j.finished_at < p_now - INTERVAL '30 days')
       OR (j.status = 'failed' AND j.finished_at < p_now - INTERVAL '90 days'))
     AND (p_tenants IS NULL OR j.tenant_id = ANY (p_tenants));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION crm_jobs_prune(TIMESTAMPTZ, UUID[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_jobs_prune(TIMESTAMPTZ, UUID[]) TO crm_app;
