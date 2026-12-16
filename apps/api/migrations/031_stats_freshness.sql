-- Duplicate checks probe the match keys with an index, which the planner only chooses when it knows how big the
-- tables are. Left alone, autovacuum re-analyzes after 10% of a table changes, so a company that has just imported
-- thousands of leads can wait a minute or more for good plans. These tables refresh after about 2%.
ALTER TABLE leads SET (autovacuum_analyze_scale_factor = 0.02, autovacuum_analyze_threshold = 50);
ALTER TABLE lead_point_keys SET (autovacuum_analyze_scale_factor = 0.02, autovacuum_analyze_threshold = 50);
ALTER TABLE contacts SET (autovacuum_analyze_scale_factor = 0.02, autovacuum_analyze_threshold = 50);
ALTER TABLE contact_point_keys SET (autovacuum_analyze_scale_factor = 0.02, autovacuum_analyze_threshold = 50);

-- A large import refreshes them straight away instead of waiting for autovacuum. The app role does not own the
-- tables, so it asks this function, which does nothing else.
CREATE OR REPLACE FUNCTION crm_analyze_people() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ ANALYZE leads, lead_point_keys, contacts, contact_point_keys; $$;
REVOKE ALL ON FUNCTION crm_analyze_people() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_analyze_people() TO crm_app;
