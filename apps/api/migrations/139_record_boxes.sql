-- Hiding and reordering the boxes and tabs on record pages (ADM-13). They are kept like a form layout, under 'boxes:<kind of record>', so
-- the company's, a pipeline's and a person's own arrangement, the own-layout right and row security work as they do for fields.
ALTER TABLE form_layouts DROP CONSTRAINT IF EXISTS form_layouts_entity_check;
ALTER TABLE form_layouts ADD CONSTRAINT form_layouts_entity_check
  CHECK (entity ~ '^(boxes:)?(lead|deal|contact|company|quote|invoice|type:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$');
