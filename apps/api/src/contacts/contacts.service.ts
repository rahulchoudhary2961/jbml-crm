import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { assertLinked, buildUpdate, normalizeLowercase, normalizePhone } from '../common/db-helpers.js';
import { cleanStateCode } from '../common/gst.js';
import { cleanPoints, emailNorms, phoneNorms, phonePattern, type Point } from '../common/contact-points.js';
import { CustomFieldsService } from '../custom-fields/custom-fields.service.js';
import { moveToBin } from '../common/recycle.js';
import { canEditSql, crmLevel, refuseEdit, requireCan, withCompanyWide } from '../common/access.js';
import { bulkRecords } from '../common/bulk.js';
import { requestWho } from '../common/request-context.js';
import { canSee, type FieldDef } from '../custom-fields/custom-fields.service.js';
import { cleanPeopleQuery, peopleOrder, peopleWhere } from './contact-query.js';
import { cleanDetailSets, sheetSets, type DetailSet } from '../common/detail-sets.js';
import { cleanDetails, readTemplates, sheetDetails, startsWith, type DetailTemplate } from '../crm-lists/detail-templates.service.js';
import { contactMatches, serviceReach } from './duplicates.js';

const COLUMNS = `p.id, p.company_id, p.first_name, p.last_name, p.email, COALESCE(p.phone, p.phone_normalized) AS phone,
                 p.phone_normalized, p.title, p.department, p.billing_address, p.shipping_address, p.is_primary,
                 p.state_code, p.created_at, p.contact_type, p.salutation, p.source, p.source_description, p.visible_to_all,
                 p.phones, p.emails, p.custom, p.owner_id, p.include_in_export, p.detail_template_id, p.details, p.detail_sets, c.name AS company_name, crm_person_name(p.first_name, p.last_name, p.salutation) AS display_name`;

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
  /** Which legal details this client has, and their values (CRM-08). */
  detail_template_id?: string | null;
  details?: Record<string, string> | null;
  /** Further sets of legal details, for example another state's GSTIN. */
  detail_sets?: Partial<DetailSet>[] | null;
};

/** One row of an import sheet (CRM-08). Only a name is needed. */
export type ContactImportRow = {
  /** The name of a detail template (CRM-08); each detail comes as "detail:" and its code. */
  kind_of_client?: string;
  [detail: `detail:${string}`]: string | undefined;
  /** The further sets of details: the set's number and its column. */
  [set: `set:${string}`]: string | undefined;
  name?: string;
  first_name?: string;
  last_name?: string;
  title?: string;
  department?: string;
  source?: string;
  company?: string;
  /** The primary number and address, and any further ones (CRM-28). */
  phone?: string;
  email?: string;
  phones?: unknown;
  emails?: unknown;
  /** Custom field values by field code, written the way people write them in a sheet (ADM-13). */
  custom?: Record<string, unknown>;
};
/** What people write in a phone or email cell to say there is none. */
const NOTHING = /^(-+|n\/?a|nil|none)$/i;
/** A cell of a sheet as text. The database refuses a zero character, which a damaged file can hold. */
const cell = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).replaceAll('\0', '').trim() : '');
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Cuts a long text without splitting a character in two. */
const cut = (v: string, max: number) => (v.length > max ? [...v].slice(0, max).join('').trim() : v);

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
   * Up to 8 contacts and 8 companies matching the text, by name, any email, the digits of any phone, or GSTIN.
   * Empty text gives the most recent ones, so a picker shows something before typing.
   */
  async searchClients(tenantId: string, q?: string) {
    const text = typeof q === 'string' ? q.trim().slice(0, 100) : '';
    const like = `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    const phone = phonePattern(text.replace(/\D/g, ''));
    const [contacts, companies] = await Promise.all([
      this.db.query(
        `SELECT p.id, p.first_name, p.last_name, p.email, COALESCE(p.phone, p.phone_normalized) AS phone, p.title,
                p.salutation, p.phones, p.emails, crm_person_name(p.first_name, p.last_name, p.salutation) AS display_name,
                p.company_id, c.name AS company_name
         FROM contacts p LEFT JOIN companies c ON c.id = p.company_id
         WHERE $1 = '' OR (p.first_name || ' ' || COALESCE(p.last_name, '')) ILIKE $2
            OR EXISTS (SELECT 1 FROM contact_point_keys k WHERE k.contact_id = p.id AND ((k.kind = 'email' AND k.key ILIKE $2) OR ($3::text IS NOT NULL AND k.kind = 'phone' AND k.key LIKE $3)))
         ORDER BY p.created_at DESC LIMIT 8`,
        [text, like, phone],
        { tenantId }
      ),
      this.db.query(
        `SELECT c.id, c.name, c.gstin, c.state_code, c.phone, c.email, c.phones, c.emails FROM companies c
         WHERE $1 = '' OR c.name ILIKE $2 OR c.gstin ILIKE $2
            OR EXISTS (SELECT 1 FROM jsonb_array_elements(c.detail_sets) ds WHERE ds->>'gstin' ILIKE $2)
            OR EXISTS (SELECT 1 FROM company_point_keys k WHERE k.company_id = c.id AND ((k.kind = 'email' AND k.key ILIKE $2) OR ($3::text IS NOT NULL AND k.kind = 'phone' AND k.key LIKE $3)))
         ORDER BY c.created_at DESC LIMIT 8`,
        // A GSTIN has digits too: only a text that is nothing but a number is looked for among the phones.
        [text, like, phonePattern(text)],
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
    const legal = await cleanDetails(this.db, tenantId, 'contact', data);
    const sets = await cleanDetailSets(this.db, tenantId, data.detail_sets ?? null);
    // A person's state defaults to their company's (it decides CGST/SGST vs IGST on their invoices).
    const state = data.state_code
      ? cleanStateCode(data.state_code)
      : data.company_id
        ? ((await this.db.query(`SELECT state_code FROM companies WHERE id = $1`, [data.company_id], { tenantId })).rows[0]?.state_code ?? null)
        : (legal?.details.gstin?.slice(0, 2) ?? null);
    const result = await this.db.query(
      `INSERT INTO contacts (tenant_id, company_id, first_name, last_name, email, phone_normalized,
                             email_lower, title, department, billing_address, shipping_address, phone, state_code, contact_type, salutation,
                             phones, emails, source, source_description, visible_to_all, custom, include_in_export, detail_template_id, details, detail_sets)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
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
        legal?.detail_template_id ?? null,
        JSON.stringify(legal?.details ?? {}),
        JSON.stringify(sets),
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
  async bulk(ctx: { tenantId: string; userId: string }, body: { ids?: unknown; filter?: Record<string, unknown>; action?: string; owner_id?: string | null; visible_to_all?: unknown; user_ids?: unknown; mode?: 'add' | 'remove' | 'replace' }) {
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
    const { phone, email, state_code, contact_type, salutation, phones, emails, source, source_description, visible_to_all, include_in_export, custom, detail_template_id, details, detail_sets, ...rest } = data ?? {};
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
    if (detail_template_id !== undefined || details !== undefined) {
      const cur = (await this.db.query(`SELECT detail_template_id, details FROM contacts WHERE id = $1`, [contactId], { tenantId })).rows[0];
      if (!cur) return null;
      const legal = (await cleanDetails(this.db, tenantId, 'contact', { detail_template_id, details }, cur))!;
      fields.push(`detail_template_id = $${values.push(legal.detail_template_id)}`, `details = $${values.push(JSON.stringify(legal.details))}`);
    }
    if (detail_sets !== undefined) {
      const cur = (await this.db.query(`SELECT detail_sets FROM contacts WHERE id = $1`, [contactId], { tenantId })).rows[0];
      if (!cur) return null;
      fields.push(`detail_sets = $${values.push(JSON.stringify(await cleanDetailSets(this.db, tenantId, detail_sets, cur.detail_sets)))}`);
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

  /**
   * People already in the CRM with one of these phones or emails (checked on save, as for leads in CRM-01). The whole company is checked:
   * one the person may not see comes back as hidden, with nothing but its owner.
   */
  async getDuplicates(tenantId: string, q: { phone?: string; email?: string; phones?: string[]; emails?: string[] }, excludeId?: string): Promise<any[]> {
    const { ids, hidden } = await contactMatches(serviceReach(this.db, tenantId), { phones: [q.phone, ...(q.phones ?? [])], emails: [q.email, ...(q.emails ?? [])] }, excludeId);
    const seen = ids.length
      ? (await this.db.query(`SELECT ${COLUMNS} FROM contacts p LEFT JOIN companies c ON c.id = p.company_id WHERE p.id = ANY($1::uuid[]) ORDER BY array_position($1::uuid[], p.id)`, [ids], { tenantId })).rows
      : [];
    return [...seen, ...hidden.map((h) => ({ ...h, first_name: 'A contact you cannot see', last_name: null, email: null, phone: null, company_name: null }))];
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
         WHERE d.contact_id = $1 OR d.id IN (SELECT dc.deal_id FROM deal_contacts dc WHERE dc.contact_id = $1) ORDER BY (d.status = 'open') DESC, d.updated_at DESC LIMIT 50`,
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
   * Import people from a sheet (CRM-08). A "company" column links to an existing company with that name, or creates it; a person linked to
   * one gets its state, as in the form. Custom fields and required ones follow the lead import (ADM-13): text as people write it is
   * accepted, and a row that breaks a rule is named and left out while the rest go in.
   */
  async importContacts(tenantId: string, body: { rows?: ContactImportRow[]; skipDuplicates?: boolean }, userId?: string) {
    // Older callers pass only the company: the person is then the one behind the request, and private fields need to know who that is.
    const person = requestWho.getStore();
    const who = { tenantId, userId: userId ?? (person?.tenantId === tenantId ? person.userId : undefined) };
    await requireCan(this.db, who, 'contact', 'import', 'You do not have permission to import contacts');
    const rows = Array.isArray(body?.rows) ? body.rows : [];
    if (rows.length === 0) throw new BadRequestException('The file has no rows');
    if (rows.length > 5000) throw new BadRequestException('Import at most 5,000 rows at a time');

    const defs = await this.cf.defs(tenantId, 'contact');
    const templates = await readTemplates({ query: (sql, p) => this.db.query(sql, p as any[], { tenantId }) });
    const errors: { row: number; message: string }[] = [];
    type Clean = { row: number; first: string; last: string | null; company: string; title: string | null; department: string | null; source: string | null; phones: Point[]; emails: Point[]; custom: Record<string, unknown>; detail_template_id: string | null; details: Record<string, string>; detail_sets: DetailSet[] };
    const clean: Clean[] = [];
    for (const [i, r] of rows.entries()) {
      try {
        clean.push({ row: i + 2, ...(await this.importRow(who, r, defs, templates)) });
      } catch (err) {
        if (!(err instanceof BadRequestException || err instanceof ForbiddenException)) throw err;
        errors.push({ row: i + 2, message: err.message });
      }
    }
    const mayAddCompanies = (await crmLevel(this.db, who, 'company', 'add')) !== 'none';

    return this.db.transaction(async (client) => {
      const keysOf = (c: Clean) => [...phoneNorms(c.phones).map((k) => `p:${k}`), ...emailNorms(c.emails).map((k) => `e:${k}`)];
      const nameOf = (c: Clean) => `${c.first} ${c.last ?? ''}`.trim().replace(/\s+/g, ' ').toLowerCase();
      // Who is already here, by number, address and company: the whole company is checked, whatever the person's role shows them.
      const known = new Map<string, Set<string>>();
      const remember = (key: string, name: string) => known.set(key, (known.get(key) ?? new Set()).add(name));
      const duplicates: { row: number; name: string }[] = [];
      if (body.skipDuplicates) {
        const here = await withCompanyWide(client, () =>
          client.query(
            `SELECT CASE k.kind WHEN 'phone' THEN 'p:' ELSE 'e:' END || k.key AS key, lower(p.first_name || COALESCE(' ' || p.last_name, '')) AS name
               FROM contact_point_keys k JOIN contacts p ON p.id = k.contact_id
              WHERE (k.kind = 'phone' AND k.key = ANY($1::text[])) OR (k.kind = 'email' AND k.key = ANY($2::text[]))
             UNION ALL
             SELECT 'c:' || lower(c.name), lower(p.first_name || COALESCE(' ' || p.last_name, ''))
               FROM contacts p JOIN companies c ON c.id = p.company_id WHERE lower(c.name) = ANY($3::text[])`,
            [clean.flatMap((c) => phoneNorms(c.phones)), clean.flatMap((c) => emailNorms(c.emails)), [...new Set(clean.map((c) => c.company.toLowerCase()).filter(Boolean))]]
          )
        );
        for (const r of here.rows) remember(r.key, String(r.name).trim().replace(/\s+/g, ' '));
      }

      // The oldest company of a name is the one meant.
      const companies = new Map<string, { id: string; state: string | null }>(
        (await client.query(`SELECT id, lower(name) AS name, state_code FROM companies ORDER BY created_at DESC, id`)).rows.map((r) => [r.name as string, { id: r.id as string, state: r.state_code as string | null }])
      );
      const toInsert: Clean[] = [];
      const missing = new Map<string, string>();
      for (const c of clean) {
        const firm = c.company.toLowerCase();
        const keys = keysOf(c);
        const name = nameOf(c);
        // The same name with one of the row's numbers or addresses. A row with neither goes by its company. People who only share an office
        // number are different people.
        if (body.skipDuplicates && (keys.length ? keys : firm ? [`c:${firm}`] : []).some((k) => known.get(k)?.has(name))) {
          duplicates.push({ row: c.row, name: `${c.first} ${c.last ?? ''}`.trim() });
          continue;
        }
        if (firm && !companies.has(firm)) {
          if (!mayAddCompanies) {
            errors.push({ row: c.row, message: `There is no company called “${c.company}”, and your role does not let you add one` });
            continue;
          }
          if (!missing.has(firm)) missing.set(firm, c.company);
        }
        for (const k of firm ? [...keys, `c:${firm}`] : keys) remember(k, name);
        toInsert.push(c);
      }
      errors.sort((a, b) => a.row - b.row);

      if (missing.size) {
        const added = await client.query(`INSERT INTO companies (tenant_id, name, detail_template_id) SELECT $1, n, $3 FROM unnest($2::text[]) AS n RETURNING id, name`, [tenantId, [...missing.values()], startsWith(templates, 'company')?.id ?? null]);
        for (const r of added.rows) companies.set((r.name as string).toLowerCase(), { id: r.id as string, state: null });
      }
      if (toInsert.length) {
        await client.query(
          `INSERT INTO contacts (tenant_id, company_id, state_code, first_name, last_name, title, department, source, phones, emails, custom, detail_template_id, details, detail_sets)
           SELECT $1, x.company_id, x.state_code, x.first_name, x.last_name, x.title, x.department, x.source, x.phones, x.emails, x.custom, x.detail_template_id, x.details, x.detail_sets
             FROM jsonb_to_recordset($2::jsonb) AS x(company_id uuid, state_code text, first_name text, last_name text, title text, department text, source text, phones jsonb, emails jsonb, custom jsonb, detail_template_id uuid, details jsonb, detail_sets jsonb)`,
          [
            tenantId,
            JSON.stringify(
              toInsert.map((c) => {
                const firm = c.company ? companies.get(c.company.toLowerCase()) : undefined;
                return { company_id: firm?.id ?? null, state_code: firm?.state ?? (firm ? null : (c.details.gstin?.slice(0, 2) ?? null)), first_name: c.first, last_name: c.last, title: c.title, department: c.department, source: c.source, phones: c.phones, emails: c.emails, custom: c.custom, detail_template_id: c.detail_template_id, details: c.details, detail_sets: c.detail_sets };
              })
            ),
          ]
        );
      }
      return { created: toInsert.length, companies_created: missing.size, errors, ...(duplicates.length ? { duplicates } : {}) };
    }, who).then(async (res) => {
      // A big import changes the tables a lot: refresh their statistics now, so searches and duplicate checks stay fast.
      if (res.created >= 200) await this.db.query(`SELECT crm_analyze_people()`, [], { tenantId });
      return res;
    });
  }

  /** Checks one row of a sheet; what is wrong with it is said in words, for the list of rows left out. */
  private async importRow(who: { tenantId: string; userId?: string }, r: ContactImportRow, defs: FieldDef[], templates: DetailTemplate[]) {
    let first = cell(r?.first_name);
    let last = cell(r?.last_name);
    if (!first && cell(r?.name)) {
      const parts = cell(r.name).split(/\s+/);
      [first, last] = [parts[0], parts.slice(1).join(' ')];
    }
    if (!first) throw new BadRequestException('Name is empty');
    const points = (single: unknown, more: unknown) =>
      [single, ...(Array.isArray(more) ? (more as unknown[]) : [])].map((v) => cell(v && typeof v === 'object' ? (v as { value?: unknown }).value : v)).map((v) => (NOTHING.test(v) ? '' : v));
    const [phones, emails] = [points(r.phone, r.phones), points(r.email, r.emails)];
    const badPhone = phones.findIndex((p) => p && !normalizePhone(p));
    if (badPhone === 0) throw new BadRequestException('Phone is not a 10-digit number');
    if (badPhone > 0) throw new BadRequestException(`“${phones[badPhone].slice(0, 40)}” is not a 10-digit phone number`);
    const badEmail = emails.find((e) => e && !EMAIL.test(e));
    if (badEmail) throw new BadRequestException(`“${badEmail.slice(0, 60)}” is not a valid email address`);
    // Text as people write it is accepted (labels, rupees, day-first dates); a field that must be filled is asked for, as in the form.
    const { custom } = await this.cf.clean(who, 'contact', r.custom ?? undefined, { lenient: true, enforce: true, defs });
    return {
      first: cut(first, 100),
      last: cut(last, 100) || null,
      company: cut(cell(r.company), 200),
      title: cut(cell(r.title), 200) || null,
      department: cut(cell(r.department), 200) || null,
      source: cut(cell(r.source), 50) || null,
      // Repeats go, whatever way they are written; the first one left is the primary one.
      phones: cleanPoints(phones, 'phone', true),
      emails: cleanPoints(emails, 'email', true),
      custom,
      ...sheetDetails(templates, 'contact', r as Record<string, unknown>),
      detail_sets: await sheetSets(this.db, who.tenantId, templates, r as Record<string, unknown>),
    };
  }
}
