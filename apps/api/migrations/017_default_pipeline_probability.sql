-- New companies' default pipeline gets a win probability on each stage (CRM-06).
CREATE OR REPLACE FUNCTION create_default_pipeline(p_tenant_id UUID)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_pipeline UUID;
BEGIN
  INSERT INTO pipelines (tenant_id, name, is_default)
  VALUES (p_tenant_id, 'Sales', true)
  RETURNING id INTO v_pipeline;

  INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability)
  SELECT v_pipeline, s.name, s.position, s.prob
  FROM (VALUES ('New', 1, 10), ('Qualified', 2, 25), ('Proposal sent', 3, 50), ('Negotiation', 4, 75), ('Won', 5, 90))
       AS s(name, position, prob);

  RETURN v_pipeline;
END;
$$;

UPDATE pipeline_stages SET win_probability = CASE position WHEN 1 THEN 10 WHEN 2 THEN 25 WHEN 3 THEN 50 WHEN 4 THEN 75 ELSE 90 END
 WHERE win_probability IS NULL;
