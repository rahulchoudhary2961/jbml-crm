-- Document templates (CRM-40): a template can be switched off, placed in the list, and kept to some deal pipelines.
ALTER TABLE document_templates
  ADD COLUMN is_active BOOLEAN NOT NULL DEFAULT true,
  -- Lower comes first.
  ADD COLUMN sort INTEGER NOT NULL DEFAULT 500 CHECK (sort BETWEEN 0 AND 100000),
  -- Deal templates only. None means every pipeline.
  ADD COLUMN pipeline_ids UUID[] NOT NULL DEFAULT '{}';
