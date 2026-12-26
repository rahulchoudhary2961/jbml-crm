import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { DatabaseService } from '../database/database.service.js';
import { PERSONAL_PARAM } from './web-forms.service.js';
import { rateLimit } from './rate-limit.js';

type Ctx = { tenantId: string; userId: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
export const PERSONAL_DAYS = 14;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/** The client a personal link was made for. Only the names below ever reach the page, and only where the form uses them. */
export type Personal = {
  contactId: string;
  companyId: string | null;
  deal: { id: string; owner_id: string | null } | null;
  names: { first_name: string; last_name: string; company_name: string };
};

/**
 * Personal links to a web form (CRM-01): the form greets the client by name, fills in their name and company, and saves the answers on
 * their contact and deal. A link lasts 14 days. Its secret is shown once, to the person who makes it; the database keeps a fingerprint.
 */
@Injectable()
export class PersonalLinksService {
  constructor(private db: DatabaseService) {}

  /** The open forms a link can be made for. Everyone in the company may make links, for the records they can see. */
  async forms(ctx: Ctx) {
    const r = await this.db.query(`SELECT id, name, target FROM lead_forms WHERE is_active AND NOT legacy AND (target <> 'item' OR record_type_id IS NOT NULL) ORDER BY name`, [], ctx);
    return { forms: r.rows, days: PERSONAL_DAYS };
  }

  async create(ctx: Ctx, body: { form_id?: unknown; deal_id?: unknown; contact_id?: unknown }) {
    const id = (v: unknown, what: string) => {
      if (typeof v !== 'string' || !UUID.test(v)) throw new BadRequestException(`Choose ${what}`);
      return v;
    };
    const formId = id(body?.form_id, 'a form');
    rateLimit(`personal-link:${ctx.userId}`, 30);
    const form = (await this.db.query(`SELECT id, key, is_active, legacy FROM lead_forms WHERE id = $1`, [formId], ctx)).rows[0];
    if (!form) throw new NotFoundException('Form not found');
    if (!form.is_active) throw new BadRequestException('This form is closed. Open it first.');
    if (form.legacy) throw new BadRequestException('Save this form once in Settings → Web forms before making personal links to it.');
    // Read as this person, so a link can only be made for a deal and a contact they can see.
    let dealId: string | null = null;
    let contactId = body?.contact_id === undefined || body.contact_id === null ? null : id(body.contact_id, 'a contact');
    if (body?.deal_id !== undefined && body.deal_id !== null) {
      const d = (await this.db.query(`SELECT id, contact_id FROM deals WHERE id = $1 AND deleted_at IS NULL`, [id(body.deal_id, 'a deal')], ctx)).rows[0];
      if (!d) throw new NotFoundException('Deal not found');
      if (contactId && d.contact_id !== contactId) throw new BadRequestException('That contact is not on this deal');
      if (!d.contact_id) throw new BadRequestException('Add a contact to the deal first: a personal link is made for a person.');
      dealId = d.id;
      contactId = d.contact_id;
    }
    if (!contactId) throw new BadRequestException('Choose the deal or the contact the link is for');
    if (!(await this.db.query(`SELECT 1 FROM contacts WHERE id = $1 AND deleted_at IS NULL`, [contactId], ctx)).rows.length) throw new NotFoundException('You cannot see this contact, or it was deleted');
    const token = randomBytes(32).toString('base64url');
    await this.db.query(`DELETE FROM form_personal_links WHERE expires_at < now()`, [], ctx);
    const r = await this.db.query(
      `INSERT INTO form_personal_links (tenant_id, form_id, contact_id, deal_id, token_hash, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING expires_at`,
      [ctx.tenantId, form.id, contactId, dealId, hash(token), ctx.userId], ctx);
    return { path: `/f/${form.key}?${PERSONAL_PARAM}=${token}`, expires_at: r.rows[0].expires_at as string };
  }

  /**
   * Who a link is for, or null when it is unknown, too old, made for another form, or its client was deleted: the visitor then gets the
   * plain form. Always inside the form's own company.
   */
  async find(tenantId: string, formId: string, token: unknown): Promise<Personal | null> {
    if (typeof token !== 'string' || !TOKEN.test(token)) return null;
    const r = (await this.db.query(
      `SELECT c.id AS contact_id, c.first_name, c.last_name, co.id AS company_id, co.name AS company_name, d.id AS deal_id, d.owner_id
         FROM form_personal_links l
         JOIN contacts c ON c.id = l.contact_id AND c.tenant_id = l.tenant_id AND c.deleted_at IS NULL
         LEFT JOIN companies co ON co.id = c.company_id AND co.tenant_id = l.tenant_id AND co.deleted_at IS NULL
         LEFT JOIN deals d ON d.id = l.deal_id AND d.tenant_id = l.tenant_id AND d.deleted_at IS NULL
        WHERE l.tenant_id = $1 AND l.form_id = $2 AND l.token_hash = $3 AND l.expires_at > now()`,
      [tenantId, formId, hash(token)], { tenantId, system: true })).rows[0];
    if (!r) return null;
    return {
      contactId: r.contact_id, companyId: r.company_id, deal: r.deal_id ? { id: r.deal_id, owner_id: r.owner_id } : null,
      names: { first_name: r.first_name ?? '', last_name: r.last_name ?? '', company_name: r.company_name ?? '' },
    };
  }
}

/** The answers a personal link fills in: the name and the company's name, never a phone, an email or anything else. */
export function prefillOf(p: Personal, keys: string[]): Record<string, string> {
  const { first_name, last_name, company_name } = p.names;
  const full = [first_name, last_name].filter(Boolean).join(' ');
  const from: Record<string, string> = {
    'contact.name': full, 'contact.first_name': first_name, 'contact.last_name': last_name, 'company.name': company_name,
    'lead.name': full, 'lead.first_name': first_name, 'lead.last_name': last_name, 'lead.company_name': company_name,
  };
  return Object.fromEntries(keys.filter((k) => from[k]).map((k) => [k, from[k]]));
}
