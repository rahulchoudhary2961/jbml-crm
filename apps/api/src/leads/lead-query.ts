import { BadRequestException } from '@nestjs/common';
import { focusSql } from '../common/focus.js';
import type { FieldDef } from '../custom-fields/custom-fields.service.js';
import { CF_CODE, CF_SORTABLE, DATE, UUID, customOrder, customWhere, text } from '../common/list-sql.js';
import { COUNTER_IDS, bucketSql, cleanBucket, cleanCounter, counterSql } from '../common/counters.js';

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
  /** Expected value range, in paise, both ends included. */
  value_min?: string;
  value_max?: string;
  /** Who added the lead and who last changed its details: a person, none (a web form or a job) or any. */
  created_by?: string;
  updated_by?: string;
  /** The UTM tags, matched whole and without regard to case. */
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  /** A web form the lead came from, or that added an enquiry to it: a form's id, or yes for any form (CRM-01, CRM-03). */
  web_form?: string;
  sort?: string;
  /** A column of the Activities view (CRM-33): overdue, today, this_week, next_week, later or none. */
  bucket?: string;
  /** The Calendar view (CRM-33): a date field (created, next, or a custom date field's code) and the days to show, inclusive. */
  cal_field?: string;
  cal_from?: string;
  cal_to?: string;
  /** True when the person chose a sort; the default order puts leads in focus first (CRM-32). */
  sortGiven?: boolean;
  dir?: string;
  /** Filters on custom fields (ADM-13), by field code: text to match, a choice, a range like 5..10, yes or no. */
  custom?: Record<string, string>;
};

/** in_work: stages marked "in work"; closed: won or lost stages (Bitrix24's "in work" and "closed" presets). */
export const LEAD_TABS = ['all', 'my', 'unassigned', 'in_work', 'closed', 'duplicates'] as const;
/** To-do counters above the list (CRM-21, CRM-32), like Bitrix24's "My items" chips (§9.5). */
export const LEAD_COUNTERS = COUNTER_IDS;


/** A lead's expected value in ₹ paise at today's rate, so that leads in different currencies compare (CRM-42). */
const VALUE_INR = `crm_to_inr(l.expected_value, l.currency, (now() AT TIME ZONE 'Asia/Kolkata')::date)`;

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
  value: VALUE_INR,
  created: 'l.created_at',
  updated: 'l.updated_at',
  // The newest thing that happened on the lead (migration 128 says what counts).
  activity: 'l.last_activity_at',
  utm_source: 'lower(l.utm_source)',
  utm_medium: 'lower(l.utm_medium)',
  utm_campaign: 'lower(l.utm_campaign)',
  // The Activities view lists each column by the earliest deadline first.
  next: 'l.todo_deadlines[1]',
};

/** Leads still being worked: those in a stage marked "in work". */
const WORKING = `l.status IN (SELECT s.code FROM lead_stages s WHERE s.semantic = 'open')`;
/** One definition per counter, shared by the chip counts and the list filter (CRM-32). */
export const COUNTER_SQL = counterSql('lead', 'l');
export const BUCKET = bucketSql('lead', 'l');

/** The day (India time) a lead sits on in the Calendar view, for a date field the person may see. */
export function calendarDay(field: string, defs: FieldDef[]): string | null {
  if (field === 'created') return `(l.created_at AT TIME ZONE 'Asia/Kolkata')::date`;
  if (field === 'next') return `(l.todo_deadlines[1] AT TIME ZONE 'Asia/Kolkata')::date`;
  const def = CF_CODE.test(field) ? defs.find((d) => d.code === field) : undefined;
  if (def?.type === 'date') return `(l.custom ->> '${def.code}')::date`;
  if (def?.type === 'datetime') return `((l.custom ->> '${def.code}')::timestamptz AT TIME ZONE 'Asia/Kolkata')::date`;
  return null;
}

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

/** Checks every filter value; unknown tabs, counters and sorts are refused, not ignored. */
export function cleanQuery(q: Record<string, unknown> | undefined, defs: FieldDef[] = []): Required<Pick<LeadQuery, 'tab' | 'dir' | 'sort'>> & LeadQuery {
  const tab = text(q?.tab, 'tab') ?? 'all';
  if (!(LEAD_TABS as readonly string[]).includes(tab)) throw new BadRequestException(`tab must be one of: ${LEAD_TABS.join(', ')}`);
  const counterText = text(q?.counter, 'counter');
  // An id an older saved view or link holds ("planned") is read as what it became.
  const counter = cleanCounter(counterText);
  if (counterText && !counter) throw new BadRequestException(`counter must be one of: ${LEAD_COUNTERS.join(', ')}`);
  const bucketText = text(q?.bucket, 'bucket');
  const bucket = cleanBucket(bucketText);
  if (bucketText && !bucket) throw new BadRequestException('bucket must be one of: overdue, today, this_week, next_week, later, none');
  const calField = text(q?.cal_field, 'cal_field', 40);
  const calFrom = text(q?.cal_from, 'cal_from');
  const calTo = text(q?.cal_to, 'cal_to');
  if ((calFrom && !DATE.test(calFrom)) || (calTo && !DATE.test(calTo))) throw new BadRequestException('Dates must look like 2026-12-31');
  if ((calFrom || calTo) && !(calField && calendarDay(calField, defs))) throw new BadRequestException('cal_field must be created, next, or a date field you can see');
  // A column of the Activities view is listed by its earliest deadline unless the person chose another order.
  const sortGiven = text(q?.sort, 'sort') ?? (bucket ? 'next' : undefined);
  const sort = sortGiven ?? 'created';
  const sortField = CF_CODE.test(sort) ? defs.find((d) => d.code === sort) : undefined;
  if (!SORTS[sort] && !(sortField && CF_SORTABLE.includes(sortField.type))) throw new BadRequestException(`sort must be one of: ${Object.keys(SORTS).join(', ')}`);
  const dir = text(q?.dir, 'dir') ?? (sort === 'created' || sort === 'updated' || sort === 'activity' || sort === 'value' ? 'desc' : 'asc');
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
  const webForm = text(q?.web_form, 'web_form', 40);
  if (webForm && webForm !== 'yes' && !UUID.test(webForm)) throw new BadRequestException('web_form must be a form, or yes for any form');
  const paise = (v: unknown, name: string) => {
    const t = text(v, name);
    if (t && !/^[0-9]{1,15}$/.test(t)) throw new BadRequestException(`${name} must be an amount in paise`);
    return t;
  };
  const valueMin = paise(q?.value_min, 'value_min');
  const valueMax = paise(q?.value_max, 'value_max');
  if (valueMin && valueMax && BigInt(valueMin) > BigInt(valueMax)) throw new BadRequestException('value_min is more than value_max');
  const person = (v: unknown, name: string) => {
    const t = text(v, name);
    if (t && t !== 'any' && t !== 'none' && !UUID.test(t)) throw new BadRequestException(`${name} must be a person, none or any`);
    return t;
  };
  return {
    tab,
    counter,
    value_min: valueMin,
    value_max: valueMax,
    created_by: person(q?.created_by, 'created_by'),
    updated_by: person(q?.updated_by, 'updated_by'),
    utm_source: text(q?.utm_source, 'utm_source', 200),
    utm_medium: text(q?.utm_medium, 'utm_medium', 200),
    utm_campaign: text(q?.utm_campaign, 'utm_campaign', 200),
    utm_content: text(q?.utm_content, 'utm_content', 200),
    utm_term: text(q?.utm_term, 'utm_term', 200),
    web_form: webForm,
    bucket,
    cal_field: calField,
    cal_from: calFrom,
    cal_to: calTo,
    sortGiven: !!sortGiven,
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
    if (def) parts.push(customWhere('l', def, raw, p));
  }
  if (q.excluded === 'only') parts.push('l.excluded_at IS NOT NULL');
  else if (q.excluded === 'hide') parts.push('l.excluded_at IS NULL');
  if (q.bucket) parts.push(BUCKET.predicates[q.bucket as keyof typeof BUCKET.predicates]);
  if (q.cal_field && (q.cal_from || q.cal_to)) {
    const day = calendarDay(q.cal_field, defs);
    if (day && q.cal_from) parts.push(`${day} >= ${p(q.cal_from)}::date`);
    if (day && q.cal_to) parts.push(`${day} <= ${p(q.cal_to)}::date`);
  }
  if (q.repeat === 'yes') parts.push('(l.contact_id IS NOT NULL OR l.company_id IS NOT NULL)');
  else if (q.repeat === 'no') parts.push('l.contact_id IS NULL AND l.company_id IS NULL');
  if (q.value_min) parts.push(`${VALUE_INR} >= ${p(q.value_min)}::bigint`);
  if (q.value_max) parts.push(`${VALUE_INR} <= ${p(q.value_max)}::bigint`);
  for (const [col, v] of [['created_by', q.created_by], ['updated_by', q.updated_by]] as const) {
    if (v === 'none') parts.push(`l.${col} IS NULL`);
    else if (v && v !== 'any') parts.push(`l.${col} = ${p(v)}`);
  }
  for (const col of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const) {
    if (q[col]) parts.push(`lower(l.${col}) = lower(${p(q[col])})`);
  }
  // Every submission counts, not only the one that made the lead. A deleted form's leads are still found under "any form".
  if (q.web_form) {
    parts.push(`EXISTS (SELECT 1 FROM form_submissions fs WHERE fs.record_type = 'lead' AND fs.record_id = l.id${q.web_form === 'yes' ? '' : ` AND fs.form_id = ${p(q.web_form)}`})`);
  }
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
  // Under the default sort, leads in focus (a new incoming item, a comment from someone else, a to-do that is due) come first. A sort the person
  // chose is never overridden. id last so paging never repeats or skips a row when values tie.
  const focus = q.sortGiven ? '' : `${focusSql('l', 'lead')} DESC NULLS LAST, `;
  return `${focus}${sortField ? customOrder('l', sortField) : SORTS[q.sort]} ${dir} NULLS LAST, l.id ${dir}`;
}
