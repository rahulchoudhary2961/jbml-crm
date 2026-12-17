-- A deal is a "repeat deal" when its client had already WON a deal when it was created (CRM-30).
-- 038 compared the other deal's creation date, so a deal created in January and won in March made a
-- deal created in February a repeat deal, though nothing had been won by then. Compare the date the
-- other deal was won (status_updated_at; creation date for a deal that has none) instead.
CREATE OR REPLACE FUNCTION crm_deal_repeat_kind(p_tenant UUID, p_deal UUID, p_contact UUID, p_company UUID, p_lead UUID, p_created TIMESTAMPTZ)
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN (p_contact IS NOT NULL OR p_company IS NOT NULL) AND EXISTS (
      SELECT 1 FROM deals o
       WHERE o.tenant_id = p_tenant AND o.id IS DISTINCT FROM p_deal AND o.deleted_at IS NULL
         AND o.status = 'won' AND COALESCE(o.status_updated_at, o.created_at) <= p_created
         AND ((p_contact IS NOT NULL AND o.contact_id = p_contact) OR (p_company IS NOT NULL AND o.company_id = p_company))
    ) THEN 'deal'
    WHEN p_lead IS NOT NULL AND EXISTS (
      SELECT 1 FROM leads l WHERE l.id = p_lead AND l.tenant_id = p_tenant AND (l.contact_id IS NOT NULL OR l.company_id IS NOT NULL)
    ) THEN 'enquiry'
  END
$$;
REVOKE ALL ON FUNCTION crm_deal_repeat_kind(UUID, UUID, UUID, UUID, UUID, TIMESTAMPTZ) FROM PUBLIC;

-- Every deal again, including ones 038 labelled that no longer qualify.
UPDATE deals d SET repeat_kind = k.kind
  FROM (SELECT id, crm_deal_repeat_kind(tenant_id, id, contact_id, company_id, lead_id, created_at) AS kind FROM deals) k
 WHERE k.id = d.id AND d.repeat_kind IS DISTINCT FROM k.kind;
