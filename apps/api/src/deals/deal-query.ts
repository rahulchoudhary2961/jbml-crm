import { BadRequestException } from '@nestjs/common';
import { focusSql } from '../common/focus.js';
import type { FieldDef } from '../custom-fields/custom-fields.service.js';
import { bucketSql, cleanBucket, cleanCounter, counterSql, COUNTER_IDS } from '../common/counters.js';
import { CF_CODE, CF_SORTABLE, DATE, UUID, customOrder, customWhere, text } from '../common/list-sql.js';

/**
 * The deal list's filters, worked out on the server (CRM-34), like the lead list's. The browser used to load a whole pipeline and filter it
 * itself, which breaks past a few thousand deals. Every filter is checked here: an unknown sort, counter or column is refused, not ignored.
 */
export type DealQuery = {
  pipeline_id?: string;
  /** open (the default), won, lost, or any. */
  status: string;
  search?: string;
  owner?: string;
  stage?: string;
  close_from?: string;
  close_to?: string;
  /** deal: the client had won a deal before; enquiry: from a repeat lead; new: neither (CRM-30). */
  repeat?: string;
  counter?: string;
  bucket?: string;
  cal_field?: string;
  cal_from?: string;
  cal_to?: string;
  sort: string;
  dir: 'asc' | 'desc';
  /** True when the person chose a sort; the default order puts deals in focus first (CRM-32). */
  sortGiven: boolean;
  custom: Record<string, string>;
};

export const DEAL_COUNTER_SQL = counterSql('deal', 'd');
export const DEAL_BUCKET = bucketSql('deal', 'd');
export const DEAL_COUNTERS = COUNTER_IDS;

/** The columns a deal list can be sorted by, by the ids the web list uses. */
export const DEAL_SORTS: Record<string, string> = {
  name: 'lower(d.name)',
  company: 'lower(co.name)',
  contact: "lower(c.first_name || COALESCE(' ' || c.last_name, ''))",
  stage: '(SELECT s.position FROM pipeline_stages s WHERE s.id = d.stage_id)',
  value: 'd.value',
  probability: 'd.win_probability',
  // om is joined by the list query: SELECT id, lower(COALESCE(full_name, email)) FROM tenant_members().
  owner: 'om.owner_sort',
  close: 'd.expected_close_date',
  source: 'lower(d.source)',
  updated: 'd.updated_at',
  created: 'd.created_at',
  // The Activities view lists each column by the earliest deadline first.
  next: 'd.todo_deadlines[1]',
};
const DESC_BY_DEFAULT = ['value', 'probability', 'updated', 'created'];

/** The day (India time) a deal sits on in the Calendar view, for a date field the person may see. */
export function dealCalendarDay(field: string, defs: FieldDef[]): string | null {
  if (field === 'close') return 'd.expected_close_date';
  if (field === 'created') return `(d.created_at AT TIME ZONE 'Asia/Kolkata')::date`;
  if (field === 'next') return `(d.todo_deadlines[1] AT TIME ZONE 'Asia/Kolkata')::date`;
  const def = CF_CODE.test(field) ? defs.find((x) => x.code === field) : undefined;
  if (def?.type === 'date') return `(d.custom ->> '${def.code}')::date`;
  if (def?.type === 'datetime') return `((d.custom ->> '${def.code}')::timestamptz AT TIME ZONE 'Asia/Kolkata')::date`;
  return null;
}

export function cleanDealQuery(q: Record<string, unknown> | undefined, defs: FieldDef[] = []): DealQuery {
  const pipeline = text(q?.pipeline_id, 'pipeline_id');
  if (pipeline && !UUID.test(pipeline)) throw new BadRequestException('pipeline_id must be a pipeline');
  const status = text(q?.status, 'status') ?? 'open';
  if (!['open', 'won', 'lost', 'any'].includes(status)) throw new BadRequestException('status must be open, won, lost or any');
  const owner = text(q?.owner, 'owner');
  if (owner && owner !== 'any' && owner !== 'none' && !UUID.test(owner)) throw new BadRequestException('owner must be a person, none or any');
  const stage = text(q?.stage, 'stage');
  if (stage && stage !== 'any' && stage !== 'lost' && !UUID.test(stage)) throw new BadRequestException('stage must be a stage');
  const closeFrom = text(q?.close_from, 'close_from');
  const closeTo = text(q?.close_to, 'close_to');
  if ((closeFrom && !DATE.test(closeFrom)) || (closeTo && !DATE.test(closeTo))) throw new BadRequestException('Dates must look like 2026-12-31');
  const repeat = text(q?.repeat, 'repeat');
  if (repeat && !['any', 'new', 'enquiry', 'deal'].includes(repeat)) throw new BadRequestException('repeat must be new, enquiry, deal or any');
  const counterText = text(q?.counter, 'counter');
  const counter = cleanCounter(counterText);
  if (counterText && !counter) throw new BadRequestException(`counter must be one of: ${DEAL_COUNTERS.join(', ')}`);
  const bucketText = text(q?.bucket, 'bucket');
  const bucket = cleanBucket(bucketText);
  if (bucketText && !bucket) throw new BadRequestException('bucket must be one of: overdue, today, this_week, next_week, later, none');
  const calField = text(q?.cal_field, 'cal_field', 40);
  const calFrom = text(q?.cal_from, 'cal_from');
  const calTo = text(q?.cal_to, 'cal_to');
  if ((calFrom && !DATE.test(calFrom)) || (calTo && !DATE.test(calTo))) throw new BadRequestException('Dates must look like 2026-12-31');
  if ((calFrom || calTo) && !(calField && dealCalendarDay(calField, defs))) throw new BadRequestException('cal_field must be close, created, next, or a date field you can see');
  // A column of the Activities view is listed by its earliest deadline unless the person chose another order.
  const sortGiven = text(q?.sort, 'sort') ?? (bucket ? 'next' : undefined);
  const sort = sortGiven ?? 'updated';
  const sortField = CF_CODE.test(sort) ? defs.find((d) => d.code === sort) : undefined;
  if (!DEAL_SORTS[sort] && !(sortField && CF_SORTABLE.includes(sortField.type))) throw new BadRequestException(`sort must be one of: ${Object.keys(DEAL_SORTS).join(', ')}`);
  const dir = text(q?.dir, 'dir') ?? (DESC_BY_DEFAULT.includes(sort) ? 'desc' : 'asc');
  if (dir !== 'asc' && dir !== 'desc') throw new BadRequestException('dir must be asc or desc');
  // Filters on custom fields: only fields this person can see count, so a hidden field cannot be probed.
  const custom: Record<string, string> = {};
  for (const [k, v] of Object.entries(q ?? {})) {
    if (!CF_CODE.test(k) || !defs.some((d) => d.code === k)) continue;
    const t = text(v, k);
    if (t) custom[k] = t;
  }
  return {
    pipeline_id: pipeline,
    status,
    search: text(q?.search, 'search', 100),
    owner,
    stage,
    close_from: closeFrom,
    close_to: closeTo,
    repeat,
    counter,
    bucket,
    cal_field: calField,
    cal_from: calFrom,
    cal_to: calTo,
    sort,
    dir,
    sortGiven: !!sortGiven,
    custom,
  };
}

/** The WHERE clause for the filters. `skip` leaves the chip filter out, so the chips count what they would show. */
export function dealWhere(q: DealQuery, params: unknown[], defs: FieldDef[] = [], skip?: 'counter'): string {
  const p = (v: unknown) => `$${params.push(v)}`;
  const parts: string[] = [];
  if (q.pipeline_id) parts.push(`d.pipeline_id = ${p(q.pipeline_id)}`);
  if (q.status !== 'any') parts.push(`d.status = ${p(q.status)}`);
  if (q.search) {
    const s = p(`%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    parts.push(`(d.name ILIKE ${s} OR co.name ILIKE ${s} OR (c.first_name || COALESCE(' ' || c.last_name, '')) ILIKE ${s} OR d.source ILIKE ${s}
      OR EXISTS (SELECT 1 FROM deal_contacts dc JOIN contacts xc ON xc.id = dc.contact_id WHERE dc.deal_id = d.id AND (xc.first_name || COALESCE(' ' || xc.last_name, '')) ILIKE ${s}))`);
  }
  if (q.owner === 'none') parts.push('d.owner_id IS NULL');
  else if (q.owner && q.owner !== 'any') parts.push(`d.owner_id = ${p(q.owner)}`);
  // A working stage, or one of the lost stages (CRM-06): "lost" is the pipeline's main one.
  if (q.stage === 'lost') parts.push(`(d.status = 'lost' AND d.lost_stage_id IS NULL)`);
  else if (q.stage && q.stage !== 'any') {
    const s = p(q.stage);
    parts.push(`(d.stage_id = ${s} OR d.lost_stage_id = ${s})`);
  }
  if (q.close_from) parts.push(`d.expected_close_date >= ${p(q.close_from)}::date`);
  if (q.close_to) parts.push(`d.expected_close_date <= ${p(q.close_to)}::date`);
  if (q.repeat === 'new') parts.push('d.repeat_kind IS NULL');
  else if (q.repeat === 'enquiry' || q.repeat === 'deal') parts.push(`d.repeat_kind = ${p(q.repeat)}`);
  if (skip !== 'counter' && q.counter) parts.push(DEAL_COUNTER_SQL[q.counter as keyof typeof DEAL_COUNTER_SQL]);
  if (q.bucket) parts.push(DEAL_BUCKET.predicates[q.bucket as keyof typeof DEAL_BUCKET.predicates]);
  if (q.cal_field && (q.cal_from || q.cal_to)) {
    const day = dealCalendarDay(q.cal_field, defs);
    if (day && q.cal_from) parts.push(`${day} >= ${p(q.cal_from)}::date`);
    if (day && q.cal_to) parts.push(`${day} <= ${p(q.cal_to)}::date`);
  }
  for (const [code, raw] of Object.entries(q.custom)) {
    const def = defs.find((d) => d.code === code);
    if (def) parts.push(customWhere('d', def, raw, p));
  }
  return parts.length ? parts.join(' AND ') : 'true';
}

export function dealOrder(q: DealQuery, defs: FieldDef[] = []): string {
  const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
  const sortField = CF_CODE.test(q.sort) ? defs.find((d) => d.code === q.sort) : undefined;
  // Under the default order, deals in focus (a new incoming item, a comment from someone else, a to-do that is due) come first; a chosen sort is never
  // overridden. id last so paging never repeats or skips a row when values tie.
  const focus = q.sortGiven ? '' : `${focusSql('d', 'deal')} DESC NULLS LAST, `;
  return `${focus}${sortField ? customOrder('d', sortField) : DEAL_SORTS[q.sort]} ${dir} NULLS LAST, d.id ${dir}`;
}
