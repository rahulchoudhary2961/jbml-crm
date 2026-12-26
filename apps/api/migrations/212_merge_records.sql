-- Merging contacts, companies and deals, and finding duplicates (CRM-01, CRM-22).
-- * The records merged into another one go to the recycle bin with their own fields; everything that pointed to them points to the kept one.
-- * Quotes and invoices only get another link. What is printed on them (bill_to_*, number, amounts) is never touched, and they are never merged.

-- A deal's lines tell the story of the deal they were written for: reports must not read them as moves of the kept one (as 136 for leads).
ALTER TABLE deal_activities ADD COLUMN IF NOT EXISTS merged_from UUID;
COMMENT ON COLUMN deal_activities.merged_from IS 'The deal this line was written for, when that deal was merged into another; null otherwise.';

-- Pairs somebody said are not the same, so that the search for duplicates does not show them again. The smaller id is always first.
CREATE TABLE crm_not_duplicates (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('contact', 'company')),
  a_id UUID NOT NULL,
  b_id UUID NOT NULL,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, kind, a_id, b_id),
  CHECK (a_id < b_id)
);
CREATE INDEX crm_not_duplicates_b ON crm_not_duplicates (tenant_id, kind, b_id);
ALTER TABLE crm_not_duplicates ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_not_duplicates FORCE ROW LEVEL SECURITY;
CREATE POLICY crm_not_duplicates_tenant ON crm_not_duplicates FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, DELETE ON crm_not_duplicates TO crm_app;

-- Off for everybody until a company switches it on.
ALTER TABLE crm_settings ADD COLUMN IF NOT EXISTS auto_merge_duplicates BOOLEAN NOT NULL DEFAULT false;

-- The chats of records merged into one (182): the kept record keeps its own chat, or takes the one last written in; any further one becomes an
-- ordinary group chat of the people in it. Leads use this too. The caller has checked that the person may merge the records.
CREATE OR REPLACE FUNCTION crm_merge_chats(p_kind TEXT, p_keep UUID, p_others UUID[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
BEGIN
  UPDATE chats SET record_id = p_keep WHERE id = (
      SELECT id FROM chats WHERE tenant_id = v_tenant AND record_type = p_kind AND record_id = ANY(p_others) ORDER BY last_message_at DESC, id LIMIT 1)
    AND NOT EXISTS (SELECT 1 FROM chats k WHERE k.tenant_id = v_tenant AND k.record_id = p_keep);
  UPDATE chats SET record_type = NULL, record_id = NULL WHERE tenant_id = v_tenant AND record_type = p_kind AND record_id = ANY(p_others);
END $$;
REVOKE ALL ON FUNCTION crm_merge_chats(TEXT, UUID, UUID[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_merge_chats(TEXT, UUID, UUID[]) TO crm_app;

/*
 * Points everything that belongs to the records in p_others to p_keep. THE ONE PLACE for this: a new table or column that refers to a
 * contact, a company or a deal gets its line here (test/merge-records.spec.ts fails while a foreign key is missing).
 * It sees records in the recycle bin and those outside the person's role too, or purging the bin would break or lose them. The caller has
 * checked that the person may edit and delete the records; every row here is held to the company of the request.
 */
CREATE OR REPLACE FUNCTION crm_merge_links(p_kind TEXT, p_keep UUID, p_others UUID[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant UUID := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_skip TEXT := COALESCE(current_setting('app.skip_history', true), '');
  v_found INTEGER;
  f RECORD;
BEGIN
  IF v_tenant IS NULL OR p_kind NOT IN ('contact', 'company', 'deal') OR p_keep IS NULL OR p_keep = ANY(p_others) THEN
    RAISE EXCEPTION 'crm_merge_links: bad arguments';
  END IF;
  EXECUTE format('SELECT count(*) FROM %I WHERE tenant_id = $1 AND id = ANY($2)', CASE p_kind WHEN 'contact' THEN 'contacts' WHEN 'company' THEN 'companies' ELSE 'deals' END)
    INTO v_found USING v_tenant, p_others || p_keep;
  IF v_found <> cardinality(p_others) + 1 THEN RAISE EXCEPTION 'crm_merge_links: a record is not of this company'; END IF;
  -- The merge is told once, on the kept record, and not as a change of every person, quote and invoice that moves with it.
  PERFORM set_config('app.skip_history', 'on', true);

  IF p_kind = 'contact' THEN
    UPDATE deals SET contact_id = p_keep WHERE tenant_id = v_tenant AND contact_id = ANY(p_others);
    UPDATE leads SET contact_id = p_keep WHERE tenant_id = v_tenant AND contact_id = ANY(p_others);
    UPDATE leads SET converted_contact_id = p_keep WHERE tenant_id = v_tenant AND converted_contact_id = ANY(p_others);
    UPDATE invoices SET contact_id = p_keep WHERE tenant_id = v_tenant AND contact_id = ANY(p_others);
    UPDATE crm_activities SET contact_id = p_keep WHERE tenant_id = v_tenant AND contact_id = ANY(p_others);
    -- The people invited to an activity, each once and in their order.
    UPDATE crm_activities c SET customer_ids = (
        SELECT array_agg(x.id ORDER BY x.n) FROM (
          SELECT CASE WHEN u.id = ANY(p_others) THEN p_keep ELSE u.id END AS id, min(u.n) AS n FROM unnest(c.customer_ids) WITH ORDINALITY AS u(id, n) GROUP BY 1) x)
      WHERE c.tenant_id = v_tenant AND c.customer_ids && p_others;
    UPDATE calls SET contact_id = p_keep WHERE tenant_id = v_tenant AND contact_id = ANY(p_others);
    UPDATE conversations SET contact_id = p_keep WHERE tenant_id = v_tenant AND contact_id = ANY(p_others);
    UPDATE deal_recurring SET contact_id = p_keep WHERE tenant_id = v_tenant AND contact_id = ANY(p_others);
    -- The further people of a repeating deal, each once and in their order, and not the first contact again.
    UPDATE deal_recurring c SET extra_contact_ids = COALESCE((
        SELECT array_agg(x.id ORDER BY x.n) FROM (
          SELECT CASE WHEN u.id = ANY(p_others) THEN p_keep ELSE u.id END AS id, min(u.n) AS n FROM unnest(c.extra_contact_ids) WITH ORDINALITY AS u(id, n) GROUP BY 1) x
         WHERE x.id IS DISTINCT FROM c.contact_id), '{}')
      WHERE c.tenant_id = v_tenant AND c.extra_contact_ids && (p_others || p_keep);
    -- A deal's further contacts (181): the kept person once, and not beside themselves as the first contact.
    DELETE FROM deal_contacts l USING (
        SELECT x.deal_id, x.contact_id, row_number() OVER (PARTITION BY x.deal_id ORDER BY (x.contact_id = p_keep) DESC, x.position, x.contact_id) AS n, d.contact_id = p_keep AS first
          FROM deal_contacts x JOIN deals d ON d.id = x.deal_id WHERE x.tenant_id = v_tenant AND x.contact_id = ANY(p_others || p_keep)) d
      WHERE d.deal_id = l.deal_id AND d.contact_id = l.contact_id AND (d.n > 1 OR d.first);
    UPDATE deal_contacts SET contact_id = p_keep WHERE tenant_id = v_tenant AND contact_id = ANY(p_others);
    UPDATE form_personal_links SET contact_id = p_keep WHERE tenant_id = v_tenant AND contact_id = ANY(p_others);
    UPDATE crm_history SET contact_id = p_keep WHERE tenant_id = v_tenant AND contact_id = ANY(p_others);
    DELETE FROM crm_item_links l USING (
        SELECT id, row_number() OVER (PARTITION BY item_id ORDER BY (contact_id = p_keep) DESC, created_at, id) AS n
          FROM crm_item_links WHERE tenant_id = v_tenant AND contact_id = ANY(p_others || p_keep)) d
      WHERE d.id = l.id AND d.n > 1;
    UPDATE crm_item_links SET contact_id = p_keep WHERE tenant_id = v_tenant AND contact_id = ANY(p_others);
  ELSIF p_kind = 'company' THEN
    UPDATE contacts SET company_id = p_keep WHERE tenant_id = v_tenant AND company_id = ANY(p_others);
    UPDATE deals SET company_id = p_keep WHERE tenant_id = v_tenant AND company_id = ANY(p_others);
    UPDATE leads SET company_id = p_keep WHERE tenant_id = v_tenant AND company_id = ANY(p_others);
    UPDATE leads SET converted_company_id = p_keep WHERE tenant_id = v_tenant AND converted_company_id = ANY(p_others);
    UPDATE crm_activities SET company_id = p_keep WHERE tenant_id = v_tenant AND company_id = ANY(p_others);
    UPDATE deal_recurring SET company_id = p_keep WHERE tenant_id = v_tenant AND company_id = ANY(p_others);
    UPDATE crm_history SET company_id = p_keep WHERE tenant_id = v_tenant AND company_id = ANY(p_others);
    DELETE FROM crm_item_links l USING (
        SELECT id, row_number() OVER (PARTITION BY item_id ORDER BY (company_id = p_keep) DESC, created_at, id) AS n
          FROM crm_item_links WHERE tenant_id = v_tenant AND company_id = ANY(p_others || p_keep)) d
      WHERE d.id = l.id AND d.n > 1;
    UPDATE crm_item_links SET company_id = p_keep WHERE tenant_id = v_tenant AND company_id = ANY(p_others);
  ELSE
    -- Product lines are not moved here: whether they come along is the person's choice (MergeService).
    UPDATE invoices SET deal_id = p_keep WHERE tenant_id = v_tenant AND deal_id = ANY(p_others);
    UPDATE leads SET converted_deal_id = p_keep WHERE tenant_id = v_tenant AND converted_deal_id = ANY(p_others);
    UPDATE crm_activities SET deal_id = p_keep WHERE tenant_id = v_tenant AND deal_id = ANY(p_others);
    UPDATE calls SET deal_id = p_keep WHERE tenant_id = v_tenant AND deal_id = ANY(p_others);
    UPDATE conversations SET deal_id = p_keep WHERE tenant_id = v_tenant AND deal_id = ANY(p_others);
    UPDATE documents SET deal_id = p_keep WHERE tenant_id = v_tenant AND deal_id = ANY(p_others);
    UPDATE deal_activities SET merged_from = COALESCE(merged_from, deal_id), deal_id = p_keep WHERE tenant_id = v_tenant AND deal_id = ANY(p_others);
    UPDATE form_personal_links SET deal_id = p_keep WHERE tenant_id = v_tenant AND deal_id = ANY(p_others);
    -- Everyone on the merged deals is on the kept one, once: its own people first, then the others' first and further contacts.
    INSERT INTO deal_contacts (tenant_id, deal_id, contact_id, position)
      SELECT v_tenant, d.id, d.contact_id, 0 FROM deals d WHERE d.tenant_id = v_tenant AND d.id = ANY(p_others) AND d.contact_id IS NOT NULL
      ON CONFLICT DO NOTHING;
    DELETE FROM deal_contacts l USING (
        SELECT x.deal_id, x.contact_id, row_number() OVER (PARTITION BY x.contact_id ORDER BY (x.deal_id = p_keep) DESC, array_position(p_others, x.deal_id)) AS n,
               x.contact_id = (SELECT k.contact_id FROM deals k WHERE k.id = p_keep) AS first
          FROM deal_contacts x WHERE x.tenant_id = v_tenant AND x.deal_id = ANY(p_others || p_keep)) d
      WHERE d.deal_id = l.deal_id AND d.contact_id = l.contact_id AND (d.n > 1 OR d.first);
    UPDATE deal_contacts SET deal_id = p_keep, position = position + 1000 * array_position(p_others, deal_id) WHERE tenant_id = v_tenant AND deal_id = ANY(p_others);
    UPDATE deal_recurring_runs SET deal_id = p_keep WHERE tenant_id = v_tenant AND deal_id = ANY(p_others);
    -- A deal has one repeating template at most. The kept deal's own one stays its; else it takes the oldest, and the rest go on without a deal.
    UPDATE deal_recurring r SET source_deal_id = CASE WHEN r.deleted_at IS NOT NULL OR (r.id = (
          SELECT x.id FROM deal_recurring x WHERE x.tenant_id = v_tenant AND x.source_deal_id = ANY(p_others) AND x.deleted_at IS NULL ORDER BY x.created_at, x.id LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM deal_recurring k WHERE k.source_deal_id = p_keep AND k.deleted_at IS NULL)) THEN p_keep END
      WHERE r.tenant_id = v_tenant AND r.source_deal_id = ANY(p_others);
    DELETE FROM crm_item_links l USING (
        SELECT id, row_number() OVER (PARTITION BY item_id ORDER BY (deal_id = p_keep) DESC, created_at, id) AS n
          FROM crm_item_links WHERE tenant_id = v_tenant AND deal_id = ANY(p_others || p_keep)) d
      WHERE d.id = l.id AND d.n > 1;
    UPDATE crm_item_links SET deal_id = p_keep WHERE tenant_id = v_tenant AND deal_id = ANY(p_others);
  END IF;

  -- Observers and the record's chat (182). The kept record keeps its own chat, or takes the one last written in; any further one stays an
  -- ordinary group chat of the people in it. Whoever observed a merged record observes the kept one, and with that joins its chat.
  PERFORM crm_merge_chats(p_kind, p_keep, p_others);
  INSERT INTO crm_observers (tenant_id, record_type, record_id, user_id)
    SELECT DISTINCT v_tenant, p_kind, p_keep, o.user_id FROM crm_observers o WHERE o.tenant_id = v_tenant AND o.record_type = p_kind AND o.record_id = ANY(p_others)
    ON CONFLICT DO NOTHING;
  DELETE FROM crm_observers WHERE tenant_id = v_tenant AND record_type = p_kind AND record_id = ANY(p_others);

  UPDATE tasks SET related_id = p_keep WHERE tenant_id = v_tenant AND related_type = p_kind AND related_id = ANY(p_others);
  UPDATE form_submissions SET record_id = p_keep WHERE tenant_id = v_tenant AND record_type = p_kind AND record_id = ANY(p_others);

  -- The company's own fields that link to a record of this kind, on every kind of record.
  FOR f IN SELECT code, entity, CASE WHEN entity LIKE 'type:%' THEN 'crm_items' WHEN entity IN ('quote', 'invoice') THEN 'invoices' WHEN entity = 'company' THEN 'companies' ELSE entity || 's' END AS tbl
             FROM custom_fields WHERE tenant_id = v_tenant AND type = 'record' AND config ->> 'target' = p_kind
  LOOP
    EXECUTE format('UPDATE %I SET custom = jsonb_set(custom, ARRAY[$1], to_jsonb($2::text)) WHERE tenant_id = $3 AND custom ->> $1 = ANY($4::text[])', f.tbl)
      USING f.code, p_keep, v_tenant, p_others::text[];
  END LOOP;

  -- "Not a duplicate" said of a merged record holds for the kept one.
  IF p_kind <> 'deal' THEN
    INSERT INTO crm_not_duplicates (tenant_id, kind, a_id, b_id, created_by, created_at)
      SELECT v_tenant, p_kind, LEAST(p_keep, o.id), GREATEST(p_keep, o.id), n.created_by, n.created_at
        FROM crm_not_duplicates n CROSS JOIN LATERAL (SELECT CASE WHEN n.a_id = ANY(p_others) THEN n.b_id ELSE n.a_id END AS id) o
       WHERE n.tenant_id = v_tenant AND n.kind = p_kind AND (n.a_id = ANY(p_others) OR n.b_id = ANY(p_others)) AND o.id <> p_keep AND NOT o.id = ANY(p_others)
      ON CONFLICT DO NOTHING;
  END IF;
  PERFORM set_config('app.skip_history', v_skip, true);
END $$;
REVOKE ALL ON FUNCTION crm_merge_links(TEXT, UUID, UUID[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_merge_links(TEXT, UUID, UUID[]) TO crm_app;
