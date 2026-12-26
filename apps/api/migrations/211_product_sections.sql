-- Sections of the product catalogue and a photo per product (CRM-09).
-- * A section is a folder: it has a name and may be inside another one. A product is in one section or in none. Every product that exists
--   today is in none, and nothing about it changes.
-- * The pair (company, section) is what products and sections point to, so a section of another company cannot be named.
-- * Seeing sections takes the right to see the catalogue, changing them the right to edit products (210).
-- * The photo's bytes are in stored_files, behind the storage interface of CRM-40.
CREATE TABLE product_sections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  parent_id UUID,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (parent_id IS DISTINCT FROM id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES product_sections (tenant_id, id) ON DELETE SET NULL (parent_id)
);
-- One name once in one place.
CREATE UNIQUE INDEX product_sections_name ON product_sections (tenant_id, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));
CREATE INDEX product_sections_parent ON product_sections (tenant_id, parent_id);

ALTER TABLE product_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_sections FORCE ROW LEVEL SECURITY;
CREATE POLICY product_sections_tenant ON product_sections FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY product_sections_view ON product_sections AS RESTRICTIVE FOR SELECT USING ((SELECT crm_right('catalog_view')));
CREATE POLICY product_sections_ins ON product_sections AS RESTRICTIVE FOR INSERT WITH CHECK ((SELECT crm_right('catalog_edit')));
CREATE POLICY product_sections_upd ON product_sections AS RESTRICTIVE FOR UPDATE USING ((SELECT crm_right('catalog_edit')));
CREATE POLICY product_sections_del ON product_sections AS RESTRICTIVE FOR DELETE USING ((SELECT crm_right('catalog_edit')));
GRANT SELECT, INSERT, UPDATE, DELETE ON product_sections TO crm_app;

ALTER TABLE products ADD COLUMN section_id UUID;
ALTER TABLE products ADD CONSTRAINT products_section_fk FOREIGN KEY (tenant_id, section_id) REFERENCES product_sections (tenant_id, id) ON DELETE SET NULL (section_id);
CREATE INDEX products_section ON products (tenant_id, section_id) WHERE section_id IS NOT NULL;
ALTER TABLE products ADD COLUMN photo_file_id UUID REFERENCES stored_files(id) ON DELETE SET NULL;
