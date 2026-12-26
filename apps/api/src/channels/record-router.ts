import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { normalizePhone } from '../common/db-helpers.js';
import { logOnClient, repeatPlace } from '../leads/repeat-scenario.js';
import { LeadsService } from '../leads/leads.service.js';
import { ContactsService } from '../contacts/contacts.service.js';
import { DealsService } from '../deals/deals.service.js';
import { AssignmentRulesService } from '../assignment-rules/assignment-rules.service.js';
import { ExceptionsService } from '../exceptions/exceptions.service.js';
import { NotificationsService } from '../collab/notifications.service.js';

const sys = (tenantId: string) => ({ tenantId, system: true });
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type Customer = { name?: string | null; phone?: string | null; email?: string | null };
export type Routed = {
  lead_id: string | null;
  deal_id: string | null;
  contact_id: string | null;
  owner_id: string | null;
  /** The company, when the enquiry went onto a company alone. */
  company_id?: string | null;
  /** What happened: a known record was found (known_client: only the contact or company, with no lead or deal), a new one was made, or the sender is on the exceptions list. */
  outcome: 'known_deal' | 'known_lead' | 'known_client' | 'repeat_lead' | 'new_lead' | 'new_deal' | 'blocked' | 'none';
};

/** A customer's details, cleaned: a valid Indian phone number in +91 form, a lower-case email. */
export function cleanCustomer(c: Customer): { name: string | null; phone: string | null; email: string | null } {
  const email = typeof c.email === 'string' && EMAIL.test(c.email.trim()) ? c.email.trim().toLowerCase().slice(0, 200) : null;
  return { name: typeof c.name === 'string' && c.name.trim() ? c.name.trim().slice(0, 200) : null, phone: normalizePhone(c.phone ?? null), email };
}

/**
 * Where an enquiry from a channel goes (phase 9), the way a web form's does (CRM-30, CRM-38):
 *  1. a known contact (any of its phone numbers or emails): their open deal, else their open lead, else a repeat lead linked to
 *     them (with leads) or a new deal for them (without leads);
 *  2. an open lead with the same phone or email: that lead;
 *  3. otherwise, unless the channel is blocked for this sender (the exceptions list): a new lead, or without leads a contact and a deal.
 * While repeat leads are off, a company that works with leads may have chosen another way for 1 and 2 (leads/repeat-scenario.ts).
 * New records get their owner from the assignment rules. Everything runs company-wide: nobody is signed in behind a customer message.
 */
@Injectable()
export class RecordRouter {
  private readonly log = new Logger(RecordRouter.name);

  constructor(
    private db: DatabaseService,
    private leads: LeadsService,
    private contacts: ContactsService,
    private deals: DealsService,
    private rules: AssignmentRulesService,
    private exceptions: ExceptionsService,
    private notifications: NotificationsService
  ) {}

  async route(tenantId: string, raw: Customer, opts: { source: string; blockable: boolean; fallbackName: string }): Promise<Routed> {
    const c = cleanCustomer(raw);
    const none: Routed = { lead_id: null, deal_id: null, contact_id: null, owner_id: null, outcome: 'none' };
    const phones = c.phone ? [c.phone] : [];
    const emails = c.email ? [c.email] : [];
    const settings = (await this.db.query(`SELECT crm_mode, repeat_sales, repeat_scenario FROM crm_settings`, [], sys(tenantId))).rows[0] ?? {};
    const simple = settings.crm_mode === 'simple';

    if (!simple && settings.repeat_sales === false && settings.repeat_scenario !== 'open') {
      const place = await repeatPlace(this.db, tenantId, { phones, emails }, settings.repeat_scenario);
      if (place) {
        const at = { ...none, contact_id: place.contact_id, owner_id: place.owner_id };
        if (place.type === 'deal') return { ...at, deal_id: place.id, outcome: 'known_deal' };
        if (place.type === 'lead') return { ...at, lead_id: place.id, outcome: 'known_lead' };
        return { ...at, company_id: place.type === 'company' ? place.id : null, outcome: 'known_client' };
      }
    } else if (phones.length || emails.length) {
      const contact = (await this.db.query(
        `SELECT c.id, c.company_id, c.owner_id FROM contacts c
          WHERE c.tenant_id = $1 AND c.deleted_at IS NULL
            AND c.id IN (SELECT k.contact_id FROM contact_point_keys k WHERE k.tenant_id = $1 AND ((k.kind = 'phone' AND k.key = ANY($2::text[])) OR (k.kind = 'email' AND k.key = ANY($3::text[]))))
          ORDER BY c.updated_at DESC, c.id LIMIT 1`, [tenantId, phones, emails], sys(tenantId))).rows[0];
      if (contact) {
        const deal = (await this.db.query(
          `SELECT id, owner_id FROM deals WHERE tenant_id = $1 AND deleted_at IS NULL AND status = 'open' AND (contact_id = $2 OR ($3::uuid IS NOT NULL AND company_id = $3))
            ORDER BY updated_at DESC, id LIMIT 1`, [tenantId, contact.id, contact.company_id], sys(tenantId))).rows[0];
        if (deal) return { ...none, deal_id: deal.id, contact_id: contact.id, owner_id: deal.owner_id, outcome: 'known_deal' };
        const lead = (await this.db.query(
          `SELECT l.id, l.owner_id FROM leads l WHERE l.tenant_id = $1 AND l.deleted_at IS NULL AND (l.contact_id = $2 OR ($3::uuid IS NOT NULL AND l.company_id = $3))
              AND l.status IN (SELECT s.code FROM lead_stages s WHERE s.tenant_id = $1 AND s.semantic = 'open') ORDER BY l.updated_at DESC, l.id LIMIT 1`,
          [tenantId, contact.id, contact.company_id], sys(tenantId))).rows[0];
        if (lead) return { ...none, lead_id: lead.id, contact_id: contact.id, owner_id: lead.owner_id, outcome: 'known_lead' };
        // A known client with nothing open: a new enquiry for them (a repeat lead, or a deal without leads). Never blocked: they are a client.
        if (simple) return this.newDeal(tenantId, c, contact.id, contact.company_id, opts);
        const created = await this.leads.createLead(tenantId, { name: c.name ?? opts.fallbackName, phones: phones.map((v) => ({ value: v, type: 'mobile' })), emails: emails.map((v) => ({ value: v, type: 'work' })), source: opts.source, contact_id: contact.id, company_id: contact.company_id ?? undefined } as never);
        const owner = await this.assignLead(tenantId, created.id, opts.source);
        return { ...none, lead_id: created.id, contact_id: contact.id, owner_id: owner, outcome: 'repeat_lead' };
      }
      const lead = (await this.db.query(
        `SELECT l.id, l.owner_id, l.contact_id FROM leads l
          WHERE l.tenant_id = $1 AND l.deleted_at IS NULL
            AND l.status IN (SELECT s.code FROM lead_stages s WHERE s.tenant_id = $1 AND s.semantic = 'open')
            AND l.id IN (SELECT k.lead_id FROM lead_point_keys k WHERE k.tenant_id = $1 AND ((k.kind = 'phone' AND k.key = ANY($2::text[])) OR (k.kind = 'email' AND k.key = ANY($3::text[]))))
          ORDER BY l.updated_at DESC, l.id LIMIT 1`, [tenantId, phones, emails], sys(tenantId))).rows[0];
      if (lead) return { ...none, lead_id: lead.id, contact_id: lead.contact_id, owner_id: lead.owner_id, outcome: 'known_lead' };
    }
    if (opts.blockable && (await this.exceptions.isBlocked(tenantId, { phone: c.phone, email: c.email }))) return { ...none, outcome: 'blocked' };
    if (simple) return this.newDeal(tenantId, c, null, null, opts);
    const created = await this.leads.createLead(tenantId, { name: c.name ?? opts.fallbackName, phones: phones.map((v) => ({ value: v, type: 'mobile' })), emails: emails.map((v) => ({ value: v, type: 'work' })), source: opts.source } as never);
    const owner = await this.assignLead(tenantId, created.id, opts.source);
    return { ...none, lead_id: created.id, owner_id: owner, outcome: 'new_lead' };
  }

  private async assignLead(tenantId: string, leadId: string, source: string): Promise<string | null> {
    await this.rules.assignLead(tenantId, leadId, source).catch((e) => this.log.warn(`Assignment rules: ${e instanceof Error ? e.message : e}`));
    return (await this.db.query(`SELECT owner_id FROM leads WHERE id = $1`, [leadId], sys(tenantId))).rows[0]?.owner_id ?? null;
  }

  /** Without leads (CRM-38): the stranger becomes a contact, and the enquiry a deal in the default pipeline's first stage. */
  private async newDeal(tenantId: string, c: ReturnType<typeof cleanCustomer>, contactId: string | null, companyId: string | null, opts: { source: string; fallbackName: string }): Promise<Routed> {
    const pipe = (await this.db.query(
      `SELECT p.id AS pipeline_id, s.id AS stage_id FROM pipelines p JOIN pipeline_stages s ON s.pipeline_id = p.id WHERE p.tenant_id = $1 ORDER BY p.is_default DESC, p.created_at, s.position LIMIT 1`,
      [tenantId], sys(tenantId))).rows[0];
    const name = c.name ?? opts.fallbackName;
    if (!contactId) {
      const [first, ...rest] = name.split(' ');
      const created = await this.contacts.createContact(tenantId, {
        first_name: first.slice(0, 100), last_name: rest.join(' ').slice(0, 100) || undefined, source: opts.source,
        phones: c.phone ? [{ value: c.phone, type: 'mobile' }] : [], emails: c.email ? [{ value: c.email, type: 'work' }] : [],
      } as never, undefined);
      contactId = created.id;
    }
    // A company with no pipeline yet still gets the enquiry, as a lead.
    if (!pipe) {
      const created = await this.leads.createLead(tenantId, { name, source: opts.source, contact_id: contactId } as never).catch(() => null);
      return { lead_id: created?.id ?? null, deal_id: null, contact_id: contactId, owner_id: created?.owner_id ?? null, outcome: created ? 'new_lead' : 'none' };
    }
    const deal = await this.deals.createDeal({ tenantId } as never, { name: `Enquiry from ${name}`.slice(0, 200), pipeline_id: pipe.pipeline_id, stage_id: pipe.stage_id, contact_id: contactId ?? undefined, company_id: companyId ?? undefined, source: opts.source });
    await this.rules.assignDeal(tenantId, deal.id, opts.source).catch((e) => this.log.warn(`Assignment rules: ${e instanceof Error ? e.message : e}`));
    const owner = (await this.db.query(`SELECT owner_id FROM deals WHERE id = $1`, [deal.id], sys(tenantId))).rows[0]?.owner_id ?? null;
    return { lead_id: null, deal_id: deal.id, contact_id: contactId, owner_id: owner, outcome: 'new_deal' };
  }

  /** A line in the timeline of the contact (or company) an enquiry went onto, when it has no lead or deal. */
  async logOnClient(tenantId: string, r: Routed, kind: 'note' | 'email' | 'whatsapp' | 'call', body: string): Promise<void> {
    if (r.outcome !== 'known_client') return;
    if (r.company_id) await logOnClient(this.db, tenantId, { type: 'company', id: r.company_id }, kind, body);
    else if (r.contact_id) await logOnClient(this.db, tenantId, { type: 'contact', id: r.contact_id }, kind, body);
  }

  /** Tells someone about an enquiry that went onto a contact or company. */
  async tell(tenantId: string, person: string | null, title: string, r: Routed): Promise<void> {
    if (!person) return;
    const link = r.company_id ? `/contacts?company=${r.company_id}` : `/contacts?open=${r.contact_id}`;
    await this.notifications.notify({ tenantId }, [person], { type: 'channel_incoming', title: title.slice(0, 200), link }).catch(() => undefined);
  }

  /** The person an incoming item goes to: the record's owner while still in the company, else the company owner. */
  async responsible(tenantId: string, owner: string | null): Promise<string | null> {
    const r = await this.db.query(
      `SELECT id FROM tenant_members() WHERE status = 'active' AND ($1::uuid IS NULL OR id = $1 OR role = 'owner') ORDER BY ($1::uuid IS NOT NULL AND id = $1) DESC, (role = 'owner') DESC, id LIMIT 1`,
      [owner], sys(tenantId));
    return r.rows[0]?.id ?? null;
  }

  /**
   * An open incoming item (CRM-31) on the lead or deal: it counts in the Incoming counter (CRM-32) and puts the record in focus until
   * someone completes it. Returns its id.
   */
  async incomingItem(tenantId: string, rec: { lead_id: string | null; deal_id: string | null; owner_id: string | null }, kind: 'chat' | 'email' | 'missed_call', subject: string, description: string | null, link?: string): Promise<string | null> {
    if (!rec.lead_id && !rec.deal_id) return null;
    const resp = await this.responsible(tenantId, rec.owner_id);
    if (!resp) return null;
    const col = rec.lead_id ? 'lead_id' : 'deal_id';
    const id = (await this.db.query(
      `INSERT INTO crm_activities (tenant_id, ${col}, kind, incoming_kind, subject, description, responsible_id) VALUES ($1, $2, 'incoming', $3, $4, $5, $6) RETURNING id`,
      [tenantId, rec.lead_id ?? rec.deal_id, kind, subject.slice(0, 200), description?.slice(0, 5000) ?? null, resp], sys(tenantId))).rows[0].id as string;
    await this.db.query(`UPDATE ${rec.lead_id ? 'leads' : 'deals'} SET updated_at = now() WHERE id = $1`, [rec.lead_id ?? rec.deal_id], sys(tenantId));
    await this.notifications.notify({ tenantId }, [resp], { type: 'channel_incoming', title: subject.slice(0, 200), link: link ?? (rec.lead_id ? `/leads?open=${rec.lead_id}` : `/deals/${rec.deal_id}`) }).catch(() => undefined);
    return id;
  }
}
