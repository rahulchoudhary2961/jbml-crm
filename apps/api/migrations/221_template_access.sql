-- Who may make documents from a template (CRM-40): chosen people and departments. Both empty means everyone.
ALTER TABLE document_templates
  ADD COLUMN IF NOT EXISTS user_ids UUID[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS department_ids UUID[] NOT NULL DEFAULT '{}';
