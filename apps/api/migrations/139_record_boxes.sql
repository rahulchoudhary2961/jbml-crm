-- Hiding and reordering the boxes and tabs on record pages (ADM-13). They are kept like a form layout, under 'boxes:<kind of record>', so
-- the company's, a pipeline's and a person's own arrangement, the own-layout right and row security work as they do for fields.
ALTER TABLE form_layouts DROP CONSTRAINT IF EXISTS form_layouts_entity_check;
ALTER TABLE form_layouts ADD CONSTRAINT form_layouts_entity_check
  CHECK (entity ~ '^(boxes:)?(lead|deal|contact|company|quote|invoice|type:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$');

-- The boxes of a custom record type belong to it as its fields do: one of the company's own types, and gone when the type is.
CREATE OR REPLACE FUNCTION crm_entity_record_type() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.entity ~ '^(boxes:)?type:' THEN
    NEW.record_type_id := substr(NEW.entity, strpos(NEW.entity, 'type:') + 5)::uuid;
    IF NOT EXISTS (SELECT 1 FROM crm_record_types t WHERE t.id = NEW.record_type_id AND t.tenant_id = NEW.tenant_id) THEN
      RAISE EXCEPTION 'That record type does not exist' USING ERRCODE = '23503';
    END IF;
  ELSE
    NEW.record_type_id := NULL;
  END IF;
  RETURN NEW;
END;
$$;
