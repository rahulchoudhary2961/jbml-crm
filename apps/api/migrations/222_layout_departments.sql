-- A named form layout can also be given to departments (ADM-13); the departments under one get it too.
CREATE TABLE crm_named_layout_departments (
  layout_id UUID NOT NULL REFERENCES crm_named_layouts(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  department_id UUID NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  PRIMARY KEY (layout_id, department_id)
);
ALTER TABLE crm_named_layout_departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_named_layout_departments FORCE ROW LEVEL SECURITY;
CREATE POLICY crm_named_layout_departments_tenant ON crm_named_layout_departments FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON crm_named_layout_departments TO crm_app;
CREATE POLICY crm_named_layout_departments_add ON crm_named_layout_departments AS RESTRICTIVE FOR INSERT
  WITH CHECK ((SELECT crm_right('layout')) AND EXISTS (SELECT 1 FROM crm_named_layouts l WHERE l.id = layout_id));
CREATE POLICY crm_named_layout_departments_remove ON crm_named_layout_departments AS RESTRICTIVE FOR DELETE USING ((SELECT crm_right('layout')));
