-- Team: names, plans and seats, owner/admins, invites, deactivation, sign-out
-- (ADM-01, ADM-03, ADM-04). Runs as the table owner so the SECURITY DEFINER
-- functions below can read the global auth tables that crm_app cannot.

ALTER TABLE users ADD COLUMN IF NOT EXISTS full_name TEXT;

-- Plan limits come from PRD "Plans, pricing and limits". New companies start on Free.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS plan TEXT NOT NULL DEFAULT 'free'
  CHECK (plan IN ('free', 'start', 'standard', 'professional', 'enterprise'));
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS seat_limit INTEGER NOT NULL DEFAULT 5 CHECK (seat_limit > 0);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS admin_limit INTEGER NOT NULL DEFAULT 1 CHECK (admin_limit > 0);

ALTER TABLE memberships ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'
  CHECK (status IN ('active', 'deactivated'));
UPDATE memberships SET role = 'member' WHERE role NOT IN ('owner', 'admin', 'member');
ALTER TABLE memberships ADD CONSTRAINT memberships_role_check CHECK (role IN ('owner', 'admin', 'member'));

CREATE TABLE invites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  token_hash TEXT NOT NULL UNIQUE,
  invited_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  accepted_by UUID REFERENCES users(id),
  revoked_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX invites_one_open_per_email ON invites (tenant_id, lower(email))
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

ALTER TABLE invites ENABLE ROW LEVEL SECURITY;
CREATE POLICY invites_tenant ON invites FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON invites TO crm_app;

-- Deactivated people lose access at once (ADM-01).
CREATE OR REPLACE FUNCTION auth_user_tenants(p_user_id UUID)
RETURNS SETOF UUID
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT m.tenant_id FROM memberships m WHERE m.user_id = p_user_id AND m.status = 'active';
$$;

-- Companies a signed-in user belongs to, for the company switcher.
CREATE OR REPLACE FUNCTION auth_user_companies(p_user_id UUID)
RETURNS TABLE (id UUID, name TEXT, role TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT t.id, t.name, m.role FROM memberships m JOIN tenants t ON t.id = m.tenant_id
  WHERE m.user_id = p_user_id AND m.status = 'active'
  ORDER BY m.created_at;
$$;

CREATE OR REPLACE FUNCTION auth_user_profile(p_user_id UUID)
RETURNS TABLE (id UUID, email TEXT, full_name TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT u.id, u.email, u.full_name FROM users u WHERE u.id = p_user_id;
$$;

-- Sign-up with a name.
CREATE OR REPLACE FUNCTION auth_sign_up(
  p_email TEXT, p_password_hash TEXT, p_tenant_name TEXT, p_token_hash TEXT,
  p_expires_at TIMESTAMPTZ, p_full_name TEXT
)
RETURNS TABLE (out_user_id UUID, out_tenant_id UUID)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  r RECORD;
BEGIN
  SELECT * INTO r FROM auth_sign_up(p_email, p_password_hash, p_tenant_name, p_token_hash, p_expires_at);
  UPDATE users SET full_name = NULLIF(trim(p_full_name), '') WHERE users.id = r.out_user_id;
  RETURN QUERY SELECT r.out_user_id, r.out_tenant_id;
END;
$$;

CREATE OR REPLACE FUNCTION auth_end_session(p_token_hash TEXT)
RETURNS VOID
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  DELETE FROM sessions WHERE token_hash = p_token_hash;
$$;

CREATE OR REPLACE FUNCTION auth_set_name(p_user_id UUID, p_full_name TEXT)
RETURNS VOID
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  UPDATE users SET full_name = NULLIF(trim(p_full_name), ''), updated_at = now() WHERE id = p_user_id;
$$;

-- People in the current company (now with names and status).
DROP FUNCTION IF EXISTS tenant_members();
CREATE FUNCTION tenant_members()
RETURNS TABLE (id UUID, email TEXT, role TEXT, full_name TEXT, status TEXT, joined_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT u.id, u.email, m.role, u.full_name, m.status, m.created_at
  FROM memberships m
  JOIN users u ON u.id = m.user_id
  WHERE m.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  ORDER BY m.status, COALESCE(u.full_name, u.email);
$$;
REVOKE ALL ON FUNCTION tenant_members() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenant_members() TO crm_app;

-- Seats in use: active people plus open invites (an invite holds a seat).
CREATE OR REPLACE FUNCTION tenant_seats_for(p_tenant_id UUID)
RETURNS TABLE (used INTEGER, pending INTEGER, seat_limit INTEGER, admins INTEGER, admin_limit INTEGER)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT
    (SELECT count(*)::int FROM memberships m WHERE m.tenant_id = p_tenant_id AND m.status = 'active'),
    (SELECT count(*)::int FROM invites i WHERE i.tenant_id = p_tenant_id
       AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()),
    t.seat_limit,
    (SELECT count(*)::int FROM memberships m WHERE m.tenant_id = p_tenant_id AND m.status = 'active'
       AND m.role IN ('owner', 'admin')),
    t.admin_limit
  FROM tenants t WHERE t.id = p_tenant_id;
$$;

-- Seats for the current company only (the app never passes a company id).
CREATE OR REPLACE FUNCTION tenant_seats()
RETURNS TABLE (used INTEGER, pending INTEGER, seat_limit INTEGER, admins INTEGER, admin_limit INTEGER)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT * FROM tenant_seats_for(NULLIF(current_setting('app.tenant_id', true), '')::uuid);
$$;

-- Admin changes to someone's role or status. The caller must be the owner or an
-- admin of the current company; the owner cannot be changed here.
CREATE OR REPLACE FUNCTION team_update_member(p_user_id UUID, p_role TEXT, p_status TEXT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_actor UUID := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_actor_role TEXT;
  v_target RECORD;
  v_seats RECORD;
BEGIN
  SELECT role INTO v_actor_role FROM memberships
   WHERE tenant_id = v_tenant AND user_id = v_actor AND status = 'active';
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Only the owner or an admin can change the team' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_target FROM memberships WHERE tenant_id = v_tenant AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That person is not in this company' USING ERRCODE = 'P0002';
  END IF;
  IF v_target.role = 'owner' THEN
    RAISE EXCEPTION 'The owner cannot be changed or deactivated' USING ERRCODE = '22023';
  END IF;
  IF p_user_id = v_actor AND p_status = 'deactivated' THEN
    RAISE EXCEPTION 'You cannot deactivate yourself' USING ERRCODE = '22023';
  END IF;
  IF p_role IS NOT NULL AND p_role NOT IN ('admin', 'member') THEN
    RAISE EXCEPTION 'Role must be admin or member' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_seats FROM tenant_seats_for(v_tenant);
  IF p_role = 'admin' AND v_target.role <> 'admin' AND v_seats.admins >= v_seats.admin_limit THEN
    RAISE EXCEPTION 'Your plan allows % admin(s). Upgrade the plan to add more.', v_seats.admin_limit USING ERRCODE = '53400';
  END IF;
  IF p_status = 'active' AND v_target.status <> 'active' AND v_seats.used + v_seats.pending >= v_seats.seat_limit THEN
    RAISE EXCEPTION 'No free seats. Add seats to reactivate this person.' USING ERRCODE = '53400';
  END IF;

  UPDATE memberships
     SET role = COALESCE(p_role, role), status = COALESCE(p_status, status), updated_at = now()
   WHERE tenant_id = v_tenant AND user_id = p_user_id;
  IF p_status = 'deactivated' THEN
    -- Deactivation signs the person out everywhere they only had this company.
    DELETE FROM sessions s WHERE s.user_id = p_user_id
      AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = p_user_id AND m.status = 'active');
  END IF;
END;
$$;

-- Invite details before sign-in (the join page).
CREATE OR REPLACE FUNCTION invite_lookup(p_token_hash TEXT)
RETURNS TABLE (email TEXT, company TEXT, invited_by TEXT, role TEXT, user_exists BOOLEAN, status TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT i.email, t.name, COALESCE(u.full_name, u.email), i.role,
         EXISTS (SELECT 1 FROM users x WHERE lower(x.email) = lower(i.email)),
         CASE WHEN i.revoked_at IS NOT NULL THEN 'revoked'
              WHEN i.accepted_at IS NOT NULL THEN 'accepted'
              WHEN i.expires_at <= now() THEN 'expired'
              ELSE 'open' END
  FROM invites i JOIN tenants t ON t.id = i.tenant_id JOIN users u ON u.id = i.invited_by
  WHERE i.token_hash = p_token_hash;
$$;

-- Accept an invite. A new person gets an account; an existing person must have
-- proved their password in the API first (p_existing_user_id). Single use.
CREATE OR REPLACE FUNCTION invite_accept(
  p_token_hash TEXT, p_existing_user_id UUID, p_password_hash TEXT, p_full_name TEXT,
  p_session_hash TEXT, p_session_expires TIMESTAMPTZ
)
RETURNS TABLE (out_user_id UUID, out_tenant_id UUID)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_inv RECORD;
  v_user UUID;
  v_seats RECORD;
BEGIN
  SELECT * INTO v_inv FROM invites WHERE token_hash = p_token_hash FOR UPDATE;
  IF NOT FOUND OR v_inv.revoked_at IS NOT NULL OR v_inv.accepted_at IS NOT NULL OR v_inv.expires_at <= now() THEN
    RAISE EXCEPTION 'This invite link is no longer valid. Ask for a new one.' USING ERRCODE = '22023';
  END IF;

  IF p_existing_user_id IS NOT NULL THEN
    SELECT id INTO v_user FROM users WHERE id = p_existing_user_id AND lower(email) = lower(v_inv.email);
    IF v_user IS NULL THEN
      RAISE EXCEPTION 'This invite is for a different email address' USING ERRCODE = '22023';
    END IF;
    IF p_full_name IS NOT NULL AND trim(p_full_name) <> '' THEN
      UPDATE users SET full_name = COALESCE(full_name, trim(p_full_name)) WHERE id = v_user;
    END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM users WHERE lower(email) = lower(v_inv.email)) THEN
      RAISE EXCEPTION 'You already have an account. Enter your existing password to join.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO users (email, password_hash, full_name)
    VALUES (lower(v_inv.email), p_password_hash, NULLIF(trim(p_full_name), ''))
    RETURNING id INTO v_user;
  END IF;

  -- The invite already holds a seat, so only check the plan's limit for re-joins.
  SELECT * INTO v_seats FROM tenant_seats_for(v_inv.tenant_id);
  IF v_seats.used + v_seats.pending > v_seats.seat_limit THEN
    RAISE EXCEPTION 'This company has no free seats. Ask an admin to add seats.' USING ERRCODE = '53400';
  END IF;

  INSERT INTO memberships (user_id, tenant_id, role, status)
  VALUES (v_user, v_inv.tenant_id, v_inv.role, 'active')
  ON CONFLICT (user_id, tenant_id) DO UPDATE SET status = 'active', role = EXCLUDED.role, updated_at = now();

  UPDATE invites SET accepted_at = now(), accepted_by = v_user WHERE id = v_inv.id;
  INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (v_user, p_session_hash, p_session_expires);
  RETURN QUERY SELECT v_user, v_inv.tenant_id;
END;
$$;

REVOKE ALL ON FUNCTION auth_user_companies(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_user_profile(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_sign_up(TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_end_session(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_set_name(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION tenant_seats_for(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION tenant_seats() FROM PUBLIC;
REVOKE ALL ON FUNCTION team_update_member(UUID, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION invite_lookup(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION invite_accept(TEXT, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_user_companies(UUID) TO crm_app;
GRANT EXECUTE ON FUNCTION auth_user_profile(UUID) TO crm_app;
GRANT EXECUTE ON FUNCTION auth_sign_up(TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT) TO crm_app;
GRANT EXECUTE ON FUNCTION auth_end_session(TEXT) TO crm_app;
GRANT EXECUTE ON FUNCTION auth_set_name(UUID, TEXT) TO crm_app;
GRANT EXECUTE ON FUNCTION tenant_seats() TO crm_app;
GRANT EXECUTE ON FUNCTION team_update_member(UUID, TEXT, TEXT) TO crm_app;
GRANT EXECUTE ON FUNCTION invite_lookup(TEXT) TO crm_app;
GRANT EXECUTE ON FUNCTION invite_accept(TEXT, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ) TO crm_app;
