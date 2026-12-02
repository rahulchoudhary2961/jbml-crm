-- Initial schema with tenant isolation via row-level security

-- Create roles
CREATE ROLE crm_owner NOINHERIT;
CREATE ROLE crm_app NOINHERIT LOGIN;

-- Set password for crm_app (use a strong password in production)
ALTER ROLE crm_app WITH PASSWORD 'crm_app_password';

-- Global tables (not tenant-scoped)

CREATE TABLE IF NOT EXISTS tenants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  UNIQUE(user_id, tenant_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  expires_at TIMESTAMP WITH TIME ZONE NOT NULL
);

-- Tenant-scoped tables

CREATE TABLE IF NOT EXISTS leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  source TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Enable RLS on all tables
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE leads ENABLE ROW LEVEL SECURITY;

-- RLS policies

-- Users: can only view themselves
CREATE POLICY users_self ON users FOR SELECT
  USING (id = current_setting('app.user_id')::uuid);

-- Memberships: can view own memberships
CREATE POLICY memberships_own ON memberships FOR SELECT
  USING (user_id = current_setting('app.user_id')::uuid);

-- Sessions: can only view own sessions
CREATE POLICY sessions_own ON sessions FOR SELECT
  USING (user_id = current_setting('app.user_id')::uuid);

-- Leads: can only view leads from their tenant
CREATE POLICY leads_tenant_isolation ON leads FOR SELECT
  USING (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

CREATE POLICY leads_insert ON leads FOR INSERT
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

CREATE POLICY leads_update ON leads FOR UPDATE
  USING (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

CREATE POLICY leads_delete ON leads FOR DELETE
  USING (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

-- Tenants: users can view their own tenant
CREATE POLICY tenants_own ON tenants FOR SELECT
  USING (
    id IN (
      SELECT tenant_id FROM memberships
      WHERE user_id = current_setting('app.user_id')::uuid
    )
  );

-- Grant permissions to crm_app role (DML only, not table owner)
GRANT CONNECT ON DATABASE jbml_crm TO crm_app;
GRANT USAGE ON SCHEMA public TO crm_app;

-- DML grants (SELECT, INSERT, UPDATE, DELETE)
GRANT SELECT, INSERT, UPDATE, DELETE ON tenants TO crm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON users TO crm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON memberships TO crm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON sessions TO crm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON leads TO crm_app;

-- Sequence grants for UUID generation
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO crm_app;

-- Alter default permissions for future objects
ALTER DEFAULT PRIVILEGES FOR USER crm_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO crm_app;

ALTER DEFAULT PRIVILEGES FOR USER crm_owner IN SCHEMA public
  GRANT USAGE ON SEQUENCES TO crm_app;
