-- CRM settings: how the lists open for someone with no default view of their own, and which planned activities are
-- marked done when a lead is converted (the rest move to the new record, still open).
ALTER TABLE crm_settings
  ADD COLUMN IF NOT EXISTS default_lead_view TEXT NOT NULL DEFAULT 'list' CHECK (default_lead_view IN ('list', 'board')),
  ADD COLUMN IF NOT EXISTS default_deal_view TEXT NOT NULL DEFAULT 'board' CHECK (default_deal_view IN ('list', 'board')),
  ADD COLUMN IF NOT EXISTS default_invoice_view TEXT NOT NULL DEFAULT 'list' CHECK (default_invoice_view IN ('list', 'board')),
  ADD COLUMN IF NOT EXISTS close_on_convert TEXT[] NOT NULL DEFAULT '{}' CHECK (close_on_convert <@ ARRAY['call', 'meeting', 'todo', 'email']);
