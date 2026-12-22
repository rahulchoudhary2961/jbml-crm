import { BadRequestException, Injectable } from '@nestjs/common';
import { requireCan, type Entity } from '../common/access.js';
import { CompaniesService } from '../contacts/companies.service.js';
import { ContactsService } from '../contacts/contacts.service.js';
import { canSee, CustomFieldsService, type FieldDef } from '../custom-fields/custom-fields.service.js';
import { DatabaseService } from '../database/database.service.js';
import { DealsService } from '../deals/deals.service.js';
import { InvoicesService } from '../invoices/invoices.service.js';
import { LeadsService } from '../leads/leads.service.js';
import { csvText, day, rupees } from './csv.js';

type Ctx = { tenantId: string; userId: string };
type Row = Record<string, any>;
/** Rows in one file. A bigger list is cut here and the file says so, so a long export never ties the server up. */
export const EXPORT_CAP = 20_000;
const PAGE = 2000;
export const EXPORT_KINDS = ['leads', 'deals', 'contacts', 'companies', 'quotes', 'invoices'] as const;
type Kind = (typeof EXPORT_KINDS)[number];

const address = (a: unknown) => (a && typeof a === 'object' ? Object.values(a as Record<string, unknown>).filter(Boolean).join(', ') : (a ?? ''));
const PAY: Record<string, string> = { paid: 'Paid', partial: 'Partly paid', unpaid: 'Not paid' };

/**
 * Server-side export (CRM-34). The same filters as each list, the person's own reach (row-level security applies to every query),
 * the "export" right checked here and not only on the button, and only the custom fields this person may see. Records marked "do not
 * include in export" are left out and counted. The file is made in pages of 200 up to a cap, and says when it was cut.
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

  private async names(ctx: Ctx) {
    const people = new Map<string, string>((await this.db.query(`SELECT id, COALESCE(full_name, email) AS name FROM tenant_members()`, [], ctx)).rows.map((r: Row) => [r.id, r.name]));
    return people;
  }

  /** Link-to-record field values as names, looked up in one query per kind of record (only what this person can see). */
  private async recordNames(ctx: Ctx, defs: FieldDef[], rows: Row[]) {
    const out = new Map<string, string>();
    const table = { contact: ['contacts', "first_name || COALESCE(' ' || last_name, '')"], company: ['companies', 'name'], deal: ['deals', 'name'], lead: ['leads', 'name'] } as const;
    for (const d of defs.filter((x) => x.type === 'record')) {
      const t = table[(d.config.target ?? 'contact') as keyof typeof table];
      const ids = [...new Set(rows.map((r) => r.custom?.[d.code]).filter((v) => typeof v === 'string'))] as string[];
      if (!t || !ids.length) continue;
      const r = await this.db.query(`SELECT id, ${t[1]} AS name FROM ${t[0]} WHERE id = ANY($1::uuid[])`, [ids], ctx);
      for (const x of r.rows) out.set(x.id, x.name);
    }
    return out;
  }

  private custom(d: FieldDef, row: Row, people: Map<string, string>, names: Map<string, string>): string {
    const v = row.custom?.[d.code];
    if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return '';
    switch (d.type) {
      case 'money':
        return rupees(v);
      case 'date':
      case 'datetime':
        return day(v);
      case 'boolean':
        return v ? 'Yes' : 'No';
      case 'list':
        return d.options.find((o) => o.code === v)?.label ?? '';
      case 'multilist':
        return (v as string[]).map((c) => d.options.find((o) => o.code === c)?.label).filter(Boolean).join(', ');
      case 'person':
        return people.get(String(v)) ?? '';
      case 'record':
        return names.get(String(v)) ?? '';
      case 'address':
        return String(address(v));
      default:
        return String(v);
    }
  }

  private async pages(fetch: (skip: number) => Promise<{ rows: Row[]; total: number }>) {
    const all: Row[] = [];
    let total = 0;
    for (let skip = 0; skip < EXPORT_CAP; skip += PAGE) {
      const r = await fetch(skip);
      total = r.total;
      all.push(...r.rows);
      if (all.length >= total || r.rows.length === 0) break;
    }
    return { rows: all.slice(0, EXPORT_CAP), total };
  }

  async csv(ctx: Ctx, kind: unknown, filters: Record<string, unknown>) {
    if (typeof kind !== 'string' || !(EXPORT_KINDS as readonly string[]).includes(kind)) throw new BadRequestException(`kind must be one of: ${EXPORT_KINDS.join(', ')}`);
    const k = kind as Kind;
    const { skip: _s, take: _t, ...f } = filters;
    const entity: Entity = ({ leads: 'lead', deals: 'deal', contacts: 'contact', companies: 'company', quotes: 'quote', invoices: 'invoice' } as const)[k];
    await requireCan(this.db, ctx, entity, 'export', `You do not have permission to export ${k}`);
    const cfEntity = k === 'quotes' ? 'quote' : k === 'invoices' ? 'invoice' : entity;
    const defs = (await this.cf.defs(ctx.tenantId, cfEntity as never)).filter((d) => canSee(d, ctx.userId));
    const people = await this.names(ctx);
    const who = (id: unknown) => people.get(String(id ?? '')) ?? '';

    let header: string[];
    let rows: Row[];
    let total: number;
    let cells: (r: Row) => unknown[];
    // Amounts in other currencies (CRM-42) are written in that currency's units, with its code beside them.
    const decimals = new Map<string, number>((await this.db.query(`SELECT code, decimals FROM crm_currencies`, [], ctx)).rows.map((r: Row) => [r.code, Number(r.decimals)]));
    const inCurrency = (minor: unknown, code: unknown) => (minor === null || minor === undefined || minor === '' ? '' : (Number(minor) / 10 ** (decimals.get(String(code ?? 'INR')) ?? 2)).toFixed(decimals.get(String(code ?? 'INR')) ?? 2));
    if (k === 'leads') {
      const stages = new Map<string, string>((await this.db.query(`SELECT code, name FROM lead_stages`, [], ctx)).rows.map((r: Row) => [r.code, r.name]));
      ({ rows, total } = await this.pages(async (skip) => {
        const r = await this.leads.list(ctx, f, { skip, take: PAGE, max: PAGE });
        return { rows: r.leads as Row[], total: r.total };
      }));
      header = ['Name', 'Company', 'Title', 'Email', 'Phone', 'Address', 'City', 'State code', 'Website', 'Source', 'Source description', 'Status', 'GSTIN', 'Expected value', 'Currency', 'Lost reason', 'Owner', 'Created', 'Added by', 'Changed by', 'UTM source', 'UTM medium', 'UTM campaign', 'UTM content', 'UTM term', 'Notes'];
      cells = (l) => [l.name, l.company_name, l.title, l.email, l.phone, l.address, l.city, l.state_code, l.website, l.source, l.source_description, stages.get(l.status) ?? l.status, l.gstin, inCurrency(l.expected_value, l.currency), l.currency ?? 'INR', l.lost_reason, who(l.owner_id), day(l.created_at), who(l.created_by), who(l.updated_by), l.utm_source, l.utm_medium, l.utm_campaign, l.utm_content, l.utm_term, l.notes];
    } else if (k === 'deals') {
      const stages = new Map<string, string>((await this.db.query(`SELECT id, name FROM pipeline_stages`, [], ctx)).rows.map((r: Row) => [r.id, r.name]));
      ({ rows, total } = await this.pages(async (skip) => {
        const r = await this.deals.list(ctx, f, { skip, take: PAGE, max: PAGE });
        return { rows: r.deals as Row[], total: r.total };
      }));
      header = ['Deal', 'Company', 'Contact', 'Stage', 'Value (₹)', 'Currency', 'Value in currency', 'Win %', 'Owner', 'Expected close', 'Source', 'Status', 'Lost reason', 'Created'];
      cells = (d) => [d.name, d.company_name, d.contact_name, stages.get(d.stage_id) ?? '', rupees(d.value_inr ?? d.value), d.currency ?? 'INR', inCurrency(d.value, d.currency), d.win_probability, who(d.owner_id), day(d.expected_close_date), d.source, d.status, d.lost_reason, day(d.created_at)];
    } else if (k === 'contacts') {
      ({ rows, total } = await this.pages(async (skip) => {
        const r = await this.contacts.list(ctx, f, { skip, take: PAGE, max: PAGE });
        return { rows: r.contacts as Row[], total: r.total };
      }));
      header = ['First name', 'Last name', 'Company', 'Title', 'Department', 'Email', 'Phone', 'Source', 'Owner', 'Created'];
      cells = (p) => [p.first_name, p.last_name, p.company_name, p.title, p.department, p.email, p.phone_normalized ?? p.phone, p.source, who(p.owner_id), day(p.created_at)];
    } else if (k === 'companies') {
      ({ rows, total } = await this.pages(async (skip) => {
        const r = await this.companies.list(ctx, f, { skip, take: PAGE, max: PAGE });
        return { rows: r.companies as Row[], total: r.total };
      }));
      header = ['Company', 'GSTIN', 'PAN', 'State code', 'Industry', 'Type', 'Size', 'Phone', 'Website', 'Billing address', 'People', 'Owner', 'Created'];
      cells = (c) => [c.name, c.gstin, c.pan, c.state_code, c.industry, c.company_type, c.company_size, c.phone, c.website, address(c.billing_address), c.contact_count, who(c.owner_id), day(c.created_at)];
    } else {
      ({ rows, total } = await this.pages(async (skip) => {
        const r = await this.invoices.list(ctx, { ...f, type: k === 'quotes' ? 'quote' : 'invoice' }, { skip, take: PAGE, max: PAGE });
        return { rows: r.invoices as Row[], total: r.total };
      }));
      header = ['Number', 'Date', 'Due date', 'Customer', 'Taxable value (₹)', 'GST (₹)', 'Total (₹)', 'Paid (₹)', 'Status', 'Payment', 'Owner'];
      cells = (i) => [i.invoice_number, day(i.invoice_date), day(i.due_date), i.bill_to_name, rupees(i.subtotal_in_paise), rupees(i.total_tax_in_paise), rupees(i.total_in_paise), rupees(i.paid_amount_in_paise), i.status, PAY[i.payment_status] ?? i.payment_status, who(i.owner_id)];
    }

    const kept = rows.filter((r) => r.include_in_export !== false);
    const names = await this.recordNames(ctx, defs, kept);
    const text = csvText([...header, ...defs.map((d) => d.label)], kept.map((r) => [...cells(r), ...defs.map((d) => this.custom(d, r, people, names))]));
    return { filename: `${k}-${new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)}.csv`, csv: text, rows: kept.length, matching: total, left_out: rows.length - kept.length, truncated: total > EXPORT_CAP };
  }
}
