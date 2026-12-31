import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { focusSql } from '../common/focus.js';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { GST_STATES, documentTotals, gstSplit, lineAmounts } from '../common/gst.js';
import { CustomFieldsService } from '../custom-fields/custom-fields.service.js';
import { formatMoney } from '../common/money.js';
import { moveToBin, showDeleted } from '../common/recycle.js';
import { asSystem, canEditSql, hasRight, requireCan, requireRightIn, withCompanyWide } from '../common/access.js';
import { bulkRecords } from '../common/bulk.js';
import { canSee, requiredLabels } from '../custom-fields/custom-fields.service.js';
import { CF_CODE, UUID } from '../common/list-sql.js';
import { pickSeller, readSeller } from '../common/sellers.js';
import { cleanSetId, withDetailSet, type DetailSet } from '../common/detail-sets.js';
import { DEADLINE, DEADLINE_BUCKETS, cleanInvoiceQuery, invoiceOrder, invoiceWhere } from './invoice-query.js';
import { checkMove, cleanStatus, hasInvoice, lockDocument, outcomeOf, type DocumentKind } from './status-rules.js';

const LIST_COLUMNS = `i.id, i.invoice_number, i.invoice_date, i.due_date, i.invoice_type, i.status,
  i.subtotal_in_paise, i.total_tax_in_paise, i.total_in_paise, i.payment_status, i.paid_amount_in_paise,
  i.created_at, i.bill_to_name, i.contact_id, i.own_company_id, i.deal_id, i.custom, i.owner_id, i.stage_id,
  (SELECT MAX(p.paid_at) FROM invoice_payments p WHERE p.invoice_id = i.id) AS last_paid_at, ${focusSql('i', 'invoice')} AS focus_at`;

/** The stage a document sits in, for lists and cards (CRM-39). */
const STAGE_COLUMNS = `ds.name AS stage_name, ds.color AS stage_color, ds.semantic AS stage_semantic`;
const CAN_EDIT = (a: string) => `(${canEditSql('invoices', a)} AND ${a}.status <> 'cancelled' AND NOT (${a}.invoice_type = 'invoice' AND ${a}.paid_amount_in_paise > 0))`;

function cleanDate(v: unknown, what: string): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new BadRequestException(`${what} must look like 2026-12-31`);
  return v;
}
/** A last day before the document's own date is a slip of the hand. */
function checkLastDay(kind: DocumentKind, date: string, last: string | null) {
  if (last && last < date) throw new BadRequestException(kind === 'quote' ? 'The “valid until” date is before the quote date' : 'The due date is before the invoice date');
}
function cleanState(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v as string).padStart(2, '0');
  if (!GST_STATES[s]) throw new BadRequestException('Place of supply must be a GST state code');
  return s;
}

export interface NewLine {
  product_id?: string;
  description?: string;
  quantity?: number;
  unit_price_in_paise?: number;
  gst_rate?: number;
  hsn_sac_code?: string;
  unit?: string;
}

export interface NewInvoice {
  deal_id?: string;
  contact_id?: string;
  /** Bill the company when no contact is given: its name, address, GSTIN and state (CRM-39). */
  company_id?: string;
  /** With a deal: copy it onto the document as a line (its name and value). On unless false (CRM-39). */
  from_deal?: boolean;
  invoice_type: 'quote' | 'invoice';
  invoice_date?: string;
  /** An invoice's due date or a quote's "valid until". Left out, a quote gets the company's usual validity; null or empty means no date. */
  due_date?: string | null;
  place_of_supply?: string;
  /** Which of the customer's sets of details to bill (CRM-08): null is the main ones; left out, the customer's default. */
  detail_set_id?: string | null;
  /** Which of our own companies issues it (CRM-11): null is the main one; left out, the default seller. Changed later, the document gets the next number of the other company. */
  own_company_id?: string | null;
  notes?: string;
  terms_conditions?: string;
  owner_id?: string;
  /** Custom field values by field code, for this kind of document (ADM-13). */
  custom?: Record<string, unknown>;
  /** Items written in the form before the first save; they come after the ones a deal brings (CRM-39). */
  line_items?: NewLine[];
}

const MAX_NEW_LINES = 200;

@Injectable()
export class InvoicesService {
  private cf: CustomFieldsService;

  constructor(private db: DatabaseService, cf?: CustomFieldsService) {
    this.cf = cf ?? new CustomFieldsService(db);
  }

  // Business dates follow IST regardless of the server's timezone.
  todayInIST(): string {
    return new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
  }

  getCurrentFinancialYear(): string {
    const [year, month] = this.todayInIST().split('-').map(Number);
    const start = month >= 4 ? year : year - 1;
    return `${start}-${String(start + 1).slice(-2)}`;
  }

  // Quotes and invoices are separate series so invoice numbers stay consecutive (CRM-11), and each of our own companies has its own.
  private async nextNumber(client: PoolClient, tenantId: string, financialYear: string, type: 'quote' | 'invoice', seller: { id: string | null; prefix: string | null }) {
    // Lock the series so two invoices created at once can't get the same number.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`${tenantId}:${financialYear}:${type}`]);
    // A quote in the recycle bin keeps its number until it is purged, so it counts here (the number is unique).
    await showDeleted(client);
    const series = `${type === 'quote' ? 'Q/' : ''}${seller.prefix ? `${seller.prefix}/` : ''}${financialYear}/`;
    // Every number in the company counts, not only the ones this person can see. So does one that a sent document had before it moved.
    const result = await withCompanyWide(client, () =>
      client.query(
        `SELECT COALESCE(MAX(CAST(SUBSTRING(n, '\\d+$') AS INTEGER)), 0) as max_num FROM (
           SELECT invoice_number AS n FROM invoices WHERE financial_year = $1 AND invoice_type = $2 AND own_company_id IS NOT DISTINCT FROM $3::uuid
           UNION ALL SELECT f FROM invoices, unnest(former_numbers) f WHERE former_numbers <> '{}' AND invoice_type = $2 AND starts_with(f, $4)) x`,
        [financialYear, type, seller.id, series]
      )
    );
    const nextNum = (result.rows[0]?.max_num || 0) + 1;
    return `${series}${String(nextNum).padStart(5, '0')}`;
  }

  calculateGST(subtotalInPaise: number, gstRate: number, placeOfSupply: string, tenantState?: string) {
    return gstSplit(subtotalInPaise, gstRate, placeOfSupply, tenantState);
  }

  /**
   * The quote or invoice list (CRM-34): one filtered, sorted page with the real total, how many exist before filters, and, for invoices,
   * the money figures above the list (outstanding, overdue, paid this month, billed). The figures follow the list's filters, custom fields
   * included, all but the stage and the deadline column: they show how the money stands across the stages.
   */
  async list(ctx: { tenantId: string; userId: string }, raw: Record<string, unknown>, paging: { skip?: number; take?: number ; max?: number } = {}) {
    const typeText = typeof raw?.type === 'string' ? raw.type : 'invoice';
    const defs = (await this.cf.defs(ctx.tenantId, typeText === 'quote' ? 'quote' : 'invoice')).filter((d) => canSee(d, ctx.userId));
    const q = cleanInvoiceQuery(raw, defs);
    // Pages of up to 200 for the screen; the export (CRM-34) asks for bigger ones so a long file takes few queries.
    const take = Math.min(Math.max(paging.take ?? 50, 1), paging.max ?? 200);
    const skip = Math.max(paging.skip ?? 0, 0);
    const params: unknown[] = [];
    const where = invoiceWhere(q, params, defs);
    const from = `invoices i LEFT JOIN (SELECT id, lower(COALESCE(full_name, email)) AS owner_sort FROM tenant_members()) om ON om.id = i.owner_id LEFT JOIN document_stages ds ON ds.id = i.stage_id`;
    const rows = await this.db.query(`SELECT ${LIST_COLUMNS}, ${STAGE_COLUMNS}, ${CAN_EDIT('i')} AS can_edit, count(*) OVER ()::int AS full_count FROM ${from} WHERE ${where} ORDER BY ${invoiceOrder(q, defs)} LIMIT ${take} OFFSET ${skip}`, params, ctx);
    let total: number = rows.rows[0]?.full_count ?? 0;
    if (rows.rows.length === 0 && skip > 0) {
      const p2: unknown[] = [];
      total = (await this.db.query(`SELECT count(*)::int AS n FROM ${from} WHERE ${invoiceWhere(q, p2, defs)}`, p2, ctx)).rows[0].n;
    }
    const all = (await this.db.query(`SELECT count(*)::int AS n FROM invoices WHERE invoice_type = $1`, [q.type], ctx)).rows[0].n as number;
    let stats: Record<string, number> | null = null;
    if (q.type === 'invoice') {
      const sp: unknown[] = [];
      const within = invoiceWhere({ ...q, status: undefined, stage: undefined, bucket: undefined }, sp, defs);
      stats = (
        await this.db.query(
          `SELECT COALESCE(sum(i.total_in_paise - i.paid_amount_in_paise) FILTER (WHERE i.payment_status <> 'paid' AND i.total_in_paise > i.paid_amount_in_paise), 0)::bigint AS outstanding,
                  (count(*) FILTER (WHERE i.payment_status <> 'paid' AND i.total_in_paise > i.paid_amount_in_paise))::int AS outstanding_count,
                  COALESCE(sum(i.total_in_paise - i.paid_amount_in_paise) FILTER (WHERE i.payment_status <> 'paid' AND i.total_in_paise > i.paid_amount_in_paise AND i.due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date), 0)::bigint AS overdue,
                  (count(*) FILTER (WHERE i.payment_status <> 'paid' AND i.total_in_paise > i.paid_amount_in_paise AND i.due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date))::int AS overdue_count,
                  COALESCE(sum(i.total_in_paise) FILTER (WHERE i.payment_status = 'paid' AND date_trunc('month', lp.last_paid AT TIME ZONE 'Asia/Kolkata') = date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata')), 0)::bigint AS paid_month,
                  (count(*) FILTER (WHERE i.payment_status = 'paid' AND date_trunc('month', lp.last_paid AT TIME ZONE 'Asia/Kolkata') = date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata')))::int AS paid_month_count,
                  COALESCE(sum(i.total_in_paise), 0)::bigint AS billed, count(*)::int AS billed_count
             FROM invoices i LEFT JOIN LATERAL (SELECT MAX(p.paid_at) AS last_paid FROM invoice_payments p WHERE p.invoice_id = i.id AND i.payment_status = 'paid') lp ON true
            WHERE ${within} AND i.status <> 'cancelled'`,
          sp,
          ctx
        )
      ).rows[0];
    }
    return { invoices: rows.rows.map(({ full_count: _c, ...i }) => i), total, all_count: all, stats };
  }

  /**
   * The board (CRM-39): every stage of this kind of document with its first `take` cards and its real count and ₹ total, in one query,
   * under the list's own filters. A stage with no documents still has its column.
   */
  async board(ctx: { tenantId: string; userId: string }, raw: Record<string, unknown>, take = 25) {
    const typeText = typeof raw?.type === 'string' ? raw.type : 'invoice';
    const defs = (await this.cf.defs(ctx.tenantId, typeText === 'quote' ? 'quote' : 'invoice')).filter((d) => canSee(d, ctx.userId));
    const q = cleanInvoiceQuery({ ...raw, stage: undefined, bucket: undefined }, defs);
    const n = Math.min(Math.max(Math.floor(take) || 25, 1), 200);
    const params: unknown[] = [];
    const where = invoiceWhere(q, params, defs);
    const [stages, cards] = await Promise.all([
      this.db.query(`SELECT id, code, name, position, semantic, status, color, is_system FROM document_stages WHERE kind = $1 ORDER BY position`, [q.type], ctx),
      this.db.query(
        `SELECT x.* FROM (
           SELECT ${LIST_COLUMNS}, ${STAGE_COLUMNS}, ${CAN_EDIT('i')} AS can_edit,
                  row_number() OVER (PARTITION BY i.stage_id ORDER BY ${focusSql('i', 'invoice')} DESC NULLS LAST, i.invoice_date DESC, i.created_at DESC, i.id DESC) AS rn,
                  count(*) OVER (PARTITION BY i.stage_id)::int AS stage_total,
                  sum(i.total_in_paise) OVER (PARTITION BY i.stage_id)::bigint AS stage_value
             FROM invoices i LEFT JOIN document_stages ds ON ds.id = i.stage_id WHERE ${where}
         ) x WHERE x.rn <= ${n} ORDER BY x.stage_id, x.rn`,
        params,
        ctx
      ),
    ]);
    const byStage = new Map<string, { total: number; value: number; invoices: Record<string, unknown>[] }>();
    for (const { rn: _rn, stage_total, stage_value, ...card } of cards.rows) {
      const s = byStage.get(card.stage_id as string) ?? { total: stage_total as number, value: Number(stage_value), invoices: [] };
      s.invoices.push(card);
      byStage.set(card.stage_id as string, s);
    }
    return { stages: stages.rows.map((s) => ({ ...s, total: byStage.get(s.id)?.total ?? 0, value: byStage.get(s.id)?.value ?? 0, invoices: byStage.get(s.id)?.invoices ?? [] })) };
  }

  /**
   * The deadline view (CRM-39): documents still in work in columns by their date in India time, like the lead Activities view: an invoice by its
   * due date, a quote by its valid-until date. Documents without that date are in the last column.
   */
  async deadlines(ctx: { tenantId: string; userId: string }, raw: Record<string, unknown>, take = 25) {
    const typeText = typeof raw?.type === 'string' ? raw.type : 'invoice';
    const defs = (await this.cf.defs(ctx.tenantId, typeText === 'quote' ? 'quote' : 'invoice')).filter((d) => canSee(d, ctx.userId));
    const q = cleanInvoiceQuery({ ...raw, bucket: undefined }, defs);
    const n = Math.min(Math.max(Math.floor(take) || 25, 1), 200);
    const params: unknown[] = [];
    const where = invoiceWhere(q, params, defs);
    const r = await this.db.query(
      `SELECT x.* FROM (
         SELECT ${LIST_COLUMNS}, ${STAGE_COLUMNS}, ${CAN_EDIT('i')} AS can_edit, ${DEADLINE.expr} AS deadline_bucket,
                row_number() OVER (PARTITION BY ${DEADLINE.expr} ORDER BY i.due_date ASC NULLS LAST, i.id ASC) AS rn,
                count(*) OVER (PARTITION BY ${DEADLINE.expr})::int AS bucket_total,
                sum(i.total_in_paise - i.paid_amount_in_paise) OVER (PARTITION BY ${DEADLINE.expr})::bigint AS bucket_value
           FROM invoices i LEFT JOIN document_stages ds ON ds.id = i.stage_id WHERE ${where}
       ) x WHERE x.deadline_bucket IS NOT NULL AND x.rn <= ${n} ORDER BY x.deadline_bucket, x.rn`,
      params,
      ctx
    );
    const columns: Record<string, { total: number; value: number; invoices: Record<string, unknown>[] }> = Object.fromEntries(DEADLINE_BUCKETS.map((b) => [b, { total: 0, value: 0, invoices: [] }]));
    for (const { rn: _rn, bucket_total, bucket_value, ...card } of r.rows) {
      const col = columns[card.deadline_bucket as string];
      col.total = bucket_total as number;
      col.value = Number(bucket_value);
      col.invoices.push(card);
    }
    return { columns };
  }

  /** Refuses a stage while custom fields that must be filled there are empty (ADM-13). Asked of people; a payment or the customer's own answer is never held back. */
  private async checkRequired(client: PoolClient, ctx: { tenantId: string; userId?: string }, invoiceId: string) {
    if (!ctx.userId) return;
    const d = (await client.query(`SELECT i.invoice_type, i.custom, i.stage_id, s.name FROM invoices i JOIN document_stages s ON s.id = i.stage_id WHERE i.id = $1`, [invoiceId])).rows[0];
    if (!d) return;
    const missing = requiredLabels(await this.cf.defs(ctx.tenantId, d.invoice_type, client), d.custom, d.stage_id, ctx.userId);
    if (missing.length) throw new BadRequestException(`Fill in ${missing.join(', ')} before moving to “${d.name}”`);
  }

  /**
   * Moves a document to a stage (CRM-39), from the board, the list, the editor, a rule or a workflow. The stage sets the status through the
   * database's trigger; checkMove holds the rules, the same ones as for setting the status by name.
   */
  async moveToStage(ctx: { tenantId: string; userId: string }, invoiceId: string, stageId: unknown) {
    if (typeof stageId !== 'string' || !/^[0-9a-f-]{36}$/i.test(stageId)) throw new BadRequestException('Choose a stage');
    await this.db.transaction(async (client) => {
      const doc = await lockDocument(client, invoiceId);
      if (!doc) throw new NotFoundException('Quote or invoice not found');
      const st = (await client.query(`SELECT id, name, kind, semantic FROM document_stages WHERE id = $1`, [stageId])).rows[0];
      if (!st || st.kind !== doc.invoice_type) throw new BadRequestException(`That is not ${doc.invoice_type === 'quote' ? 'a quote' : 'an invoice'} stage`);
      if (doc.stage_id === st.id) return;
      await checkMove(client, doc, st.semantic);
      const before = (await client.query(`SELECT name FROM document_stages WHERE id = $1`, [doc.stage_id])).rows[0]?.name as string | undefined;
      const r = await client.query(`UPDATE invoices SET stage_id = $2, updated_at = now() WHERE id = $1 RETURNING status`, [invoiceId, st.id]);
      await this.checkRequired(client, ctx, invoiceId);
      // A move between stages that stand for the same status leaves no status line in the history; write the stage line.
      if (r.rows[0].status === doc.status) {
        await client.query(
          `INSERT INTO crm_history (tenant_id, invoice_id, kind, field, old_value, new_value, user_id) VALUES ($1, $2, 'status_change', 'Stage', $3, $4, $5)`,
          [ctx.tenantId, invoiceId, before ?? null, st.name, ctx.userId]
        );
      }
    }, ctx);
    return this.getInvoice(ctx.tenantId, invoiceId);
  }

  async idsMatching(ctx: { tenantId: string; userId: string }, filter: Record<string, unknown>): Promise<string[]> {
    const typeText = typeof filter?.type === 'string' ? filter.type : 'invoice';
    const defs = (await this.cf.defs(ctx.tenantId, typeText === 'quote' ? 'quote' : 'invoice')).filter((d) => canSee(d, ctx.userId));
    // A list skips a filter on a field that is gone (an old saved view still opens), but a change to many must never reach more than was asked for.
    if (Object.entries(filter ?? {}).some(([k, v]) => CF_CODE.test(k) && v && !defs.some((d) => d.code === k))) {
      throw new BadRequestException('One of the filters is on a field that no longer exists. Clear the filters and choose the records again');
    }
    const params: unknown[] = [];
    const r = await this.db.query(`SELECT i.id FROM invoices i WHERE ${invoiceWhere(cleanInvoiceQuery(filter, defs), params, defs)} LIMIT 5001`, params, ctx);
    return r.rows.map((x) => x.id as string);
  }

  /** Hand over many quotes or invoices, or delete quotes (an invoice is cancelled, never deleted). */
  async bulk(ctx: { tenantId: string; userId: string }, body: { ids?: unknown; filter?: Record<string, unknown>; action?: string; owner_id?: string | null; user_ids?: unknown; mode?: 'add' | 'remove' | 'replace' }) {
    return bulkRecords(this.db, ctx, 'invoices', body, (f) => this.idsMatching(ctx, f), "AND invoice_type = 'quote'");
  }

  async getInvoices(
    tenantId: string,
    { skip = 0, take = 500, type = 'invoice', status }: { skip?: number; take?: number; type?: string; status?: string } = {}
  ) {
    if (!['quote', 'invoice'].includes(type)) throw new BadRequestException('type must be quote or invoice');
    const params: unknown[] = [type];
    let where = `i.invoice_type = $1`;
    if (status) where += ` AND i.status = $${params.push(status)}`;
    const result = await this.db.query(
      `SELECT ${LIST_COLUMNS} FROM invoices i WHERE ${where}
       ORDER BY i.invoice_date DESC, i.created_at DESC LIMIT $${params.push(Math.min(take, 2000))} OFFSET $${params.push(skip)}`,
      params,
      { tenantId }
    );
    const count = await this.db.query(`SELECT COUNT(*) as count FROM invoices i WHERE ${where}`, params.slice(0, status ? 2 : 1), { tenantId });
    return { invoices: result.rows, total: parseInt(count.rows[0].count) };
  }

  /** Who the invoice is for, from the contact and their company, kept on the invoice as billed. */
  private async billTo(client: PoolClient, contactId: string | null, setId?: string | null) {
    if (!contactId) return null;
    const r = await client.query(
      `SELECT p.first_name || COALESCE(' ' || p.last_name, '') AS person, p.email, p.phone_normalized,
              CASE WHEN c.id IS NULL THEN p.detail_sets ELSE c.detail_sets END AS sets,
              COALESCE(p.billing_address, c.billing_address) AS address, c.name AS company,
              -- Someone billed on their own, like a sole proprietor, can have a GSTIN among their details (CRM-08).
              CASE WHEN c.id IS NULL THEN p.details->>'gstin' ELSE c.gstin END AS gstin,
              CASE WHEN c.id IS NULL THEN COALESCE(left(p.details->>'gstin', 2), p.state_code) ELSE COALESCE(c.state_code, p.state_code) END AS state,
              CASE WHEN c.id IS NULL THEN crm_details_text(p.detail_template_id, p.details, false) ELSE crm_details_text(c.detail_template_id, c.details, false) END AS details
       FROM contacts p LEFT JOIN companies c ON c.id = p.company_id WHERE p.id = $1`,
      [contactId]
    );
    if (r.rows.length === 0) throw new BadRequestException('That contact does not exist');
    const b = r.rows[0];
    return withDetailSet(client, {
      name: (b.company ? `${b.company} (${b.person})` : b.person) as string,
      address: b.address as string | null,
      gstin: b.gstin as string | null,
      phone: b.phone_normalized as string | null,
      email: b.email as string | null,
      state: b.state as string | null,
      details: b.details as string | null,
    }, b.sets, setId, !b.company);
  }

  /** Who the document is for when only a company is known: its name, billing address, GSTIN and state. */
  private async billToCompany(client: PoolClient, companyId: string, setId?: string | null) {
    const r = await client.query(`SELECT name, gstin, billing_address, state_code, detail_sets, crm_details_text(detail_template_id, details, false) AS details FROM companies WHERE id = $1`, [companyId]);
    if (r.rows.length === 0) throw new BadRequestException('That company does not exist');
    const c = r.rows[0];
    return withDetailSet(client, { name: c.name as string, address: c.billing_address as string | null, gstin: c.gstin as string | null, phone: null, email: null, state: c.state_code as string | null, details: c.details as string | null }, c.detail_sets, setId, false);
  }

  /** The sets of details a customer can be billed with, for the choice on a quote or invoice (CRM-08). Empty when there is only one. */
  async billChoices(tenantId: string, q: { contact_id?: unknown; company_id?: unknown }) {
    const [contact, company] = [q.contact_id, q.company_id].map((v) => (typeof v === 'string' && UUID.test(v) ? v : null));
    if (!contact && !company) return { sets: [] };
    const r = await this.db.query(
      contact
        ? `SELECT CASE WHEN c.id IS NULL THEN p.detail_sets ELSE c.detail_sets END AS sets, CASE WHEN c.id IS NULL THEN p.details->>'gstin' ELSE c.gstin END AS gstin
             FROM contacts p LEFT JOIN companies c ON c.id = p.company_id WHERE p.id = $1`
        : `SELECT detail_sets AS sets, gstin FROM companies WHERE id = $1`,
      [contact ?? company],
      { tenantId }
    );
    const sets = (r.rows[0]?.sets ?? []) as DetailSet[];
    if (!sets.length) return { sets: [] };
    return {
      sets: [
        { id: null, name: 'Main details', gstin: (r.rows[0].gstin as string | null) ?? null, is_default: !sets.some((s) => s.is_default) },
        ...sets.map((s) => ({ id: s.id, name: s.name, gstin: s.gstin, is_default: s.is_default })),
      ],
    };
  }

  async createInvoice(tenantId: string, data: NewInvoice, userId?: string) {
    const id = await this.db.transaction((client) => this.insertInvoice(client, tenantId, data, userId), { tenantId });
    return asSystem(() => this.getInvoice(tenantId, id));
  }

  /** The last day a quote of this date is valid by the company's setting (CRM-39), or null when the company has none. */
  private async usualValidity(client: PoolClient, tenantId: string, quoteDate: string): Promise<string | null> {
    const r = await client.query(`SELECT to_char($2::date + quote_valid_days, 'YYYY-MM-DD') AS day FROM crm_settings WHERE tenant_id = $1`, [tenantId, quoteDate]);
    return (r.rows[0]?.day as string | null | undefined) ?? null;
  }

  /** Creates a numbered quote or invoice inside the caller's transaction and returns its id. `carried`: made from another document, whose seller may be switched off by now. */
  async insertInvoice(client: PoolClient, tenantId: string, data: NewInvoice, userId?: string, carried = false): Promise<string> {
    if (!['quote', 'invoice'].includes(data?.invoice_type)) throw new BadRequestException('invoice_type must be quote or invoice');
    const invoiceDate = cleanDate(data.invoice_date, 'Invoice date') ?? this.todayInIST();
    // A quote made without the date is valid for as long as the company's CRM settings say; a date given, or left empty on purpose, stays.
    const dueDate = data.invoice_type === 'quote' && data.due_date === undefined ? await this.usualValidity(client, tenantId, invoiceDate) : cleanDate(data.due_date, 'Due date');
    checkLastDay(data.invoice_type, invoiceDate, dueDate);
    const lines = data.line_items ?? [];
    if (!Array.isArray(lines)) throw new BadRequestException('line_items must be a list');
    if (lines.length > MAX_NEW_LINES) throw new BadRequestException(`Add at most ${MAX_NEW_LINES} items at once`);
    const financialYear = this.getCurrentFinancialYear();
    await requireCan(this.db, { tenantId, userId }, data.invoice_type, 'add');
    const mayPrice = !lines.length || (await hasRight(this.db, { tenantId, userId }, 'catalog_crm_price'));

    if (data.deal_id && (await client.query(`SELECT 1 FROM deals WHERE id = $1`, [data.deal_id])).rows.length === 0) {
      throw new BadRequestException('That deal does not exist');
    }
    let contactId = data.contact_id || null;
    let companyId = data.company_id || null;
    if (!contactId && data.deal_id) {
      const d = (await client.query(`SELECT contact_id, company_id FROM deals WHERE id = $1`, [data.deal_id])).rows[0];
      contactId = d?.contact_id ?? null;
      companyId = companyId ?? d?.company_id ?? null;
    }
    const setId = cleanSetId(data.detail_set_id);
    if (setId && !contactId && !companyId) throw new BadRequestException('Choose the customer before their details');
    // A contact brings their company; with no contact, a company is billed directly (CRM-39).
    const bill = !contactId && companyId ? await this.billToCompany(client, companyId, setId) : await this.billTo(client, contactId, setId);
    const seller = await pickSeller(client, data.own_company_id, carried);
    const place = cleanState(data.place_of_supply) ?? bill?.state ?? seller.state ?? null;
    const number = await this.nextNumber(client, tenantId, financialYear, data.invoice_type, seller);
    // A quote and an invoice have their own custom fields; those required on every save must be filled (ADM-13).
    const customClean = await this.cf.clean({ tenantId, userId }, data.invoice_type, data.custom ?? undefined, { enforce: true, q: client });
    const r = await withCompanyWide(client, () => client.query(
      `INSERT INTO invoices (tenant_id, deal_id, contact_id, invoice_type, invoice_number, financial_year, invoice_date,
                             due_date, place_of_supply, notes, terms_conditions, owner_id, status,
                             bill_to_name, bill_to_address, bill_to_gstin, bill_to_phone, bill_to_email, custom, bill_to_details, bill_to_set, own_company_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'draft', $13, $14, $15, $16, $17, $18, $19, $20, $21)
       RETURNING id`,
      [
        tenantId, data.deal_id || null, contactId, data.invoice_type, number, financialYear, invoiceDate, dueDate, place,
        data.notes?.trim() || null, data.terms_conditions?.trim() || seller.invoice_terms || null, data.owner_id || userId || null,
        bill?.name ?? null, bill?.address ?? null, bill?.gstin ?? null, bill?.phone ?? null, bill?.email ?? null,
        JSON.stringify(customClean.custom), bill?.details ?? null, bill?.set ?? null, seller.id,
      ]
    ));
    const id = r.rows[0].id as string;
    if (data.deal_id) await this.fromDeal(client, tenantId, id, data, number, userId);
    if (lines.length) {
      for (const line of lines) await this.insertLine(client, id, line, mayPrice);
      await this.recalculate(client, tenantId, id);
    }
    return id;
  }

  /**
   * A document made from a deal carries the deal's content (CRM-39) and shows on the deal's timeline as "Quote Q/... created".
   * The deal's product lines are copied (CRM-09); a deal with none gives one line, its name and value.
   */
  private async fromDeal(client: PoolClient, tenantId: string, id: string, data: NewInvoice, number: string, userId?: string) {
    // Quotes and invoices are in rupees (GST documents). A deal in another currency (CRM-42) gives its prices at today's rate (IST).
    const dealCurrency = (await client.query(`SELECT currency, crm_rate_on(currency, (now() AT TIME ZONE 'Asia/Kolkata')::date)::text AS rate FROM deals WHERE id = $1`, [data.deal_id])).rows[0];
    const converted = data.from_deal !== false && dealCurrency && dealCurrency.currency !== 'INR';
    if (data.from_deal !== false) {
      // Every product line of the deal comes across with its quantity, price, discount, tax and unit (CRM-09).
      const carried = await client.query(
        `WITH l AS (
           SELECT r.*, crm_to_inr(r.unit_price_in_paise, d.currency, (now() AT TIME ZONE 'Asia/Kolkata')::date) AS p, d.currency = 'INR' AS inr
             FROM record_products r JOIN deals d ON d.id = r.deal_id WHERE r.deal_id = $1)
         INSERT INTO invoice_line_items (invoice_id, product_id, description, quantity, unit_price_in_paise, gst_rate, discount_percent,
                                         discount_in_paise, line_total_in_paise, hsn_sac_code, unit, position)
         SELECT $2, product_id, left(name, 255), quantity, p, tax_rate, discount_percent,
                CASE WHEN inr THEN discount_in_paise ELSE round(round(quantity * p) * discount_percent / 100)::bigint END,
                CASE WHEN inr THEN line_total_in_paise ELSE (round(quantity * p) - round(round(quantity * p) * discount_percent / 100))::bigint END,
                hsn_sac_code, unit, position
           FROM l ORDER BY position, created_at`,
        [data.deal_id, id]
      );
      // A deal with no lines still gives one: its name and value.
      if (!carried.rowCount) {
        const deal = (await client.query(`SELECT name, crm_to_inr(value, currency, (now() AT TIME ZONE 'Asia/Kolkata')::date) AS value FROM deals WHERE id = $1`, [data.deal_id])).rows[0];
        await client.query(
          `INSERT INTO invoice_line_items (invoice_id, description, quantity, unit_price_in_paise, gst_rate, line_total_in_paise, position)
           VALUES ($1, $2, 1, $3, 18, $3, 0)`,
          [id, String(deal.name as string).slice(0, 255), Number(deal.value ?? 0)]
        );
      }
      await this.recalculate(client, tenantId, id);
    }
    await client.query(
      `INSERT INTO deal_activities (tenant_id, deal_id, activity_type, user_id, body) VALUES ($1, $2, 'activity', $3, $4)`,
      [tenantId, data.deal_id, userId ?? null, `${data.invoice_type === 'quote' ? 'Quote' : 'Invoice'} ${number} created${converted ? ` (prices in ₹ at 1 ${dealCurrency.currency} = ₹${Number(dealCurrency.rate)})` : ''}`]
    );
  }

  private async editable(client: PoolClient, invoiceId: string) {
    const inv = await lockDocument(client, invoiceId);
    if (!inv) throw new NotFoundException('Quote or invoice not found');
    if (inv.status === 'cancelled') throw new BadRequestException('This invoice is cancelled');
    if (inv.invoice_type === 'invoice' && Number(inv.paid_amount_in_paise) > 0) {
      throw new BadRequestException('An invoice with payments cannot be changed');
    }
    return inv;
  }

  /** Change the invoice header: the company of ours that issues it (it is then numbered in that company's series), customer, dates, place of supply, notes and terms. */
  async updateInvoice(tenantId: string, invoiceId: string, body: Record<string, unknown>, userId?: string) {
    const allowed = ['own_company_id', 'contact_id', 'detail_set_id', 'due_date', 'invoice_date', 'place_of_supply', 'notes', 'terms_conditions', 'custom'];
    const unknown = Object.keys(body ?? {}).filter((k) => !allowed.includes(k));
    if (unknown.length) throw new BadRequestException(`Unknown field(s): ${unknown.join(', ')}`);
    await this.db.transaction(async (client) => {
      const inv = await this.editable(client, invoiceId);
      const sets: string[] = [];
      const values: unknown[] = [invoiceId];
      const set = (col: string, v: unknown) => sets.push(`${col} = $${values.push(v)}`);
      if (body.own_company_id !== undefined) {
        const cur = (await client.query(`SELECT own_company_id, financial_year, terms_conditions, invoice_number FROM invoices WHERE id = $1`, [invoiceId])).rows[0];
        const to = (body.own_company_id as string | null) || null;
        if (to !== cur.own_company_id) {
          const [was, seller] = [await readSeller(client, cur.own_company_id), await pickSeller(client, to)];
          const number = await this.nextNumber(client, tenantId, cur.financial_year, inv.invoice_type as 'quote' | 'invoice', seller);
          set('own_company_id', seller.id);
          set('invoice_number', number);
          if (inv.status !== 'draft') sets.push(`former_numbers = former_numbers || $${values.push(cur.invoice_number)}::text`);
          // The usual terms of the company before are not this one's; terms somebody wrote stay.
          if (body.terms_conditions === undefined && (cur.terms_conditions ?? null) === (was.invoice_terms ?? null)) set('terms_conditions', seller.invoice_terms);
          for (const [field, a, b] of [['My company', was.name, seller.name], ['Number', cur.invoice_number, number]])
            await client.query(`INSERT INTO crm_history (tenant_id, invoice_id, kind, field, old_value, new_value, user_id) VALUES ($1, $2, 'field', $3, $4, $5, $6)`, [tenantId, invoiceId, field, a, b, userId ?? null]);
        }
      }
      if (body.contact_id !== undefined || body.detail_set_id !== undefined) {
        const was = (await client.query(`SELECT contact_id FROM invoices WHERE id = $1`, [invoiceId])).rows[0].contact_id as string | null;
        const contactId = body.contact_id === undefined ? was : (body.contact_id as string) || null;
        if (!contactId && body.detail_set_id !== undefined) throw new BadRequestException('Choose the customer before their details');
        // Another customer starts with their own default details; other details bill the same customer again.
        const bill = await this.billTo(client, contactId, cleanSetId(body.detail_set_id));
        set('contact_id', contactId);
        set('bill_to_set', bill?.set ?? null);
        set('bill_to_name', bill?.name ?? null);
        set('bill_to_address', bill?.address ?? null);
        set('bill_to_gstin', bill?.gstin ?? null);
        set('bill_to_details', bill?.details ?? null);
        set('bill_to_phone', bill?.phone ?? null);
        set('bill_to_email', bill?.email ?? null);
        if (body.place_of_supply === undefined && bill?.state) set('place_of_supply', bill.state);
      }
      if (body.custom !== undefined) {
        const cur = (await client.query(`SELECT invoice_type, custom FROM invoices WHERE id = $1`, [invoiceId])).rows[0];
        const r = await this.cf.clean({ tenantId, userId }, cur.invoice_type, body.custom, { existing: cur.custom, enforce: true, q: client });
        set('custom', JSON.stringify(r.custom));
      }
      const date = body.invoice_date !== undefined ? (cleanDate(body.invoice_date, 'Invoice date') ?? this.todayInIST()) : inv.invoice_date;
      if (body.invoice_date !== undefined) set('invoice_date', date);
      if (body.due_date !== undefined) {
        const last = cleanDate(body.due_date, 'Due date');
        checkLastDay(inv.invoice_type, date, last);
        set('due_date', last);
      } else if (date !== inv.invoice_date && inv.invoice_type === 'quote' && inv.status === 'draft' && inv.due_date && inv.due_date === (await this.usualValidity(client, tenantId, inv.invoice_date))) {
        // A draft still on the company's usual validity counts it from its new date (CRM-39); any other date was chosen, and stays.
        set('due_date', await this.usualValidity(client, tenantId, date));
      }
      if (body.place_of_supply !== undefined) set('place_of_supply', cleanState(body.place_of_supply));
      if (body.notes !== undefined) set('notes', typeof body.notes === 'string' ? body.notes.trim() || null : null);
      if (body.terms_conditions !== undefined) set('terms_conditions', typeof body.terms_conditions === 'string' ? body.terms_conditions.trim() || null : null);
      if (sets.length) await client.query(`UPDATE invoices SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, values);
      await this.recalculate(client, tenantId, invoiceId);
    }, { tenantId });
    return this.getInvoice(tenantId, invoiceId);
  }

  /**
   * Checks one item and adds it as the last line. Adding a product fills its description, price, GST rate, HSN/SAC and unit (CRM-09). A price
   * other than the catalogue's, and a line that is not in it, need the right to set prices on records (210). `copy`: automation copies a line as it is.
   */
  private async insertLine(client: PoolClient, invoiceId: string, data: NewLine, mayPrice: boolean, copy = false) {
    let product: { name: string; description: string | null; price_in_paise: number; gst_rate: string; hsn_sac_code: string | null; unit: string | null } | undefined;
    if (data?.product_id) {
      const find = () => client.query(`SELECT name, description, price_in_paise, gst_rate, hsn_sac_code, unit FROM products WHERE id = $1`, [data.product_id]);
      product = (await (copy ? withCompanyWide(client, find) : find())).rows[0];
      if (!product) throw new BadRequestException('That product does not exist');
    }
    const description = (data?.description?.trim() || product?.name || '').slice(0, 255);
    const quantity = Number(data?.quantity ?? 1);
    const unitPrice = data?.unit_price_in_paise ?? product?.price_in_paise;
    const gstRate = Number(data?.gst_rate ?? product?.gst_rate ?? 0);
    if (!description) throw new BadRequestException('Describe the item');
    if (!(quantity > 0) || quantity > 1e7) throw new BadRequestException('Quantity must be more than 0');
    if (!Number.isInteger(unitPrice) || (unitPrice as number) < 0) throw new BadRequestException('Price must be a whole number of paise, 0 or more');
    if (!mayPrice && (!product || Number(unitPrice) !== Number(product.price_in_paise))) {
      throw new ForbiddenException(product ? 'Your role does not let you change the price. The line takes the price of the catalogue.' : 'Your role does not let you set prices. Choose a product from the catalogue.');
    }
    if (![0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40].includes(gstRate)) throw new BadRequestException('GST rate must be a valid slab (0, 5, 12, 18, 28, 40…)');
    await client.query(
      `INSERT INTO invoice_line_items (invoice_id, product_id, description, quantity, unit_price_in_paise, gst_rate,
                                       line_total_in_paise, hsn_sac_code, unit, position)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9,
               COALESCE((SELECT max(position) + 1 FROM invoice_line_items WHERE invoice_id = $1), 0))`,
      [invoiceId, data?.product_id || null, description, quantity, unitPrice, gstRate, Math.round(quantity * (unitPrice as number)),
       (data?.hsn_sac_code ?? product?.hsn_sac_code ?? null) || null, (data?.unit ?? product?.unit ?? null) || null]
    );
  }

  /** Only the server passes `copy`: automation copying an existing line as it is. */
  async addLineItem(tenantId: string, invoiceId: string, data: NewLine, copy = false) {
    const mayPrice = copy || (await hasRight(this.db, { tenantId }, 'catalog_crm_price'));
    await this.db.transaction(async (client) => {
      await this.editable(client, invoiceId);
      await this.insertLine(client, invoiceId, data, mayPrice, copy);
      await this.recalculate(client, tenantId, invoiceId);
    }, { tenantId });
    return this.getInvoice(tenantId, invoiceId);
  }

  async updateLineItem(tenantId: string, invoiceId: string, itemId: string, data: { description?: string; quantity?: number; unit_price_in_paise?: number; gst_rate?: number }) {
    await this.db.transaction(async (client) => {
      await this.editable(client, invoiceId);
      const item = (await client.query(`SELECT * FROM invoice_line_items WHERE id = $1 AND invoice_id = $2`, [itemId, invoiceId])).rows[0];
      if (!item) throw new NotFoundException('Line not found');
      const q = data.quantity !== undefined ? Number(data.quantity) : Number(item.quantity);
      const p = data.unit_price_in_paise !== undefined ? data.unit_price_in_paise : Number(item.unit_price_in_paise);
      const g = data.gst_rate !== undefined ? Number(data.gst_rate) : Number(item.gst_rate);
      if (!(q > 0)) throw new BadRequestException('Quantity must be more than 0');
      if (!Number.isInteger(p) || p < 0) throw new BadRequestException('Price must be a whole number of paise');
      if (p !== Number(item.unit_price_in_paise)) await requireRightIn(client, 'catalog_crm_price', 'change the price on a record');
      if (![0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40].includes(g)) throw new BadRequestException('GST rate must be a valid slab');
      await client.query(
        `UPDATE invoice_line_items SET description = $3, quantity = $4, unit_price_in_paise = $5, gst_rate = $6, line_total_in_paise = $7, discount_in_paise = $8
         WHERE id = $1 AND invoice_id = $2`,
        // A line that came from a deal keeps its discount percent.
        (() => { const a = lineAmounts({ quantity: q, unit_price_in_paise: p, discount_percent: Number(item.discount_percent) }); return [itemId, invoiceId, data.description?.trim() || item.description, q, p, g, a.net, a.discount]; })()
      );
      await this.recalculate(client, tenantId, invoiceId);
    }, { tenantId });
    return this.getInvoice(tenantId, invoiceId);
  }

  async deleteLineItem(tenantId: string, invoiceId: string, itemId: string) {
    await this.db.transaction(async (client) => {
      await this.editable(client, invoiceId);
      const r = await client.query(`DELETE FROM invoice_line_items WHERE id = $1 AND invoice_id = $2 RETURNING id`, [itemId, invoiceId]);
      if (r.rows.length === 0) throw new NotFoundException('Line not found');
      await this.recalculate(client, tenantId, invoiceId);
    }, { tenantId });
    return this.getInvoice(tenantId, invoiceId);
  }

  async getLineItems(tenantId: string, invoiceId: string) {
    const result = await this.db.query(
      `SELECT id, product_id, description, quantity, unit_price_in_paise, gst_rate, line_total_in_paise, hsn_sac_code, unit, discount_percent, discount_in_paise
       FROM invoice_line_items WHERE invoice_id = $1 AND EXISTS (SELECT 1 FROM invoices WHERE id = $1) ORDER BY position, created_at`,
      [invoiceId],
      { tenantId }
    );
    return result.rows;
  }

  private async recalculate(client: PoolClient, tenantId: string, invoiceId: string) {
    const items = (await client.query(`SELECT line_total_in_paise, gst_rate FROM invoice_line_items WHERE invoice_id = $1`, [invoiceId])).rows;
    const doc = (await client.query(`SELECT place_of_supply, own_company_id FROM invoices WHERE id = $1`, [invoiceId])).rows[0];
    // CGST and SGST or IGST go by the state of the company that sells (CRM-11).
    const sellerState = (await readSeller(client, doc?.own_company_id ?? null)).state;
    // The same function the products on deals and leads use, so the totals agree to the paisa.
    const { subtotal, cgst, sgst, igst, tax } = documentTotals(items.map((i) => ({ net: Number(i.line_total_in_paise), tax_rate: Number(i.gst_rate) })), doc?.place_of_supply, sellerState);
    await client.query(
      `UPDATE invoices SET subtotal_in_paise = $1, cgst_amount_in_paise = $2, sgst_amount_in_paise = $3,
              igst_amount_in_paise = $4, total_tax_in_paise = $5, total_in_paise = $6,
              payment_status = CASE WHEN paid_amount_in_paise >= $6 AND $6 > 0 THEN 'paid'
                                    WHEN paid_amount_in_paise > 0 THEN 'partial' ELSE 'unpaid' END,
              updated_at = now()
       WHERE id = $7`,
      [subtotal, cgst, sgst, igst, tax, subtotal + tax, invoiceId]
    );
  }

  /** Kept for callers outside this service; recalculates in its own transaction. */
  async recalculateInvoiceTotals(tenantId: string, invoiceId: string) {
    await this.db.transaction((client) => this.recalculate(client, tenantId, invoiceId), { tenantId });
  }

  async getInvoice(tenantId: string, invoiceId: string) {
    const result = await this.db.query(
      `SELECT i.*, (SELECT MAX(p.paid_at) FROM invoice_payments p WHERE p.invoice_id = i.id) AS last_paid_at,
              d.name AS deal_name, ${STAGE_COLUMNS}
       FROM invoices i LEFT JOIN deals d ON d.id = i.deal_id LEFT JOIN document_stages ds ON ds.id = i.stage_id WHERE i.id = $1`,
      [invoiceId],
      { tenantId }
    );
    if (result.rows.length === 0) return null;
    const [lineItems, payments, company] = await Promise.all([
      this.getLineItems(tenantId, invoiceId),
      this.db.query(
        `SELECT id, amount_in_paise, payment_method, transaction_id, notes, paid_at FROM invoice_payments
         WHERE invoice_id = $1 ORDER BY paid_at`,
        [invoiceId],
        { tenantId }
      ),
      readSeller({ query: (sql, p) => this.db.query(sql, p as any[], { tenantId }) }, result.rows[0].own_company_id),
    ]);
    const inv = result.rows[0];
    return {
      ...inv,
      // Whether a quote already has an invoice that still stands: only then can it not be turned into one (CRM-39).
      has_invoice: inv.invoice_type === 'quote' && (await this.db.transaction((client) => hasInvoice(client, invoiceId), { tenantId })),
      place_of_supply_name: inv.place_of_supply ? GST_STATES[inv.place_of_supply] ?? null : null,
      line_items: lineItems,
      payments: payments.rows,
      seller: { ...company, state_name: company.state ? GST_STATES[company.state] ?? null : null },
    };
  }

  /**
   * Sets a document's status by name: "Mark as sent" and "Customer said no" in the editor, cancelling, and older API callers. The rules are
   * the ones for choosing the stage that stands for it (CRM-39), so both ways give the same answer. The stage follows through the database's
   * trigger, and with it the timeline and automation. Null when this person has no such document.
   */
  async updateInvoiceStatus(tenantId: string, invoiceId: string, status: string, userId?: string) {
    return this.db.transaction(async (client) => {
      const doc = await lockDocument(client, invoiceId);
      if (!doc) return null;
      const next = cleanStatus(doc.invoice_type, status);
      if (next !== doc.status) {
        await checkMove(client, doc, outcomeOf(next));
        await client.query(
          `UPDATE invoices SET status = $2::text, sent_at = CASE WHEN $2::text = 'sent' THEN COALESCE(sent_at, now()) ELSE sent_at END, updated_at = now() WHERE id = $1`,
          [invoiceId, next]
        );
        await this.checkRequired(client, { tenantId, userId }, invoiceId);
      }
      return (await client.query(`SELECT id, invoice_number, status, payment_status FROM invoices WHERE id = $1`, [invoiceId])).rows[0] as { id: string; invoice_number: string; status: string; payment_status: string };
    }, { tenantId, userId });
  }

  /**
   * Quote -> invoice: copies the customer and lines into a new numbered invoice. The quote's "valid until" is not the invoice's due date, so it is not copied.
   * One transaction with the quote row locked, so two clicks can't make two invoices.
   */
  async convertQuote(tenantId: string, quoteId: string, userId?: string) {
    const newId = await this.db.transaction(async (client) => {
      if (!(await lockDocument(client, quoteId))) throw new NotFoundException('Quote not found');
      const quote = (await client.query(`SELECT * FROM invoices WHERE id = $1`, [quoteId])).rows[0];
      if (quote.invoice_type !== 'quote') throw new BadRequestException('Only a quote can be turned into an invoice');
      const lines = (await client.query(`SELECT count(*)::int AS n FROM invoice_line_items WHERE invoice_id = $1`, [quoteId])).rows[0].n;
      if (!lines) throw new BadRequestException('Add items to the quote first');
      if (await hasInvoice(client, quoteId)) throw new BadRequestException('This quote already has an invoice');

      const carried = await this.cf.copy({ tenantId, userId }, 'quote', 'invoice', quote.custom ?? {}, { q: client });
      const id = await this.insertInvoice(client, tenantId, {
        custom: carried.custom,
        invoice_type: 'invoice',
        contact_id: quote.contact_id ?? undefined,
        // Billed as quoted: the default may have changed since. One of the other sets is copied from the quote below.
        detail_set_id: null,
        // The company that quoted also bills, whoever the default seller is now.
        own_company_id: quote.own_company_id,
        deal_id: quote.deal_id ?? undefined,
        from_deal: false,
        place_of_supply: quote.place_of_supply ?? undefined,
        notes: quote.notes ?? undefined,
        terms_conditions: quote.terms_conditions ?? undefined,
      }, userId, true);
      await client.query(
        `INSERT INTO invoice_line_items (invoice_id, product_id, description, quantity, unit_price_in_paise, gst_rate,
                                         line_total_in_paise, hsn_sac_code, unit, position, discount_percent, discount_in_paise)
         SELECT $2, product_id, description, quantity, unit_price_in_paise, gst_rate, line_total_in_paise, hsn_sac_code, unit, position, discount_percent, discount_in_paise
         FROM invoice_line_items WHERE invoice_id = $1`,
        [quoteId, id]
      );
      // A quote billed straight to a company has no contact to take the customer from, and a set of details may be gone since: the invoice takes what the quote shows.
      if (!quote.contact_id || quote.bill_to_set) {
        await client.query(
          `UPDATE invoices SET bill_to_name = $2, bill_to_address = $3, bill_to_gstin = $4, bill_to_phone = $5, bill_to_email = $6, bill_to_details = $7, bill_to_set = $8 WHERE id = $1`,
          [id, quote.bill_to_name, quote.bill_to_address, quote.bill_to_gstin, quote.bill_to_phone, quote.bill_to_email, quote.bill_to_details, quote.bill_to_set]
        );
      }
      await client.query(`UPDATE invoices SET source_quote_id = $1 WHERE id = $2`, [quoteId, id]);
      await client.query(`UPDATE invoices SET status = 'accepted', updated_at = now() WHERE id = $1`, [quoteId]);
      await this.recalculate(client, tenantId, id);
      return id;
    }, { tenantId });
    return this.getInvoice(tenantId, newId);
  }

  /**
   * Quotes can be deleted. Invoices are cancelled instead, so the numbering stays
   * consecutive (CRM-11).
   */
  async removeInvoice(tenantId: string, invoiceId: string, userId?: string) {
    const inv = (await this.db.query(`SELECT invoice_type, paid_amount_in_paise FROM invoices WHERE id = $1`, [invoiceId], { tenantId })).rows[0];
    if (!inv) throw new NotFoundException('Not found');
    if (inv.invoice_type === 'quote') {
      // A quote goes to the recycle bin for 30 days (CRM-29); its number stays reserved until it is purged.
      const moved = await this.db.transaction((client) => moveToBin(client, 'invoices', [invoiceId], userId, "AND invoice_type = 'quote'"), { tenantId, userId });
      if (moved.length === 0) throw new ForbiddenException('You can see this quote but your role does not let you delete it.');
      return { deleted: true };
    }
    if (Number(inv.paid_amount_in_paise) > 0) throw new BadRequestException('An invoice with payments cannot be cancelled');
    // The same rules as choosing "Cancelled" for it, and a clear no when the person can see the invoice but not change it.
    await this.updateInvoiceStatus(tenantId, invoiceId, 'cancelled', userId);
    return { cancelled: true };
  }

  async recordPayment(
    tenantId: string,
    invoiceId: string,
    data: { amount_in_paise: number; payment_method?: string; transaction_id?: string; paid_at?: string; notes?: string }
  ) {
    const amount = data?.amount_in_paise;
    if (!Number.isInteger(amount) || amount <= 0) {
      throw new BadRequestException('amount_in_paise must be a positive whole number');
    }
    const methods = ['upi', 'cash', 'bank_transfer', 'cheque', 'card', 'net_banking', 'nach', 'other'];
    if (data.payment_method && !methods.includes(data.payment_method)) {
      throw new BadRequestException(`payment_method must be one of: ${methods.join(', ')}`);
    }
    const paidAt = cleanDate(data.paid_at, 'Payment date');

    return this.db.transaction(async (client) => {
      // Lock the invoice row so two payments at once cannot both read the old total.
      if (!(await lockDocument(client, invoiceId))) throw new NotFoundException('Invoice not found');
      const inv = (await client.query(`SELECT total_in_paise, paid_amount_in_paise, invoice_type, status FROM invoices WHERE id = $1`, [invoiceId])).rows[0];
      if (inv.invoice_type !== 'invoice') throw new BadRequestException('Payments are recorded on invoices, not quotes');
      if (inv.status === 'cancelled') throw new BadRequestException('This invoice is cancelled');
      const newPaid = Number(inv.paid_amount_in_paise) + amount;
      if (newPaid > Number(inv.total_in_paise)) {
        throw new BadRequestException(`That is more than the ${formatMoney(Number(inv.total_in_paise) - Number(inv.paid_amount_in_paise))} still due`);
      }

      await client.query(
        `INSERT INTO invoice_payments (invoice_id, amount_in_paise, payment_method, transaction_id, notes, paid_at)
         VALUES ($1, $2, $3, $4, $5, COALESCE($6::date::timestamptz, now()))`,
        [invoiceId, amount, data.payment_method || null, data.transaction_id?.trim() || null, data.notes?.trim() || null, paidAt]
      );
      const paymentStatus = newPaid >= Number(inv.total_in_paise) ? 'paid' : 'partial';
      const result = await client.query(
        `UPDATE invoices
         SET paid_amount_in_paise = $1, payment_status = $2::text,
             status = CASE WHEN $2::text = 'paid' THEN 'paid' ELSE status END, updated_at = now()
         WHERE id = $3
         RETURNING paid_amount_in_paise, payment_status`,
        [newPaid, paymentStatus, invoiceId]
      );
      return result.rows[0];
    }, { tenantId });
  }
}
