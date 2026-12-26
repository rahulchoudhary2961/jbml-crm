-- The boards' quick form and cards (CRM-03, CRM-06, ADM-13), after Bitrix24's "Quick creation and preview form in Kanban": which fields the
-- quick form of a kind of record asks for, and which ones its cards show. A company's row (no person) is the default for everyone; a
-- person's own row goes before it. A list that is NULL was never chosen: the next one down decides, and last the built-in set.
CREATE TABLE crm_board_fields (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  entity TEXT NOT NULL CHECK (entity ~ '^(lead|deal|quote|invoice|type:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$'),
  record_type_id UUID REFERENCES crm_record_types(id) ON DELETE CASCADE,
  quick TEXT[],
  card TEXT[],
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX crm_board_fields_scope ON crm_board_fields (tenant_id, entity, COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX crm_board_fields_user ON crm_board_fields (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX crm_board_fields_type ON crm_board_fields (record_type_id) WHERE record_type_id IS NOT NULL;
CREATE TRIGGER crm_board_fields_record_type BEFORE INSERT OR UPDATE OF entity ON crm_board_fields FOR EACH ROW EXECUTE FUNCTION crm_entity_record_type();

ALTER TABLE crm_board_fields ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_board_fields_tenant ON crm_board_fields FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
         AND (user_id IS NULL OR user_id = NULLIF(current_setting('app.user_id', true), '')::uuid))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
         AND (user_id IS NULL OR user_id = NULLIF(current_setting('app.user_id', true), '')::uuid));
-- One's own choice needs the right to arrange one's own forms, as the form layouts do (138).
CREATE POLICY crm_board_fields_own ON crm_board_fields AS RESTRICTIVE FOR ALL
  USING (user_id IS NULL OR (SELECT crm_right('own_layout')))
  WITH CHECK (user_id IS NULL OR (SELECT crm_right('own_layout')));
GRANT SELECT, INSERT, UPDATE, DELETE ON crm_board_fields TO crm_app;
