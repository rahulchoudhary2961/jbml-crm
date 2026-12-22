import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { assertLinked, buildUpdate, normalizeLowercase, normalizePhone } from '../common/db-helpers.js';
import { cleanStateCode } from '../common/gst.js';
import { cleanPoints, type Point } from '../common/contact-points.js';
import { CustomFieldsService } from '../custom-fields/custom-fields.service.js';
import { moveToBin } from '../common/recycle.js';
import { canEditSql, refuseEdit, requireCan } from '../common/access.js';
import { bulkRecords } from '../common/bulk.js';
import { canSee } from '../custom-fields/custom-fields.service.js';
import { cleanPeopleQuery, peopleOrder, peopleWhere } from './contact-query.js';

const COLUMNS = `p.id, p.company_id, p.first_name, p.last_name, p.email, COALESCE(p.phone, p.phone_normalized) AS phone,
                 p.phone_normalized, p.title, p.department, p.billing_address, p.shipping_address, p.is_primary,
                 p.state_code, p.created_at, p.contact_type, p.salutation, p.source, p.source_description, p.visible_to_all,
                 p.phones, p.emails, p.custom, p.owner_id, p.include_in_export, c.name AS company_name`;

type ContactInput = {
  company_id?: string | null;
  first_name?: string;
  last_name?: string;
  email?: string;
  phone?: string;
  title?: string;
  department?: string;
  billing_address?: string;
  shipping_address?: string;
  state_code?: string | null;
  /** Values from the company's dropdown lists (CRM-27). */
  contact_type?: string | null;
  salutation?: string | null;
  /** Full person fields (CRM-28). phone and email stay as the primary entry; phones and emails hold every entry. */
  phones?: Point[] | string[] | null;
  emails?: Point[] | string[] | null;
  source?: string | null;
  source_description?: string | null;
  visible_to_all?: boolean;
  /** Left out of exports when false (CRM-34). */
  include_in_export?: boolean;
  /** Custom field values by field code (ADM-13). */
  custom?: Record<string, unknown> | null;
};

/** A list value: trimmed, empty means none. */
function listValue(v: unknown, what: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw new BadRequestException(`${what} must be text`);
  return v.trim().slice(0, 50) || null;
}

function checkEmail(email: unknown) {
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email as string).trim())) {
    throw new BadRequestException('Enter a valid email address');
  }
}
function checkPhone(phone: unknown) {
  if (phone && !normalizePhone(String(phone as string))) {
    throw new BadRequestException('Enter a 10-digit Indian phone number');
  }
}

@Injectable()
export class ContactsService {
  private cf: CustomFieldsService;

  constructor(private db: DatabaseService, cf?: CustomFieldsService) {
    this.cf = cf ?? new CustomFieldsService(db);
  }

  /**
   * Up to 8 contacts and 8 companies matching the text, by name, email, phone digits or GSTIN.
   * Empty text gives the most recent ones, so a picker shows something before typing.
   */
  async searchClients(tenantId: string, q?: string) {
    const text = typeof q === 'string' ? q.trim().slice(0, 100) : '';
    const like = `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    const digits = text.replace(/\D/g, '');
    const phone = digits.length >= 4 ? `%${digits.slice(-10)}%` : null;
    const [contacts, companies] = await Promise.all([
      this.db.query(
        `SELECT p.id, p.first_name, p.last_name, p.email, COALESCE(p.phone, p.phone_normalized) AS phone, p.title,
                p.salutation, p.phones, p.emails,
                p.company_id, c.name AS company_name
         FROM contacts p LEFT JOIN companies c ON c.id = p.company_id
         WHERE $1 = '' OR (p.first_name || ' ' || COALESCE(p.last_name, '')) ILIKE $2 OR p.email ILIKE $2
            OR ($3::text IS NOT NULL AND EXISTS (SELECT 1 FROM contact_point_keys k WHERE k.contact_id = p.id AND k.kind = 'phone' AND k.key LIKE $3))
         ORDER BY p.created_at DESC LIMIT 8`,
        [text, like, phone],
        { tenantId }
      ),
      this.db.query(
        `SELECT id, name, gstin, state_code FROM companies
         WHERE $1 = '' OR name ILIKE $2 OR gstin ILIKE $2
         ORDER BY created_at DESC LIMIT 8`,
        [text, like],
        { tenantId }
      ),
    ]);
    return { contacts: contacts.rows, companies: companies.rows };
  }

  async getContacts(tenantId: string, { companyId, skip = 0, take = 1000 }: { companyId?: string; skip?: number; take?: number } = {}) {
    const params: unknown[] = [Math.min(take, 5000), skip];
    const where = companyId ? `WHERE p.company_id = $${params.push(companyId)}` : '';
    const result = await this.db.query(
      `SELECT ${COLUMNS} FROM contacts p LEFT JOIN companies c ON c.id = p.company_id
       ${where} ORDER BY p.first_name, p.last_name LIMIT $1 OFFSET $2`,
      params,
      { tenantId }
    );
    const countResult = await this.db.query(
      `SELECT COUNT(*) as count FROM contacts${companyId ? ' WHERE company_id = $1' : ''}`,
      companyId ? [companyId] : [],
      { tenantId }
    );
    return { contacts: result.rows, total: parseInt(countResult.rows[0].count) };
  }

  async createContact(tenantId: string, data: ContactInput, userId?: string) {
    await requireCan(this.db, { tenantId, userId }, 'contact', 'add');
    const first = String(data?.first_name ?? '').trim();
    if (!first) throw new BadRequestException('First name is required');
    // Every phone and email is checked; the single phone and email still work as the primary entry.
    const phones = data.phones !== undefined ? cleanPoints(data.phones, 'phone', true) : cleanPoints(data.phone ? [data.phone] : [], 'phone', true);
    const emails = data.emails !== undefined ? cleanPoints(data.emails, 'email', true) : cleanPoints(data.email ? [data.email] : [], 'email', true);
    if (data.visible_to_all !== undefined && typeof data.visible_to_all !== 'boolean') throw new BadRequestException('Visible to everyone must be yes or no');
    if (data.include_in_export !== undefined && typeof data.include_in_export !== 'boolean') throw new BadRequestException('Include in export must be yes or no');
    const customClean = await this.cf.clean({ tenantId, userId }, 'contact', data.custom ?? undefined, { enforce: true });
    await assertLinked(this.db, tenantId, 'companies', data.company_id, 'company');
    // A person's state defaults to their company's (it decides CGST/SGST vs IGST on their invoices).
    const state = data.state_code
      ? cleanStateCode(data.state_code)
      : data.company_id
        ? ((await this.db.query(`SELECT state_code FROM companies WHERE id = $1`, [data.company_id], { tenantId })).rows[0]?.state_code ?? null)
        : null;
    const result = await this.db.query(
      `INSERT INTO contacts (tenant_id, company_id, first_name, last_name, email, phone_normalized,
                             email_lower, title, department, billing_address, shipping_address, phone, state_code, contact_type, salutation,
                             phones, emails, source, source_description, visible_to_all, custom, include_in_export)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
       RETURNING id`,
      [
        tenantId,
        data.company_id || null,
        first,
        data.last_name?.trim() || null,
        emails[0]?.value ?? null,
        normalizePhone(phones[0]?.value),
        normalizeLowercase(emails[0]?.value),
        data.title?.trim() || null,
        data.department?.trim() || null,
        data.billing_address?.trim() || null,
        data.shipping_address?.trim() || null,
        phones[0]?.value ?? null,
        state,
        listValue(data.contact_type, 'Contact type'),
        listValue(data.salutation, 'Salutation'),
        JSON.stringify(phones),
        JSON.stringify(emails),
        listValue(data.source, 'Source'),
        data.source_description?.trim().slice(0, 500) || null,
        data.visible_to_all ?? true,
        JSON.stringify(customClean.custom),
        data.include_in_export ?? true,
      ],
      { tenantId }
    );
    const contact = await this.getContact(tenantId, result.rows[0].id);
    const duplicates = await this.getDuplicates(tenantId, { phones: phones.map((p) => p.value), emails: emails.map((e) => e.value) }, contact.id);
    return { ...contact, duplicates };
  }

  /** The person list (CRM-34): one filtered, sorted page with the real total and how many people exist before filters. */
  async list(ctx: { tenantId: string; userId: string }, raw: Record<string, unknown>, paging: { skip?: number; take?: number ; max?: number } = {}) {
    const defs = (await this.cf.defs(ctx.tenantId, 'contact')).filter((d) => canSee(d, ctx.userId));
    const q = cleanPeopleQuery(raw, defs);
    // Pages of up to 200 for the screen; the export (CRM-34) asks for bigger ones so a long file takes few queries.
    const take = Math.min(Math.max(paging.take ?? 50, 1), paging.max ?? 200);
    const skip = Math.max(paging.skip ?? 0, 0);
    const params: unknown[] = [];
    const where = peopleWhere(q, params, defs);
    const from = `contacts p LEFT JOIN companies c ON c.id = p.company_id LEFT JOIN (SELECT id, lower(COALESCE(full_name, email)) AS owner_sort FROM tenant_members()) om ON om.id = p.owner_id`;
    const rows = await this.db.query(`SELECT ${COLUMNS}, ${canEditSql('contacts', 'p')} AS can_edit, count(*) OVER ()::int AS full_count FROM ${from} WHERE ${where} ORDER BY ${peopleOrder(q, defs)} LIMIT ${take} OFFSET ${skip}`, params, ctx);
    let total: number = rows.rows[0]?.full_count ?? 0;
    if (rows.rows.length === 0 && skip > 0) {
      const p2: unknown[] = [];
      total = (await this.db.query(`SELECT count(*)::int AS n FROM ${from} WHERE ${peopleWhere(q, p2, defs)}`, p2, ctx)).rows[0].n;
    }
    const all = (await this.db.query(`SELECT count(*)::int AS n FROM contacts`, [], ctx)).rows[0].n as number;
    return { contacts: rows.rows.map(({ full_count: _c, ...p }) => p), total, all_count: all };
  }

  async idsMatching(ctx: { tenantId: string; userId: string }, filter: Record<string, unknown>): Promise<string[]> {
    const defs = (await this.cf.defs(ctx.tenantId, 'contact')).filter((d) => canSee(d, ctx.userId));
    const params: unknown[] = [];
    const r = await this.db.query(`SELECT p.id FROM contacts p LEFT JOIN companies c ON c.id = p.company_id WHERE ${peopleWhere(cleanPeopleQuery(filter, defs), params, defs)} LIMIT 5001`, params, ctx);
    return r.rows.map((x) => x.id as string);
  }

  /** Hand over or delete the ticked people, or everyone a filter matches. */
  async bulk(ctx: { tenantId: string; userId: string }, body: { ids?: unknown; filter?: Record<string, unknown>; action?: string; owner_id?: string | null; visible_to_all?: unknown }) {
    return bulkRecords(this.db, ctx, 'contacts', body, (f) => this.idsMatching(ctx, f));
  }

  async getContact(tenantId: string, contactId: string) {
    const result = await this.db.query(
      `SELECT ${COLUMNS} FROM contacts p LEFT JOIN companies c ON c.id = p.company_id WHERE p.id = $1`,
      [contactId],
      { tenantId }
    );
    return result.rows[0] || null;
  }

  async updateContact(tenantId: string, contactId: string, data: ContactInput, userId?: string) {
    const { phone, email, state_code, contact_type, salutation, phones, emails, source, source_description, visible_to_all, include_in_export, custom, ...rest } = data ?? {};
    const update = buildUpdate(rest, [
      'company_id', 'first_name', 'last_name', 'title', 'department', 'billing_address', 'shipping_address',
    ]);
    if (rest.first_name !== undefined && !String(rest.first_name).trim()) {
      throw new BadRequestException('First name is required');
    }
    if (rest.company_id !== undefined) {
      await assertLinked(this.db, tenantId, 'companies', rest.company_id, 'company');
      const i = update.fields.findIndex((f) => f.startsWith('company_id '));
      if (i >= 0) update.values[i] = rest.company_id || null;
    }
    const fields = update.fields;
    const values: unknown[] = [contactId, ...update.values];
    if (phone !== undefined) {
      checkPhone(phone);
      fields.push(`phone_normalized = $${values.push(normalizePhone(phone))}`);
      fields.push(`phone = $${values.push(phone?.trim() || null)}`);
    }
    if (email !== undefined) {
      checkEmail(email);
      fields.push(`email = $${values.push(email?.trim() || null)}`);
      fields.push(`email_lower = $${values.push(normalizeLowercase(email))}`);
    }
    if (phones !== undefined) fields.push(`phones = $${values.push(JSON.stringify(cleanPoints(phones, 'phone', true)))}`);
    if (emails !== undefined) fields.push(`emails = $${values.push(JSON.stringify(cleanPoints(emails, 'email', true)))}`);
    if (source !== undefined) fields.push(`source = $${values.push(listValue(source, 'Source'))}`);
    if (source_description !== undefined) fields.push(`source_description = $${values.push(source_description?.trim().slice(0, 500) || null)}`);
    if (visible_to_all !== undefined) {
      if (typeof visible_to_all !== 'boolean') throw new BadRequestException('Visible to everyone must be yes or no');
      fields.push(`visible_to_all = $${values.push(visible_to_all)}`);
    }
    if (include_in_export !== undefined) {
      if (typeof include_in_export !== 'boolean') throw new BadRequestException('Include in export must be yes or no');
      fields.push(`include_in_export = $${values.push(include_in_export)}`);
    }
    if (custom !== undefined) {
      const cur = (await this.db.query(`SELECT custom FROM contacts WHERE id = $1`, [contactId], { tenantId })).rows[0];
      if (!cur) return null;
      const r = await this.cf.clean({ tenantId, userId }, 'contact', custom, { existing: cur.custom, enforce: true });
      fields.push(`custom = $${values.push(JSON.stringify(r.custom))}`);
    }
    if (contact_type !== undefined) fields.push(`contact_type = $${values.push(listValue(contact_type, 'Contact type'))}`);
    if (salutation !== undefined) fields.push(`salutation = $${values.push(listValue(salutation, 'Salutation'))}`);
    if (state_code !== undefined) fields.push(`state_code = $${values.push(cleanStateCode(state_code))}`);
    if (fields.length === 0) return this.getContact(tenantId, contactId);
    const result = await this.db.query(
      `UPDATE contacts SET ${fields.join(', ')}, updated_at = now() WHERE id = $1 RETURNING id`,
      values,
      { tenantId }
    );
    if (!result.rows[0]) await refuseEdit({ query: (sql: string, p?: unknown[]) => this.db.query(sql, p as any[], { tenantId }) }, 'contacts', contactId, 'contact');
    return this.getContact(tenantId, contactId);
  }

  /** People already in the CRM with the same phone or email (checked on save, as for leads in CRM-01). */
  async getDuplicates(tenantId: string, q: { phone?: string; email?: string; phones?: string[]; emails?: string[] }, excludeId?: string) {
    // Any of the person's numbers or emails matches any of another's (CRM-28).
    const pn = [...new Set([q.phone, ...(q.phones ?? [])].map((p) => normalizePhone(p)).filter((n): n is string => !!n))];
    const el = [...new Set([q.email, ...(q.emails ?? [])].map((e) => normalizeLowercase(e)).filter((e): e is string => !!e))];
    if (!pn.length && !el.length) return [];
    const r = await this.db.query(
      `SELECT ${COLUMNS} FROM contacts p LEFT JOIN companies c ON c.id = p.company_id
       WHERE p.id IN (SELECT contact_id FROM contact_point_keys WHERE kind = 'phone' AND key = ANY($1::text[])
                      UNION SELECT contact_id FROM contact_point_keys WHERE kind = 'email' AND key = ANY($2::text[]))
         AND ($3::uuid IS NULL OR p.id <> $3)
       ORDER BY p.created_at DESC LIMIT 10`,
      [pn, el, excludeId ?? null],
      { tenantId }
    );
    return r.rows;
  }

  /**
   * Everything linked to a person, for the contact panel: deals (open first), invoices
   * and quotes, open tasks, and the lead it was converted from.
   */
  async getRelated(tenantId: string, contactId: string) {
    const contact = await this.getContact(tenantId, contactId);
    if (!contact) return null;
    const [deals, invoices, tasks, lead, leads] = await Promise.all([
      this.db.query(
        `SELECT d.id, d.name, d.value, d.status, d.expected_close_date, s.name AS stage_name, d.updated_at
         FROM deals d LEFT JOIN pipeline_stages s ON s.id = d.stage_id
         WHERE d.contact_id = $1 ORDER BY (d.status = 'open') DESC, d.updated_at DESC LIMIT 50`,
        [contactId],
        { tenantId }
      ),
      this.db.query(
        `SELECT id, invoice_number, invoice_type, status, total_in_paise, payment_status, created_at
         FROM invoices WHERE contact_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [contactId],
        { tenantId }
      ),
      this.db.query(
        `SELECT id, number, title, status, deadline FROM tasks
         WHERE related_type = 'contact' AND related_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [contactId],
        { tenantId }
      ),
      this.db.query(
        `SELECT id, name, source, created_at, converted_at FROM leads WHERE converted_contact_id = $1 ORDER BY converted_at DESC LIMIT 1`,
        [contactId],
        { tenantId }
      ),
      // Leads that name this person as their client (repeat leads, CRM-30), newest first.
      this.db.query(
        `SELECT id, name, status, created_at FROM leads WHERE contact_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [contactId],
        { tenantId }
      ),
    ]);
    return { contact, deals: deals.rows, invoices: invoices.rows, tasks: tasks.rows, from_lead: lead.rows[0] ?? null, leads: leads.rows };
  }

  /** Deleting moves a contact to the recycle bin for 30 days (CRM-29). */
  async deleteContact(tenantId: string, contactId: string, userId?: string) {
    const moved = await this.db.transaction((client) => moveToBin(client, 'contacts', [contactId], userId), { tenantId, userId });
    return moved.length > 0;
  }

  /**
   * Import people from a sheet. A "company" column links to an existing company
   * with that name, or creates it.
   */
  async importContacts(
    tenantId: string,
    body: { rows?: { name?: string; first_name?: string; last_name?: string; email?: string; phone?: string; title?: string; company?: string }[] }
  ) {
    await requireCan(this.db, { tenantId }, 'contact', 'import', 'You do not have permission to import contacts');
    const rows = Array.isArray(body?.rows) ? body.rows : [];
    if (rows.length === 0) throw new BadRequestException('The file has no rows');
    if (rows.length > 5000) throw new BadRequestException('Import at most 5,000 rows at a time');
    const errors: { row: number; message: string }[] = [];

    return this.db.transaction(async (client) => {
      const companies = new Map<string, string>(
        (await client.query(`SELECT id, lower(name) AS name FROM companies`)).rows.map((r) => [r.name as string, r.id as string])
      );
      let created = 0;
      let companiesCreated = 0;
      for (const [i, r] of rows.entries()) {
        let first = String(r.first_name ?? '').trim();
        let last = String(r.last_name ?? '').trim();
        if (!first && r.name) [first, last] = [String(r.name).trim().split(/\s+/)[0], String(r.name).trim().split(/\s+/).slice(1).join(' ')];
        if (!first) {
          errors.push({ row: i + 2, message: 'Name is empty' });
          continue;
        }
        if (r.phone && !normalizePhone(String(r.phone))) {
          errors.push({ row: i + 2, message: 'Phone is not a 10-digit number' });
          continue;
        }
        let companyId: string | null = null;
        const companyName = String(r.company ?? '').trim();
        if (companyName) {
          companyId = companies.get(companyName.toLowerCase()) ?? null;
          if (!companyId) {
            companyId = (
              await client.query(`INSERT INTO companies (tenant_id, name) VALUES ($1, $2) RETURNING id`, [tenantId, companyName.slice(0, 200)])
            ).rows[0].id as string;
            companies.set(companyName.toLowerCase(), companyId);
            companiesCreated++;
          }
        }
        await client.query(
          `INSERT INTO contacts (tenant_id, company_id, first_name, last_name, email, phone_normalized, email_lower, title, phone)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            tenantId,
            companyId,
            first.slice(0, 100),
            last || null,
            r.email ? String(r.email).trim() : null,
            normalizePhone(r.phone ? String(r.phone) : undefined),
            normalizeLowercase(r.email ? String(r.email).trim() : undefined),
            r.title ? String(r.title).trim() : null,
            r.phone ? String(r.phone).trim() : null,
          ]
        );
        created++;
      }
      return { created, companies_created: companiesCreated, errors };
    }, { tenantId });
  }
}
