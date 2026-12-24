import { BadRequestException, Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { LeadStagesService, leadRequiredMessage, missingLeadFields } from './lead-stages.service.js';
import { BUCKET, calendarDay, cleanQuery, COUNTER_SQL, DUPLICATE_SQL, LEAD_COUNTERS, LEAD_TABS, orderSql, tabSql, whereSql } from './lead-query.js';
import { normalizeLowercase, normalizePhone } from '../common/db-helpers.js';
import { cleanStateCode } from '../common/gst.js';
import { refreshTotals } from '../record-products/record-products.service.js';
import { cleanPoints, emailNorms, mergePoints, phoneNorms, type Point } from '../common/contact-points.js';
import { CurrenciesService } from '../currencies/currencies.service.js';
import { CustomFieldsService, canSee, requiredLabels } from '../custom-fields/custom-fields.service.js';
import { moveToBin } from '../common/recycle.js';
import { asSystem, canEditSql, lockInScope, refuseEdit, requireCan, withCompanyWide } from '../common/access.js';
import { AssignmentRulesService } from '../assignment-rules/assignment-rules.service.js';
import { NotificationsService } from '../collab/notifications.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The counters a manager's per-person table shows. */
const PERSON_COUNTERS = ['incoming', 'current', 'overdue', 'idle'] as const;
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const LEAD_COLUMNS = `id, tenant_id, name, email, phone, source, status, gstin, owner_id, assigned_rule, notes,
                      company_name, title, website, city, state_code, expected_value, currency,
                      converted_at, converted_contact_id, converted_company_id, converted_deal_id,
                      created_at, updated_at, lost_reason, excluded_at, contact_id, company_id,
                      salutation, first_name, last_name, address, source_description, visible_to_all, phones, emails, custom, attention_at,
                      created_by, updated_by, utm_source, utm_medium, utm_campaign, utm_content, utm_term, last_activity_at`;
/** How a lead that is no longer there is named in the result of a group action. */
export const GONE = { name: 'A lead that is no longer in your list', reason: 'Deleted, or not yours to see any more' };
/** The names of the lead’s client (CRM-28), for a query over leads aliased l. */
const CLIENT_SQL = `(SELECT trim(p.first_name || ' ' || COALESCE(p.last_name, '')) FROM contacts p WHERE p.id = l.contact_id) AS client_contact_name,
  (SELECT c.name FROM companies c WHERE c.id = l.company_id) AS client_company_name`;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Plain text fields a lead can carry (EspoCRM's accountName, title, website, address city). */
const TEXT_FIELDS = ['company_name', 'title', 'website', 'city'] as const;
/** Where a lead came from, as the five UTM tags of a campaign link. */
export const UTM_FIELDS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const;
/** How each edited field is named on the timeline. */
const FIELD_LABEL: Record<string, string> = {
  name: 'name', email: 'email', phone: 'phone', source: 'source', gstin: 'GSTIN', notes: 'notes',
  company_name: 'company', title: 'designation', website: 'website', city: 'city', state_code: 'state', expected_value: 'expected value',
  contact_id: 'client contact', company_id: 'client company',
  salutation: 'salutation', first_name: 'first name', last_name: 'last name', address: 'address',
  utm_source: 'UTM source', utm_medium: 'UTM medium', utm_campaign: 'UTM campaign', utm_content: 'UTM content', utm_term: 'UTM term',
  source_description: 'source description', visible_to_all: 'visibility', phones: 'phone numbers', emails: 'emails', custom: 'custom fields',
};
/** Fields a merge fills on the kept lead when it has none (CRM-22). */
const MERGE_FIELDS = ['salutation', 'address', 'source_description', 'gstin', 'source', 'company_name', 'title', 'website', 'city', 'state_code', 'expected_value', 'owner_id', 'contact_id', 'company_id'] as const;
const MAX_BULK = 5000;

type Ctx = { tenantId: string; userId?: string };
type Skipped = { id: string; name: string; reason: string };
type Query = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

/** Writes one entry on a lead's timeline (CRM-20). */
async function logActivity(
  client: Query,
  ctx: Ctx,
  leadId: string,
  type: 'created' | 'status_change' | 'owner_change' | 'updated' | 'note' | 'merged' | 'converted',
  values: { old?: string | null; new?: string | null; body?: string | null } = {}
) {
  await client.query(
    // clock_timestamp, not now(): lines written in one transaction (a merge) keep the order they happened in.
    `INSERT INTO lead_activities (tenant_id, lead_id, activity_type, old_value, new_value, body, user_id, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, clock_timestamp())`,
    [ctx.tenantId, leadId, type, values.old ?? null, values.new ?? null, values.body ?? null, ctx.userId ?? null]
  );
}

type LeadInput = {
  name?: string;
  email?: string;
  phone?: string;
  source?: string;
  gstin?: string;
  owner_id?: string;
  notes?: string;
  company_name?: string;
  title?: string;
  website?: string;
  city?: string;
  state_code?: string;
  /** Expected deal value in minor units of its currency (paise for INR). */
  expected_value?: number | null;
  /** One of the company's currencies (CRM-42); INR when not given. */
  currency?: string;
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  utm_content?: string | null;
  utm_term?: string | null;
  /** Full person fields (CRM-28). phone and email stay as the primary entry; phones and emails hold every entry. */
  salutation?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  address?: string | null;
  source_description?: string | null;
  visible_to_all?: boolean;
  phones?: Point[] | string[] | null;
  emails?: Point[] | string[] | null;
  /** Custom field values by field code (ADM-13). */
  custom?: Record<string, unknown> | null;
  /** The client: an existing contact and/or company (CRM-28). */
  contact_id?: string | null;
  company_id?: string | null;
};

function cleanText(v: unknown, max = 200): string | null {
  if (v === undefined || v === null) return null;
  return String(v as string).trim().slice(0, max) || null;
}

function cleanExpected(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new BadRequestException('Expected value must be a whole number of paise, 0 or more');
  return n;
}

function cleanGstin(gstin: unknown): string | null {
  if (gstin === undefined || gstin === null || gstin === '') return null;
  if (typeof gstin !== 'string') throw new BadRequestException('GSTIN must be text');
  const g = gstin.trim().toUpperCase();
  if (!GSTIN.test(g)) throw new BadRequestException('GSTIN must be 15 characters, like 27AAPFU0939F1ZV');
  return g;
}

@Injectable()
export class LeadsService {
  private cf: CustomFieldsService;

  constructor(
    private db: DatabaseService,
    private rules: AssignmentRulesService,
    private notifications: NotificationsService,
    private stages: LeadStagesService,
    cf?: CustomFieldsService
  ) {
    this.cf = cf ?? new CustomFieldsService(db);
  }

  /** Runs plain queries in the company's RLS context. */
  private tq(tenantId: string): Query {
    return { query: (sql, params = []) => this.db.query(sql, params as any[], { tenantId }) };
  }

  private async assertActiveMember(tenantId: string, userId: string | null | undefined, client?: Query) {
    if (!userId) return;
    const r = await (client ?? this.tq(tenantId)).query(`SELECT 1 FROM tenant_members() WHERE id = $1 AND status = 'active'`, [userId]);
    if (r.rows.length === 0) throw new BadRequestException('The owner must be an active member of this company');
  }

  /** Leads that share a phone, email or GSTIN (CRM-01). */
  async getDuplicates(tenantId: string, phone?: string, email?: string, gstin?: string, excludeId?: string, more: { phones?: string[]; emails?: string[] } = {}) {
    // Any of a lead's numbers or emails can match any of another's (CRM-28).
    const phoneNorms = [...new Set([phone, ...(more.phones ?? [])].map((p) => normalizePhone(p)).filter((n): n is string => !!n))];
    const emailNorms = [...new Set([email, ...(more.emails ?? [])].map((e) => normalizeLowercase(e)).filter((e): e is string => !!e))];
    const gst = gstin ? String(gstin).trim().toUpperCase() : null;

    const conditions: string[] = [];
    const params: unknown[] = [tenantId];
    // Match keys are compared with =, so the lookup uses an index (array operators cannot, once row-level security is on).
    if (phoneNorms.length) conditions.push(`id IN (SELECT lead_id FROM lead_point_keys WHERE kind = 'phone' AND key = ANY($${params.push(phoneNorms)}::text[]))`);
    if (emailNorms.length) conditions.push(`id IN (SELECT lead_id FROM lead_point_keys WHERE kind = 'email' AND key = ANY($${params.push(emailNorms)}::text[]))`);
    if (gst) conditions.push(`gstin = $${params.push(gst)}`);
    if (conditions.length === 0) return [];

    const exclude = excludeId ? ` AND id <> $${params.push(excludeId)}` : '';
    // The whole company is checked, or a person who sees only their own leads would create duplicates of everyone else's...
    const result = await this.db.query(
      `SELECT id, name, email, phone, source, status, owner_id, created_at
       FROM leads
       WHERE tenant_id = $1 AND (${conditions.join(' OR ')})${exclude}
       ORDER BY created_at DESC`,
      params,
      { tenantId, system: true }
    );
    if (result.rows.length === 0) return result.rows;
    // ...but what they are told about a lead outside their role is only that it exists, and who has it.
    const seen = new Set((await this.db.query(`SELECT id FROM leads WHERE id = ANY($1::uuid[])`, [result.rows.map((r) => r.id)], { tenantId })).rows.map((r) => r.id as string));
    return result.rows.map((r) => (seen.has(r.id) ? r : { id: r.id, name: 'A lead you cannot see', email: null, phone: null, source: null, status: r.status, owner_id: r.owner_id, created_at: r.created_at, hidden: true }));
  }

  async createLead(tenantId: string, data: LeadInput, creatorId?: string) {
    // Without leads (CRM-38) a company keeps its old leads but does not add new ones: an enquiry is a deal with a contact.
    if ((await this.db.query(`SELECT crm_mode FROM crm_settings`, [], { tenantId })).rows[0]?.crm_mode === 'simple') {
      throw new BadRequestException('Leads are turned off for this company. Add a deal with a contact instead.');
    }
    // A name can arrive whole, or as first and last name; the database keeps all three in step.
    const first = cleanText(data?.first_name, 100);
    const last = cleanText(data?.last_name, 100);
    const typed = typeof data?.name === 'string' ? data.name.trim() : '';
    const name = typed || [first, last].filter(Boolean).join(' ');
    if (!name) throw new BadRequestException('Lead name is required');
    if (name.length > 200) throw new BadRequestException('Lead name is too long');
    if (data.visible_to_all !== undefined && typeof data.visible_to_all !== 'boolean') throw new BadRequestException('Visible to everyone must be yes or no');
    const gstin = cleanGstin(data.gstin);
    await this.assertActiveMember(tenantId, data.owner_id);
    const currency = data.currency ? await this.db.transaction((t) => CurrenciesService.assertUsable(t, data.currency), { tenantId }) : 'INR';
    // A chosen client fills the details the form left empty, as Bitrix24’s client field does.
    const client = await this.resolveClient(tenantId, data.contact_id, data.company_id);
    // Custom fields are checked, and those required on every save or at the first stage must be filled (ADM-13).
    const customClean = await this.cf.clean({ tenantId, userId: creatorId }, 'lead', data.custom ?? undefined, { enforce: true, stageKey: 'new' });
    // Phones and emails: the list sent, else the single one, else the client's own.
    const listOf = (kind: 'phone' | 'email', list: unknown, single: unknown, fromClient: unknown) => {
      if (list !== undefined) return cleanPoints(list, kind, false);
      if (typeof single === 'string' && single.trim()) return cleanPoints([single], kind, false);
      return cleanPoints(fromClient ?? [], kind, false);
    };
    const phones = listOf('phone', data.phones, data.phone, client.contact?.phones);
    const emails = listOf('email', data.emails, data.email, client.contact?.emails);
    data = {
      ...data,
      email: emails[0]?.value,
      phone: phones[0]?.value,
      title: data.title?.trim() || client.contact?.title || undefined,
      salutation: data.salutation || client.contact?.salutation || undefined,
      company_name: data.company_name?.trim() || client.company?.name || undefined,
    };

    // Adding needs a role that allows it; the rest is the system's work (the new lead may be given to someone else by a rule).
    await requireCan(this.db, { tenantId, userId: creatorId }, 'lead', 'add');
    const lead = await asSystem(async () => {
    const result = await this.db.query(
      `INSERT INTO leads (tenant_id, name, email, phone, phone_normalized, email_lower,
                          source, gstin, owner_id, assigned_at, notes, status, created_at,
                          company_name, title, website, city, state_code, expected_value, contact_id, company_id,
                          salutation, first_name, last_name, address, source_description, visible_to_all, phones, emails, custom,
                          utm_source, utm_medium, utm_campaign, utm_content, utm_term, created_by, currency)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $9::uuid IS NOT NULL THEN now() END, $10, 'new', now(),
               $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34)
       RETURNING ${LEAD_COLUMNS}`,
      [
        tenantId,
        name,
        data.email?.trim() || null,
        data.phone?.trim() || null,
        normalizePhone(data.phone),
        normalizeLowercase(data.email),
        data.source?.trim() || null,
        gstin,
        data.owner_id || null,
        data.notes?.trim() || null,
        cleanText(data.company_name),
        cleanText(data.title, 100),
        cleanText(data.website),
        cleanText(data.city, 100),
        // The state follows the GSTIN when there is one, as on companies (CRM-08).
        gstin ? gstin.slice(0, 2) : cleanStateCode(data.state_code),
        cleanExpected(data.expected_value),
        client.contact_id,
        client.company_id,
        cleanText(data.salutation, 50),
        first,
        last,
        cleanText(data.address, 500),
        cleanText(data.source_description, 500),
        data.visible_to_all ?? true,
        JSON.stringify(phones),
        JSON.stringify(emails),
        JSON.stringify(customClean.custom),
        ...UTM_FIELDS.map((k) => cleanText(data[k])),
        // The insert runs as the system (the lead may go to someone else), so the person is named here, not read from the session.
        creatorId ?? null,
        currency,
      ],
      { tenantId }
    );
    let lead = result.rows[0];
    await logActivity(this.tq(tenantId),{ tenantId, userId: creatorId }, lead.id, 'created', { new: lead.source });

    // Assignment rules give every new lead without an owner one at once (CRM-04).
    if (!lead.owner_id) {
      const assigned = await this.rules.assignLead(tenantId, lead.id, lead.source ?? undefined);
      if (assigned.assigned_to_user_id) {
        lead = (await this.getLead(tenantId, lead.id)) ?? lead;
      } else if (creatorId) {
        // No rule fits: a lead someone adds by hand is theirs.
        // A role that edits only its own leads cannot take an unowned one: the lead then stays unowned, as before.
        lead = (await this.updateLead(tenantId, lead.id, { owner_id: creatorId }, creatorId).catch((err: unknown) => {
          if (err instanceof ForbiddenException || err instanceof NotFoundException) return null;
          throw err;
        })) ?? lead;
      }
    }

    return (await this.getLead(tenantId, lead.id)) ?? lead;
    });
    // The warning is for the person who added it, so it shows only what they may see.
    const duplicates = await this.getDuplicates(tenantId, undefined, undefined, gstin ?? undefined, lead.id, { phones: phones.map((p) => p.value), emails: emails.map((e) => e.value) });
    return { ...lead, duplicates };
  }

  /**
   * One page of leads, filtered and sorted here (CRM-03), with the total and the counts
   * the tabs and to-do chips show. Counts use the same filters as the list, so a tab's
   * number is what the list shows when you click it. Bitrix24 sends one page at a time
   * the same way (crm-modules.md §3.2).
   */
  async list(ctx: Ctx, raw: Record<string, unknown>, paging: { skip?: number; take?: number ; max?: number } = {}) {
    // Custom fields this person can see can be filtered and sorted by; hidden ones cannot be probed (ADM-13).
    const defs = (await this.cf.defs(ctx.tenantId, 'lead')).filter((d) => canSee(d, ctx.userId));
    const q = cleanQuery(raw, defs);
    // Pages of up to 200 for the screen; the export (CRM-34) asks for bigger ones so a long file takes few queries.
    const take = Math.min(Math.max(paging.take ?? 25, 1), paging.max ?? 200);
    const skip = Math.max(paging.skip ?? 0, 0);
    const t = this.tq(ctx.tenantId);

    const params: unknown[] = [];
    const where = whereSql(q, params, ctx.userId, undefined, defs);
    const cols = LEAD_COLUMNS.split(',').map((c) => `l.${c.trim()}`).join(', ');
    const rows = await t.query(
      `SELECT ${cols}, ${CLIENT_SQL},
              l.todo_deadlines[1] AS next_deadline, ${BUCKET.expr} AS activity_bucket,
              (cardinality(l.todo_deadlines) + l.todo_undated) AS open_tasks,
              (SELECT count(*)::int FROM unnest(l.todo_deadlines) AS d WHERE d < now()) AS overdue_tasks,
              ${DUPLICATE_SQL} AS is_duplicate,
              (${canEditSql('leads', 'l')} AND l.converted_at IS NULL) AS can_edit,
              count(*) OVER ()::int AS full_count
       FROM leads l
       LEFT JOIN (SELECT id, lower(COALESCE(full_name, email)) AS owner_sort FROM tenant_members()) om ON om.id = l.owner_id
       WHERE ${where}
       ORDER BY ${orderSql(q, defs)}
       LIMIT ${take} OFFSET ${skip}`,
      params
    );
    // A page past the end has no rows to carry the count: ask for it.
    let total: number = rows.rows[0]?.full_count ?? 0;
    if (rows.rows.length === 0 && skip > 0) {
      const p2: unknown[] = [];
      total = (await t.query(`SELECT count(*)::int AS n FROM leads l WHERE ${whereSql(q, p2, ctx.userId, undefined, defs)}`, p2)).rows[0].n;
    }

    // Tab counts ignore the tab; counter chips ignore the counter. Both honour every other filter.
    const tp: unknown[] = [];
    const tabWhere = whereSql(q, tp, ctx.userId, 'tab', defs);
    const meP = ctx.userId ? `$${tp.push(ctx.userId)}` : 'NULL';
    const tabCounts = (
      await t.query(
        `SELECT ${LEAD_TABS.map((tab) => `count(*) FILTER (WHERE ${tabSql(tab, () => meP)})::int AS "${tab}"`).join(', ')}
         FROM leads l WHERE ${tabWhere}`,
        tp
      )
    ).rows[0];
    // The chips count one person's records, as Bitrix24's do: the person the Owner filter names, else the one asking. A chip
    // sets the owner too, so what it counts is exactly what the list then shows.
    const counterOwner = q.owner && UUID.test(q.owner) ? q.owner : ctx.userId;
    const cp: unknown[] = [];
    const counterWhere = whereSql({ ...q, owner: counterOwner }, cp, ctx.userId, 'counter', defs);
    const counters = (
      await t.query(
        `SELECT ${LEAD_COUNTERS.map((c) => `count(*) FILTER (WHERE ${COUNTER_SQL[c]})::int AS "${c}"`).join(', ')}
         FROM leads l WHERE ${counterWhere}`,
        cp
      )
    ).rows[0];
    const all = (await t.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS week FROM leads`)).rows[0];
    const sources = (await t.query(`SELECT DISTINCT source FROM leads WHERE source IS NOT NULL ORDER BY source LIMIT 200`)).rows.map((r) => r.source as string);

    return {
      leads: rows.rows.map(({ full_count: _count, ...lead }) => lead),
      total,
      all_count: all.n as number,
      new_this_week: all.week as number,
      tabs: tabCounts,
      counters,
      counters_for: counterOwner ?? null,
      sources,
    };
  }

  /**
   * The Activities view (CRM-33) in one query: the first `take` leads of every column and each column's real total, with the list's own
   * filters. Asking for each column on its own took six full list queries; this takes one.
   */
  async columns(ctx: Ctx, raw: Record<string, unknown>, take = 25) {
    const defs = (await this.cf.defs(ctx.tenantId, 'lead')).filter((d) => canSee(d, ctx.userId));
    const q = cleanQuery({ ...raw, bucket: undefined }, defs);
    const n = Math.min(Math.max(Math.floor(take) || 25, 1), 200);
    const params: unknown[] = [];
    const where = whereSql(q, params, ctx.userId, undefined, defs);
    const r = await this.tq(ctx.tenantId).query(
      `SELECT x.* FROM (
         SELECT l.id, l.name, l.company_name, l.phone, l.owner_id, l.attention_at, l.todo_deadlines[1] AS next_deadline, ${BUCKET.expr} AS activity_bucket,
                row_number() OVER (PARTITION BY ${BUCKET.expr} ORDER BY l.todo_deadlines[1] NULLS LAST, l.created_at DESC, l.id) AS rn,
                count(*) OVER (PARTITION BY ${BUCKET.expr})::int AS bucket_total
           FROM leads l WHERE ${where}
       ) x WHERE x.activity_bucket IS NOT NULL AND x.rn <= ${n}
       ORDER BY x.activity_bucket, x.rn`,
      params
    );
    const columns: Record<string, { total: number; leads: Record<string, unknown>[] }> = Object.fromEntries(['overdue', 'today', 'this_week', 'next_week', 'later', 'none'].map((b) => [b, { total: 0, leads: [] }]));
    for (const { rn: _rn, bucket_total, ...lead } of r.rows) {
      const col = columns[lead.activity_bucket as string];
      col.total = bucket_total as number;
      col.leads.push(lead);
    }
    return { columns };
  }

  /**
   * The Calendar view (CRM-33): leads placed on a date field (created, next to-do, or a custom date field), by day in India time, with the
   * same filters as the list. Each day carries its total and the first few names; the day's list is the list with that day as the range.
   */
  async calendar(ctx: Ctx, raw: Record<string, unknown>) {
    const defs = (await this.cf.defs(ctx.tenantId, 'lead')).filter((d) => canSee(d, ctx.userId));
    const q = cleanQuery(raw, defs);
    if (!q.cal_field || !q.cal_from || !q.cal_to) throw new BadRequestException('cal_field, cal_from and cal_to are required');
    if (new Date(q.cal_to).getTime() - new Date(q.cal_from).getTime() > 62 * 24 * 3600 * 1000) throw new BadRequestException('Show at most about two months at a time');
    const day = calendarDay(q.cal_field, defs)!;
    const params: unknown[] = [];
    const where = whereSql(q, params, ctx.userId, undefined, defs);
    const r = await this.tq(ctx.tenantId).query(
      `SELECT d.day::text AS day, count(*)::int AS total,
              jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'status', d.status) ORDER BY d.rn) FILTER (WHERE d.rn <= 4) AS items
         FROM (SELECT l.id, l.name, l.status, ${day} AS day, row_number() OVER (PARTITION BY ${day} ORDER BY lower(l.name), l.id) AS rn
                 FROM leads l WHERE ${where}) d
        GROUP BY d.day ORDER BY d.day`,
      params
    );
    return { days: r.rows, total: r.rows.reduce((n, x) => n + (x.total as number), 0) };
  }

  /**
   * Each person's counters in one table, for managers (CRM-32). Records outside the asker's role are not in it, so an Employee
   * would see only themselves; the screen offers the table to roles that read everyone's leads.
   */
  async countersByPerson(ctx: Ctx, raw: Record<string, unknown>) {
    const defs = (await this.cf.defs(ctx.tenantId, 'lead')).filter((d) => canSee(d, ctx.userId));
    const q = cleanQuery({ ...raw, counter: undefined, owner: undefined }, defs);
    const params: unknown[] = [];
    const where = whereSql(q, params, ctx.userId, 'counter', defs);
    const r = await this.tq(ctx.tenantId).query(
      `SELECT * FROM (
         SELECT l.owner_id, COALESCE(m.full_name, m.email) AS name,
                ${PERSON_COUNTERS.map((c) => `count(*) FILTER (WHERE ${COUNTER_SQL[c]})::int AS "${c}"`).join(', ')}
           FROM leads l LEFT JOIN tenant_members() m ON m.id = l.owner_id
          WHERE ${where} AND l.owner_id IS NOT NULL
          GROUP BY l.owner_id, m.full_name, m.email
       ) p
       WHERE ${PERSON_COUNTERS.map((c) => `p.${c} > 0`).join(' OR ')}
       ORDER BY lower(p.name), p.owner_id`,
      params
    );
    return { people: r.rows };
  }

  /** Ids of every lead matching the filters, for "apply to all N matching" (CRM-03). */
  async idsMatching(ctx: Ctx, filter: Record<string, unknown>): Promise<string[]> {
    const defs = (await this.cf.defs(ctx.tenantId, 'lead')).filter((d) => canSee(d, ctx.userId));
    const q = cleanQuery(filter, defs);
    const params: unknown[] = [];
    const where = whereSql(q, params, ctx.userId, undefined, defs);
    const r = await this.tq(ctx.tenantId).query(`SELECT l.id FROM leads l WHERE ${where} LIMIT ${MAX_BULK + 1}`, params);
    if (r.rows.length > MAX_BULK) throw new BadRequestException(`That is more than ${MAX_BULK.toLocaleString('en-IN')} leads. Narrow the filters first.`);
    return r.rows.map((x) => x.id as string);
  }

  /** The leads a bulk action applies to: the ticked ids, or every lead matching the filters (CRM-03). */
  async resolveIds(ctx: Ctx, body: { ids?: string[]; filter?: Record<string, unknown> }): Promise<string[]> {
    const ids = body?.filter && typeof body.filter === 'object'
      ? await this.idsMatching(ctx, body.filter)
      : Array.isArray(body?.ids) ? [...new Set(body.ids.filter((x) => typeof x === 'string'))] : [];
    if (ids.length === 0) throw new BadRequestException('Select at least one lead');
    if (ids.length > MAX_BULK) throw new BadRequestException('Select at most 5,000 leads at a time');
    return ids;
  }

  /** A lead's timeline, newest first: its own history, tasks, and the deal it became (CRM-20, CRM-05). */
  async getTimeline(tenantId: string, leadId: string) {
    const t = this.tq(tenantId);
    const lead = (await t.query(`SELECT id, converted_deal_id FROM leads WHERE id = $1`, [leadId])).rows[0];
    if (!lead) throw new NotFoundException('Lead not found');
    const [acts, tasks] = await Promise.all([
      t.query(
        `SELECT a.id, a.activity_type, a.old_value, a.new_value, a.body, a.user_id, a.created_at,
                COALESCE(u.full_name, u.email) AS user_name,
                COALESCE(o.full_name, o.email) AS new_owner_name, COALESCE(oo.full_name, oo.email) AS old_owner_name,
                os.name AS old_stage, ns.name AS new_stage
         FROM lead_activities a
         LEFT JOIN lead_stages os ON a.activity_type = 'status_change' AND os.code = a.old_value
         LEFT JOIN lead_stages ns ON a.activity_type IN ('status_change', 'converted') AND ns.code = a.new_value
         LEFT JOIN tenant_members() u ON u.id = a.user_id
         LEFT JOIN tenant_members() o ON a.activity_type = 'owner_change' AND o.id::text = a.new_value
         LEFT JOIN tenant_members() oo ON a.activity_type = 'owner_change' AND oo.id::text = a.old_value
         WHERE a.lead_id = $1 ORDER BY a.created_at DESC, a.id DESC LIMIT 300`,
        [leadId]
      ),
      t.query(
        `SELECT id, number, title, status, deadline, completed_at, created_at, responsible_id
         FROM tasks WHERE related_type = 'lead' AND related_id = $1 ORDER BY (status = 'done'), deadline NULLS LAST, created_at DESC`,
        [leadId]
      ),
    ]);
    return { activities: acts.rows, tasks: tasks.rows, converted_deal_id: lead.converted_deal_id as string | null };
  }

  /** A note on the timeline (CRM-20). */
  async addNote(ctx: Ctx, leadId: string, body: unknown) {
    const text = typeof body === 'string' ? body.trim() : '';
    if (!text) throw new BadRequestException('Write the note first');
    if (text.length > 5000) throw new BadRequestException('Keep the note under 5,000 characters');
    const t = this.tq(ctx.tenantId);
    if ((await t.query(`SELECT 1 FROM leads WHERE id = $1`, [leadId])).rows.length === 0) throw new NotFoundException('Lead not found');
    await logActivity(t, ctx, leadId, 'note', { body: text });
    return { added: true };
  }

  /**
   * Merge duplicate leads into one (CRM-22), the way Bitrix24 merges (crm-modules.md §2.17):
   * the kept lead fills its empty fields from the others, their tasks and history move
   * to it, and the others are removed. Converted leads cannot be merged: their records exist already.
   */
  async merge(ctx: Ctx, body: { keep_id?: string; merge_ids?: string[] }) {
    const keepId = body?.keep_id;
    const others = [...new Set((Array.isArray(body?.merge_ids) ? body.merge_ids : []).filter((x) => typeof x === 'string' && x !== keepId))];
    if (!keepId || others.length === 0) throw new BadRequestException('Choose the lead to keep and at least one lead to merge into it');
    if (others.length > 20) throw new BadRequestException('Merge at most 20 leads at a time');
    // Merging removes the other leads, so it needs the right to delete them.
    await requireCan(this.db, ctx, 'lead', 'delete', 'You do not have permission to merge leads, because merging removes the others');

    return this.db.transaction(async (client) => {
      const rows = (await client.query(`SELECT * FROM leads WHERE id = ANY($1::uuid[]) FOR UPDATE`, [[keepId, ...others]])).rows;
      const keep = rows.find((r) => r.id === keepId);
      const dupes = rows.filter((r) => r.id !== keepId);
      if (!keep || dupes.length !== others.length) throw new NotFoundException('One of the leads was not found');
      if ([keep, ...dupes].some((r) => r.status === 'converted')) throw new BadRequestException('A converted lead cannot be merged; work on its contact and deal instead');
      // CRM-42: amounts and product lines in another currency would be counted in the kept lead's currency.
      if (dupes.some((d) => d.currency !== keep.currency && (Number(d.expected_value ?? 0) > 0 || Number(d.products_count ?? 0) > 0))) {
        throw new BadRequestException('These leads have amounts in different currencies. Change them to one currency before merging.');
      }

      const fill: Record<string, unknown> = {};
      for (const f of MERGE_FIELDS) {
        if (keep[f] === null || keep[f] === undefined || keep[f] === '') {
          const donor = dupes.find((d) => d[f] !== null && d[f] !== undefined && d[f] !== '');
          if (donor) fill[f] = donor[f];
        }
      }
      // Custom field values the kept lead lacks come from the others (ADM-13).
      const customJoined: Record<string, unknown> = { ...keep.custom };
      let customAdded = false;
      for (const d of dupes) {
        for (const [k, v] of Object.entries((d.custom ?? {}) as Record<string, unknown>)) {
          if (!(k in customJoined) && v !== null && v !== '') {
            customJoined[k] = v;
            customAdded = true;
          }
        }
      }
      if (customAdded) fill.custom = JSON.stringify(customJoined);
      // Every phone number and email is kept: the kept lead's first, then the others' that it did not have (CRM-28).
      for (const [k, kind] of [['phones', 'phone'], ['emails', 'email']] as const) {
        const joined = mergePoints([keep, ...dupes].map((r) => (r[k] as Point[]) ?? []), kind);
        if (joined.length > ((keep[k] as Point[]) ?? []).length) fill[k] = JSON.stringify(joined);
      }
      // Notes from every lead are kept, each under the name it had.
      const extraNotes = dupes.filter((d) => d.notes).map((d) => `From ${d.name}:\n${d.notes}`);
      if (extraNotes.length) fill.notes = [keep.notes, ...extraNotes].filter(Boolean).join('\n\n');
      // The furthest "in work" stage wins, so merging never sends a lead backwards.
      const stageMap = await this.stages.byCode(ctx.tenantId, client);
      const openPos = (code: string) => (stageMap.get(code)?.semantic === 'open' ? stageMap.get(code)!.position : -1);
      const best = [keep, ...dupes].map((r) => r.status as string).sort((x, y) => openPos(y) - openPos(x))[0];
      if (best && best !== keep.status && openPos(keep.status) >= 0 && openPos(best) > openPos(keep.status)) fill.status = best;

      const sets: string[] = [];
      const vals: unknown[] = [keepId];
      for (const [k, v] of Object.entries(fill)) sets.push(`${k} = $${vals.push(v)}`);
      if ('owner_id' in fill) sets.push(`assigned_at = now()`);
      if ('status' in fill) sets.push(`status_updated_at = now()`);
      // The kept lead may take an owner from a merged one, so this runs company-wide (it was locked above under the person's scope).
      if (sets.length) await withCompanyWide(client, () => client.query(`UPDATE leads SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, vals));
      // Product lines (CRM-09) move to the kept lead too.
      await withCompanyWide(client, () => client.query(`UPDATE record_products SET lead_id = $1 WHERE lead_id = ANY($2::uuid[])`, [keepId, others]));
      await refreshTotals(client, 'leads', keepId, ctx);

      await client.query(
        `UPDATE tasks SET related_id = $1, updated_at = now() WHERE related_type = 'lead' AND related_id = ANY($2::uuid[])`,
        [keepId, others]
      );
      await client.query(`UPDATE lead_activities SET lead_id = $1 WHERE lead_id = ANY($2::uuid[])`, [keepId, others]);
      // Calls, meetings and to-dos (CRM-31) move to the kept lead before the others are deleted, or deleting them would delete these too.
      await withCompanyWide(client, () => client.query(`UPDATE crm_activities SET lead_id = $1, updated_at = now() WHERE lead_id = ANY($2::uuid[])`, [keepId, others]));
      // Calls, messages, form submissions and watchers stay with the person too; without this, deleting the others would cut them loose.
      await withCompanyWide(client, async () => {
        for (const t of ['calls', 'conversations']) await client.query(`UPDATE ${t} SET lead_id = $1 WHERE lead_id = ANY($2::uuid[])`, [keepId, others]);
        await client.query(`UPDATE form_submissions SET record_id = $1 WHERE record_type = 'lead' AND record_id = ANY($2::uuid[])`, [keepId, others]);
        await client.query(
          `INSERT INTO lead_observers (tenant_id, lead_id, user_id) SELECT DISTINCT tenant_id, $1::uuid, user_id FROM lead_observers WHERE lead_id = ANY($2::uuid[]) ON CONFLICT DO NOTHING`,
          [keepId, others]
        );
      });
      // A lead the person may not delete stops the whole merge, so no history is left moved with the lead still there.
      const removed = await client.query(`DELETE FROM leads WHERE id = ANY($1::uuid[]) RETURNING id`, [others]);
      if (removed.rows.length !== others.length) throw new ForbiddenException('You do not have permission to delete one of these leads, so they cannot be merged');
      await logActivity(client, ctx, keepId, 'merged', {
        body: `Merged ${dupes.map((d) => d.name).join(', ')} into this lead${Object.keys(fill).length ? `; filled ${Object.keys(fill).map((k) => FIELD_LABEL[k] ?? k.replace('_id', '')).join(', ')}` : ''}.`,
      });
      return { kept: keepId, merged: others.length, filled: Object.keys(fill) };
    }, ctx);
  }

  async getLead(tenantId: string, leadId: string) {
    const result = await this.db.query(`SELECT ${LEAD_COLUMNS}, ${CLIENT_SQL} FROM leads l WHERE id = $1`, [leadId], { tenantId });
    return result.rows[0] || null;
  }

  /**
   * Checks a chosen client (CRM-28). Foreign keys ignore row-level security, so the contact and
   * company are read here under the tenant: one from another company is “not found”. A contact
   * brings its own company when none is chosen.
   */
  private async resolveClient(tenantId: string, contactId: unknown, companyId: unknown) {
    const id = (v: unknown, what: string) => {
      if (v === undefined || v === null || v === '') return null;
      if (typeof v !== 'string' || !UUID_RE.test(v)) throw new BadRequestException(`That ${what} does not exist`);
      return v;
    };
    const cId = id(contactId, 'contact');
    let coId = id(companyId, 'company');
    const t = this.tq(tenantId);
    const contact = cId
      ? (await t.query(`SELECT id, email, phone, title, company_id, phones, emails, salutation FROM contacts WHERE id = $1`, [cId])).rows[0]
      : null;
    if (cId && !contact) throw new BadRequestException('That contact does not exist');
    if (!coId && contact?.company_id) coId = contact.company_id as string;
    const company = coId ? (await t.query(`SELECT id, name FROM companies WHERE id = $1`, [coId])).rows[0] : null;
    if (coId && !company) throw new BadRequestException('That company does not exist');
    return { contact_id: cId, company_id: coId, contact, company };
  }

  async updateLead(tenantId: string, leadId: string, data: Partial<LeadInput & { status: string; lost_reason: string }>, actorId?: string) {
    const allowed = ['name', 'email', 'phone', 'source', 'status', 'lost_reason', 'gstin', 'owner_id', 'notes', ...TEXT_FIELDS, 'state_code', 'expected_value', 'contact_id', 'company_id', 'salutation', 'first_name', 'last_name', 'address', 'source_description', 'visible_to_all', 'phones', 'emails', 'custom', 'currency', ...UTM_FIELDS];
    const unknown = Object.keys(data ?? {}).filter((k) => !allowed.includes(k));
    if (unknown.length) throw new BadRequestException(`Unknown field(s): ${unknown.join(', ')}`);
    const before = await this.getLead(tenantId, leadId);

    const fields: string[] = [];
    const values: unknown[] = [leadId];
    const set = (sql: string, value: unknown) => fields.push(sql.replace('?', `$${values.push(value)}`));

    // Custom fields: checked, merged into what the lead already has, and required ones must be filled (ADM-13).
    let customNext: Record<string, unknown> | undefined;
    let customChanged: string[] = [];
    if (data.custom !== undefined) {
      const r = await this.cf.clean({ tenantId, userId: actorId }, 'lead', data.custom, { existing: before?.custom, enforce: true, stageKey: (data.status ?? before?.status) as string });
      customNext = r.custom;
      customChanged = r.changed;
      set('custom = ?', JSON.stringify(customNext));
    }
    if (data.name !== undefined) {
      if (!String(data.name).trim()) throw new BadRequestException('Lead name is required');
      set('name = ?', String(data.name).trim());
    }
    if (data.email !== undefined) {
      set('email = ?', data.email?.trim() || null);
      set('email_lower = ?', normalizeLowercase(data.email));
    }
    if (data.phone !== undefined) {
      set('phone = ?', data.phone?.trim() || null);
      set('phone_normalized = ?', normalizePhone(data.phone));
    }
    if (data.source !== undefined) set('source = ?', data.source?.trim() || null);
    if (data.salutation !== undefined) set('salutation = ?', cleanText(data.salutation, 50));
    if (data.address !== undefined) set('address = ?', cleanText(data.address, 500));
    if (data.source_description !== undefined) set('source_description = ?', cleanText(data.source_description, 500));
    if (data.visible_to_all !== undefined) {
      if (typeof data.visible_to_all !== 'boolean') throw new BadRequestException('Visible to everyone must be yes or no');
      set('visible_to_all = ?', data.visible_to_all);
    }
    if (data.first_name !== undefined || data.last_name !== undefined) {
      const f = data.first_name !== undefined ? cleanText(data.first_name, 100) : before?.first_name;
      const l = data.last_name !== undefined ? cleanText(data.last_name, 100) : before?.last_name;
      if (!f && !l) throw new BadRequestException('Lead name is required');
      if (data.first_name !== undefined) set('first_name = ?', f);
      if (data.last_name !== undefined) set('last_name = ?', l);
    }
    if (data.phones !== undefined) set('phones = ?', JSON.stringify(cleanPoints(data.phones, 'phone', false)));
    if (data.emails !== undefined) set('emails = ?', JSON.stringify(cleanPoints(data.emails, 'email', false)));
    if (data.notes !== undefined) set('notes = ?', data.notes?.trim() || null);
    for (const k of TEXT_FIELDS) if (data[k] !== undefined) set(`${k} = ?`, cleanText(data[k], k === 'title' || k === 'city' ? 100 : 200));
    if (data.expected_value !== undefined) set('expected_value = ?', cleanExpected(data.expected_value));
    if (data.currency !== undefined && String(data.currency).toUpperCase() !== before?.currency) {
      // CRM-42. Product lines are priced in the lead's currency, so it changes only while there are none; the amount is converted at today's rate.
      const cur = (await this.db.query('SELECT products_count, expected_value, currency FROM leads WHERE id = $1', [leadId], { tenantId })).rows[0];
      if (cur && Number(cur.products_count) > 0) throw new BadRequestException('This lead has product lines priced in ' + cur.currency + '. Remove them before changing the currency.');
      const code = await this.db.transaction((t) => CurrenciesService.assertUsable(t, data.currency), { tenantId });
      set('currency = ?', code);
      if (data.expected_value === undefined && cur && cur.expected_value !== null) {
        const v = (await this.db.query("SELECT crm_convert($1::bigint, $2, $3, (now() AT TIME ZONE 'Asia/Kolkata')::date) AS v", [cur.expected_value, cur.currency, code], { tenantId })).rows[0].v;
        set('expected_value = ?', Number(v));
      }
    }
    for (const k of UTM_FIELDS) if (data[k] !== undefined) set(`${k} = ?`, cleanText(data[k]));
    if (data.gstin !== undefined) {
      const g = cleanGstin(data.gstin);
      set('gstin = ?', g);
      if (g && data.state_code === undefined) set('state_code = ?', g.slice(0, 2));
    }
    if (data.state_code !== undefined) set('state_code = ?', cleanStateCode(data.state_code));
    if (data.contact_id !== undefined || data.company_id !== undefined) {
      // A new contact brings its own company; otherwise the company stays as it was unless sent.
      const contactId = data.contact_id === undefined ? before?.contact_id : data.contact_id;
      const companyId = data.company_id !== undefined ? data.company_id : data.contact_id ? null : before?.company_id;
      const client = await this.resolveClient(tenantId, contactId, companyId);
      if (data.company_id === undefined && !client.company_id) client.company_id = before?.company_id ?? null;
      set('contact_id = ?', client.contact_id);
      set('company_id = ?', client.company_id);
    }
    if (data.status !== undefined || data.lost_reason !== undefined) {
      const current = before;
      if (!current) throw new NotFoundException('Lead not found');
      if (current.status === 'converted' && data.status !== undefined && data.status !== 'converted') {
        throw new BadRequestException('This lead was converted; work on its contact and deal instead');
      }
      if (data.status !== undefined && data.status !== current.status) {
        const stage = (await this.stages.byCode(tenantId)).get(data.status);
        if (!stage) throw new BadRequestException('That stage does not exist');
        if (stage.code === 'converted') throw new BadRequestException('Use Convert to turn a lead into a contact and deal');
        // Required fields are checked against the lead as it will be after this save, so one save can fill them and move.
        const after = { ...current, ...Object.fromEntries(Object.entries(data).filter(([k]) => k !== 'status')) };
        // Fields the stage requires: the standard ones, and custom fields required at this stage.
        const defs = await this.cf.defs(tenantId, 'lead');
        const missing = [...missingLeadFields(stage.required_fields, after), ...requiredLabels(defs, customNext ?? current.custom, stage.code, actorId)];
        if (missing.length) throw new BadRequestException(leadRequiredMessage(missing, stage.name));
        const reason = typeof data.lost_reason === 'string' ? data.lost_reason.trim() : '';
        if (stage.semantic === 'lost' && !reason) throw new BadRequestException(`Tell us why the lead is lost before moving it to “${stage.name}”.`);
        set('status = ?', stage.code);
        set('lost_reason = ?', stage.semantic === 'lost' ? reason.slice(0, 500) : null);
        fields.push('status_updated_at = now()');
      }
    }
    if (data.owner_id !== undefined) {
      await this.assertActiveMember(tenantId, data.owner_id);
      set('owner_id = ?', data.owner_id || null);
      fields.push('assigned_at = now()', 'assigned_rule = NULL');
    }

    if (fields.length === 0) return this.getLead(tenantId, leadId);
    // The lead is locked under the person's own scope (they must see it and be allowed to edit it); the change itself then
    // runs company-wide, since giving the lead to a colleague takes it out of the person's reach.
    const changed = await this.db.transaction(async (client) => {
      if ((await lockInScope(client, 'leads', [leadId])).length === 0) await refuseEdit(client, 'leads', leadId, 'lead');
      await withCompanyWide(client, () => client.query(`UPDATE leads SET ${fields.join(', ')}, updated_at = now() WHERE id = $1`, values));
      return true;
    }, { tenantId });
    const lead = changed ? await asSystem(() => this.getLead(tenantId, leadId)) : null;
    if (lead && before) await this.logChanges({ tenantId, userId: actorId }, before, lead, Object.keys(data), customChanged);
    if (lead && data.owner_id && actorId && data.owner_id !== actorId) {
      await this.notifications.notify({ tenantId, userId: actorId }, [data.owner_id], { type: 'lead_assigned', title: `Lead given to you: ${lead.name}`, link: `/leads?open=${lead.id}` });
    }
    return lead || null;
  }

  /** Puts what changed on the timeline: stage and owner moves by themselves, other edits as one line of field names (CRM-20). */
  private async logChanges(ctx: Ctx, before: Record<string, any>, after: Record<string, any>, sent: string[], customLabels: string[] = []) {
    const t = this.tq(ctx.tenantId);
    if (sent.includes('status') && before.status !== after.status) {
      await logActivity(t, ctx, after.id, 'status_change', { old: before.status, new: after.status, body: after.lost_reason ? `Reason: ${after.lost_reason}` : null });
      // Observers hear about stage changes (CRM-25).
      const watchers = (await t.query(`SELECT user_id FROM lead_observers WHERE lead_id = $1`, [after.id])).rows.map((r) => r.user_id as string);
      const stageName = (await this.stages.byCode(ctx.tenantId)).get(after.status)?.name ?? after.status;
      await this.notifications.notify(ctx, watchers.filter((u) => u !== ctx.userId), { type: 'lead_watch', title: `${after.name} moved to ${stageName}`, link: `/leads?open=${after.id}` });
    }
    if (sent.includes('owner_id') && (before.owner_id ?? null) !== (after.owner_id ?? null)) {
      await logActivity(t, ctx, after.id, 'owner_change', { old: before.owner_id, new: after.owner_id });
    }
    const flat = (v: unknown) => (v === null || v === undefined || v === '' ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
    const changed = [...sent.filter((k) => k !== 'custom' && FIELD_LABEL[k] && flat(before[k]) !== flat(after[k])).map((k) => FIELD_LABEL[k]), ...customLabels];
    if (changed.length) await logActivity(t, ctx, after.id, 'updated', { body: `Changed ${changed.join(', ')}` });
  }

  /** Who follows a lead (CRM-25). */
  async getObservers(tenantId: string, leadId: string) {
    const t = this.tq(tenantId);
    if ((await t.query(`SELECT 1 FROM leads WHERE id = $1`, [leadId])).rows.length === 0) throw new NotFoundException('Lead not found');
    return (
      await t.query(
        `SELECT o.user_id, COALESCE(m.full_name, m.email) AS name FROM lead_observers o JOIN tenant_members() m ON m.id = o.user_id WHERE o.lead_id = $1 ORDER BY name`,
        [leadId]
      )
    ).rows;
  }

  /** Replaces the lead's observers; people newly added are told (CRM-25). */
  async setObservers(ctx: Ctx, leadId: string, userIds: unknown) {
    const users = [...new Set((Array.isArray(userIds) ? userIds : []).filter((x): x is string => typeof x === 'string'))];
    if (users.length > 50) throw new BadRequestException('A lead can have at most 50 observers');
    for (const u of users) await this.assertActiveMember(ctx.tenantId, u);
    const before = (await this.getObservers(ctx.tenantId, leadId)).map((o) => o.user_id as string);
    const t = this.tq(ctx.tenantId);
    await t.query(`DELETE FROM lead_observers WHERE lead_id = $1 AND NOT (user_id = ANY($2::uuid[]))`, [leadId, users]);
    const added = users.filter((u) => !before.includes(u));
    if (added.length) {
      await t.query(`INSERT INTO lead_observers (tenant_id, lead_id, user_id) SELECT $1, $2, u FROM unnest($3::uuid[]) u ON CONFLICT DO NOTHING`, [ctx.tenantId, leadId, added]);
      const lead = await this.getLead(ctx.tenantId, leadId);
      await this.notifications.notify(ctx, added.filter((u) => u !== ctx.userId), { type: 'lead_watch', title: `You are now watching ${lead?.name ?? 'a lead'}`, link: `/leads?open=${leadId}` });
    }
    if (added.length || before.length !== users.length) await logActivity(t, ctx, leadId, 'updated', { body: 'Changed observers' });
    return this.getObservers(ctx.tenantId, leadId);
  }

  /** Deleting moves a lead to the recycle bin for 30 days (CRM-29). */
  async deleteLead(tenantId: string, leadId: string, userId?: string) {
    const moved = await this.db.transaction((client) => moveToBin(client, 'leads', [leadId], userId), { tenantId, userId });
    return moved.length > 0;
  }

  /**
   * Bulk assign, change status or delete in one statement (CRM-03: 500 records in under 10 s).
   * Pass `ids` for ticked rows, or `filter` for "all N leads matching" the list's filters,
   * which the server resolves itself so leads beyond the current page are included.
   * Each change is written to the lead's timeline in the same statement (CRM-20).
   * `run` marks one batch of a longer group action (CRM-25): the reply then also names every lead that was left alone and why, and
   * people hear about the whole action once. Each batch is all or nothing, so stopping between two leaves every lead done or untouched.
   */
  async bulk(
    tenantId: string,
    body: { ids?: string[]; filter?: Record<string, unknown>; action?: string; owner_id?: string | null; status?: string; lost_reason?: string; user_ids?: string[]; visible_to_all?: boolean; run?: string },
    actorId?: string
  ) {
    const ctx: Ctx = { tenantId, userId: actorId };
    if (body?.run !== undefined && !(typeof body.run === 'string' && UUID.test(body.run))) throw new BadRequestException('run must be an id');
    const run = body?.run;
    const ids = await this.resolveIds(ctx, body);
    /** One message for the action, however many batches it takes. */
    const tell = async (users: string[], count: number, n: { type: string; one: string; many: string }) => {
      if (run) await this.notifications.notifyRun(ctx, users, run, { ...n, count, link: '/leads' });
      else await this.notifications.notify(ctx, users, { type: n.type, title: (count === 1 ? n.one : n.many).replace('{n}', String(count)), link: '/leads' });
    };
    const reply = async (done: string[], known: Skipped[] = []) => (run ? { updated: done.length, skipped: [...known, ...(await this.leftAlone(ctx, body, ids, [...done, ...known.map((k) => k.id)]))] } : { updated: done.length });

    let result: { rows: { id: string }[] } | undefined;
    switch (body.action) {
      case 'assign': {
        await this.assertActiveMember(tenantId, body.owner_id);
        const owner = body.owner_id || null;
        // Only leads the person may edit are locked; they are then handed over company-wide (they leave the person's reach).
        result = await this.db.transaction(async (client) => {
          const mine = await lockInScope(client, 'leads', ids);
          return withCompanyWide(client, () => client.query(
          `WITH old AS (SELECT id, owner_id FROM leads WHERE id = ANY($1::uuid[]) FOR UPDATE),
                upd AS (UPDATE leads SET owner_id = $2, assigned_at = now(), assigned_rule = NULL, updated_at = now()
                        FROM old WHERE leads.id = old.id AND old.owner_id IS DISTINCT FROM $2::uuid RETURNING leads.id, old.owner_id AS old_owner),
                log AS (INSERT INTO lead_activities (tenant_id, lead_id, activity_type, old_value, new_value, user_id)
                        SELECT $3, id, 'owner_change', old_owner::text, $2::text, $4 FROM upd
                        WHERE old_owner IS DISTINCT FROM $2::uuid)
           SELECT id FROM upd`,
          [mine, owner, tenantId, actorId ?? null]
          ));
        }, { tenantId });
        if (owner && result.rows.length) {
          await tell([owner], result.rows.length, { type: 'lead_assigned', one: '{n} lead given to you', many: '{n} leads given to you' });
        }
        break;
      }
      case 'status': {
        const stage = (await this.stages.byCode(tenantId)).get(String(body.status ?? ''));
        if (!stage) throw new BadRequestException('Choose a stage');
        if (stage.code === 'converted') throw new BadRequestException('Use Convert to turn a lead into a contact and deal');
        const reason = typeof body.lost_reason === 'string' ? body.lost_reason.trim().slice(0, 500) : '';
        if (stage.semantic === 'lost' && !reason) throw new BadRequestException(`Tell us why these leads are lost before moving them to “${stage.name}”.`);
        // Leads missing a field the stage requires stay where they are, and are named, as with deals (CRM-06).
        const cols = ['id', 'name', 'custom', ...stage.required_fields.filter((f) => !['id', 'name', 'custom'].includes(f))];
        const customDefs = await this.cf.defs(tenantId, 'lead');
        const candidates = (
          await this.db.query(`SELECT ${[...new Set(cols)].join(', ')} FROM leads WHERE id = ANY($1::uuid[]) AND status <> 'converted' AND status <> $2`, [ids, stage.code], { tenantId })
        ).rows;
        const skipped: Skipped[] = [];
        const okIds: string[] = [];
        for (const l of candidates) {
          const missing = [...missingLeadFields(stage.required_fields, l), ...requiredLabels(customDefs, l.custom, stage.code, actorId)];
          if (missing.length) skipped.push({ id: l.id, name: l.name, reason: leadRequiredMessage(missing, stage.name) });
          else okIds.push(l.id);
        }
        result = await this.db.query(
          `WITH old AS (SELECT id, status FROM leads WHERE id = ANY($1::uuid[]) FOR UPDATE),
                upd AS (UPDATE leads SET status = $2, lost_reason = $5, status_updated_at = now(), updated_at = now()
                        FROM old WHERE leads.id = old.id AND old.status <> 'converted' RETURNING leads.id, old.status AS old_status),
                log AS (INSERT INTO lead_activities (tenant_id, lead_id, activity_type, old_value, new_value, user_id, body)
                        SELECT $3, id, 'status_change', old_status, $2, $4, CASE WHEN $5::text IS NULL THEN NULL ELSE 'Reason: ' || $5 END FROM upd WHERE old_status <> $2)
           SELECT id FROM upd`,
          [okIds, stage.code, tenantId, actorId ?? null, stage.semantic === 'lost' ? reason : null],
          { tenantId }
        );
        return run ? reply(result.rows.map((r) => r.id), skipped) : { updated: result.rows.length, skipped };
      }
      case 'exclude':
      case 'include': {
        // "Do not contact" keeps a lead out of campaigns and call lists (CRM-26).
        const on = body.action === 'exclude';
        result = await this.db.query(
          `WITH upd AS (UPDATE leads SET excluded_at = ${on ? 'now()' : 'NULL'}, updated_at = now()
                        WHERE id = ANY($1::uuid[]) AND (excluded_at IS NULL) = $2 RETURNING id),
                log AS (INSERT INTO lead_activities (tenant_id, lead_id, activity_type, body, user_id)
                        SELECT $3, id, 'updated', $4, $5 FROM upd)
           SELECT id FROM upd`,
          [ids, on, tenantId, on ? 'Marked do not contact' : 'Allowed to be contacted again', actorId ?? null],
          { tenantId }
        );
        // The exceptions list (CRM-35): a number or email of a lead that asked not to be contacted must not open a new lead or deal
        // by itself either. Allowing contact again takes those entries off (only the ones this lead's marking added).
        const touched = result.rows.map((r: { id: string }) => r.id);
        if (touched.length && on) {
          await this.db.query(
            `INSERT INTO crm_exceptions (tenant_id, kind, value, key, comment, lead_id, created_by)
             SELECT k.tenant_id, k.kind, k.key, k.key, 'Marked do not contact on a lead', k.lead_id, $2
               FROM lead_point_keys k WHERE k.lead_id = ANY($1::uuid[]) AND k.kind IN ('phone', 'email')
             ON CONFLICT (tenant_id, kind, key) DO NOTHING`,
            [touched, actorId ?? null],
            { tenantId, system: true }
          );
        } else if (touched.length) {
          await this.db.query(`DELETE FROM crm_exceptions WHERE lead_id = ANY($1::uuid[])`, [touched], { tenantId, system: true });
        }
        break;
      }
      case 'visibility': {
        // "Visible to everyone" for many leads at once (Bitrix24's "make public"). Hiding can take a lead out of the person's own
        // reach, so it locks under their scope first and then writes company-wide, like a hand-over.
        const visible = body.visible_to_all;
        if (typeof visible !== 'boolean') throw new BadRequestException('Visible to everyone must be yes or no');
        result = await this.db.transaction(async (client) => {
          const mine = await lockInScope(client, 'leads', ids);
          return withCompanyWide(client, () => client.query(
            `WITH upd AS (UPDATE leads SET visible_to_all = $2, updated_at = now() WHERE id = ANY($1::uuid[]) AND visible_to_all <> $2 RETURNING id),
                  log AS (INSERT INTO lead_activities (tenant_id, lead_id, activity_type, body, user_id) SELECT $3, id, 'updated', $4, $5 FROM upd)
             SELECT id FROM upd`,
            [mine, visible, tenantId, visible ? 'Made visible to everyone' : 'Hidden from people who only see shared records', actorId ?? null]
          ));
        }, ctx);
        break;
      }
      case 'observers': {
        const users = [...new Set((Array.isArray(body.user_ids) ? body.user_ids : []).filter((x) => typeof x === 'string'))];
        if (users.length === 0) throw new BadRequestException('Choose at least one person to add as an observer');
        for (const u of users) await this.assertActiveMember(tenantId, u);
        const found = (await this.db.query(`SELECT id FROM leads WHERE id = ANY($1::uuid[])`, [ids], { tenantId })).rows.map((r) => r.id as string);
        await this.db.query(
          `INSERT INTO lead_observers (tenant_id, lead_id, user_id)
           SELECT $3, l, u FROM unnest($1::uuid[]) l CROSS JOIN unnest($2::uuid[]) u ON CONFLICT DO NOTHING`,
          [found, users, tenantId],
          { tenantId }
        );
        await tell(users.filter((u) => u !== actorId), found.length, { type: 'lead_watch', one: 'You are now watching {n} lead', many: 'You are now watching {n} leads' });
        return reply(found);
      }
      case 'delete':
        result = { rows: (await this.db.transaction((client) => moveToBin(client, 'leads', ids, actorId), { tenantId, userId: actorId })).map((id) => ({ id })) };
        break;
      default:
        throw new BadRequestException('action must be assign, status, exclude, include, visibility, observers or delete');
    }
    return reply(result.rows.map((r) => r.id));
  }

  /** Why each of these leads was not changed by a group action, in words for the person who started it. */
  private async leftAlone(ctx: Ctx, body: { action?: string; owner_id?: string | null; status?: string; visible_to_all?: boolean }, ids: string[], accounted: string[]): Promise<Skipped[]> {
    const known = new Set(accounted);
    const left = ids.filter((id) => !known.has(id));
    if (!left.length) return [];
    const rows = (
      await this.tq(ctx.tenantId).query(
        `SELECT l.id, l.name, l.status, l.owner_id, l.excluded_at, l.visible_to_all, ${canEditSql('leads', 'l')} AS can_edit FROM leads l WHERE l.id = ANY($1::uuid[])`,
        [left]
      )
    ).rows;
    const byId = new Map(rows.map((r) => [r.id as string, r]));
    const why = (l: Record<string, any>): string => {
      switch (body.action) {
        case 'delete':
          return 'Your role does not let you delete this lead';
        case 'assign':
          if ((l.owner_id ?? null) === (body.owner_id || null)) return body.owner_id ? 'Already belongs to this person' : 'Already has no owner';
          break;
        case 'status':
          if (l.status === 'converted') return 'Already converted';
          if (l.status === body.status) return 'Already at this stage';
          break;
        case 'exclude':
          if (l.excluded_at) return 'Already marked do not contact';
          break;
        case 'include':
          if (!l.excluded_at) return 'Was not marked do not contact';
          break;
        case 'visibility':
          if (l.visible_to_all === body.visible_to_all) return l.visible_to_all ? 'Already visible to everyone' : 'Already hidden from others';
          break;
      }
      return l.can_edit ? 'Changed by someone else at the same moment' : 'Your role does not let you change this lead';
    };
    return left.map((id) => {
      const l = byId.get(id);
      return l ? { id, name: l.name as string, reason: why(l) } : { id, ...GONE };
    });
  }

  /**
   * Import rows from an Excel/CSV sheet (CRM-01). Rows that match an existing lead
   * (phone, email or GSTIN) are skipped unless allowDuplicates is set.
   * One multi-row insert, so 5,000 rows finish well inside a minute.
   */
  async importLeads(
    tenantId: string,
    body: { rows?: LeadInput[]; allowDuplicates?: boolean; source?: string },
    userId?: string
  ) {
    await requireCan(this.db, { tenantId, userId }, 'lead', 'import', 'You do not have permission to import leads');
    const rows = Array.isArray(body?.rows) ? body.rows : [];
    if (rows.length === 0) throw new BadRequestException('The file has no rows');
    if (rows.length > 5000) throw new BadRequestException('Import at most 5,000 rows at a time');

    const errors: { row: number; message: string }[] = [];
    const importDefs = await this.cf.defs(tenantId, 'lead');
    const clean: { custom: Record<string, unknown>; name: string; phones: Point[]; emails: Point[]; source: string | null; gstin: string | null; company: string | null; title: string | null; city: string | null; row: number }[] = [];
    for (const [i, r] of rows.entries()) {
      const name = String(r?.name ?? '').trim();
      if (!name) {
        errors.push({ row: i + 2, message: 'Name is empty' });
        continue;
      }
      let gstin: string | null = null;
      try {
        gstin = cleanGstin(r.gstin);
      } catch {
        errors.push({ row: i + 2, message: 'GSTIN is not valid' });
        continue;
      }
      // Every number and email of the row (CRM-28): the first column, then "Phone 2" and "Other phones". The first is the main one.
      let phones: Point[];
      let emails: Point[];
      try {
        const cells = (one: unknown, more: unknown) => [one, ...(Array.isArray(more) ? more : [])].filter((v) => v !== undefined && v !== null && v !== '').map((v) => (typeof v === 'object' ? (v as Point) : String(v)));
        phones = cleanPoints(cells(r.phone, r.phones), 'phone', false);
        emails = cleanPoints(cells(r.email, r.emails), 'email', false);
      } catch (err) {
        errors.push({ row: i + 2, message: err instanceof Error ? err.message : 'A phone number or email is not valid' });
        continue;
      }
      // Custom field columns of the sheet: text as people write it is accepted (labels, rupees, day-first dates).
      let custom: Record<string, unknown> = {};
      try {
        custom = (await this.cf.clean({ tenantId, userId }, 'lead', r.custom ?? undefined, { lenient: true, enforce: true, stageKey: 'new', defs: importDefs })).custom;
      } catch (err) {
        errors.push({ row: i + 2, message: err instanceof Error ? err.message : 'A custom field is not valid' });
        continue;
      }
      clean.push({
        custom,
        name: name.slice(0, 200),
        phones,
        emails,
        source: (r.source ? String(r.source).trim() : body.source?.trim()) || 'Excel import',
        gstin,
        company: cleanText(r.company_name),
        title: cleanText(r.title, 100),
        city: cleanText(r.city, 100),
        row: i + 2,
      });
    }

    return this.db.transaction(async (client) => {
      // Duplicates against existing leads and within the file itself.
      const existing = await client.query(
        `SELECT k.kind, k.key, NULL::text AS gstin FROM lead_point_keys k
          WHERE (k.kind = 'phone' AND k.key = ANY($1::text[])) OR (k.kind = 'email' AND k.key = ANY($2::text[]))
         UNION ALL
         SELECT NULL, NULL, gstin FROM leads WHERE gstin = ANY($3::text[])`,
        [clean.flatMap((c) => phoneNorms(c.phones)), clean.flatMap((c) => emailNorms(c.emails)), clean.map((c) => c.gstin).filter(Boolean)]
      );
      const seen = new Set<string>();
      for (const e of existing.rows) {
        if (e.kind === 'phone') seen.add(`p:${e.key}`);
        if (e.kind === 'email') seen.add(`e:${e.key}`);
        if (e.gstin) seen.add(`g:${e.gstin}`);
      }
      const toInsert: typeof clean = [];
      const duplicates: { row: number; name: string }[] = [];
      for (const c of clean) {
        // Any of its numbers or emails can match any of another lead's.
        const keys = [...phoneNorms(c.phones).map((p) => `p:${p}`), ...emailNorms(c.emails).map((e) => `e:${e}`), ...(c.gstin ? [`g:${c.gstin}`] : [])];
        if (!body.allowDuplicates && keys.some((k) => seen.has(k))) {
          duplicates.push({ row: c.row, name: c.name });
          continue;
        }
        keys.forEach((k) => seen.add(k));
        toInsert.push(c);
      }

      let created = 0;
      if (toInsert.length > 0) {
        const r = await client.query(
          // The database fills the single phone and email, and the match keys, from the lists.
          `INSERT INTO leads (tenant_id, name, emails, phones, source, gstin, status, company_name, title, city, state_code, custom)
           SELECT $1, n, e::jsonb, p::jsonb, s, g, 'new', co, ti, ci, left(g, 2), cu::jsonb
           FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[])
                AS t(n, e, p, s, g, co, ti, ci, cu)
           RETURNING id, source`,
          [
            tenantId,
            toInsert.map((c) => c.name),
            toInsert.map((c) => JSON.stringify(c.emails)),
            toInsert.map((c) => JSON.stringify(c.phones)),
            toInsert.map((c) => c.source),
            toInsert.map((c) => c.gstin),
            toInsert.map((c) => c.company),
            toInsert.map((c) => c.title),
            toInsert.map((c) => c.city),
            toInsert.map((c) => JSON.stringify(c.custom)),
          ]
        );
        created = r.rows.length;
      }
      return { created, duplicates, errors };
    }, { tenantId }).then(async (res) => {
      // A big import changes the table a lot: refresh its statistics now, so duplicate checks stay fast (autovacuum would take a minute).
      if (res.created >= 200) await this.db.query(`SELECT crm_analyze_people()`, [], { tenantId });
      // Give the new leads owners through the assignment rules (CRM-04).
      await this.rules.assignUnowned(tenantId);
      return res;
    });
  }
}
