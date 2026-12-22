-- Channels (phase 9: CRM-13 inbox, CRM-14 website chat, Instagram, Facebook). Built behind provider interfaces: until a company picks
-- a real provider (none is chosen yet), each channel can use the "test" provider, which sends nothing and records what would have
-- gone out in channel_outbox. Our own website chat needs no provider and works for real.
--
-- * channel_settings: per company and channel, switched on or off, and which provider. No credentials are stored: no real provider
--   exists yet, so there is nothing to store (they come, encrypted, with the first provider).
-- * conversations: one thread per channel and customer address (a phone number, an email thread, a website visitor). It is linked
--   to the lead or deal it belongs to, has the person handling it, open or closed, unread messages, and the chat timings (accepted,
--   first response). A sender on the exceptions list (CRM-35) gets a thread with no record ("blocked").
-- * conversation_messages: messages in and out.
-- * chat_widgets: the website chat's settings and its public key (CRM-14).
--
-- Who sees a conversation: the person it is assigned to, people with the "CRM settings" right (they also see the blocked ones), and
-- anyone who can see its lead or deal, through that record's own row-level security (roles, pipelines, the recycle bin).

CREATE TABLE channel_settings (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('email', 'whatsapp', 'sms', 'telephony', 'website_chat', 'instagram', 'facebook')),
  enabled BOOLEAN NOT NULL DEFAULT false,
  -- 'test': the test provider (records, never sends). 'own': our website chat. NULL: not set up.
  provider TEXT CHECK (provider IS NULL OR provider IN ('test', 'own')),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, kind),
  CHECK (provider <> 'own' OR kind = 'website_chat')
);
ALTER TABLE channel_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY channel_settings_tenant ON channel_settings FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON channel_settings TO crm_app;

CREATE TABLE chat_widgets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- The public key in the embed code: random, long enough not to be guessed.
  key TEXT NOT NULL UNIQUE CHECK (key ~ '^[A-Za-z0-9_-]{20,64}$'),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 100),
  title TEXT NOT NULL DEFAULT 'Chat with us' CHECK (length(title) <= 60),
  greeting TEXT NOT NULL DEFAULT 'Hello! How can we help?' CHECK (length(greeting) <= 300),
  accent TEXT NOT NULL DEFAULT 'blue' CHECK (accent IN ('blue', 'green', 'purple', 'orange', 'ink')),
  ask_contact BOOLEAN NOT NULL DEFAULT true,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX chat_widgets_tenant ON chat_widgets (tenant_id);
ALTER TABLE chat_widgets ENABLE ROW LEVEL SECURITY;
CREATE POLICY chat_widgets_tenant ON chat_widgets FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON chat_widgets TO crm_app;

-- The one lookup a website visitor can make without signing in: an active widget by its key. It names the company; everything after
-- it runs inside that company (row-level security), so a key can never reach another company's conversations.
CREATE OR REPLACE FUNCTION public_chat_widget(p_key TEXT)
RETURNS TABLE (tenant_id UUID, company TEXT, widget JSONB)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT w.tenant_id, t.name, jsonb_build_object('id', w.id, 'name', w.name, 'title', w.title, 'greeting', w.greeting, 'accent', w.accent,
                                                 'ask_contact', w.ask_contact, 'enabled', COALESCE(s.enabled, false))
    FROM chat_widgets w JOIN tenants t ON t.id = w.tenant_id
    LEFT JOIN channel_settings s ON s.tenant_id = w.tenant_id AND s.kind = 'website_chat'
   WHERE w.key = p_key AND w.is_active;
$$;
REVOKE ALL ON FUNCTION public_chat_widget(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_chat_widget(TEXT) TO crm_app;

CREATE TABLE conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'whatsapp', 'sms', 'website_chat', 'instagram', 'facebook')),
  -- The customer's address on the channel: a phone number, an email thread, a social account, a website visitor.
  external_id TEXT NOT NULL CHECK (length(external_id) BETWEEN 1 AND 300),
  widget_id UUID REFERENCES chat_widgets(id) ON DELETE SET NULL,
  -- Website chat: the visitor's secret, stored as a SHA-256 hash; only that browser can read the thread.
  visitor_token_hash TEXT,
  customer_name TEXT CHECK (customer_name IS NULL OR length(customer_name) <= 200),
  customer_phone TEXT CHECK (customer_phone IS NULL OR length(customer_phone) <= 30),
  customer_email TEXT CHECK (customer_email IS NULL OR length(customer_email) <= 200),
  subject TEXT CHECK (subject IS NULL OR length(subject) <= 300),
  lead_id UUID REFERENCES leads(id) ON DELETE SET NULL,
  deal_id UUID REFERENCES deals(id) ON DELETE SET NULL,
  contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL,
  assigned_to UUID REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  -- The sender is on the exceptions list: kept, but no lead or deal was made.
  blocked BOOLEAN NOT NULL DEFAULT false,
  unread INTEGER NOT NULL DEFAULT 0 CHECK (unread >= 0),
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_preview TEXT,
  last_direction TEXT CHECK (last_direction IS NULL OR last_direction IN ('in', 'out')),
  -- When the customer's current wait began (their first message since the last reply); NULL when nobody is waiting.
  waiting_since TIMESTAMPTZ,
  accepted_at TIMESTAMPTZ,
  accepted_by UUID REFERENCES users(id) ON DELETE SET NULL,
  first_response_at TIMESTAMPTZ,
  -- Seconds from the customer's first message to the first reply.
  response_seconds INTEGER,
  -- The open incoming item (CRM-31) this thread put on its record, completed when the thread is closed.
  activity_id UUID REFERENCES crm_activities(id) ON DELETE SET NULL,
  closed_at TIMESTAMPTZ,
  closed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(lead_id, deal_id) <= 1),
  UNIQUE (tenant_id, channel, external_id)
);
CREATE INDEX conversations_list ON conversations (tenant_id, status, last_message_at DESC);
CREATE INDEX conversations_assigned ON conversations (tenant_id, assigned_to, status);
CREATE INDEX conversations_lead ON conversations (lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX conversations_deal ON conversations (deal_id) WHERE deal_id IS NOT NULL;
CREATE INDEX conversations_visitor ON conversations (widget_id, visitor_token_hash) WHERE visitor_token_hash IS NOT NULL;

-- Whether the person may see a channel item linked to a lead or deal and handled by someone. Runs as the person (not SECURITY DEFINER),
-- so the lead's and deal's own policies decide.
CREATE OR REPLACE FUNCTION crm_channel_visible(p_lead UUID, p_deal UUID, p_user UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE
AS $$
  SELECT current_setting('app.system', true) = 'on'
      OR (p_user IS NOT NULL AND p_user = crm_uid())
      OR crm_right('crm_settings')
      OR (p_lead IS NOT NULL AND EXISTS (SELECT 1 FROM leads l WHERE l.id = p_lead))
      OR (p_deal IS NOT NULL AND EXISTS (SELECT 1 FROM deals d WHERE d.id = p_deal))
$$;
GRANT EXECUTE ON FUNCTION crm_channel_visible(UUID, UUID, UUID) TO crm_app;

ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
CREATE POLICY conversations_tenant ON conversations FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY conversations_visible ON conversations AS RESTRICTIVE FOR ALL
  USING (crm_channel_visible(lead_id, deal_id, assigned_to))
  WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON conversations TO crm_app;

CREATE TABLE conversation_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
  author_id UUID REFERENCES users(id) ON DELETE SET NULL,
  external_id TEXT CHECK (external_id IS NULL OR length(external_id) <= 300),
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'sent', 'failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX conversation_messages_thread ON conversation_messages (conversation_id, created_at, id);
ALTER TABLE conversation_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY conversation_messages_tenant ON conversation_messages FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- Visible exactly when the conversation is.
CREATE POLICY conversation_messages_parent ON conversation_messages AS RESTRICTIVE FOR ALL
  USING (EXISTS (SELECT 1 FROM conversations c WHERE c.id = conversation_id))
  WITH CHECK (EXISTS (SELECT 1 FROM conversations c WHERE c.id = conversation_id));
GRANT SELECT, INSERT ON conversation_messages TO crm_app;

-- What the test providers "sent": nothing leaves the building; tests and the settings screen read it here.
CREATE TABLE channel_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'whatsapp', 'sms', 'telephony', 'website_chat', 'instagram', 'facebook')),
  provider TEXT NOT NULL,
  to_address TEXT NOT NULL,
  body TEXT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  external_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX channel_outbox_tenant ON channel_outbox (tenant_id, created_at DESC);
ALTER TABLE channel_outbox ENABLE ROW LEVEL SECURITY;
CREATE POLICY channel_outbox_tenant ON channel_outbox FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT ON channel_outbox TO crm_app;
