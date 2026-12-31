import { BadRequestException, Injectable } from '@nestjs/common';
import { requireCan, type Entity } from '../common/access.js';
import { CompaniesService } from '../contacts/companies.service.js';
import { ContactsService } from '../contacts/contacts.service.js';
import { normalizePhone } from '../common/db-helpers.js';
import { canSee, CustomFieldsService } from '../custom-fields/custom-fields.service.js';
import { setCell, setColumns } from '../common/detail-sets.js';
import { KIND_COLUMN, detailColumns, readTemplates } from '../crm-lists/detail-templates.service.js';
import { DatabaseService } from '../database/database.service.js';
import { DealsService } from '../deals/deals.service.js';
import { InvoicesService } from '../invoices/invoices.service.js';
import { LeadsService } from '../leads/leads.service.js';
import { allPages, cleanFormat, customCell, exportFile, EXPORT_CAP, linkedNames, oneLine, peopleNames, type Cell, type Row } from './table.js';

type Ctx = { tenantId: string; userId: string };
export { EXPORT_CAP };
const PAGE = 2000;
export const EXPORT_KINDS = ['leads', 'deals', 'contacts', 'companies', 'quotes', 'invoices'] as const;
type Kind = (typeof EXPORT_KINDS)[number];

const PAY: Record<string, string> = { paid: 'Paid', partial: 'Partly paid', unpaid: 'Not paid' };
const capital = (s: unknown) => (typeof s === 'string' && s ? s[0].toUpperCase() + s.slice(1) : '');
/** A person's or company's numbers or addresses after the first one, which has its own column (CRM-28). */
const others = (points: unknown, show: (v: string) => string = (v) => v) => (Array.isArray(points) ? points.slice(1).map((p) => show(String(p?.value ?? ''))).filter(Boolean).join('; ') : '');
const phone = (v: string) => normalizePhone(v) ?? v;

/**
 * Server-side export (CRM-34). The same filters as each list, the person's own reach (row-level security applies to every query),
 * the "export" right checked here and not only on the button, and only the custom fields this person may see. Records marked "do not
 * include in export" are left out and counted. The file is Excel or CSV, made page by page up to a cap, and says when it was cut.
 */
@Injectable()
export class ExportsService {
  constructor(
    private db: DatabaseService,
    private cf: CustomFieldsService,
    private leads: LeadsService,
    private deals: DealsService,
    private contacts: ContactsService,
    private companies: CompaniesService,
    private invoices: InvoicesService
  ) {}

  /** The list's file. `query` is the list's own filters plus the `format`: xlsx, or csv when nothing is said. */
  async file(ctx: Ctx, kind: unknown, query: Record<string, unknown>) {
    if (typeof kind !== 'string' || !(EXPORT_KINDS as readonly string[]).includes(kind)) throw new BadRequestException(`kind must be one of: ${EXPORT_KINDS.join(', ')}`);
    const k = kind as Kind;
    const { skip: _s, take: _t, format: asked, ...f } = query;
    const format = cleanFormat(asked);
    const entity: Entity = ({ leads: 'lead', deals: 'deal', contacts: 'contact', companies: 'company', quotes: 'quote', invoices: 'invoice' } as const)[k];
    await requireCan(this.db, ctx, entity, 'export', `You do not have permission to export ${k}`);
    const defs = (await this.cf.defs(ctx.tenantId, entity)).filter((d) => canSee(d, ctx.userId));
    const people = await peopleNames(this.db, ctx);
    const who = (id: unknown) => people.get(String(id ?? '')) ?? '';
    const pages = (fetch: (skip: number) => Promise<{ rows: Row[]; total: number }>) => allPages(PAGE, fetch);

    let header: string[];
    let rows: Row[];
    let total: number;
    let cells: (r: Row) => Cell[];
    // Amounts in other currencies (CRM-42) are written in that currency's units, with its code beside them.
    const decimals = new Map<string, number>((await this.db.query(`SELECT code, decimals FROM crm_currencies`, [], ctx)).rows.map((r: Row) => [r.code, Number(r.decimals)]));
    const inCurrency = (minor: unknown, code: unknown): Cell => ({ amount: minor, currency: String(code ?? 'INR'), decimals: decimals.get(String(code ?? 'INR')) ?? 2 });
    const rupees = (paise: unknown): Cell => ({ amount: paise });
    const day = (v: unknown): Cell => ({ day: v });
    if (k === 'leads') {
      const stages = new Map<string, string>((await this.db.query(`SELECT code, name FROM lead_stages`, [], ctx)).rows.map((r: Row) => [r.code, r.name]));
      ({ rows, total } = await pages(async (skip) => {
        const r = await this.leads.list(ctx, f, { skip, take: PAGE, max: PAGE });
        return { rows: r.leads as Row[], total: r.total };
      }));
      header = ['Name', 'Company', 'Title', 'Email', 'Phone', 'Other emails', 'Other phones', 'Address', 'City', 'State code', 'Website', 'Source', 'Source description', 'Status', 'GSTIN', 'Expected value', 'Currency', 'Lost reason', 'Owner', 'Created', 'Added by', 'Changed by', 'UTM source', 'UTM medium', 'UTM campaign', 'UTM content', 'UTM term', 'Notes'];
      cells = (l) => [l.name, l.company_name, l.title, l.email, l.phone, others(l.emails), others(l.phones), l.address, l.city, l.state_code, l.website, l.source, l.source_description, stages.get(l.status) ?? l.status, l.gstin, inCurrency(l.expected_value, l.currency), l.currency ?? 'INR', l.lost_reason, who(l.owner_id), day(l.created_at), who(l.created_by), who(l.updated_by), l.utm_source, l.utm_medium, l.utm_campaign, l.utm_content, l.utm_term, l.notes];
    } else if (k === 'deals') {
      const finals = new Map((await this.db.query(`SELECT id, won_name, lost_name FROM pipelines`, [], ctx)).rows.map((r: Row) => [r.id as string, r] as const));
      const stages = new Map<string, string>((await this.db.query(`SELECT id, name FROM pipeline_stages`, [], ctx)).rows.map((r: Row) => [r.id, r.name]));
      ({ rows, total } = await pages(async (skip) => {
        const r = await this.deals.list(ctx, f, { skip, take: PAGE, max: PAGE });
        return { rows: r.deals as Row[], total: r.total };
      }));
      header = ['Deal', 'Company', 'Contact', 'Stage', 'Value (₹)', 'Currency', 'Value in currency', 'Win %', 'Owner', 'Expected close', 'Source', 'Status', 'Lost reason', 'Created'];
      cells = (d) => [d.name, d.company_name, d.contact_full_name, d.status === 'won' ? (finals.get(d.pipeline_id)?.won_name ?? 'Won') : d.status === 'lost' ? (d.lost_stage_name ?? finals.get(d.pipeline_id)?.lost_name ?? 'Lost') : stages.get(d.stage_id) ?? '', rupees(d.value_inr ?? d.value), d.currency ?? 'INR', inCurrency(d.value, d.currency), d.win_probability === null || d.win_probability === undefined ? '' : Number(d.win_probability), who(d.owner_id), day(d.expected_close_date), d.source, capital(d.status), d.lost_reason, day(d.created_at)];
    } else if (k === 'contacts') {
      ({ rows, total } = await pages(async (skip) => {
        const r = await this.contacts.list(ctx, f, { skip, take: PAGE, max: PAGE });
        return { rows: r.contacts as Row[], total: r.total };
      }));
      header = ['First name', 'Last name', 'Company', 'Title', 'Department', 'Email', 'Phone', 'Other emails', 'Other phones', 'Source', 'Owner', 'Created'];
      cells = (p) => [p.first_name, p.last_name, p.company_name, p.title, p.department, p.email, p.phone_normalized ?? p.phone, others(p.emails), others(p.phones, phone), p.source, who(p.owner_id), day(p.created_at)];
    } else if (k === 'companies') {
      ({ rows, total } = await pages(async (skip) => {
        const r = await this.companies.list(ctx, f, { skip, take: PAGE, max: PAGE });
        return { rows: r.companies as Row[], total: r.total };
      }));
      header = ['Company', 'GSTIN', 'PAN', 'State code', 'Industry', 'Type', 'Size', 'Email', 'Phone', 'Other emails', 'Other phones', 'Website', 'Billing address', 'People', 'Owner', 'Created'];
      cells = (c) => [c.name, c.gstin, c.pan, c.state_code, c.industry, c.company_type, c.company_size, c.email, c.phone, others(c.emails), others(c.phones, phone), c.website, oneLine(c.billing_address), Number(c.contact_count ?? 0), who(c.owner_id), day(c.created_at)];
    } else {
      ({ rows, total } = await pages(async (skip) => {
        const r = await this.invoices.list(ctx, { ...f, type: k === 'quotes' ? 'quote' : 'invoice' }, { skip, take: PAGE, max: PAGE });
        return { rows: r.invoices as Row[], total: r.total };
      }));
      // A quote has a date it is valid until and nothing to pay; an invoice has a due date and payments.
      const quote = k === 'quotes';
      // Who issued it, once there is more than one company of ours (CRM-11).
      const own = new Map<string | null, string>((await this.db.query(`SELECT id, name FROM own_companies UNION ALL SELECT NULL, name FROM tenants WHERE id = $1`, [ctx.tenantId], ctx)).rows.map((r: Row) => [r.id, r.name]));
      const several = own.size > 1;
      header = ['Number', 'Date', quote ? 'Valid until' : 'Due date', 'Customer', 'Taxable value (₹)', 'GST (₹)', 'Total (₹)', ...(quote ? [] : ['Paid (₹)']), 'Status', ...(quote ? [] : ['Payment']), 'Owner', ...(several ? ['My company'] : [])];
      cells = (i) => [i.invoice_number, day(i.invoice_date), day(i.due_date), i.bill_to_name, rupees(i.subtotal_in_paise), rupees(i.total_tax_in_paise), rupees(i.total_in_paise), ...(quote ? [] : [rupees(i.paid_amount_in_paise)]), capital(i.status), ...(quote ? [] : [PAY[i.payment_status] ?? i.payment_status]), who(i.owner_id), ...(several ? [own.get(i.own_company_id ?? null) ?? ''] : [])];
    }

    const kept = rows.filter((r) => r.include_in_export !== false);
    if (k === 'contacts' || k === 'companies') {
      // The legal details (CRM-08), only those that somebody has. Import knows these headings.
      const templates = await readTemplates({ query: (sql, p) => this.db.query(sql, p as any[], ctx) });
      const cols = detailColumns(templates, k === 'contacts' ? 'contact' : 'company').filter((c) => kept.some((r) => r.details?.[c.code]));
      const kinds = new Map(templates.map((t) => [t.id, t.name]));
      // Each further set has its own columns, numbered from 2, as the main details are the first.
      const most = Math.max(0, ...kept.map((r) => r.detail_sets?.length ?? 0));
      const parts = setColumns(templates);
      const sets = Array.from({ length: most }, (_, i) => parts.filter((c) => c.code === 'name' || kept.some((r) => r.detail_sets?.[i] && setCell(r.detail_sets[i], c.code, kinds))).map((c) => ({ ...c, i }))).flat();
      header = [...header, ...(cols.length ? [KIND_COLUMN, ...cols.map((c) => c.heading)] : []), ...sets.map((c) => `Details ${c.i + 2}: ${c.label}`)];
      const base = cells;
      cells = (r) => [...base(r), ...(cols.length ? [kinds.get(r.detail_template_id) ?? '', ...cols.map((c) => oneLine(r.details?.[c.code]))] : []), ...sets.map((c) => (r.detail_sets?.[c.i] ? oneLine(setCell(r.detail_sets[c.i], c.code, kinds)) : ''))];
    }
    const names = await linkedNames(this.db, ctx, defs, kept);
    const file = await exportFile(format, k, capital(k), [...header, ...defs.map((d) => d.label)], kept.map((r) => [...cells(r), ...defs.map((d) => customCell(d, r, people, names))]));
    return { ...file, rows: kept.length, matching: total, left_out: rows.length - kept.length, truncated: total > EXPORT_CAP };
  }

  /** The same file as CSV. */
  csv(ctx: Ctx, kind: unknown, filters: Record<string, unknown>) {
    return this.file(ctx, kind, { ...filters, format: 'csv' });
  }
}
