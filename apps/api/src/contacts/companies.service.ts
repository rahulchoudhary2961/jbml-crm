import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { cleanPan, cleanStateCode, parseGstin } from '../common/gst.js';
import { CustomFieldsService } from '../custom-fields/custom-fields.service.js';
import { moveToBin } from '../common/recycle.js';
import { canEditSql, refuseEdit, requireCan } from '../common/access.js';
import { bulkRecords } from '../common/bulk.js';
import { cleanPoints, type Point } from '../common/contact-points.js';
import { canSee } from '../custom-fields/custom-fields.service.js';
import { cleanCompanyQuery, companyOrder, companyWhere } from './contact-query.js';
import { cleanDetailSets, type DetailSet } from '../common/detail-sets.js';
import { cleanDetails } from '../crm-lists/detail-templates.service.js';
import { companyMatches, serviceReach } from './duplicates.js';

const COLUMNS = `id, name, gstin, pan, state_code, website, industry, employee_count, phone, email, phones, emails,
                 billing_address, shipping_address, company_type, company_size, custom, owner_id, visible_to_all, include_in_export, detail_template_id, details, detail_sets, created_at`;
const EDITABLE = ['include_in_export', 'name', 'gstin', 'pan', 'state_code', 'website', 'industry', 'employee_count', 'phone', 'email', 'phones', 'emails', 'billing_address', 'shipping_address', 'company_type', 'company_size'];

type CompanyInput = Partial<{
  name: string;
  gstin: string;
  pan: string;
  state_code: string;
  website: string;
  industry: string;
  employee_count: number;
  /** The primary phone and email. Sent alone, they replace the first entry of the lists below. */
  phone: string;
  email: string;
  /** Every phone and email, the primary one first (CRM-28). */
  phones: Point[] | string[] | null;
  emails: Point[] | string[] | null;
  billing_address: string;
  shipping_address: string;
  /** Values from the company's dropdown lists (CRM-27). */
  company_type: string;
  company_size: string;
  /** Left out of exports when false (CRM-34). */
  include_in_export: boolean;
  /** Custom field values by field code (ADM-13). */
  custom: Record<string, unknown>;
  /** Which legal details this client has, and their values (CRM-08). */
  detail_template_id: string | null;
  details: Record<string, string> | null;
  /** Further sets of legal details, for example another state's GSTIN. */
  detail_sets: Partial<DetailSet>[] | null;
}>;

/** A company's numbers can be landlines, toll-free numbers or abroad, so any number goes; words without one are a mistake. */
function cleanPhones(input: unknown): Point[] {
  const list = cleanPoints(input, 'phone', false);
  if (list.some((p) => p.value.replace(/\D/g, '').length < 3)) throw new BadRequestException('Enter a phone number, for example 022 2345 6789 or 98111 00055');
  return list;
}

/** Checks the fields and fills the state from the GSTIN (CRM-08). */
export function cleanCompany(data: CompanyInput, partial: boolean): Record<string, unknown> {
  const unknown = Object.keys(data ?? {}).filter((k) => !EDITABLE.includes(k));
  if (unknown.length) throw new BadRequestException(`Unknown field(s): ${unknown.join(', ')}`);
  const out: Record<string, unknown> = {};
  if (!partial || data.name !== undefined) {
    const name = String(data.name ?? '').trim();
    if (!name) throw new BadRequestException('Company name is required');
    out.name = name.slice(0, 200);
  }
  if (data.gstin !== undefined) {
    const { gstin, state } = parseGstin(data.gstin);
    out.gstin = gstin;
    if (state) out.state_code = state;
    if (gstin && data.pan === undefined) out.pan = gstin.slice(2, 12); // PAN is inside the GSTIN
  }
  if (data.state_code !== undefined && out.state_code === undefined) out.state_code = cleanStateCode(data.state_code);
  if (data.pan !== undefined) out.pan = cleanPan(data.pan);
  for (const k of ['website', 'industry', 'billing_address', 'shipping_address', 'company_type', 'company_size'] as const) {
    if (data[k] !== undefined) out[k] = String(data[k] ?? '').trim() || null;
  }
  // The lists win over the single phone and email; the database keeps the two in step (130_company_points.sql).
  if (data.phones !== undefined) out.phones = JSON.stringify(cleanPhones(data.phones));
  else if (data.phone !== undefined) out.phone = cleanPhones([String(data.phone ?? '')])[0]?.value ?? null;
  if (data.emails !== undefined) out.emails = JSON.stringify(cleanPoints(data.emails, 'email', true));
  else if (data.email !== undefined) out.email = cleanPoints([String(data.email ?? '')], 'email', true)[0]?.value ?? null;
  if (data.include_in_export !== undefined) {
    if (typeof data.include_in_export !== 'boolean') throw new BadRequestException('Include in export must be yes or no');
    out.include_in_export = data.include_in_export;
  }
  if (data.employee_count !== undefined) {
    const n = data.employee_count === null || (data.employee_count as unknown) === '' ? null : Number(data.employee_count);
    if (n !== null && (!Number.isInteger(n) || n < 0)) throw new BadRequestException('Employees must be a whole number');
    out.employee_count = n;
  }
  return out;
}

@Injectable()
export class CompaniesService {
  private cf: CustomFieldsService;

  constructor(private db: DatabaseService, cf?: CustomFieldsService) {
    this.cf = cf ?? new CustomFieldsService(db);
  }

  /** The company list (CRM-34): one filtered, sorted page with the real total, how many companies exist before filters, and their people counts. */
  async list(ctx: { tenantId: string; userId: string }, raw: Record<string, unknown>, paging: { skip?: number; take?: number ; max?: number } = {}) {
    const defs = (await this.cf.defs(ctx.tenantId, 'company')).filter((d) => canSee(d, ctx.userId));
    const q = cleanCompanyQuery(raw, defs);
    // Pages of up to 200 for the screen; the export (CRM-34) asks for bigger ones so a long file takes few queries.
    const take = Math.min(Math.max(paging.take ?? 50, 1), paging.max ?? 200);
    const skip = Math.max(paging.skip ?? 0, 0);
    const params: unknown[] = [];
    const where = companyWhere(q, params, defs);
    const from = `companies c LEFT JOIN (SELECT id, lower(COALESCE(full_name, email)) AS owner_sort FROM tenant_members()) om ON om.id = c.owner_id`;
    const cols = COLUMNS.split(',').map((x) => `c.${x.trim()}`).join(', ');
    const rows = await this.db.query(
      `SELECT ${cols}, (SELECT count(*)::int FROM contacts p WHERE p.company_id = c.id) AS contact_count, ${canEditSql('companies', 'c')} AS can_edit, count(*) OVER ()::int AS full_count
         FROM ${from} WHERE ${where} ORDER BY ${companyOrder(q, defs)} LIMIT ${take} OFFSET ${skip}`,
      params,
      ctx
    );
    let total: number = rows.rows[0]?.full_count ?? 0;
    if (rows.rows.length === 0 && skip > 0) {
      const p2: unknown[] = [];
      total = (await this.db.query(`SELECT count(*)::int AS n FROM ${from} WHERE ${companyWhere(q, p2, defs)}`, p2, ctx)).rows[0].n;
    }
    const all = (await this.db.query(`SELECT count(*)::int AS n FROM companies`, [], ctx)).rows[0].n as number;
    return { companies: rows.rows.map(({ full_count: _c, ...c }) => c), total, all_count: all };
  }

  async idsMatching(ctx: { tenantId: string; userId: string }, filter: Record<string, unknown>): Promise<string[]> {
    const defs = (await this.cf.defs(ctx.tenantId, 'company')).filter((d) => canSee(d, ctx.userId));
    const params: unknown[] = [];
    const r = await this.db.query(`SELECT c.id FROM companies c WHERE ${companyWhere(cleanCompanyQuery(filter, defs), params, defs)} LIMIT 5001`, params, ctx);
    return r.rows.map((x) => x.id as string);
  }

  /** Hand over or delete the ticked companies, or every one a filter matches. */
  async bulk(ctx: { tenantId: string; userId: string }, body: { ids?: unknown; filter?: Record<string, unknown>; action?: string; owner_id?: string | null; visible_to_all?: unknown; user_ids?: unknown; mode?: 'add' | 'remove' | 'replace' }) {
    return bulkRecords(this.db, ctx, 'companies', body, (f) => this.idsMatching(ctx, f));
  }

  async getCompanies(tenantId: string, { skip = 0, take = 1000 } = {}) {
    const result = await this.db.query(
      `SELECT ${COLUMNS.split(',').map((c) => `c.${c.trim()}`).join(', ')},
              (SELECT count(*)::int FROM contacts p WHERE p.company_id = c.id) AS contact_count
       FROM companies c ORDER BY c.name LIMIT $1 OFFSET $2`,
      [Math.min(take, 5000), skip],
      { tenantId }
    );
    const countResult = await this.db.query(`SELECT COUNT(*) as count FROM companies`, [], { tenantId });
    return { companies: result.rows, total: parseInt(countResult.rows[0].count) };
  }

  async createCompany(tenantId: string, data: CompanyInput, userId?: string) {
    await requireCan(this.db, { tenantId, userId }, 'company', 'add');
    const { custom, detail_template_id, details, detail_sets, ...rest } = data ?? {};
    const fields = cleanCompany(rest, false);
    const legal = await cleanDetails(this.db, tenantId, 'company', { detail_template_id, details });
    if (legal) Object.assign(fields, { detail_template_id: legal.detail_template_id, details: JSON.stringify(legal.details) });
    if (detail_sets) fields.detail_sets = JSON.stringify(await cleanDetailSets(this.db, tenantId, detail_sets));
    fields.custom = JSON.stringify((await this.cf.clean({ tenantId, userId }, 'company', custom, { enforce: true })).custom);
    const keys = Object.keys(fields);
    const result = await this.db.query(
      `INSERT INTO companies (tenant_id, ${keys.join(', ')})
       VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(', ')})
       RETURNING ${COLUMNS}`,
      [tenantId, ...keys.map((k) => fields[k])],
      { tenantId }
    );
    const company = result.rows[0];
    const values = (list: Point[]) => list.map((p) => p.value);
    const duplicates = await this.getDuplicates(tenantId, { name: company.name, gstin: company.gstin, phones: values(company.phones), emails: values(company.emails) }, company.id);
    return { ...company, duplicates };
  }

  /**
   * Companies with the same GSTIN, the same name (case ignored), or one of these numbers or emails. The whole company is checked, as for
   * leads: one the person may not see comes back as hidden, with nothing but its owner.
   */
  async getDuplicates(tenantId: string, q: { name?: string | null; gstin?: string | null; phones?: string[]; emails?: string[] }, excludeId?: string): Promise<any[]> {
    const { ids, hidden } = await companyMatches(serviceReach(this.db, tenantId), q, excludeId);
    const seen = ids.length ? (await this.db.query(`SELECT ${COLUMNS} FROM companies WHERE id = ANY($1::uuid[]) ORDER BY array_position($1::uuid[], id)`, [ids], { tenantId })).rows : [];
    return [...seen, ...hidden.map((h) => ({ ...h, name: 'A company you cannot see', gstin: null, phone: null, email: null }))];
  }

  /** A company's people, deals (its own and its people's) and their invoices. */
  async getRelated(tenantId: string, companyId: string) {
    const company = await this.getCompany(tenantId, companyId);
    if (!company) return null;
    const [contacts, deals, invoices, leads, tasks] = await Promise.all([
      this.db.query(
        `SELECT id, first_name, last_name, crm_person_name(first_name, last_name, salutation) AS display_name, title, email, COALESCE(phone, phone_normalized) AS phone, is_primary
         FROM contacts WHERE company_id = $1 ORDER BY is_primary DESC, first_name LIMIT 200`,
        [companyId],
        { tenantId }
      ),
      this.db.query(
        `SELECT d.id, d.name, d.value, d.status, d.expected_close_date, s.name AS stage_name, d.updated_at
         FROM deals d LEFT JOIN contacts c ON c.id = d.contact_id LEFT JOIN pipeline_stages s ON s.id = d.stage_id
         WHERE COALESCE(d.company_id, c.company_id) = $1
         ORDER BY (d.status = 'open') DESC, d.updated_at DESC LIMIT 100`,
        [companyId],
        { tenantId }
      ),
      this.db.query(
        `SELECT i.id, i.invoice_number, i.invoice_type, i.status, i.total_in_paise, i.payment_status, i.created_at
         FROM invoices i JOIN contacts c ON c.id = i.contact_id
         WHERE c.company_id = $1 ORDER BY i.created_at DESC LIMIT 100`,
        [companyId],
        { tenantId }
      ),
      // Leads that name this company as their client, and its open to-dos (the Tasks module's, linked to it).
      this.db.query(`SELECT id, name, status, created_at FROM leads WHERE company_id = $1 ORDER BY created_at DESC LIMIT 50`, [companyId], { tenantId }),
      this.db.query(`SELECT id, number, title, status, deadline FROM tasks WHERE related_type = 'company' AND related_id = $1 ORDER BY created_at DESC LIMIT 50`, [companyId], { tenantId }),
    ]);
    return { company, contacts: contacts.rows, deals: deals.rows, invoices: invoices.rows, leads: leads.rows, tasks: tasks.rows };
  }

  async getCompany(tenantId: string, companyId: string) {
    const result = await this.db.query(`SELECT ${COLUMNS} FROM companies WHERE id = $1`, [companyId], { tenantId });
    return result.rows[0] || null;
  }

  async updateCompany(tenantId: string, companyId: string, data: CompanyInput, userId?: string) {
    const { custom, detail_template_id, details, detail_sets, ...rest } = data ?? {};
    const fields = cleanCompany(rest, true);
    if (detail_template_id !== undefined || details !== undefined) {
      const cur = (await this.db.query(`SELECT detail_template_id, details FROM companies WHERE id = $1`, [companyId], { tenantId })).rows[0];
      if (!cur) return null;
      const legal = (await cleanDetails(this.db, tenantId, 'company', { detail_template_id, details }, cur))!;
      Object.assign(fields, { detail_template_id: legal.detail_template_id, details: JSON.stringify(legal.details) });
    }
    if (detail_sets !== undefined) {
      const cur = (await this.db.query(`SELECT detail_sets FROM companies WHERE id = $1`, [companyId], { tenantId })).rows[0];
      if (!cur) return null;
      fields.detail_sets = JSON.stringify(await cleanDetailSets(this.db, tenantId, detail_sets, cur.detail_sets));
    }
    if (custom !== undefined) {
      const cur = (await this.db.query(`SELECT custom FROM companies WHERE id = $1`, [companyId], { tenantId })).rows[0];
      if (!cur) return null;
      fields.custom = JSON.stringify((await this.cf.clean({ tenantId, userId }, 'company', custom, { existing: cur.custom, enforce: true })).custom);
    }
    const keys = Object.keys(fields);
    if (keys.length === 0) return this.getCompany(tenantId, companyId);
    const result = await this.db.query(
      `UPDATE companies SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now()
       WHERE id = $1 RETURNING ${COLUMNS}`,
      [companyId, ...keys.map((k) => fields[k])],
      { tenantId }
    );
    if (!result.rows[0]) await refuseEdit({ query: (sql: string, p?: unknown[]) => this.db.query(sql, p as any[], { tenantId }) }, 'companies', companyId, 'company');
    return result.rows[0];
  }

  /** Deleting moves a company to the recycle bin for 30 days (CRM-29). */
  async deleteCompany(tenantId: string, companyId: string, userId?: string) {
    const moved = await this.db.transaction((client) => moveToBin(client, 'companies', [companyId], userId), { tenantId, userId });
    return moved.length > 0;
  }
}
