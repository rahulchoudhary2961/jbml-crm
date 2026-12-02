-- Phase 2: Leads CRUD with duplicate matching and assignment
-- Implements CRM-01: duplicate checks on phone, email, GSTIN
-- Implements CRM-04: assignment rules (foundation)

-- Add columns to leads table
ALTER TABLE leads ADD COLUMN IF NOT EXISTS gstin TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS phone_normalized TEXT; -- E.164 format: +91XXXXXXXXXX
ALTER TABLE leads ADD COLUMN IF NOT EXISTS email_lower TEXT; -- Lowercase for case-insensitive matching
ALTER TABLE leads ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS status_updated_at TIMESTAMP WITH TIME ZONE DEFAULT now();
ALTER TABLE leads ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMP WITH TIME ZONE;

-- Create indexes for faster queries and duplicate detection
CREATE INDEX IF NOT EXISTS leads_tenant_phone_normalized ON leads (tenant_id, phone_normalized)
  WHERE phone_normalized IS NOT NULL;
CREATE INDEX IF NOT EXISTS leads_tenant_email_lower ON leads (tenant_id, email_lower)
  WHERE email_lower IS NOT NULL;
CREATE INDEX IF NOT EXISTS leads_tenant_gstin ON leads (tenant_id, gstin)
  WHERE gstin IS NOT NULL;
CREATE INDEX IF NOT EXISTS leads_tenant_owner_id ON leads (tenant_id, owner_id);
CREATE INDEX IF NOT EXISTS leads_tenant_status ON leads (tenant_id, status);
CREATE INDEX IF NOT EXISTS leads_tenant_created_at ON leads (tenant_id, created_at DESC);

-- Create a view for detecting duplicates (used by the API)
-- A lead is considered a duplicate if another lead in the same tenant has
-- the same phone, email, or GSTIN
CREATE OR REPLACE VIEW leads_with_duplicates AS
SELECT
  l.id,
  l.tenant_id,
  l.name,
  l.phone_normalized,
  l.email_lower,
  l.gstin,
  CASE
    WHEN COUNT(DISTINCT l2.id) FILTER (WHERE l2.id != l.id AND l2.phone_normalized = l.phone_normalized AND l.phone_normalized IS NOT NULL) > 0
      OR COUNT(DISTINCT l2.id) FILTER (WHERE l2.id != l.id AND l2.email_lower = l.email_lower AND l.email_lower IS NOT NULL) > 0
      OR COUNT(DISTINCT l2.id) FILTER (WHERE l2.id != l.id AND l2.gstin = l.gstin AND l.gstin IS NOT NULL) > 0
    THEN TRUE
    ELSE FALSE
  END AS has_duplicates
FROM leads l
LEFT JOIN leads l2 ON
  l.tenant_id = l2.tenant_id AND (
    (l2.phone_normalized = l.phone_normalized AND l.phone_normalized IS NOT NULL) OR
    (l2.email_lower = l.email_lower AND l.email_lower IS NOT NULL) OR
    (l2.gstin = l.gstin AND l.gstin IS NOT NULL)
  )
GROUP BY l.id, l.tenant_id, l.name, l.phone_normalized, l.email_lower, l.gstin;

-- RLS policy for the view (inherit from leads table)
ALTER VIEW leads_with_duplicates OWNER TO crm_owner;
