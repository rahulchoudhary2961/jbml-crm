import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { hasRight } from '../common/access.js';
import { CustomFieldsService, canSee, type FieldDef } from '../custom-fields/custom-fields.service.js';
import { DatabaseService } from '../database/database.service.js';
import { MAX_SUBJECT, MAX_TEMPLATE_BODY, cleanBody, cleanLine, dayText, istDay, mergeBody, mergeSubject, rupeeText, toHtml } from './merge.js';

type Ctx = { tenantId: string; userId?: string };

/** What a template can be for. 'any' fits every kind of record. */
export const TEMPLATE_TYPES = ['any', 'lead', 'deal', 'contact', 'company', 'quote', 'invoice'] as const;
export type TemplateType = (typeof TEMPLATE_TYPES)[number];
/** Records a template can be filled from. 'invoice' is the quotes-and-invoices table: its own row says which of the two it is. */
export const RECORD_TYPES = ['lead', 'deal', 'contact', 'company', 'quote', 'invoice'] as const;
export type RecordType = (typeof RECORD_TYPES)[number];
export const SCOPES = ['personal', 'shared'] as const;
/** Each person has at most this many personal templates, and the company this many shared ones. */
export const MAX_TEMPLATES = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MergeField = { key: string; label: string; group: string };

const COMMON: MergeField[] = [
  { key: 'client_name', label: 'Client name', group: 'Client' },
  { key: 'company_name', label: 'Company name', group: 'Client' },
  { key: 'client_email', label: 'Client email', group: 'Client' },
  { key: 'client_phone', label: 'Client phone', group: 'Client' },
  { key: 'owner_name', label: "Owner's name", group: 'Owner and you' },
  { key: 'owner_email', label: "Owner's email", group: 'Owner and you' },
  { key: 'my_name', label: 'My name', group: 'Owner and you' },
  { key: 'my_email', label: 'My email', group: 'Owner and you' },
  { key: 'today', label: "Today's date", group: 'Dates' },
  { key: 'created_date', label: 'Date created', group: 'Dates' },
];
const SPECIFIC: Record<RecordType, MergeField[]> = {
  lead: [
    { key: 'lead_name', label: 'Lead name', group: 'Lead' },
    { key: 'lead_amount', label: 'Expected amount (₹)', group: 'Lead' },
  ],
  deal: [
    { key: 'deal_title', label: 'Deal title', group: 'Deal' },
    { key: 'deal_amount', label: 'Deal amount (₹)', group: 'Deal' },
    { key: 'deal_stage', label: 'Deal stage', group: 'Deal' },
    { key: 'deal_close_date', label: 'Expected close date', group: 'Dates' },
  ],
  contact: [{ key: 'job_title', label: 'Job title', group: 'Client' }],
  company: [{ key: 'company_website', label: 'Company website', group: 'Client' }],
  quote: [
    { key: 'document_number', label: 'Quote number', group: 'Quote' },
    { key: 'document_total', label: 'Quote total (₹)', group: 'Quote' },
    { key: 'document_date', label: 'Quote date', group: 'Dates' },
    { key: 'document_due_date', label: 'Valid until', group: 'Dates' },
  ],
  invoice: [
    { key: 'document_number', label: 'Invoice number', group: 'Invoice' },
    { key: 'document_total', label: 'Invoice total (₹)', group: 'Invoice' },
    { key: 'document_date', label: 'Invoice date', group: 'Dates' },
    { key: 'document_due_date', label: 'Due date', group: 'Dates' },
  ],
};

export type Rendered = {
  subject: string;
  /** Plain text with line breaks. This is what goes into an activity. */
  body: string;
  /** The same body with every character that matters in HTML escaped and line breaks as <br>, for a future sender. */
  html: string;
  /** Merge fields that had nothing to put in them for this record (a hidden or unfilled field is among them). */
  empty: string[];
};

function recordType(v: unknown): RecordType {
  if (typeof v !== 'string' || !(RECORD_TYPES as readonly string[]).includes(v)) throw new BadRequestException(`record_type must be one of: ${RECORD_TYPES.join(', ')}`);
  return v as RecordType;
}

const fullName = (first: unknown, last: unknown) => [first, last].filter((x) => typeof x === 'string' && x.trim()).join(' ').trim();
const S = (v: unknown) => (v === null || v === undefined ? '' : String(v));

/**
 * Email templates (CRM-41). Nothing is sent here: a rendered template fills the subject and description of a logged email
 * activity, and the automation engine (phase 7) will call render() the same way. Who sees what is the database's rule
 * (065_email_templates.sql): shared templates are everyone's, a personal one is its author's alone, and changing a shared one
 * needs the "CRM settings" right. render() reads the record under the asking person's own context, so a record or a custom
 * field they cannot see renders as nothing.
 */
@Injectable()
export class EmailTemplatesService {
  constructor(
    private db: DatabaseService,
    private fields: CustomFieldsService
  ) {}

  private readonly COLS = `t.id, t.name, t.subject, t.body, t.record_type, t.scope, t.created_by, t.created_at, t.updated_at,
      (SELECT COALESCE(u.full_name, u.email) FROM tenant_members() u WHERE u.id = t.created_by) AS author_name`;

  /** Templates the person can see, shared first. Pass a record type for those that fit it; with the record's id, a quote or invoice is told apart. */
  async list(ctx: Ctx, type?: unknown, recordId?: unknown) {
    let want: TemplateType[] | null = null;
    if (type !== undefined && type !== null && type !== '') {
      const rt = recordType(type);
      want = ['any', rt];
      if (rt === 'invoice' && typeof recordId === 'string' && UUID.test(recordId)) {
        const kind = (await this.db.query(`SELECT invoice_type FROM invoices WHERE id = $1`, [recordId], ctx)).rows[0]?.invoice_type;
        want = ['any', kind === 'quote' ? 'quote' : 'invoice'];
      } else if (rt === 'invoice') want = ['any', 'invoice', 'quote'];
    }
    const mayShare = ctx.userId ? await hasRight(this.db, { tenantId: ctx.tenantId, userId: ctx.userId }, 'crm_settings') : true;
    const r = await this.db.query(
      `SELECT ${this.COLS} FROM email_templates t WHERE ($1::text[] IS NULL OR t.record_type = ANY($1::text[]))
       ORDER BY (t.scope = 'shared') DESC, lower(t.name), t.id LIMIT 500`,
      [want],
      ctx
    );
    return { templates: r.rows.map((t) => ({ ...t, can_edit: t.scope === 'personal' ? t.created_by === ctx.userId : mayShare })), can_share: mayShare, max_templates: MAX_TEMPLATES };
  }

  /** The merge fields a template for this kind of record can use, with the custom fields this person may see. */
  async fieldList(ctx: Ctx, type?: unknown): Promise<{ fields: MergeField[] }> {
    if (type === undefined || type === null || type === '' || type === 'any') return { fields: COMMON };
    const rt = recordType(type);
    const custom = (await this.fields.defs(ctx.tenantId, rt)).filter((d) => canSee(d, ctx.userId)).map((d) => ({ key: d.code, label: d.label, group: 'Custom fields' }));
    return { fields: [...SPECIFIC[rt].filter((f) => f.group !== 'Dates'), ...COMMON, ...SPECIFIC[rt].filter((f) => f.group === 'Dates'), ...custom] };
  }

  /** Up to 8 records of one kind to try a template on, as the person asking sees them (their own reach, not the whole company's). */
  async recordSearch(ctx: Ctx, type: unknown, q: unknown) {
    const rt = recordType(type);
    const text = typeof q === 'string' ? q.trim().slice(0, 100) : '';
    const like = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const sql: Record<RecordType, string> = {
      lead: `SELECT id, crm_lead_name(name, first_name, last_name, salutation, company_name) AS name, COALESCE(phone, email) AS detail FROM leads WHERE $1 = '' OR name ILIKE $2 OR phone ILIKE $2 ORDER BY created_at DESC LIMIT 8`,
      deal: `SELECT id, name, status AS detail FROM deals WHERE $1 = '' OR name ILIKE $2 ORDER BY updated_at DESC LIMIT 8`,
      contact: `SELECT id, crm_person_name(first_name, last_name, salutation) AS name, COALESCE(email, phone) AS detail FROM contacts WHERE $1 = '' OR concat_ws(' ', first_name, last_name) ILIKE $2 OR email ILIKE $2 ORDER BY created_at DESC LIMIT 8`,
      company: `SELECT id, name, COALESCE(gstin, phone, email) AS detail FROM companies WHERE $1 = '' OR name ILIKE $2 OR gstin ILIKE $2 ORDER BY created_at DESC LIMIT 8`,
      quote: `SELECT id, invoice_number AS name, status AS detail FROM invoices WHERE invoice_type = 'quote' AND ($1 = '' OR invoice_number ILIKE $2) ORDER BY created_at DESC LIMIT 8`,
      invoice: `SELECT id, invoice_number AS name, status AS detail FROM invoices WHERE invoice_type <> 'quote' AND ($1 = '' OR invoice_number ILIKE $2) ORDER BY created_at DESC LIMIT 8`,
    };
    return { results: (await this.db.query(sql[rt], [text, like], ctx)).rows };
  }

  private clean(body: Record<string, any>, current?: Record<string, any>) {
    const text = (name: string, v: unknown, max: number, line: boolean) => {
      if (typeof v !== 'string') throw new BadRequestException(`${name} must be text`);
      const c = line ? cleanLine(v) : cleanBody(v);
      if (c.length > max) throw new BadRequestException(`${name} can be at most ${max} characters`);
      return c;
    };
    const name = text('Name', body.name ?? current?.name ?? '', 100, true);
    if (!name) throw new BadRequestException('Give the template a name');
    const subject = text('Subject', body.subject ?? current?.subject ?? '', MAX_SUBJECT, true);
    const tbody = text('Body', body.body ?? current?.body ?? '', MAX_TEMPLATE_BODY, false);
    if (!subject && !tbody) throw new BadRequestException('A template needs a subject or a body');
    const record_type = body.record_type ?? current?.record_type ?? 'any';
    if (!(TEMPLATE_TYPES as readonly string[]).includes(record_type)) throw new BadRequestException(`record_type must be one of: ${TEMPLATE_TYPES.join(', ')}`);
    const scope = body.scope ?? current?.scope ?? 'personal';
    if (!(SCOPES as readonly string[]).includes(scope)) throw new BadRequestException('scope must be personal or shared');
    return { name, subject, body: tbody, record_type: record_type as TemplateType, scope: scope as 'personal' | 'shared' };
  }

  private async needShareRight(ctx: Ctx) {
    if (!ctx.userId || !(await hasRight(this.db, { tenantId: ctx.tenantId, userId: ctx.userId }, 'crm_settings'))) {
      throw new ForbiddenException('You do not have permission to create or change templates for everyone. You can keep a template for yourself.');
    }
  }

  private duplicate(err: unknown): never {
    if ((err as { code?: string })?.code === '23505') throw new ConflictException('You already have a template with that name. Choose another name.');
    throw err;
  }

  async create(ctx: Ctx, body: Record<string, any>) {
    if (!ctx.userId) throw new ForbiddenException('Sign in to add a template');
    const t = this.clean(body ?? {});
    if (t.scope === 'shared') await this.needShareRight(ctx);
    return this.db
      .transaction(async (client) => {
        const n = (await client.query(`SELECT count(*)::int AS n FROM email_templates WHERE scope = $1`, [t.scope])).rows[0].n as number;
        if (n >= MAX_TEMPLATES) {
          throw new HttpException({ statusCode: 402, limit: true, message: `You can have at most ${MAX_TEMPLATES} ${t.scope === 'shared' ? 'shared' : 'personal'} templates. Delete some to add more.` }, HttpStatus.PAYMENT_REQUIRED);
        }
        const r = await client.query(
          `INSERT INTO email_templates (tenant_id, name, subject, body, record_type, scope, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [ctx.tenantId, t.name, t.subject, t.body, t.record_type, t.scope, ctx.userId]
        );
        return this.one(client, ctx, r.rows[0].id);
      }, ctx)
      .catch((e) => this.duplicate(e));
  }

  private async one(client: PoolClient, ctx: Ctx, id: string) {
    const r = await client.query(`SELECT ${this.COLS} FROM email_templates t WHERE t.id = $1`, [id]);
    if (!r.rows[0]) throw new NotFoundException('Template not found');
    return { ...r.rows[0], can_edit: true };
  }

  async update(ctx: Ctx, id: string, body: Record<string, any>) {
    if (typeof id !== 'string' || !UUID.test(id)) throw new NotFoundException('Template not found');
    return this.db
      .transaction(async (client) => {
        const cur = (await client.query(`SELECT * FROM email_templates WHERE id = $1`, [id])).rows[0];
        if (!cur) throw new NotFoundException('Template not found');
        const t = this.clean(body ?? {}, cur);
        // Changing a shared template, or making one shared, is for people with the right. The database says the same.
        if (cur.scope === 'shared' || t.scope === 'shared') await this.needShareRight(ctx);
        const r = await client.query(
          `UPDATE email_templates SET name = $2, subject = $3, body = $4, record_type = $5, scope = $6, created_by = CASE WHEN $6 = 'personal' AND created_by IS DISTINCT FROM $7 THEN $7 ELSE created_by END, updated_at = now()
            WHERE id = $1 RETURNING id`,
          [id, t.name, t.subject, t.body, t.record_type, t.scope, ctx.userId]
        );
        if (!r.rows[0]) throw new NotFoundException('Template not found');
        return this.one(client, ctx, id);
      }, ctx)
      .catch((e) => this.duplicate(e));
  }

  async remove(ctx: Ctx, id: string) {
    if (typeof id !== 'string' || !UUID.test(id)) throw new NotFoundException('Template not found');
    return this.db.transaction(async (client) => {
      const cur = (await client.query(`SELECT scope FROM email_templates WHERE id = $1`, [id])).rows[0];
      if (!cur) throw new NotFoundException('Template not found');
      if (cur.scope === 'shared') await this.needShareRight(ctx);
      await client.query(`DELETE FROM email_templates WHERE id = $1`, [id]);
      return { deleted: true };
    }, ctx);
  }

  /**
   * Fills a saved template from one record, as the person asking. Used by the activity form, the settings preview and,
   * later, automation (call it with no userId for the system: it then sees every record, and custom fields limited to chosen
   * people stay empty).
   */
  async render(ctx: Ctx, templateId: string, type: unknown, recordId: unknown): Promise<Rendered> {
    if (typeof templateId !== 'string' || !UUID.test(templateId)) throw new NotFoundException('Template not found');
    const rt = recordType(type);
    return this.db.transaction(async (client) => {
      const t = (await client.query(`SELECT subject, body, record_type FROM email_templates WHERE id = $1`, [templateId])).rows[0];
      if (!t) throw new NotFoundException('Template not found');
      return this.fill(client, ctx, t, rt, recordId);
    }, ctx);
  }

  /** Fills a subject and body that are not saved yet (the preview while editing). Same rules as render. */
  async preview(ctx: Ctx, draft: Record<string, any>, type: unknown, recordId: unknown): Promise<Rendered> {
    const rt = recordType(type);
    const t = { subject: cleanLine(S(draft?.subject)), body: cleanBody(S(draft?.body)), record_type: TEMPLATE_TYPES.includes(draft?.record_type) ? draft.record_type : 'any' };
    if (t.subject.length > MAX_SUBJECT || t.body.length > MAX_TEMPLATE_BODY) throw new BadRequestException('The template is too long to preview');
    return this.db.transaction((client) => this.fill(client, ctx, t, rt, recordId), ctx);
  }

  private async fill(client: PoolClient, ctx: Ctx, t: { subject: string; body: string; record_type: string }, rt: RecordType, recordId: unknown): Promise<Rendered> {
    if (typeof recordId !== 'string' || !UUID.test(recordId)) throw new BadRequestException('record_id must be a record id');
    const { values, kind } = await this.values(client, ctx, rt, recordId);
    if (t.record_type !== 'any' && t.record_type !== kind) {
      throw new BadRequestException(`This template is for ${t.record_type === 'company' ? 'companies' : `${t.record_type}s`}, not ${kind === 'company' ? 'companies' : `${kind}s`}.`);
    }
    const subject = mergeSubject(t.subject, values);
    const body = mergeBody(t.body, values);
    return { subject: subject.text, body: body.text, html: toHtml(body.text), empty: [...new Set([...subject.empty, ...body.empty])] };
  }

  /** Every merge value for one record, read under the person's own context. A record out of their reach is "not found". */
  private async values(client: PoolClient, ctx: Ctx, rt: RecordType, id: string): Promise<{ values: Record<string, string>; kind: RecordType }> {
    const IST = `AT TIME ZONE 'Asia/Kolkata'`;
    const created = (a: string) => `to_char(${a}.created_at ${IST}, 'YYYY-MM-DD') AS created_day`;
    let kind: RecordType = rt;
    const v: Record<string, string> = {};
    let ownerId: string | null = null;
    let custom: Record<string, unknown> = {};
    let r: Record<string, any> | undefined;
    switch (rt) {
      case 'lead': {
        r = (await client.query(`SELECT l.name, l.company_name, l.email, l.phone, l.expected_value, l.owner_id, l.custom, ${created('l')} FROM leads l WHERE l.id = $1`, [id])).rows[0];
        if (!r) break;
        Object.assign(v, { lead_name: S(r.name), client_name: S(r.name), company_name: S(r.company_name), client_email: S(r.email), client_phone: S(r.phone), lead_amount: rupeeText(r.expected_value) });
        if (!v.client_name) v.client_name = v.company_name;
        break;
      }
      case 'deal': {
        r = (
          await client.query(
            `SELECT d.name, d.value, d.owner_id, d.custom, ${created('d')}, to_char(d.expected_close_date, 'YYYY-MM-DD') AS close_day,
                    (SELECT s.name FROM pipeline_stages s WHERE s.id = d.stage_id) AS stage,
                    c.first_name, c.last_name, c.email AS c_email, COALESCE(c.phone, c.phone_normalized) AS c_phone, co.name AS company_name, co.phone AS co_phone, co.email AS co_email
               FROM deals d LEFT JOIN contacts c ON c.id = d.contact_id LEFT JOIN companies co ON co.id = COALESCE(d.company_id, c.company_id)
              WHERE d.id = $1`,
            [id]
          )
        ).rows[0];
        if (!r) break;
        const person = fullName(r.first_name, r.last_name);
        Object.assign(v, {
          deal_title: S(r.name), deal_amount: rupeeText(r.value), deal_stage: S(r.stage), deal_close_date: dayText(r.close_day),
          client_name: person || S(r.company_name), company_name: S(r.company_name), client_email: S(r.c_email) || S(r.co_email), client_phone: S(r.c_phone) || S(r.co_phone),
        });
        break;
      }
      case 'contact': {
        r = (
          await client.query(
            `SELECT c.first_name, c.last_name, c.email, COALESCE(c.phone, c.phone_normalized) AS phone, c.title, c.owner_id, c.custom, ${created('c')}, co.name AS company_name
               FROM contacts c LEFT JOIN companies co ON co.id = c.company_id WHERE c.id = $1`,
            [id]
          )
        ).rows[0];
        if (!r) break;
        Object.assign(v, { client_name: fullName(r.first_name, r.last_name), company_name: S(r.company_name), client_email: S(r.email), client_phone: S(r.phone), job_title: S(r.title) });
        break;
      }
      case 'company': {
        r = (await client.query(`SELECT co.name, co.phone, co.email, co.website, co.owner_id, co.custom, ${created('co')} FROM companies co WHERE co.id = $1`, [id])).rows[0];
        if (!r) break;
        Object.assign(v, { client_name: S(r.name), company_name: S(r.name), client_email: S(r.email), client_phone: S(r.phone), company_website: S(r.website) });
        break;
      }
      case 'quote':
      case 'invoice': {
        r = (
          await client.query(
            `SELECT i.invoice_type, i.invoice_number, i.total_in_paise, to_char(i.invoice_date, 'YYYY-MM-DD') AS inv_day, to_char(i.due_date, 'YYYY-MM-DD') AS due_day,
                    i.owner_id, i.custom, ${created('i')}, c.first_name, c.last_name, c.email AS c_email, COALESCE(c.phone, c.phone_normalized) AS c_phone, co.name AS company_name, co.phone AS co_phone, co.email AS co_email
               FROM invoices i LEFT JOIN contacts c ON c.id = i.contact_id LEFT JOIN companies co ON co.id = c.company_id
              WHERE i.id = $1`,
            [id]
          )
        ).rows[0];
        if (!r) break;
        kind = r.invoice_type === 'quote' ? 'quote' : 'invoice';
        // Asking for a quote by id when the row is an invoice (or the other way round) is a wrong request, not a leak: the person can see the row.
        const asked: RecordType = rt;
        if (asked === 'quote' && kind !== 'quote') throw new BadRequestException('That is an invoice, not a quote.');
        const person = fullName(r.first_name, r.last_name);
        Object.assign(v, {
          document_number: S(r.invoice_number), document_total: rupeeText(r.total_in_paise), document_date: dayText(r.inv_day), document_due_date: dayText(r.due_day),
          client_name: person || S(r.company_name), company_name: S(r.company_name), client_email: S(r.c_email) || S(r.co_email), client_phone: S(r.c_phone) || S(r.co_phone),
        });
        break;
      }
    }
    if (!r) throw new NotFoundException('Record not found');
    ownerId = r.owner_id ?? null;
    custom = r.custom ?? {};
    v.created_date = dayText(r.created_day);
    v.today = istDay(new Date());

    const people = (await client.query(`SELECT id, COALESCE(full_name, email) AS name, email FROM tenant_members()`)).rows as { id: string; name: string; email: string }[];
    const owner = people.find((p) => p.id === ownerId);
    const me = ctx.userId ? people.find((p) => p.id === ctx.userId) : undefined;
    Object.assign(v, { owner_name: S(owner?.name), owner_email: S(owner?.email), my_name: S(me?.name), my_email: S(me?.email) });

    // Custom fields: only those this person may see. A field they may not see has no entry at all, so it renders as nothing.
    for (const d of await this.fields.defs(ctx.tenantId, kind, client)) {
      if (!canSee(d, ctx.userId)) continue;
      v[d.code] = await this.customText(client, d, custom[d.code], people);
    }
    return { values: v, kind };
  }

  private async customText(client: PoolClient, d: FieldDef, raw: unknown, people: { id: string; name: string }[]): Promise<string> {
    if (raw === undefined || raw === null || raw === '' || (Array.isArray(raw) && raw.length === 0)) return '';
    switch (d.type) {
      case 'money':
        return rupeeText(raw);
      case 'number':
        return typeof raw === 'number' ? new Intl.NumberFormat('en-IN', { maximumFractionDigits: 6 }).format(raw) : S(raw);
      case 'date':
        return dayText(raw);
      case 'datetime':
        return istDay(S(raw));
      case 'boolean':
        return raw === true ? 'Yes' : raw === false ? 'No' : '';
      case 'list':
        return d.options.find((o) => o.code === raw)?.label ?? '';
      case 'multilist':
        return (Array.isArray(raw) ? raw : []).map((c) => d.options.find((o) => o.code === c)?.label).filter(Boolean).join(', ');
      case 'person':
        return people.find((p) => p.id === raw)?.name ?? '';
      case 'record': {
        const id = S(raw);
        if (!UUID.test(id)) return '';
        const target = d.config.target ?? 'contact';
        const sql =
          target === 'contact' ? `SELECT concat_ws(' ', first_name, last_name) AS n FROM contacts WHERE id = $1`
          : target === 'company' ? `SELECT name AS n FROM companies WHERE id = $1`
          : target === 'deal' ? `SELECT name AS n FROM deals WHERE id = $1`
          : `SELECT name AS n FROM leads WHERE id = $1`;
        // Row-level security applies: a linked record the person cannot see is nothing.
        return S((await client.query(sql, [id])).rows[0]?.n);
      }
      default:
        return S(raw);
    }
  }
}
