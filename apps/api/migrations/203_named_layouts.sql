-- Named form layouts for chosen employees (ADM-13, after Bitrix24's "CRM item form layouts"): an admin makes a layout, names it and says who
-- gets it; for deals each belongs to one pipeline, or to every one. A person switches between the standard layout, their own and the ones
-- given to them, and the choice is kept. Kept apart from form_layouts, so what companies have today works as before.
CREATE TABLE crm_named_layouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- A kind of record, or one of the company's own as 'type:<id>'; the fields of its form only.
  entity TEXT NOT NULL CHECK (entity ~ '^(lead|deal|contact|company|quote|invoice|type:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$'),
  record_type_id UUID REFERENCES crm_record_types(id) ON DELETE CASCADE,
  pipeline_id UUID REFERENCES pipelines(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  -- NULL is the built-in arrangement.
  layout JSONB,
  -- Everyone, people who join later included ("Auto apply").
  for_everyone BOOLEAN NOT NULL DEFAULT false,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (pipeline_id IS NULL OR entity = 'deal')
);
CREATE UNIQUE INDEX crm_named_layouts_name ON crm_named_layouts (tenant_id, entity, COALESCE(pipeline_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));
CREATE TRIGGER crm_named_layouts_record_type BEFORE INSERT OR UPDATE OF entity ON crm_named_layouts FOR EACH ROW EXECUTE FUNCTION crm_entity_record_type();

CREATE TABLE crm_named_layout_people (
  layout_id UUID NOT NULL REFERENCES crm_named_layouts(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (layout_id, user_id)
);
CREATE INDEX crm_named_layout_people_user ON crm_named_layout_people (tenant_id, user_id);

-- What a person switched to, for a kind of record and, for deals, a pipeline. It counts only while it is still open to them.
CREATE TABLE crm_layout_choices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entity TEXT NOT NULL,
  pipeline_id UUID REFERENCES pipelines(id) ON DELETE CASCADE,
  choice TEXT NOT NULL CHECK (choice IN ('standard', 'personal', 'named')),
  layout_id UUID REFERENCES crm_named_layouts(id) ON DELETE CASCADE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((choice = 'named') = (layout_id IS NOT NULL))
);
CREATE UNIQUE INDEX crm_layout_choices_scope ON crm_layout_choices (tenant_id, user_id, entity, COALESCE(pipeline_id, '00000000-0000-0000-0000-000000000000'::uuid));

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['crm_named_layouts', 'crm_named_layout_people', 'crm_layout_choices'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON %I FOR ALL
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t || '_tenant', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO crm_app', t);
  END LOOP;
END $$;
-- Making, changing and handing out layouts needs the right to change the standard form layout; everyone in the company may read them.
CREATE POLICY crm_named_layouts_add ON crm_named_layouts AS RESTRICTIVE FOR INSERT WITH CHECK ((SELECT crm_right('layout')));
CREATE POLICY crm_named_layouts_change ON crm_named_layouts AS RESTRICTIVE FOR UPDATE USING ((SELECT crm_right('layout')));
CREATE POLICY crm_named_layouts_remove ON crm_named_layouts AS RESTRICTIVE FOR DELETE USING ((SELECT crm_right('layout')));
CREATE POLICY crm_named_layout_people_add ON crm_named_layout_people AS RESTRICTIVE FOR INSERT
  WITH CHECK ((SELECT crm_right('layout')) AND EXISTS (SELECT 1 FROM crm_named_layouts l WHERE l.id = layout_id));
CREATE POLICY crm_named_layout_people_remove ON crm_named_layout_people AS RESTRICTIVE FOR DELETE USING ((SELECT crm_right('layout')));
-- A person's choice is theirs alone.
CREATE POLICY crm_layout_choices_own ON crm_layout_choices AS RESTRICTIVE FOR ALL
  USING (user_id = crm_uid() OR current_setting('app.system', true) = 'on')
  WITH CHECK (user_id = crm_uid() OR current_setting('app.system', true) = 'on');
