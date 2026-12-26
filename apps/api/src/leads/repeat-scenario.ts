import type { DatabaseService } from '../database/database.service.js';

/**
 * What happens to another enquiry from someone the company already knows, when repeat leads are switched off (CRM-30, after Bitrix24's
 * "Repeat leads and deals"):
 *  - open: onto their open deal, else their open lead, else an ordinary new lead (how this app has always done it);
 *  - legacy: the last closed lead decides. Converted: onto the contact or company made from it. Lost: onto that same lead;
 *  - off: onto their active deal; if their deals are all finished, onto the contact or company only; after a lost lead, a new lead that is
 *    not marked as repeat.
 */
export const REPEAT_SCENARIOS = ['open', 'legacy', 'off'] as const;
export type RepeatScenario = (typeof REPEAT_SCENARIOS)[number];

export type RepeatPlace = { type: 'deal' | 'lead' | 'contact' | 'company'; id: string; owner_id: string | null; contact_id: string | null; company_id: string | null };

/**
 * Where the enquiry goes under "legacy" or "off", or null for an ordinary new lead. Phones are in +91 form and emails in lower case.
 *
 * The page leaves some cases open; here they are settled so that nothing is lost and nothing is made twice: a lead still being worked on
 * takes the enquiry, and a client who never was a lead gets it on their contact.
 */
export async function repeatPlace(db: DatabaseService, tenantId: string, points: { phones: string[]; emails: string[] }, scenario: Exclude<RepeatScenario, 'open'>): Promise<RepeatPlace | null> {
  const { phones, emails } = points;
  if (!phones.length && !emails.length) return null;
  const q = async (sql: string, params: unknown[]) => (await db.query(sql, params, { tenantId, system: true })).rows;
  const contact = (await q(
    `SELECT c.id, c.owner_id, co.id AS company_id FROM contacts c LEFT JOIN companies co ON co.id = c.company_id AND co.deleted_at IS NULL
      WHERE c.tenant_id = $1 AND c.deleted_at IS NULL
        AND c.id IN (SELECT k.contact_id FROM contact_point_keys k WHERE k.tenant_id = $1 AND ((k.kind = 'phone' AND k.key = ANY($2::text[])) OR (k.kind = 'email' AND k.key = ANY($3::text[]))))
      ORDER BY c.updated_at DESC, c.id LIMIT 1`,
    [tenantId, phones, emails]
  ))[0];
  const contactId: string | null = contact?.id ?? null;
  const companyId: string | null = contact?.company_id ?? null;
  const client: RepeatPlace | null = contact ? { type: 'contact', id: contact.id, owner_id: contact.owner_id, contact_id: contact.id, company_id: companyId } : null;

  if (scenario === 'off' && contact) {
    // Won deals count as finished, and so do lost ones: either way there is nothing active to add to.
    const deals = await q(
      `SELECT id, owner_id, status FROM deals WHERE tenant_id = $1 AND deleted_at IS NULL AND (contact_id = $2 OR ($3::uuid IS NOT NULL AND company_id = $3))
        ORDER BY (status = 'open') DESC, created_at DESC, id LIMIT 1`,
      [tenantId, contactId, companyId]
    );
    if (deals[0]?.status === 'open') return { type: 'deal', id: deals[0].id, owner_id: deals[0].owner_id, contact_id: contactId, company_id: companyId };
    if (deals[0]) return client;
  }

  // Their leads: the same phone or email, or linked to the client, or converted into them. One still in work comes first, then the last one closed.
  const lead = (await q(
    `SELECT l.id, l.owner_id, s.semantic, cc.id AS made_contact, cc.owner_id AS made_contact_owner, cc.company_id AS made_contact_company, k.id AS made_company, k.owner_id AS made_company_owner
       FROM leads l JOIN lead_stages s ON s.tenant_id = l.tenant_id AND s.code = l.status
       LEFT JOIN contacts cc ON cc.id = l.converted_contact_id AND cc.deleted_at IS NULL
       LEFT JOIN companies k ON k.id = l.converted_company_id AND k.deleted_at IS NULL
      WHERE l.tenant_id = $1 AND l.deleted_at IS NULL
        AND (l.id IN (SELECT p.lead_id FROM lead_point_keys p WHERE p.tenant_id = $1 AND ((p.kind = 'phone' AND p.key = ANY($2::text[])) OR (p.kind = 'email' AND p.key = ANY($3::text[]))))
             OR ($4::uuid IS NOT NULL AND (l.contact_id = $4 OR l.converted_contact_id = $4)) OR ($5::uuid IS NOT NULL AND l.company_id = $5))
      ORDER BY (s.semantic = 'open') DESC, COALESCE(l.status_updated_at, l.updated_at) DESC, l.id LIMIT 1`,
    [tenantId, phones, emails, contactId, companyId]
  ))[0];
  if (lead?.semantic === 'open' || (lead?.semantic === 'lost' && scenario === 'legacy')) return { type: 'lead', id: lead.id, owner_id: lead.owner_id, contact_id: contactId, company_id: companyId };
  if (lead?.semantic === 'lost') return null;
  if (lead && scenario === 'legacy') {
    if (lead.made_contact) return { type: 'contact', id: lead.made_contact, owner_id: lead.made_contact_owner, contact_id: lead.made_contact, company_id: lead.made_contact_company };
    if (lead.made_company) return { type: 'company', id: lead.made_company, owner_id: lead.made_company_owner, contact_id: null, company_id: lead.made_company };
  }
  return client;
}

/** A line in the timeline of a contact or company, for an enquiry that made no lead or deal. */
export async function logOnClient(db: DatabaseService, tenantId: string, place: { type: 'contact' | 'company'; id: string }, kind: 'note' | 'email' | 'whatsapp' | 'call', body: string): Promise<void> {
  await db.query(`INSERT INTO crm_history (tenant_id, ${place.type}_id, kind, body) VALUES ($1, $2, $3, $4)`, [tenantId, place.id, kind, body.slice(0, 5000)], { tenantId, system: true });
}
