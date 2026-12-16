-- Form layouts (ADM-13), after Bitrix24's "CRM item form": sections, shown and hidden fields, and their order.
-- An admin sets the standard layout of a company for each kind of record (and for each deal pipeline);
-- when the company allows it, each person can arrange their own.
-- layout: {"sections": [{"id", "title", "fields": [key]}], "hidden": [key]}, where key is a standard field's
-- name or a custom field's code. A NULL layout means "the built-in arrangement"; the row still holds the
-- company's choice on personal layouts.

CREATE TABLE form_layouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  entity TEXT NOT NULL CHECK (entity IN ('lead', 'deal', 'contact', 'company')),
  -- Deals can have a layout per pipeline; NULL is every pipeline.
  pipeline_id UUID REFERENCES pipelines(id) ON DELETE CASCADE,
  -- NULL is the company's layout; otherwise it is this person's own.
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  layout JSONB CHECK (layout IS NULL OR jsonb_typeof(layout) = 'object'),
  -- On the company's row for the kind of record: may people arrange their own?
  allow_personal BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX form_layouts_scope ON form_layouts (
  tenant_id, entity,
  COALESCE(pipeline_id, '00000000-0000-0000-0000-000000000000'::uuid),
  COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid)
);
ALTER TABLE form_layouts ENABLE ROW LEVEL SECURITY;
-- Everyone reads the company's layouts; a personal layout belongs to one person and nobody else sees or changes it.
CREATE POLICY form_layouts_tenant ON form_layouts FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
         AND (user_id IS NULL OR user_id = NULLIF(current_setting('app.user_id', true), '')::uuid))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
              AND (user_id IS NULL OR user_id = NULLIF(current_setting('app.user_id', true), '')::uuid));
GRANT SELECT, INSERT, UPDATE, DELETE ON form_layouts TO crm_app;
