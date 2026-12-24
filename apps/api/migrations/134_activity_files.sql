-- Files on activities (CRM-31): up to 10 on a call, a meeting, a to-do or an email, 5 MB each (the limits are the API's, under a lock on the
-- activity).
--
-- * crm_activity_files says which stored file belongs to which activity. A file is visible exactly when its activity is, and an activity
--   exactly when its record is (role scope, recycle bin), so files follow the activity through a merge, a conversion and a hand-over.
-- * The bytes are in stored_files, behind the storage interface of CRM-40. When the line here goes, because the file was removed or because
--   the activity, its record or the company was deleted for good, the bytes go in the same transaction. A record that is only in the
--   recycle bin keeps them.

CREATE TABLE crm_activity_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  activity_id UUID NOT NULL REFERENCES crm_activities(id) ON DELETE CASCADE,
  file_id UUID NOT NULL UNIQUE REFERENCES stored_files(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200 AND length(name) <= 200),
  content_type TEXT NOT NULL CHECK (length(content_type) <= 100),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX crm_activity_files_activity ON crm_activity_files (activity_id, created_at);

ALTER TABLE crm_activity_files ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_activity_files_tenant ON crm_activity_files FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY crm_activity_files_activity ON crm_activity_files AS RESTRICTIVE FOR ALL
  USING (EXISTS (SELECT 1 FROM crm_activities a WHERE a.id = activity_id))
  WITH CHECK (EXISTS (SELECT 1 FROM crm_activities a WHERE a.id = activity_id));
GRANT SELECT, INSERT, DELETE ON crm_activity_files TO crm_app;

-- As documents_delete_files (080): whoever removes the line, its own company's bytes go with it.
CREATE OR REPLACE FUNCTION crm_activity_files_delete_bytes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  DELETE FROM stored_files WHERE tenant_id = OLD.tenant_id AND id = OLD.file_id;
  RETURN NULL;
END $$;
CREATE TRIGGER crm_activity_files_cleanup AFTER DELETE ON crm_activity_files FOR EACH ROW EXECUTE FUNCTION crm_activity_files_delete_bytes();

-- Deleting a stored file looks for it in every table that may point at it. Without these, each file removed would read all documents twice.
CREATE INDEX documents_pdf_file ON documents (pdf_file_id) WHERE pdf_file_id IS NOT NULL;
CREATE INDEX documents_docx_file ON documents (docx_file_id) WHERE docx_file_id IS NOT NULL;
