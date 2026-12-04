-- Add state column to tenants table for GST calculation
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS state TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS gstin TEXT;
CREATE INDEX IF NOT EXISTS tenants_state ON tenants(state) WHERE state IS NOT NULL;
