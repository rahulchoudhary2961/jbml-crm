-- CRM settings: how long a deal usually takes, and whether winning or losing one dates it that day.
ALTER TABLE crm_settings
  ADD COLUMN IF NOT EXISTS deal_cycle_days INTEGER CHECK (deal_cycle_days BETWEEN 1 AND 730),
  ADD COLUMN IF NOT EXISTS close_date_on_finish BOOLEAN NOT NULL DEFAULT false;
