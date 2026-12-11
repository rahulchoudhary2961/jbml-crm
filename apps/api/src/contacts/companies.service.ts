import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { cleanPan, cleanStateCode, parseGstin } from '../common/gst.js';

const COLUMNS = `id, name, gstin, pan, state_code, website, industry, employee_count, phone,
                 billing_address, shipping_address, created_at`;
const EDITABLE = ['name', 'gstin', 'pan', 'state_code', 'website', 'industry', 'employee_count', 'phone', 'billing_address', 'shipping_address'];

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
  for (const k of ['website', 'industry', 'phone', 'billing_address', 'shipping_address'] as const) {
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
  constructor(private db: DatabaseService) {}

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

  async createCompany(tenantId: string, data: CompanyInput) {
    const fields = clean(data, false);
    const keys = Object.keys(fields);
    const result = await this.db.query(
      `INSERT INTO companies (tenant_id, ${keys.join(', ')})
       VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(', ')})
       RETURNING ${COLUMNS}`,
      [tenantId, ...keys.map((k) => fields[k])],
      { tenantId }
    );
    return result.rows[0];
  }

  async getCompany(tenantId: string, companyId: string) {
    const result = await this.db.query(`SELECT ${COLUMNS} FROM companies WHERE id = $1`, [companyId], { tenantId });
    return result.rows[0] || null;
  }

  async updateCompany(tenantId: string, companyId: string, data: CompanyInput) {
    const fields = clean(data, true);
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

  async deleteCompany(tenantId: string, companyId: string) {
    const result = await this.db.query(`DELETE FROM companies WHERE id = $1 RETURNING id`, [companyId], { tenantId });
    return result.rows.length > 0;
  }
}
