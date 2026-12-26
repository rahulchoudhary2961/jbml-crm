-- The name a dropdown value or a pipeline stage came with, so it can be put back after a rename (CRM-27, "Restore original name" on
-- Bitrix24's Statuses and dropdowns). Empty for what people added themselves. Lead, quote and invoice stages need no column: their code
-- does not change with the name.
ALTER TABLE crm_lists ADD COLUMN IF NOT EXISTS default_name TEXT CHECK (default_name IS NULL OR length(default_name) <= 60);
ALTER TABLE pipeline_stages ADD COLUMN IF NOT EXISTS default_name TEXT CHECK (default_name IS NULL OR length(default_name) <= 100);

CREATE OR REPLACE FUNCTION seed_crm_lists(p_tenant_id UUID)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  INSERT INTO crm_lists (tenant_id, list, name, position, is_system, default_name)
  SELECT p_tenant_id, v.list, v.name, v.position, v.is_system, v.name
  FROM (VALUES
    ('source', 'Manual', 1, true), ('source', 'Website', 2, true), ('source', 'Web form', 3, true),
    ('source', 'WhatsApp', 4, true), ('source', 'Phone call', 5, true), ('source', 'Email', 6, true),
    ('source', 'Referral', 7, true), ('source', 'IndiaMART', 8, true), ('source', 'Trade fair', 9, true),
    ('source', 'Walk-in', 10, true), ('source', 'Advertising', 11, true), ('source', 'Excel import', 12, true),
    ('contact_type', 'Customer', 1, false), ('contact_type', 'Vendor', 2, false), ('contact_type', 'Partner', 3, false),
    ('company_type', 'Customer', 1, false), ('company_type', 'Vendor', 2, false), ('company_type', 'Partner', 3, false), ('company_type', 'Competitor', 4, false),
    ('industry', 'Manufacturing', 1, false), ('industry', 'Construction', 2, false), ('industry', 'Logistics', 3, false),
    ('industry', 'Retail', 4, false), ('industry', 'IT and software', 5, false), ('industry', 'Healthcare', 6, false),
    ('industry', 'Education', 7, false), ('industry', 'Real estate', 8, false), ('industry', 'Textiles', 9, false),
    ('industry', 'Food and beverage', 10, false), ('industry', 'Other', 11, false),
    ('company_size', '1 to 10', 1, false), ('company_size', '11 to 50', 2, false), ('company_size', '51 to 200', 3, false),
    ('company_size', '201 to 500', 4, false), ('company_size', 'More than 500', 5, false),
    ('deal_type', 'Sale', 1, false), ('deal_type', 'Service', 2, false), ('deal_type', 'Rent', 3, false), ('deal_type', 'Repeat sale', 4, false),
    ('salutation', 'Mr.', 1, false), ('salutation', 'Mrs.', 2, false), ('salutation', 'Ms.', 3, false), ('salutation', 'Dr.', 4, false),
    ('call_result', 'Reached', 1, false), ('call_result', 'No answer', 2, false), ('call_result', 'Busy', 3, false),
    ('call_result', 'Wrong number', 4, false), ('call_result', 'Call back later', 5, false)
  ) AS v(list, name, position, is_system)
  ON CONFLICT (tenant_id, list, lower(name)) DO NOTHING;
$$;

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

  INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, default_name)
  SELECT v_pipeline, s.name, s.position, s.prob, s.name
  -- No working stage called "Won": won and lost are the pipeline's final stages (180).
  FROM (VALUES ('New', 1, 10), ('Qualified', 2, 25), ('Proposal sent', 3, 50), ('Negotiation', 4, 75))
       AS s(name, position, prob);

  RETURN v_pipeline;
END;
$$;

-- What still has the name it came with is known. A value or stage that was renamed before today is not: guessing could offer a wrong
-- name, so it gets no button.
WITH v(list, name, position, is_system) AS (VALUES
    ('source', 'Manual', 1, true), ('source', 'Website', 2, true), ('source', 'Web form', 3, true),
    ('source', 'WhatsApp', 4, true), ('source', 'Phone call', 5, true), ('source', 'Email', 6, true),
    ('source', 'Referral', 7, true), ('source', 'IndiaMART', 8, true), ('source', 'Trade fair', 9, true),
    ('source', 'Walk-in', 10, true), ('source', 'Advertising', 11, true), ('source', 'Excel import', 12, true),
    ('contact_type', 'Customer', 1, false), ('contact_type', 'Vendor', 2, false), ('contact_type', 'Partner', 3, false),
    ('company_type', 'Customer', 1, false), ('company_type', 'Vendor', 2, false), ('company_type', 'Partner', 3, false), ('company_type', 'Competitor', 4, false),
    ('industry', 'Manufacturing', 1, false), ('industry', 'Construction', 2, false), ('industry', 'Logistics', 3, false),
    ('industry', 'Retail', 4, false), ('industry', 'IT and software', 5, false), ('industry', 'Healthcare', 6, false),
    ('industry', 'Education', 7, false), ('industry', 'Real estate', 8, false), ('industry', 'Textiles', 9, false),
    ('industry', 'Food and beverage', 10, false), ('industry', 'Other', 11, false),
    ('company_size', '1 to 10', 1, false), ('company_size', '11 to 50', 2, false), ('company_size', '51 to 200', 3, false),
    ('company_size', '201 to 500', 4, false), ('company_size', 'More than 500', 5, false),
    ('deal_type', 'Sale', 1, false), ('deal_type', 'Service', 2, false), ('deal_type', 'Rent', 3, false), ('deal_type', 'Repeat sale', 4, false),
    ('salutation', 'Mr.', 1, false), ('salutation', 'Mrs.', 2, false), ('salutation', 'Ms.', 3, false), ('salutation', 'Dr.', 4, false),
    ('call_result', 'Reached', 1, false), ('call_result', 'No answer', 2, false), ('call_result', 'Busy', 3, false),
    ('call_result', 'Wrong number', 4, false), ('call_result', 'Call back later', 5, false)
  )
UPDATE crm_lists l SET default_name = v.name FROM v WHERE v.list = l.list AND lower(v.name) = lower(l.name) AND l.default_name IS NULL;
UPDATE pipeline_stages SET default_name = seed.name
  FROM (VALUES ('New'), ('Qualified'), ('Proposal sent'), ('Negotiation'), ('Won')) AS seed(name)
 WHERE lower(pipeline_stages.name) = lower(seed.name) AND pipeline_stages.default_name IS NULL;

-- One case is certain: the default sources cannot be removed, so when exactly one is renamed, it had the one name that is missing.
WITH known(name) AS (VALUES ('Manual'), ('Website'), ('Web form'), ('WhatsApp'), ('Phone call'), ('Email'), ('Referral'), ('IndiaMART'), ('Trade fair'), ('Walk-in'), ('Advertising'), ('Excel import')),
renamed AS (SELECT tenant_id, (array_agg(id))[1] AS id FROM crm_lists WHERE list = 'source' AND is_system AND default_name IS NULL GROUP BY tenant_id HAVING count(*) = 1),
missing AS (
  SELECT t.tenant_id, min(k.name) AS name
    FROM renamed t CROSS JOIN known k
   WHERE NOT EXISTS (SELECT 1 FROM crm_lists l WHERE l.tenant_id = t.tenant_id AND l.list = 'source' AND l.is_system AND l.default_name = k.name)
   GROUP BY t.tenant_id HAVING count(*) = 1)
UPDATE crm_lists l SET default_name = m.name FROM renamed r JOIN missing m USING (tenant_id) WHERE l.id = r.id;
