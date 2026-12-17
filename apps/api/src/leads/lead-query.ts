import { BadRequestException } from '@nestjs/common';
import type { FieldDef } from '../custom-fields/custom-fields.service.js';

/**
 * The lead list's filters, worked out on the server (CRM-03). The browser used to load
 * every lead and filter them itself, which broke past 1,000 leads. Bitrix24 does the same
 * job on the server and only sends one page (crm-modules.md §3.2–3.4); so do we.
 */
export type LeadQuery = {
  tab?: string;
  search?: string;
  status?: string;
  source?: string;
  owner?: string;
  from?: string;
  to?: string;
  counter?: string;
  /** only: leads marked do not contact; hide: everything else (CRM-26). */
  excluded?: string;
  /** yes: repeat leads, linked to an existing contact or company; no: the others (CRM-30). */
  repeat?: string;
  sort?: string;
  dir?: string;
  /** Filters on custom fields (ADM-13), by field code: text to match, a choice, a range like 5..10, yes or no. */
  custom?: Record<string, string>;
};

/** in_work: stages marked "in work"; closed: won or lost stages (Bitrix24's "in work" and "closed" presets). */
export const LEAD_TABS = ['all', 'my', 'unassigned', 'in_work', 'closed', 'duplicates'] as const;
/** To-do counters above the list (CRM-21), like Bitrix24's "My items" chips (§9.5). */
export const LEAD_COUNTERS = ['overdue', 'today', 'planned', 'idle'] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CF_CODE = /^cf_[0-9a-f]{10}$/;
/** Custom field types a list can be sorted by. */
const CF_SORTABLE = ['text', 'number', 'money', 'date', 'datetime', 'boolean', 'address', 'url'];

/** SQL for ordering by a custom field. The code is checked against this company's fields, so it is safe to write into the query. */
function customOrder(def: FieldDef): string {
  const v = `l.custom ->> '${def.code}'`;
  switch (def.type) {
    case 'number':
    case 'money':
      return `(${v})::numeric`;
    case 'datetime':
      return `(${v})::timestamptz`;
    case 'boolean':
      return `(${v})::boolean`;
    default:
      return `lower(${v})`;
  }
}

/** One custom field filter, as SQL over leads aliased l. Ranges are written 5..10, ..10 or 5.. . */
function customWhere(def: FieldDef, raw: string, p: (v: unknown) => string): string {
  const c = `l.custom ->> '${def.code}'`;
  const range = (): [string | null, string | null] => {
    const [a, b] = raw.includes('..') ? raw.split('..', 2) : [raw, raw];
    return [a.trim() || null, b.trim() || null];
  };
  const num = (v: string | null, what: string) => {
    if (v === null) return null;
    const n = Number(v.replace(/,/g, ''));
    if (!Number.isFinite(n)) throw new BadRequestException(`${what}: enter a number or a range like 1000..5000`);
    return n;
  };
  switch (def.type) {
    case 'text':
    case 'address':
    case 'url':
      return `${c} ILIKE ${p(`%${raw.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`)}`;
    case 'number':
    case 'money': {
      const [lo, hi] = range();
      const scale = def.type === 'money' ? 100 : 1;
      const parts: string[] = [];
      const a = num(lo, def.label);
      const b = num(hi, def.label);
      if (a !== null) parts.push(`(${c})::numeric >= ${p(a * scale)}`);
      if (b !== null) parts.push(`(${c})::numeric <= ${p(b * scale)}`);
      return parts.length ? parts.join(' AND ') : 'true';
    }
    case 'date':
    case 'datetime': {
      const [lo, hi] = range();
      for (const d of [lo, hi]) if (d !== null && !DATE.test(d)) throw new BadRequestException(`${def.label}: dates must look like 2026-12-31`);
      const day = def.type === 'date' ? `(${c})::date` : `((${c})::timestamptz AT TIME ZONE 'Asia/Kolkata')::date`;
      const parts: string[] = [];
      if (lo) parts.push(`${day} >= ${p(lo)}::date`);
      if (hi) parts.push(`${day} <= ${p(hi)}::date`);
      return parts.length ? parts.join(' AND ') : 'true';
    }
    case 'boolean':
      if (raw !== 'true' && raw !== 'false') throw new BadRequestException(`${def.label}: choose yes or no`);
      return `COALESCE((${c})::boolean, false) = ${raw}`;
    case 'list':
      if (!def.options.some((o) => o.code === raw)) throw new BadRequestException(`${def.label}: choose one of the listed choices`);
      return `${c} = ${p(raw)}`;
    case 'multilist':
      if (!def.options.some((o) => o.code === raw)) throw new BadRequestException(`${def.label}: choose one of the listed choices`);
      return `l.custom -> '${def.code}' ? ${p(raw)}`;
    case 'person':
    case 'record':
      if (!UUID.test(raw)) throw new BadRequestException(`${def.label}: choose a record`);
      return `${c} = ${p(raw)}`;
  }
}

/** Sortable list columns, by the ids the web list uses. Owner sorts by name. */
const SORTS: Record<string, string> = {
  name: 'lower(l.name)',
  phone: 'l.phone_normalized',
  email: 'l.email_lower',
  company: 'lower(l.company_name)',
  city: 'lower(l.city)',
  source: 'lower(l.source)',
  // Stage order is the company's own (CRM-24).
  status: '(SELECT s.position FROM lead_stages s WHERE s.code = l.status)',
  // om is joined by the list query: SELECT id, lower(COALESCE(full_name, email)) FROM tenant_members().
  owner: 'om.owner_sort',
  value: 'l.expected_value',
  created: 'l.created_at',
  updated: 'l.updated_at',
};

/**
 * Open to-dos on a lead: its tasks that are not done (TSK-01 links tasks to leads) and its open activities (CRM-31).
 * An open incoming item (an enquiry, a payment) has no deadline: it keeps a lead from being idle but is no to-do.
 */
const OPEN_TASK = `SELECT 1 FROM (
    SELECT t.deadline, false AS incoming FROM tasks t WHERE t.related_type = 'lead' AND t.related_id = l.id AND t.status <> 'done'
    UNION ALL
    SELECT a.deadline, (a.kind = 'incoming') AS incoming FROM crm_activities a WHERE a.lead_id = l.id AND a.completed_at IS NULL
  ) t WHERE true`;
const TODAY_END = `((date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') + interval '1 day') AT TIME ZONE 'Asia/Kolkata')`;
/** Counters only count leads still being worked: those in a stage marked "in work". */
const WORKING = `l.status IN (SELECT s.code FROM lead_stages s WHERE s.semantic = 'open')`;

export const COUNTER_SQL: Record<(typeof LEAD_COUNTERS)[number], string> = {
  overdue: `${WORKING} AND EXISTS (${OPEN_TASK} AND t.deadline < now())`,
  today: `${WORKING} AND EXISTS (${OPEN_TASK} AND t.deadline >= now() AND t.deadline < ${TODAY_END})`,
  planned: `${WORKING} AND EXISTS (${OPEN_TASK} AND NOT t.incoming AND (t.deadline IS NULL OR t.deadline >= now()))`,
  idle: `${WORKING} AND NOT EXISTS (${OPEN_TASK})`,
};

/** Another lead shares this one's phone, email or GSTIN (CRM-01). */
export const DUPLICATE_SQL = `(EXISTS (SELECT 1 FROM lead_point_keys k JOIN lead_point_keys o
    ON o.tenant_id = k.tenant_id AND o.kind = k.kind AND o.key = k.key AND o.lead_id <> k.lead_id WHERE k.lead_id = l.id)
  OR (l.gstin IS NOT NULL AND EXISTS (SELECT 1 FROM leads o WHERE o.id <> l.id AND o.gstin = l.gstin)))`;

export function tabSql(tab: string, me: (v: unknown) => string): string {
  switch (tab) {
    case 'my':
      return `l.owner_id = ${me(null)}`;
    case 'unassigned':
      return 'l.owner_id IS NULL';
    case 'in_work':
      return WORKING;
    case 'closed':
      return `NOT (${WORKING})`;
    case 'duplicates':
      return DUPLICATE_SQL;
    default:
      return 'true';
  }
}

function text(v: unknown, name: string, max = 200): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') throw new BadRequestException(`${name} must be text`);
  return v.trim().slice(0, max) || undefined;
}

/** Checks every filter value; unknown tabs, counters and sorts are refused, not ignored. */
export function cleanQuery(q: Record<string, unknown> | undefined, defs: FieldDef[] = []): Required<Pick<LeadQuery, 'tab' | 'dir' | 'sort'>> & LeadQuery {
  const tab = text(q?.tab, 'tab') ?? 'all';
  if (!(LEAD_TABS as readonly string[]).includes(tab)) throw new BadRequestException(`tab must be one of: ${LEAD_TABS.join(', ')}`);
  const counter = text(q?.counter, 'counter');
  if (counter && !(LEAD_COUNTERS as readonly string[]).includes(counter)) throw new BadRequestException(`counter must be one of: ${LEAD_COUNTERS.join(', ')}`);
  const sort = text(q?.sort, 'sort') ?? 'created';
  const sortField = CF_CODE.test(sort) ? defs.find((d) => d.code === sort) : undefined;
  if (!SORTS[sort] && !(sortField && CF_SORTABLE.includes(sortField.type))) throw new BadRequestException(`sort must be one of: ${Object.keys(SORTS).join(', ')}`);
  const dir = text(q?.dir, 'dir') ?? (sort === 'created' || sort === 'updated' || sort === 'value' ? 'desc' : 'asc');
  if (dir !== 'asc' && dir !== 'desc') throw new BadRequestException('dir must be asc or desc');
  const from = text(q?.from, 'from');
  const to = text(q?.to, 'to');
  if ((from && !DATE.test(from)) || (to && !DATE.test(to))) throw new BadRequestException('Dates must look like 2026-12-31');
  const owner = text(q?.owner, 'owner');
  if (owner && owner !== 'any' && owner !== 'none' && !UUID.test(owner)) throw new BadRequestException('owner must be a person, none or any');
  // Filters on custom fields: only fields this person can see count, so a hidden field cannot be probed.
  const custom: Record<string, string> = {};
  for (const [k, v] of Object.entries(q ?? {})) {
    if (!CF_CODE.test(k) || !defs.some((d) => d.code === k)) continue;
    const t = text(v, k);
    if (t) custom[k] = t;
  }
  const excluded = text(q?.excluded, 'excluded');
  if (excluded && excluded !== 'only' && excluded !== 'hide') throw new BadRequestException('excluded must be only or hide');
  const repeat = text(q?.repeat, 'repeat');
  if (repeat && repeat !== 'yes' && repeat !== 'no') throw new BadRequestException('repeat must be yes or no');
  return {
    tab,
    counter,
    excluded,
    repeat,
    custom,
    sort,
    dir,
    from,
    to,
    owner,
    search: text(q?.search, 'search', 100),
    status: text(q?.status, 'status', 30),
    source: text(q?.source, 'source', 100),
  };
}

/**
 * Builds the WHERE clause for the filters. `skip` leaves one filter out, so the tab
 * counts ignore the tab and the counter chips ignore the counter, as on any list
 * where the counts tell you what you would get by clicking.
 */
export function whereSql(q: ReturnType<typeof cleanQuery>, params: unknown[], me: string | undefined, skip?: 'tab' | 'counter', defs: FieldDef[] = []): string {
  const p = (v: unknown) => `$${params.push(v)}`;
  const meParam = () => (me ? p(me) : 'NULL');
  const parts: string[] = [];
  if (skip !== 'tab' && q.tab !== 'all') parts.push(tabSql(q.tab, meParam));
  if (skip !== 'counter' && q.counter) parts.push(COUNTER_SQL[q.counter as keyof typeof COUNTER_SQL]);
  if (q.search) {
    const like = `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const digits = q.search.replace(/\D/g, '');
    const s = p(like);
    parts.push(
      `(l.name ILIKE ${s} OR l.company_name ILIKE ${s} OR l.email ILIKE ${s} OR l.phone ILIKE ${s} OR l.gstin ILIKE ${s}` +
        (digits.length >= 4 ? ` OR EXISTS (SELECT 1 FROM lead_point_keys pk WHERE pk.lead_id = l.id AND pk.kind = 'phone' AND pk.key LIKE ${p(`%${digits}%`)})` : '') +
        ` OR EXISTS (SELECT 1 FROM jsonb_array_elements(l.emails) e WHERE e ->> 'value' ILIKE ${s})` +
        ')'
    );
  }
  for (const [code, raw] of Object.entries(q.custom ?? {})) {
    const def = defs.find((d) => d.code === code);
    if (def) parts.push(customWhere(def, raw, p));
  }
  if (q.excluded === 'only') parts.push('l.excluded_at IS NOT NULL');
  else if (q.excluded === 'hide') parts.push('l.excluded_at IS NULL');
  if (q.repeat === 'yes') parts.push('(l.contact_id IS NOT NULL OR l.company_id IS NOT NULL)');
  else if (q.repeat === 'no') parts.push('l.contact_id IS NULL AND l.company_id IS NULL');
  if (q.status && q.status !== 'any') parts.push(`l.status = ${p(q.status)}`);
  if (q.source && q.source !== 'any') parts.push(`l.source = ${p(q.source)}`);
  if (q.owner === 'none') parts.push('l.owner_id IS NULL');
  else if (q.owner && q.owner !== 'any') parts.push(`l.owner_id = ${p(q.owner)}`);
  // Dates are days in India time (IST), as the list shows them.
  if (q.from) parts.push(`l.created_at >= (${p(q.from)}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'`);
  if (q.to) parts.push(`l.created_at < ((${p(q.to)}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`);
  return parts.length ? parts.join(' AND ') : 'true';
}

export function orderSql(q: ReturnType<typeof cleanQuery>, defs: FieldDef[] = []): string {
  const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
  const sortField = CF_CODE.test(q.sort) ? defs.find((d) => d.code === q.sort) : undefined;
  // id last so paging never repeats or skips a row when values tie.
  return `${sortField ? customOrder(sortField) : SORTS[q.sort]} ${dir} NULLS LAST, l.id ${dir}`;
}
