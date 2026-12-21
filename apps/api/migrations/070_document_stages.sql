-- Quote and invoice stages (CRM-39), after the lead stages (022): each company has one set of stages for quotes and one for
-- invoices, with a name, order, colour and a kind (open, won or lost). A quote's "won" is Accepted and "lost" is Rejected; an
-- invoice's "won" is Paid and "lost" is Cancelled.
--
-- invoices.status stays what it always was, and every place that sets it (payments, sending, cancelling, converting a quote) keeps
-- working. invoices.stage_id is kept in step with it by one trigger: when status changes, the document goes to the stage that
-- stands for that status; when a stage is chosen, the status becomes the one that stage stands for. Nothing else writes stage_id.

CREATE TABLE document_stages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('quote', 'invoice')),
  code TEXT NOT NULL CHECK (code ~ '^[a-z0-9_]{1,40}$'),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
  position INTEGER NOT NULL,
  semantic TEXT NOT NULL CHECK (semantic IN ('open', 'won', 'lost')),
  -- The invoices.status a document has while it is in this stage. A stage the company adds stands for "sent" (open), "accepted" or "rejected".
  status TEXT NOT NULL CHECK (status IN ('draft', 'sent', 'viewed', 'accepted', 'rejected', 'paid', 'overdue', 'cancelled')),
  color TEXT CHECK (color IS NULL OR color IN ('info', 'success', 'warning', 'danger', 'ai', 'neutral', 'amber')),
  -- Stages the app itself moves documents to (new, paid, cancelled, accepted, rejected): they can be renamed but not removed or changed in kind.
  is_system BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, kind, code)
);
CREATE UNIQUE INDEX document_stages_tenant_name ON document_stages (tenant_id, kind, lower(name));
CREATE INDEX document_stages_tenant_position ON document_stages (tenant_id, kind, position);

ALTER TABLE document_stages ENABLE ROW LEVEL SECURITY;
CREATE POLICY document_stages_tenant ON document_stages FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON document_stages TO crm_app;

CREATE OR REPLACE FUNCTION seed_document_stages(p_tenant_id UUID)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  INSERT INTO document_stages (tenant_id, kind, code, name, position, semantic, status, color, is_system)
  VALUES (p_tenant_id, 'quote', 'draft', 'Draft', 1, 'open', 'draft', 'neutral', true),
         (p_tenant_id, 'quote', 'sent', 'Sent', 2, 'open', 'sent', 'info', false),
         (p_tenant_id, 'quote', 'viewed', 'Viewed', 3, 'open', 'viewed', 'ai', false),
         (p_tenant_id, 'quote', 'accepted', 'Accepted', 4, 'won', 'accepted', 'success', true),
         (p_tenant_id, 'quote', 'rejected', 'Rejected', 5, 'lost', 'rejected', 'danger', true),
         (p_tenant_id, 'invoice', 'draft', 'Draft', 1, 'open', 'draft', 'neutral', true),
         (p_tenant_id, 'invoice', 'sent', 'Sent', 2, 'open', 'sent', 'info', false),
         (p_tenant_id, 'invoice', 'viewed', 'Viewed', 3, 'open', 'viewed', 'ai', false),
         (p_tenant_id, 'invoice', 'overdue', 'Overdue', 4, 'open', 'overdue', 'danger', false),
         (p_tenant_id, 'invoice', 'paid', 'Paid', 5, 'won', 'paid', 'success', true),
         (p_tenant_id, 'invoice', 'cancelled', 'Cancelled', 6, 'lost', 'cancelled', 'neutral', true)
  ON CONFLICT (tenant_id, kind, code) DO NOTHING;
$$;
REVOKE ALL ON FUNCTION seed_document_stages(UUID) FROM PUBLIC;

CREATE OR REPLACE FUNCTION tenants_seed_document_stages() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM seed_document_stages(NEW.id);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION tenants_seed_document_stages() FROM PUBLIC;
CREATE TRIGGER tenants_document_stages AFTER INSERT ON tenants
  FOR EACH ROW EXECUTE FUNCTION tenants_seed_document_stages();

SELECT seed_document_stages(id) FROM tenants;

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS stage_id UUID REFERENCES document_stages(id);
CREATE INDEX IF NOT EXISTS invoices_tenant_stage ON invoices (tenant_id, invoice_type, stage_id);

-- The stage that stands for a status: the one with that code, else one that sets that status, else the first of the same kind of outcome.
CREATE OR REPLACE FUNCTION document_stage_for(p_tenant UUID, p_kind TEXT, p_status TEXT) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT id FROM document_stages WHERE tenant_id = p_tenant AND kind = p_kind
   ORDER BY (code = p_status) DESC, (status = p_status) DESC,
            (semantic = CASE WHEN p_status IN ('paid', 'accepted') THEN 'won' WHEN p_status IN ('cancelled', 'rejected') THEN 'lost' ELSE 'open' END) DESC,
            position
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION document_stage_for(UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION document_stage_for(UUID, TEXT, TEXT) TO crm_app;

CREATE OR REPLACE FUNCTION invoices_sync_stage() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  st document_stages%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.stage_id IS NOT NULL AND OLD.stage_id IS NOT NULL AND NEW.stage_id IS DISTINCT FROM OLD.stage_id
     AND NEW.status IS NOT DISTINCT FROM OLD.status AND NEW.invoice_type IS NOT DISTINCT FROM OLD.invoice_type THEN
    -- A stage was chosen: the status follows it.
    SELECT * INTO st FROM document_stages WHERE id = NEW.stage_id;
    IF NOT FOUND OR st.tenant_id <> NEW.tenant_id OR st.kind <> NEW.invoice_type THEN
      RAISE EXCEPTION 'That stage does not belong to this kind of document' USING ERRCODE = '23514';
    END IF;
    IF st.semantic = 'open' AND NOT st.is_system AND st.status = 'sent' THEN
      -- A stage the company added: a document that is already sent or viewed keeps that.
      NEW.status := CASE WHEN OLD.status IN ('sent', 'viewed', 'overdue') THEN OLD.status ELSE 'sent' END;
    ELSE
      NEW.status := st.status;
    END IF;
    IF NEW.status = 'sent' AND NEW.sent_at IS NULL THEN NEW.sent_at := now(); END IF;
  ELSIF TG_OP = 'INSERT' AND NEW.stage_id IS NOT NULL THEN
    SELECT * INTO st FROM document_stages WHERE id = NEW.stage_id;
    IF NOT FOUND OR st.tenant_id <> NEW.tenant_id OR st.kind <> NEW.invoice_type THEN
      RAISE EXCEPTION 'That stage does not belong to this kind of document' USING ERRCODE = '23514';
    END IF;
  ELSIF TG_OP = 'INSERT' OR NEW.stage_id IS NULL OR NEW.status IS DISTINCT FROM OLD.status OR NEW.invoice_type IS DISTINCT FROM OLD.invoice_type THEN
    -- The status changed (or there is no stage yet): the stage follows it. A document already in a stage that sets this status stays in it.
    IF TG_OP = 'UPDATE' AND NEW.stage_id IS NOT NULL AND NEW.invoice_type IS NOT DISTINCT FROM OLD.invoice_type AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
      RETURN NEW;
    END IF;
    NEW.stage_id := document_stage_for(NEW.tenant_id, NEW.invoice_type, COALESCE(NEW.status, 'draft'));
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION invoices_sync_stage() FROM PUBLIC;
CREATE TRIGGER invoices_stage_sync BEFORE INSERT OR UPDATE OF status, stage_id, invoice_type ON invoices
  FOR EACH ROW EXECUTE FUNCTION invoices_sync_stage();

-- Every quote and invoice already there gets the stage of its status.
UPDATE invoices SET stage_id = document_stage_for(tenant_id, invoice_type, COALESCE(status, 'draft')) WHERE stage_id IS NULL;
