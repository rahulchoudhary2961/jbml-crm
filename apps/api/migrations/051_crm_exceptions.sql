-- Exceptions list (CRM-35): phone numbers and emails that never create a lead or deal on their own from an incoming email or call.
--
-- As in Bitrix24, web forms and chats are not blocked, and a reply on an existing email thread is still logged: only the channels
-- that open a NEW lead or deal from a stranger (email and telephony, phase 9) ask this list, through crm_exception_blocked().
-- Marking a lead "do not contact" adds its phone numbers and emails here (lead_id remembers which lead did), and allowing contact
-- again takes those entries off.

CREATE TABLE crm_exceptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('phone', 'email')),
  -- As typed (shown in the list) and normalised (what is matched): +91XXXXXXXXXX for a phone, lower case for an email.
  value TEXT NOT NULL CHECK (length(value) BETWEEN 3 AND 254),
  key TEXT NOT NULL CHECK (length(key) BETWEEN 3 AND 254),
  comment TEXT CHECK (comment IS NULL OR length(comment) <= 300),
  lead_id UUID REFERENCES leads(id) ON DELETE SET NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, kind, key)
);
CREATE INDEX crm_exceptions_lead ON crm_exceptions (lead_id) WHERE lead_id IS NOT NULL;

ALTER TABLE crm_exceptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_exceptions_tenant ON crm_exceptions FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- Entries can be added, have their comment changed, and be removed. Nothing else about one changes.
GRANT SELECT, INSERT, DELETE ON crm_exceptions TO crm_app;
GRANT UPDATE (comment) ON crm_exceptions TO crm_app;

-- Whether a phone number or an email is on the list. For the channels that would open a new lead or deal; a definer function, so
-- it answers for the company whoever (or whatever job) asks.
CREATE OR REPLACE FUNCTION crm_exception_blocked(p_tenant UUID, p_phone TEXT, p_email TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM crm_exceptions e
     WHERE e.tenant_id = p_tenant
       AND ((e.kind = 'phone' AND e.key = norm_phone(NULLIF(trim(p_phone), '')))
         OR (e.kind = 'email' AND e.key = lower(NULLIF(trim(p_email), ''))))
  )
$$;
REVOKE ALL ON FUNCTION crm_exception_blocked(UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_exception_blocked(UUID, TEXT, TEXT) TO crm_app;

-- Leads already marked "do not contact" are on the list from the start.
INSERT INTO crm_exceptions (tenant_id, kind, value, key, comment, lead_id)
SELECT k.tenant_id, k.kind, k.key, k.key, 'Marked do not contact on a lead', min(k.lead_id::text)::uuid
  FROM lead_point_keys k JOIN leads l ON l.id = k.lead_id
 WHERE l.excluded_at IS NOT NULL AND l.deleted_at IS NULL AND k.kind IN ('phone', 'email')
 GROUP BY k.tenant_id, k.kind, k.key
ON CONFLICT (tenant_id, kind, key) DO NOTHING;
