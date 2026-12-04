import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

@Injectable()
export class CompaniesService {
  constructor(private db: DatabaseService) {}

  async getCompanies(tenantId: string, { skip = 0, take = 50 } = {}) {
    const result = await this.db.query(
      `SELECT id, name, gstin, pan, website, industry, employee_count, created_at
       FROM companies WHERE tenant_id = $1 ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [tenantId, take, skip],
      { tenantId }
    );

    const countResult = await this.db.query(
      `SELECT COUNT(*) as count FROM companies WHERE tenant_id = $1`,
      [tenantId],
      { tenantId }
    );

    return {
      companies: result.rows,
      total: parseInt(countResult.rows[0].count),
    };
  }

  async createCompany(
    tenantId: string,
    data: {
      name: string;
      gstin?: string;
      pan?: string;
      website?: string;
      industry?: string;
      employee_count?: number;
    }
  ) {
    const result = await this.db.query(
      `INSERT INTO companies (tenant_id, name, gstin, pan, website, industry, employee_count)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, name, gstin, pan, website, industry, employee_count, created_at`,
      [
        tenantId,
        data.name,
        data.gstin || null,
        data.pan || null,
        data.website || null,
        data.industry || null,
        data.employee_count || null,
      ],
      { tenantId }
    );

    return result.rows[0];
  }

  async getCompany(tenantId: string, companyId: string) {
    const result = await this.db.query(
      `SELECT id, name, gstin, pan, website, industry, employee_count, created_at
       FROM companies WHERE id = $1`,
      [companyId],
      { tenantId }
    );

    return result.rows[0] || null;
  }

  async updateCompany(
    tenantId: string,
    companyId: string,
    data: Partial<{
      name: string;
      gstin: string;
      pan: string;
      website: string;
      industry: string;
      employee_count: number;
    }>
  ) {
    const fields: any[] = [];
    const values: unknown[] = [companyId];
    let paramCount = 2;

    Object.entries(data).forEach(([key, value]) => {
      if (value !== undefined) {
        fields.push(`${key} = $${paramCount++}`);
        values.push(value);
      }
    });

    if (fields.length === 0) {
      return this.getCompany(tenantId, companyId);
    }

    const result = await this.db.query(
      `UPDATE companies SET ${fields.join(', ')}, updated_at = now() WHERE id = $1
       RETURNING id, name, gstin, pan, website, industry, employee_count, created_at`,
      values,
      { tenantId }
    );

    return result.rows[0] || null;
  }

  async deleteCompany(tenantId: string, companyId: string) {
    const result = await this.db.query(
      `DELETE FROM companies WHERE id = $1 RETURNING id`,
      [companyId],
      { tenantId }
    );

    return result.rows.length > 0;
  }
}
