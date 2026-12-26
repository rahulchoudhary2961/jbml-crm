-- Sales targets for a month, quarter, half-year or year, and for one person, one pipeline or the whole company (CRM-43), after Bitrix24's
-- "Configure sales target". 060 had one person and one month. Half-years and years are the financial year's: they start in April (and October).
--   user_id set: that person; pipeline_id set: that pipeline; neither: the company.
ALTER TABLE sales_targets RENAME COLUMN month TO starts_on;
ALTER TABLE sales_targets ADD COLUMN period TEXT NOT NULL DEFAULT 'month' CHECK (period IN ('month', 'quarter', 'half', 'year'));
ALTER TABLE sales_targets ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE sales_targets ADD COLUMN pipeline_id UUID REFERENCES pipelines(id) ON DELETE CASCADE;
ALTER TABLE sales_targets ADD CONSTRAINT sales_targets_one_subject CHECK (user_id IS NULL OR pipeline_id IS NULL);
ALTER TABLE sales_targets ADD CONSTRAINT sales_targets_start_check CHECK (CASE period
  WHEN 'quarter' THEN extract(month FROM starts_on) IN (1, 4, 7, 10)
  WHEN 'half' THEN extract(month FROM starts_on) IN (4, 10)
  WHEN 'year' THEN extract(month FROM starts_on) = 4
  ELSE true END);
ALTER TABLE sales_targets DROP CONSTRAINT sales_targets_tenant_id_user_id_month_key;
ALTER TABLE sales_targets ADD CONSTRAINT sales_targets_subject_period UNIQUE NULLS NOT DISTINCT (tenant_id, period, starts_on, user_id, pipeline_id);
DROP INDEX sales_targets_month;
CREATE INDEX sales_targets_pipeline ON sales_targets (pipeline_id) WHERE pipeline_id IS NOT NULL;
