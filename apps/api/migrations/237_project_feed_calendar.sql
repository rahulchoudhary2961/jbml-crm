-- The feed, the calendar and the files of a project (TSK-18, COL-01, COL-08; 25991003, 25977611, 25990819; docs/TASKS-GAPS.md, part F).
-- project_can() (236) answers for all of them, so a private project is closed here too.

-- ---------------------------------------------------------------- feed
CREATE TABLE project_posts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  project_id UUID NOT NULL,
  author_id UUID NOT NULL REFERENCES users (id),
  body TEXT NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 20000),
  -- pending waits for approval; hidden was taken out of sight by someone who may.
  status TEXT NOT NULL CHECK (status IN ('pending', 'published', 'hidden')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ,
  edited_at TIMESTAMPTZ,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX project_posts_project ON project_posts (project_id, created_at DESC);
CREATE TABLE project_post_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  post_id UUID NOT NULL,
  author_id UUID NOT NULL REFERENCES users (id),
  body TEXT NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 5000),
  status TEXT NOT NULL CHECK (status IN ('pending', 'published', 'hidden')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  edited_at TIMESTAMPTZ,
  FOREIGN KEY (tenant_id, post_id) REFERENCES project_posts (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX project_post_comments_post ON project_post_comments (post_id, created_at);

ALTER TABLE project_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_post_comments ENABLE ROW LEVEL SECURITY;
CREATE POLICY project_posts_select ON project_posts FOR SELECT USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND project_can(project_id, 'post_view')
  AND (status = 'published' OR author_id = NULLIF(current_setting('app.user_id', true), '')::uuid OR project_can(project_id, 'post_hide')));
CREATE POLICY project_posts_insert ON project_posts FOR INSERT WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND author_id = NULLIF(current_setting('app.user_id', true), '')::uuid
  AND (project_can(project_id, 'post_create') OR (status = 'pending' AND project_can(project_id, 'post_premod'))));
CREATE POLICY project_posts_update ON project_posts FOR UPDATE USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    AND ((author_id = NULLIF(current_setting('app.user_id', true), '')::uuid AND can_see_project(project_id)) OR project_can(project_id, 'post_hide') OR project_can(project_id, 'post_moderate')))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    AND (status = 'pending' OR project_can(project_id, 'post_hide') OR project_can(project_id, 'post_moderate') OR (status = 'published' AND project_can(project_id, 'post_create'))));
CREATE POLICY project_posts_delete ON project_posts FOR DELETE USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  AND ((author_id = NULLIF(current_setting('app.user_id', true), '')::uuid AND can_see_project(project_id)) OR project_can(project_id, 'post_moderate')));

-- What a person may do with the comments of a post they can see.
CREATE FUNCTION project_post_can(p_post UUID, p_action TEXT) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM project_posts p WHERE p.id = p_post AND p.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND project_can(p.project_id, 'post_view')
    AND (p.status = 'published' OR p.author_id = NULLIF(current_setting('app.user_id', true), '')::uuid OR project_can(p.project_id, 'post_hide')) AND project_can(p.project_id, p_action))
$$;
CREATE POLICY project_post_comments_select ON project_post_comments FOR SELECT USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND project_post_can(post_id, 'comment_view')
  AND (status = 'published' OR author_id = NULLIF(current_setting('app.user_id', true), '')::uuid OR project_post_can(post_id, 'comment_moderate')));
CREATE POLICY project_post_comments_insert ON project_post_comments FOR INSERT WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND author_id = NULLIF(current_setting('app.user_id', true), '')::uuid
  AND (project_post_can(post_id, 'comment_create') OR (status = 'pending' AND project_post_can(post_id, 'comment_premod'))));
CREATE POLICY project_post_comments_update ON project_post_comments FOR UPDATE USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    AND ((author_id = NULLIF(current_setting('app.user_id', true), '')::uuid AND project_post_can(post_id, 'comment_view')) OR project_post_can(post_id, 'comment_moderate')))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    AND (status = 'pending' OR project_post_can(post_id, 'comment_moderate') OR (status = 'published' AND project_post_can(post_id, 'comment_create'))));
CREATE POLICY project_post_comments_delete ON project_post_comments FOR DELETE USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  AND ((author_id = NULLIF(current_setting('app.user_id', true), '')::uuid AND project_post_can(post_id, 'comment_view')) OR project_post_can(post_id, 'comment_moderate')));
GRANT SELECT, INSERT, UPDATE, DELETE ON project_posts, project_post_comments TO crm_app;

-- A post shows in the main chat the first time everyone can read it.
CREATE FUNCTION project_post_said() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status = 'published' AND NEW.published_at IS NULL THEN
    NEW.published_at := now();
    PERFORM project_event(NEW.project_id, 'posts', jsonb_build_object('type', 'post', 'post_id', NEW.id, 'user_id', NEW.author_id));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER project_posts_said BEFORE INSERT OR UPDATE OF status ON project_posts FOR EACH ROW EXECUTE FUNCTION project_post_said();

-- ---------------------------------------------------------------- calendar
CREATE TABLE project_meetings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  project_id UUID NOT NULL,
  title TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  description TEXT CHECK (length(description) <= 5000),
  location TEXT CHECK (length(location) <= 300),
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  created_by UUID NOT NULL REFERENCES users (id),
  chat_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, chat_id) REFERENCES chats (tenant_id, id) ON DELETE SET NULL (chat_id)
);
CREATE INDEX project_meetings_when ON project_meetings (project_id, starts_at);
CREATE UNIQUE INDEX project_meetings_chat ON project_meetings (chat_id) WHERE chat_id IS NOT NULL;
CREATE TABLE project_meeting_people (
  tenant_id UUID NOT NULL,
  meeting_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  answer TEXT NOT NULL DEFAULT 'invited' CHECK (answer IN ('invited', 'yes', 'no')),
  PRIMARY KEY (meeting_id, user_id),
  FOREIGN KEY (tenant_id, meeting_id) REFERENCES project_meetings (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX project_meeting_people_user ON project_meeting_people (user_id);
-- Invited people always find their meeting; everyone else by the calendar's permissions.
CREATE FUNCTION project_meeting_can(p_meeting UUID, p_action TEXT) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM project_meetings m WHERE m.id = p_meeting AND m.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND can_see_project(m.project_id) AND (
    project_can(m.project_id, CASE p_action WHEN 'view' THEN 'calendar_view' ELSE 'calendar_edit' END) OR m.created_by = NULLIF(current_setting('app.user_id', true), '')::uuid
    OR (p_action = 'view' AND EXISTS (SELECT 1 FROM project_meeting_people p WHERE p.meeting_id = m.id AND p.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid))))
$$;
ALTER TABLE project_meetings ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_meeting_people ENABLE ROW LEVEL SECURITY;
CREATE POLICY project_meetings_select ON project_meetings FOR SELECT USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND project_meeting_can(id, 'view'));
CREATE POLICY project_meetings_insert ON project_meetings FOR INSERT WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND created_by = NULLIF(current_setting('app.user_id', true), '')::uuid AND project_can(project_id, 'calendar_add'));
CREATE POLICY project_meetings_update ON project_meetings FOR UPDATE USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND project_meeting_can(id, 'edit')) WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY project_meetings_delete ON project_meetings FOR DELETE USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND project_meeting_can(id, 'edit'));
CREATE POLICY project_meeting_people_select ON project_meeting_people FOR SELECT USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND project_meeting_can(meeting_id, 'view'));
CREATE POLICY project_meeting_people_insert ON project_meeting_people FOR INSERT WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND project_meeting_can(meeting_id, 'edit'));
CREATE POLICY project_meeting_people_update ON project_meeting_people FOR UPDATE USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY project_meeting_people_delete ON project_meeting_people FOR DELETE USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND project_meeting_can(meeting_id, 'edit'));
GRANT SELECT, INSERT, UPDATE, DELETE ON project_meetings, project_meeting_people TO crm_app;

CREATE FUNCTION project_meeting_said() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM project_event(NEW.project_id, 'meetings', jsonb_build_object('type', 'meeting', 'meeting_id', NEW.id));
  RETURN NULL;
END $$;
CREATE TRIGGER project_meetings_said AFTER INSERT ON project_meetings FOR EACH ROW EXECUTE FUNCTION project_meeting_said();
-- Whoever leaves the project leaves its meetings.
CREATE FUNCTION project_member_leaves_meetings() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM project_meeting_people p USING project_meetings m WHERE m.id = p.meeting_id AND m.project_id = OLD.project_id AND p.user_id = OLD.user_id;
  RETURN NULL;
END $$;
CREATE TRIGGER project_members_meetings AFTER DELETE ON project_members FOR EACH ROW EXECUTE FUNCTION project_member_leaves_meetings();

-- The people of a meeting's chat, and its name, follow the meeting. Whoever wrote there keeps nothing of it once taken out.
CREATE FUNCTION project_meeting_chat_sync(p_meeting UUID) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE m project_meetings;
BEGIN
  IF NOT project_meeting_can(p_meeting, 'edit') THEN RETURN; END IF;
  SELECT * INTO m FROM project_meetings WHERE id = p_meeting;
  UPDATE chats SET name = left(m.title, 100) WHERE id = m.chat_id AND name <> left(m.title, 100);
  DELETE FROM chat_members c WHERE c.chat_id = m.chat_id AND NOT EXISTS (SELECT 1 FROM project_meeting_people p WHERE p.meeting_id = m.id AND p.user_id = c.user_id);
  INSERT INTO chat_members (tenant_id, chat_id, user_id) SELECT m.tenant_id, m.chat_id, p.user_id FROM project_meeting_people p WHERE p.meeting_id = m.id AND m.chat_id IS NOT NULL ON CONFLICT DO NOTHING;
END $$;
-- After a move everyone but the organiser answers again.
CREATE FUNCTION project_meeting_ask_again(p_meeting UUID) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE project_meeting_people p SET answer = 'invited' FROM project_meetings m WHERE m.id = p_meeting AND p.meeting_id = m.id AND p.user_id <> m.created_by AND project_meeting_can(p_meeting, 'edit')
$$;

-- ---------------------------------------------------------------- files kept with the project itself
CREATE TABLE project_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  project_id UUID NOT NULL,
  file_id UUID NOT NULL UNIQUE REFERENCES stored_files (id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  content_type TEXT NOT NULL CHECK (length(content_type) <= 100),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX project_files_project ON project_files (project_id, created_at DESC);
ALTER TABLE project_files ENABLE ROW LEVEL SECURITY;
CREATE POLICY project_files_select ON project_files FOR SELECT USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND project_can(project_id, 'files_view'));
CREATE POLICY project_files_insert ON project_files FOR INSERT WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid AND created_by = NULLIF(current_setting('app.user_id', true), '')::uuid AND project_can(project_id, 'files_add'));
CREATE POLICY project_files_delete ON project_files FOR DELETE USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  AND (project_can(project_id, 'files_delete') OR (created_by = NULLIF(current_setting('app.user_id', true), '')::uuid AND project_can(project_id, 'files_view'))));
GRANT SELECT, INSERT, DELETE ON project_files TO crm_app;
CREATE TRIGGER project_files_cleanup AFTER DELETE ON project_files FOR EACH ROW EXECUTE FUNCTION crm_activity_files_delete_bytes();

REVOKE ALL ON FUNCTION project_post_can(UUID, TEXT), project_meeting_can(UUID, TEXT), project_meeting_chat_sync(UUID), project_meeting_ask_again(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION project_post_can(UUID, TEXT), project_meeting_can(UUID, TEXT), project_meeting_chat_sync(UUID), project_meeting_ask_again(UUID) TO crm_app;
