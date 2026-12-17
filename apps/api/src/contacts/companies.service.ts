import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { cleanPan, cleanStateCode, parseGstin } from '../common/gst.js';
import { CustomFieldsService } from '../custom-fields/custom-fields.service.js';
import { moveToBin } from '../common/recycle.js';
import { requireCan } from '../common/access.js';

const COLUMNS = `id, name, gstin, pan, state_code, website, industry, employee_count, phone,
                 billing_address, shipping_address, company_type, company_size, custom, owner_id, visible_to_all, created_at`;
const EDITABLE = ['name', 'gstin', 'pan', 'state_code', 'website', 'industry', 'employee_count', 'phone', 'billing_address', 'shipping_address', 'company_type', 'company_size'];

type CompanyInput = Partial<{
  name: string;
  gstin: string;
  pan: string;
  state_code: string;
  website: string;
  industry: string;
  employee_count: number;
  phone: string;
  billing_address: string;
  shipping_address: string;
  /** Values from the company's dropdown lists (CRM-27). */
  company_type: string;
  company_size: string;
  /** Custom field values by field code (ADM-13). */
  custom: Record<string, unknown>;
}>;

/** Checks the fields and fills the state from the GSTIN (CRM-08). */
function clean(data: CompanyInput, partial: boolean): Record<string, unknown> {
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
  for (const k of ['website', 'industry', 'phone', 'billing_address', 'shipping_address', 'company_type', 'company_size'] as const) {
    if (data[k] !== undefined) out[k] = String(data[k] ?? '').trim() || null;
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
    const { custom, ...rest } = data ?? {};
    const fields = clean(rest, false);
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
    const duplicates = await this.getDuplicates(tenantId, { name: company.name, gstin: company.gstin }, company.id);
    return { ...company, duplicates };
  }

  /** Companies with the same GSTIN or the same name (case ignored). */
  async getDuplicates(tenantId: string, q: { name?: string | null; gstin?: string | null }, excludeId?: string) {
    const name = (q.name ?? '').trim();
    const gstin = (q.gstin ?? '').trim().toUpperCase() || null;
    if (!name && !gstin) return [];
    const r = await this.db.query(
      `SELECT ${COLUMNS} FROM companies
       WHERE (($1::text IS NOT NULL AND gstin = $1) OR ($2::text <> '' AND lower(name) = lower($2)))
         AND ($3::uuid IS NULL OR id <> $3)
       ORDER BY created_at DESC LIMIT 10`,
      [gstin, name, excludeId ?? null],
      { tenantId }
    );
    return r.rows;
  }

  /** A company's people, deals (its own and its people's) and their invoices. */
  async getRelated(tenantId: string, companyId: string) {
    const company = await this.getCompany(tenantId, companyId);
    if (!company) return null;
    const [contacts, deals, invoices] = await Promise.all([
      this.db.query(
        `SELECT id, first_name, last_name, title, email, COALESCE(phone, phone_normalized) AS phone, is_primary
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
    ]);
    return { company, contacts: contacts.rows, deals: deals.rows, invoices: invoices.rows };
  }

  async getCompany(tenantId: string, companyId: string) {
    const result = await this.db.query(`SELECT ${COLUMNS} FROM companies WHERE id = $1`, [companyId], { tenantId });
    return result.rows[0] || null;
  }

  async updateCompany(tenantId: string, companyId: string, data: CompanyInput, userId?: string) {
    const { custom, ...rest } = data ?? {};
    const fields = clean(rest, true);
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
    return result.rows[0] || null;
  }

  /** Deleting moves a company to the recycle bin for 30 days (CRM-29). */
  async deleteCompany(tenantId: string, companyId: string, userId?: string) {
    const moved = await this.db.transaction((client) => moveToBin(client, 'companies', [companyId], userId), { tenantId, userId });
    return moved.length > 0;
  }
}
