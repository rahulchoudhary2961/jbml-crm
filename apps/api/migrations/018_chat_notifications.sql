-- Messenger (COL-03), tasks from messages (TSK-06) and notifications (COL-12).
-- Chats are visible only to their members, enforced by RLS: admins cannot read
-- other people's private chats (ADM-04).

CREATE TABLE chats (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('direct', 'group')),
  name TEXT,
  -- For a direct chat: the two user ids sorted and joined, so a pair has one chat.
  direct_key TEXT,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, direct_key),
  CHECK ((kind = 'group') = (name IS NOT NULL))
);

CREATE TABLE chat_members (
  tenant_id UUID NOT NULL,
  chat_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  muted BOOLEAN NOT NULL DEFAULT false,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (chat_id, user_id),
  FOREIGN KEY (tenant_id, chat_id) REFERENCES chats (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX chat_members_user ON chat_members (tenant_id, user_id);

CREATE TABLE messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  chat_id UUID NOT NULL,
  author_id UUID NOT NULL REFERENCES users(id),
  body TEXT NOT NULL CHECK (length(trim(body)) > 0 AND length(body) <= 10000),
  parent_id UUID,
  mentions UUID[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  edited_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, chat_id) REFERENCES chats (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, parent_id) REFERENCES messages (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX messages_chat ON messages (tenant_id, chat_id, created_at);

-- A task made from a message links back to it (TSK-06).
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source_message_id UUID;

CREATE TABLE notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  link TEXT,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user ON notifications (tenant_id, user_id, created_at DESC);

-- Is the current user in this chat? SECURITY DEFINER so policies can ask without
-- recursing through chat_members' own policy.
CREATE OR REPLACE FUNCTION is_chat_member(p_chat_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM chat_members m
    WHERE m.chat_id = p_chat_id
      AND m.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
      AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
  );
$$;
REVOKE ALL ON FUNCTION is_chat_member(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION is_chat_member(UUID) TO crm_app;

ALTER TABLE chats ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;

-- Chats: members see them. Anyone in the company may start one (they add themselves).
CREATE POLICY chats_select ON chats FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
         AND (is_chat_member(id) OR created_by = NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE POLICY chats_insert ON chats FOR INSERT
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
              AND created_by = NULLIF(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY chats_update ON chats FOR UPDATE
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND is_chat_member(id))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Members: visible to fellow members; added by members (or the creator while setting up).
CREATE POLICY chat_members_select ON chat_members FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND is_chat_member(chat_id));
CREATE POLICY chat_members_insert ON chat_members FOR INSERT
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
              AND (is_chat_member(chat_id) OR EXISTS (
                SELECT 1 FROM chats c WHERE c.id = chat_id
                  AND c.created_by = NULLIF(current_setting('app.user_id', true), '')::uuid)));
-- Each person updates only their own row (read position, mute).
CREATE POLICY chat_members_update ON chat_members FOR UPDATE
  USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY chat_members_delete ON chat_members FOR DELETE
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND is_chat_member(chat_id));

-- Messages: members read; members write as themselves; authors edit their own.
CREATE POLICY messages_select ON messages FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND is_chat_member(chat_id));
CREATE POLICY messages_insert ON messages FOR INSERT
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND is_chat_member(chat_id)
              AND author_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY messages_update ON messages FOR UPDATE
  USING (author_id = NULLIF(current_setting('app.user_id', true), '')::uuid AND is_chat_member(chat_id))
  WITH CHECK (author_id = NULLIF(current_setting('app.user_id', true), '')::uuid);

-- Notifications: each person sees only their own; anyone in the company can notify a colleague.
CREATE POLICY notifications_select ON notifications FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
         AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY notifications_insert ON notifications FOR INSERT
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY notifications_update ON notifications FOR UPDATE
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
         AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON chats, chat_members, messages, notifications TO crm_app;
