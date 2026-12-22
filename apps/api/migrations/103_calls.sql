-- Telephony (CRM-15): the call log. Calls come from a telephony provider (none chosen yet: the test provider places nothing and
-- records the call in channel_outbox). Each call is linked to the lead or deal it belongs to and shown on that record; a missed call
-- leaves an incoming item (CRM-31) that counts in the Incoming counter (CRM-32). Visible like a conversation: to the person who took
-- or made it, people with the "CRM settings" right, and anyone who can see its lead or deal.

CREATE TABLE calls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  -- answered and missed are inbound outcomes; dialled is an outbound call handed to the provider; no_answer an outbound one not picked up.
  status TEXT NOT NULL CHECK (status IN ('answered', 'missed', 'dialled', 'no_answer')),
  from_number TEXT NOT NULL CHECK (length(from_number) BETWEEN 1 AND 30),
  to_number TEXT NOT NULL CHECK (length(to_number) BETWEEN 1 AND 30),
  -- The person who took or made the call.
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK (duration_seconds BETWEEN 0 AND 86400),
  recording_url TEXT CHECK (recording_url IS NULL OR (length(recording_url) <= 1000 AND recording_url ~ '^https://')),
  lead_id UUID REFERENCES leads(id) ON DELETE SET NULL,
  deal_id UUID REFERENCES deals(id) ON DELETE SET NULL,
  contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL,
  -- The caller is on the exceptions list: logged, but no lead or deal was made.
  blocked BOOLEAN NOT NULL DEFAULT false,
  provider TEXT NOT NULL DEFAULT 'test',
  external_id TEXT CHECK (external_id IS NULL OR length(external_id) <= 300),
  activity_id UUID REFERENCES crm_activities(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(lead_id, deal_id) <= 1)
);
CREATE INDEX calls_tenant ON calls (tenant_id, started_at DESC);
CREATE INDEX calls_lead ON calls (lead_id, started_at DESC) WHERE lead_id IS NOT NULL;
CREATE INDEX calls_deal ON calls (deal_id, started_at DESC) WHERE deal_id IS NOT NULL;
CREATE INDEX calls_contact ON calls (contact_id, started_at DESC) WHERE contact_id IS NOT NULL;
CREATE UNIQUE INDEX calls_external ON calls (tenant_id, provider, external_id) WHERE external_id IS NOT NULL;
ALTER TABLE calls ENABLE ROW LEVEL SECURITY;
CREATE POLICY calls_tenant ON calls FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY calls_visible ON calls AS RESTRICTIVE FOR ALL
  USING (crm_channel_visible(lead_id, deal_id, user_id))
  WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON calls TO crm_app;
