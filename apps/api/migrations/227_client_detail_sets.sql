-- Several sets of legal details per client (CRM-08, CRM-11): a business registered in two states has two GSTINs, and each quote or invoice
-- is billed to one of them. The record's own details stay the first set, "Main details". The others are kept on the record itself, so that who may
-- change them, the recycle bin and the merge follow the record.
-- [{ "id": uuid, "name", "gstin", "pan", "state_code", "address", "detail_template_id", "details": {code: value}, "is_default" }]
ALTER TABLE contacts ADD COLUMN detail_sets JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(detail_sets) = 'array');
ALTER TABLE companies ADD COLUMN detail_sets JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(detail_sets) = 'array');
-- A GSTIN among them is looked for when a company is added again.
CREATE INDEX companies_detail_sets ON companies USING gin (detail_sets jsonb_path_ops) WHERE detail_sets <> '[]'::jsonb;

-- Which set the document was billed with; empty for the main details. What was billed is copied on the document, so a set can change or go.
ALTER TABLE invoices ADD COLUMN bill_to_set UUID;

-- The set used when nobody chooses, or NULL for the main details.
CREATE OR REPLACE FUNCTION crm_default_set(p_sets JSONB) RETURNS JSONB
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT s FROM jsonb_array_elements(p_sets) s WHERE (s->>'is_default')::boolean LIMIT 1
$$;
GRANT EXECUTE ON FUNCTION crm_default_set(JSONB) TO crm_app;

-- One line a set, for the timeline.
CREATE OR REPLACE FUNCTION crm_detail_sets_text(p_sets JSONB) RETURNS TEXT
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT string_agg((s->>'name') || CASE WHEN (s->>'is_default')::boolean THEN ' (used by default)' ELSE '' END || ': ' || COALESCE(NULLIF(concat_ws(', ',
           'GSTIN ' || (s->>'gstin'), 'PAN ' || (s->>'pan'), 'state ' || (s->>'state_code'), s->>'address',
           replace(crm_details_text((s->>'detail_template_id')::uuid, s->'details', true), E'\n', ', ')), ''), 'nothing filled in'), '; ' ORDER BY n)
    FROM jsonb_array_elements(p_sets) WITH ORDINALITY AS x(s, n)
$$;
GRANT EXECUTE ON FUNCTION crm_detail_sets_text(JSONB) TO crm_app;

DO $$
DECLARE f TEXT; def TEXT; marker TEXT := 'SELECT k AS field, o AS old_value, n AS new_value FROM (VALUES';
BEGIN
  FOREACH f IN ARRAY ARRAY['crm_history_contact', 'crm_history_company'] LOOP
    def := pg_get_functiondef(f::regproc);
    IF position(marker IN def) = 0 THEN RAISE EXCEPTION '% is not as expected', f; END IF;
    EXECUTE replace(def, marker, marker || E'\n      (''Other client details'', crm_detail_sets_text(OLD.detail_sets), crm_detail_sets_text(NEW.detail_sets)),');
  END LOOP;
END $$;

-- A template used only by one of these sets is in use too.
CREATE OR REPLACE FUNCTION detail_template_uses(p_template UUID) RETURNS INTEGER
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT ((SELECT count(*) FROM contacts c WHERE c.tenant_id = x.t AND (c.detail_template_id = p_template OR c.detail_sets @> x.used))
        + (SELECT count(*) FROM companies c WHERE c.tenant_id = x.t AND (c.detail_template_id = p_template OR c.detail_sets @> x.used)))::int
    FROM (SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid AS t, jsonb_build_array(jsonb_build_object('detail_template_id', p_template)) AS used) x
$$;
REVOKE ALL ON FUNCTION detail_template_uses(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION detail_template_uses(UUID) TO crm_app;
