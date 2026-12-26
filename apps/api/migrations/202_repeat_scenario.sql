-- What happens to a known client's new enquiry while repeat leads are switched off (CRM-30): Bitrix24's "legacy lead creation scenario" on,
-- or that off as well. 'open' is how this app has done it so far, so every company keeps what it has. It counts only when repeat_sales is off
-- and the company works with leads.
ALTER TABLE crm_settings ADD COLUMN IF NOT EXISTS repeat_scenario TEXT NOT NULL DEFAULT 'open' CHECK (repeat_scenario IN ('open', 'legacy', 'off'));
