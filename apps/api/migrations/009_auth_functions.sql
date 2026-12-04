-- Sign-up, sign-in and session checks run before any user or tenant is known,
-- so the crm_app role (no BYPASSRLS) cannot read or write the global auth tables
-- directly. These SECURITY DEFINER functions are the only pre-auth entry points.
-- Run this migration as the table owner (postgres) so the functions run with its rights.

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

  INSERT INTO pipeline_stages (pipeline_id, name, position)
  SELECT v_pipeline, s.name, s.position
  FROM (VALUES ('New', 1), ('Qualified', 2), ('Proposal sent', 3), ('Negotiation', 4), ('Won', 5))
       AS s(name, position);

  RETURN v_pipeline;
END;
$$;

REVOKE ALL ON FUNCTION create_default_pipeline(UUID) FROM PUBLIC;

SELECT create_default_pipeline(t.id)
FROM tenants t
WHERE NOT EXISTS (SELECT 1 FROM pipelines p WHERE p.tenant_id = t.id);

CREATE OR REPLACE FUNCTION auth_sign_up(
  p_email TEXT,
  p_password_hash TEXT,
  p_tenant_name TEXT,
  p_token_hash TEXT,
  p_expires_at TIMESTAMPTZ
)
RETURNS TABLE (out_user_id UUID, out_tenant_id UUID)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_user UUID;
  v_tenant UUID;
BEGIN
  INSERT INTO tenants (name) VALUES (p_tenant_name) RETURNING id INTO v_tenant;
  INSERT INTO users (email, password_hash) VALUES (p_email, p_password_hash) RETURNING id INTO v_user;
  INSERT INTO memberships (user_id, tenant_id, role) VALUES (v_user, v_tenant, 'owner');
  INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (v_user, p_token_hash, p_expires_at);
  PERFORM create_default_pipeline(v_tenant);
  RETURN QUERY SELECT v_user, v_tenant;
END;
$$;

CREATE OR REPLACE FUNCTION auth_find_user(p_email TEXT)
RETURNS TABLE (id UUID, email TEXT, password_hash TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT u.id, u.email, u.password_hash FROM users u WHERE u.email = p_email;
$$;

CREATE OR REPLACE FUNCTION auth_create_session(p_user_id UUID, p_token_hash TEXT, p_expires_at TIMESTAMPTZ)
RETURNS VOID
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (p_user_id, p_token_hash, p_expires_at);
$$;

CREATE OR REPLACE FUNCTION auth_session_user(p_token_hash TEXT)
RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT s.user_id FROM sessions s WHERE s.token_hash = p_token_hash AND s.expires_at > now();
$$;

CREATE OR REPLACE FUNCTION auth_user_tenants(p_user_id UUID)
RETURNS SETOF UUID
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT m.tenant_id FROM memberships m WHERE m.user_id = p_user_id;
$$;

REVOKE ALL ON FUNCTION auth_sign_up(TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_find_user(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_create_session(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_session_user(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_user_tenants(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_sign_up(TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ) TO crm_app;
GRANT EXECUTE ON FUNCTION auth_find_user(TEXT) TO crm_app;
GRANT EXECUTE ON FUNCTION auth_create_session(UUID, TEXT, TIMESTAMPTZ) TO crm_app;
GRANT EXECUTE ON FUNCTION auth_session_user(TEXT) TO crm_app;
GRANT EXECUTE ON FUNCTION auth_user_tenants(UUID) TO crm_app;

-- Policies that read app.user_id errored when it was unset; make them return no rows instead.
ALTER POLICY users_self ON users
  USING (id = NULLIF(current_setting('app.user_id', true), '')::uuid);
ALTER POLICY memberships_own ON memberships
  USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
ALTER POLICY sessions_own ON sessions
  USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
ALTER POLICY tenants_own ON tenants
  USING (id IN (
    SELECT tenant_id FROM memberships
    WHERE user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
  ));

-- A request scoped to a tenant may read that tenant's own row (e.g. its GST state).
DROP POLICY IF EXISTS tenants_current ON tenants;
CREATE POLICY tenants_current ON tenants FOR SELECT
  USING (id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
