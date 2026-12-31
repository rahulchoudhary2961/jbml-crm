import { BadRequestException } from '@nestjs/common';
import { focusSql } from '../common/focus.js';
import type { FieldDef } from '../custom-fields/custom-fields.service.js';
import { CF_CODE, CF_SORTABLE, DATE, UUID, customOrder, customWhere, text } from '../common/list-sql.js';

/**
 * The quote and invoice lists' filters, worked out on the server (CRM-34), like the lead and deal lists. An unknown sort or status is refused,
 * not ignored. "Overdue" and "not paid" are worked out against India's date by the database.
 */
export const INVOICE_STATUS_FILTERS = ['draft', 'sent', 'viewed', 'accepted', 'rejected', 'paid', 'overdue', 'cancelled', 'unpaid'] as const;

export type InvoiceQuery = {
  type: 'quote' | 'invoice';
  /** A status, or "unpaid" / "overdue" for invoices. */
  status?: string;
  /** A stage of this kind of document, by code (CRM-39). */
  stage?: string;
  /** A deadline column of the deadline view: only documents still in work (CRM-39). */
  bucket?: DeadlineBucket;
  search?: string;
  owner?: string;
  /** One of our own companies, or "main" (CRM-11). */
  seller?: string;
  from?: string;
  to?: string;
  sort: string;
  /** A sort the person chose is never overridden by focus. */
  sortGiven: boolean;
  dir: 'asc' | 'desc';
  custom: Record<string, string>;
};

export const INVOICE_SORTS: Record<string, string> = {
  number: 'i.invoice_number',
  customer: 'lower(i.bill_to_name)',
  date: 'i.invoice_date',
  due: 'i.due_date',
  total: 'i.total_in_paise',
  status: 'i.status',
  payment: 'i.payment_status',
  created: 'i.created_at',
  owner: 'om.owner_sort',
};
const DESC_BY_DEFAULT = ['date', 'total', 'created', 'due'];
const TODAY_IST = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;
/** An invoice not paid in full and past its due date, today in India. */
export const OVERDUE_SQL = `(i.invoice_type = 'invoice' AND i.payment_status <> 'paid' AND i.status <> 'cancelled' AND i.due_date IS NOT NULL AND i.due_date < ${TODAY_IST})`;

export const DEADLINE_BUCKETS = ['overdue', 'today', 'this_week', 'next_week', 'later', 'none'] as const;
export type DeadlineBucket = (typeof DEADLINE_BUCKETS)[number];
const WEEK_START = `date_trunc('week', ${TODAY_IST}::timestamp)::date`;
/** A document still in work: in a stage of kind "open". */
const IN_WORK = `i.stage_id IN (SELECT s.id FROM document_stages s WHERE s.semantic = 'open')`;
/**
 * The deadline view's columns (CRM-39): an invoice's due date or a quote's valid-until date against today in India, weeks Monday to Sunday.
 * Only documents still in work have a column; paid, accepted, rejected and cancelled ones have none.
 */
export const DEADLINE = {
  predicates: {
    overdue: `(${IN_WORK} AND i.due_date < ${TODAY_IST})`,
    today: `(${IN_WORK} AND i.due_date = ${TODAY_IST})`,
    this_week: `(${IN_WORK} AND i.due_date > ${TODAY_IST} AND i.due_date <= ${WEEK_START} + 6)`,
    next_week: `(${IN_WORK} AND i.due_date > ${WEEK_START} + 6 AND i.due_date <= ${WEEK_START} + 13)`,
    later: `(${IN_WORK} AND i.due_date > ${WEEK_START} + 13)`,
    none: `(${IN_WORK} AND i.due_date IS NULL)`,
  } as Record<DeadlineBucket, string>,
  expr: `CASE WHEN NOT ${IN_WORK} THEN NULL WHEN i.due_date IS NULL THEN 'none' WHEN i.due_date < ${TODAY_IST} THEN 'overdue' WHEN i.due_date = ${TODAY_IST} THEN 'today'
    WHEN i.due_date <= ${WEEK_START} + 6 THEN 'this_week' WHEN i.due_date <= ${WEEK_START} + 13 THEN 'next_week' ELSE 'later' END`,
};

export function cleanInvoiceQuery(q: Record<string, unknown> | undefined, defs: FieldDef[] = []): InvoiceQuery {
  const type = text(q?.type, 'type') ?? 'invoice';
  if (type !== 'quote' && type !== 'invoice') throw new BadRequestException('type must be quote or invoice');
  const status = text(q?.status, 'status');
  if (status && status !== 'any' && !(INVOICE_STATUS_FILTERS as readonly string[]).includes(status)) throw new BadRequestException(`status must be one of: ${INVOICE_STATUS_FILTERS.join(', ')}`);
  if ((status === 'unpaid' || status === 'overdue') && type !== 'invoice') throw new BadRequestException('Only invoices can be unpaid or overdue');
  const stage = text(q?.stage, 'stage', 40);
  const bucket = text(q?.bucket, 'bucket');
  if (bucket && !(DEADLINE_BUCKETS as readonly string[]).includes(bucket)) throw new BadRequestException(`bucket must be one of: ${DEADLINE_BUCKETS.join(', ')}`);
  const sort = text(q?.sort, 'sort') ?? 'date';
  const sortField = CF_CODE.test(sort) ? defs.find((d) => d.code === sort) : undefined;
  if (!INVOICE_SORTS[sort] && !(sortField && CF_SORTABLE.includes(sortField.type))) throw new BadRequestException(`sort must be one of: ${Object.keys(INVOICE_SORTS).join(', ')}`);
  const dir = text(q?.dir, 'dir') ?? (DESC_BY_DEFAULT.includes(sort) ? 'desc' : 'asc');
  if (dir !== 'asc' && dir !== 'desc') throw new BadRequestException('dir must be asc or desc');
  const owner = text(q?.owner, 'owner');
  if (owner && owner !== 'any' && owner !== 'none' && !UUID.test(owner)) throw new BadRequestException('owner must be a person, none or any');
  const seller = text(q?.seller, 'seller');
  if (seller && seller !== 'any' && seller !== 'main' && !UUID.test(seller)) throw new BadRequestException('seller must be one of your companies, main or any');
  const from = text(q?.from, 'from');
  const to = text(q?.to, 'to');
  if ((from && !DATE.test(from)) || (to && !DATE.test(to))) throw new BadRequestException('Dates must look like 2026-12-31');
  const custom: Record<string, string> = {};
  for (const [k, v] of Object.entries(q ?? {})) {
    if (!CF_CODE.test(k) || !defs.some((d) => d.code === k)) continue;
    const t = text(v, k);
    if (t) custom[k] = t;
  }
  return { type, status, stage, bucket: bucket as DeadlineBucket | undefined, search: text(q?.search, 'search', 100), owner, seller, from, to, sort, sortGiven: !!text(q?.sort, 'sort'), dir: dir as 'asc' | 'desc', custom };
}

export function invoiceWhere(q: InvoiceQuery, params: unknown[], defs: FieldDef[] = []): string {
  const p = (v: unknown) => `$${params.push(v)}`;
  const parts: string[] = [`i.invoice_type = ${p(q.type)}`];
  if (q.status === 'unpaid') parts.push(`i.payment_status <> 'paid' AND i.status <> 'cancelled'`);
  else if (q.status === 'overdue') parts.push(OVERDUE_SQL);
  else if (q.status && q.status !== 'any') parts.push(`i.status = ${p(q.status)}`);
  if (q.stage) parts.push(`i.stage_id = (SELECT s.id FROM document_stages s WHERE s.kind = ${p(q.type)} AND s.code = ${p(q.stage)})`);
  if (q.bucket) parts.push(DEADLINE.predicates[q.bucket]);
  if (q.search) {
    const s = p(`%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    parts.push(`(i.invoice_number ILIKE ${s} OR i.bill_to_name ILIKE ${s})`);
  }
  if (q.owner === 'none') parts.push('i.owner_id IS NULL');
  else if (q.owner && q.owner !== 'any') parts.push(`i.owner_id = ${p(q.owner)}`);
  if (q.seller === 'main') parts.push('i.own_company_id IS NULL');
  else if (q.seller && q.seller !== 'any') parts.push(`i.own_company_id = ${p(q.seller)}`);
  if (q.from) parts.push(`i.invoice_date >= ${p(q.from)}::date`);
  if (q.to) parts.push(`i.invoice_date <= ${p(q.to)}::date`);
  for (const [code, raw] of Object.entries(q.custom)) {
    const def = defs.find((d) => d.code === code);
    if (def) parts.push(customWhere('i', def, raw, p));
  }
  return parts.join(' AND ');
}

export function invoiceOrder(q: InvoiceQuery, defs: FieldDef[] = []): string {
  const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
  const f = CF_CODE.test(q.sort) ? defs.find((d) => d.code === q.sort) : undefined;
  // Newest created first within a day, and id last so paging never repeats or skips a row.
  const tie = q.sort === 'date' ? `, i.created_at ${dir}` : '';
  const focus = q.sortGiven ? '' : `${focusSql('i', 'invoice')} DESC NULLS LAST, `;
  return `${focus}${f ? customOrder('i', f) : INVOICE_SORTS[q.sort]} ${dir} NULLS LAST${tie}, i.id ${dir}`;
}
