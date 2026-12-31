-- CRM settings: show "5 min ago" style times on lists, and stop marking a record overdue once its to-do is this old.
ALTER TABLE crm_settings
  ADD COLUMN IF NOT EXISTS relative_times BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS hide_status_days INTEGER CHECK (hide_status_days IN (30, 60, 90));
