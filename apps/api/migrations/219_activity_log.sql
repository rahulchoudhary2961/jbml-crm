-- ADM-10: admin actions, sign-ins, exports, deletions and (when switched on) record views. Nobody can edit or delete an
-- entry: the app role may only read and add. Entries are never purged; they go only when the whole company is deleted.
CREATE TABLE activity_log (
  id BIGSERIAL PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- No foreign key: removing a person must not rewrite what they did. The name is kept as it was.
  user_id UUID,
  user_name TEXT,
  category TEXT NOT NULL CHECK (category IN ('admin', 'signin', 'export', 'view', 'delete')),
  action TEXT NOT NULL CHECK (length(action) <= 200),
  detail TEXT CHECK (length(detail) <= 500),
  record_type TEXT,
  record_id UUID,
  ip TEXT CHECK (length(ip) <= 100)
);
CREATE INDEX activity_log_tenant ON activity_log (tenant_id, id DESC);
CREATE INDEX activity_log_views ON activity_log (tenant_id, record_id, user_id, at DESC) WHERE category = 'view';
ALTER TABLE activity_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY activity_log_tenant ON activity_log FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
REVOKE ALL ON activity_log FROM crm_app;
GRANT SELECT, INSERT ON activity_log TO crm_app;
GRANT USAGE ON SEQUENCE activity_log_id_seq TO crm_app;

-- Which record views are logged (off unless switched on), and how close together two views count as one.
ALTER TABLE crm_settings
  ADD COLUMN IF NOT EXISTS log_record_views BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS view_group_minutes INTEGER NOT NULL DEFAULT 60 CHECK (view_group_minutes BETWEEN 1 AND 1440);

-- A record put in the recycle bin, however it got there.
CREATE OR REPLACE FUNCTION activity_log_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  j JSONB := to_jsonb(NEW);
  v_user UUID := COALESCE(NEW.deleted_by, NULLIF(current_setting('app.user_id', true), '')::uuid);
BEGIN
  INSERT INTO activity_log (tenant_id, user_id, user_name, category, action, detail, record_type, record_id)
  VALUES (NEW.tenant_id, v_user, (SELECT COALESCE(full_name, email) FROM users WHERE id = v_user), 'delete',
          'Deleted a ' || TG_ARGV[0],
          left(COALESCE(j->>'name', NULLIF(concat_ws(' ', j->>'first_name', j->>'last_name'), ''), j->>'invoice_number', j->>'title'), 500),
          TG_ARGV[0], NEW.id);
  RETURN NEW;
END;
$$;
DO $$
DECLARE t RECORD;
BEGIN
  FOR t IN SELECT * FROM (VALUES ('leads', 'lead'), ('deals', 'deal'), ('contacts', 'contact'), ('companies', 'company'),
                                 ('invoices', 'quote or invoice'), ('crm_items', 'item'), ('tasks', 'task')) AS x(tbl, what)
  LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER UPDATE OF deleted_at ON %I FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION activity_log_delete(%L)', t.tbl || '_activity_log', t.tbl, t.what);
  END LOOP;
END;
$$;

-- A sign-in, or a wrong password for a known address, goes to the log of every company the person is active in. The caller
-- has no company yet, hence the definer's rights.
CREATE OR REPLACE FUNCTION activity_log_signin(p_email TEXT, p_ok BOOLEAN, p_ip TEXT)
RETURNS VOID
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  INSERT INTO activity_log (tenant_id, user_id, user_name, category, action, ip)
  SELECT m.tenant_id, u.id, COALESCE(u.full_name, u.email), 'signin',
         CASE WHEN p_ok THEN 'Signed in' ELSE 'Sign-in failed: wrong password' END, left(p_ip, 100)
    FROM users u JOIN memberships m ON m.user_id = u.id AND m.status = 'active'
   WHERE lower(u.email) = lower(trim(p_email));
$$;
REVOKE ALL ON FUNCTION activity_log_signin(TEXT, BOOLEAN, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION activity_log_signin(TEXT, BOOLEAN, TEXT) TO crm_app;
