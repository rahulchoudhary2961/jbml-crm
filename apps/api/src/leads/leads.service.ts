import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

@Injectable()
export class LeadsService {
  constructor(private db: DatabaseService) {}

  async createLead(
    tenantId: string,
    data: { name: string; email?: string; phone?: string; source?: string }
  ) {
    const result = await this.db.query(
      `INSERT INTO leads (tenant_id, name, email, phone, source, status)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, tenant_id, name, email, phone, source, status, created_at`,
      [tenantId, data.name, data.email, data.phone, data.source, 'new'],
      { tenantId }
    );

    return result.rows[0];
  }

  async getLeads(tenantId: string, { skip = 0, take = 50 } = {}) {
    const result = await this.db.query(
      `SELECT id, tenant_id, name, email, phone, source, status, created_at
       FROM leads
       ORDER BY created_at DESC
       LIMIT $1 OFFSET $2`,
      [take, skip],
      { tenantId }
    );

    // Also get count
    const countResult = await this.db.query(
      `SELECT COUNT(*) as count FROM leads`,
      [],
      { tenantId }
    );

    return {
      leads: result.rows,
      total: parseInt(countResult.rows[0].count),
    };
  }

  async getLead(tenantId: string, leadId: string) {
    const result = await this.db.query(
      `SELECT id, tenant_id, name, email, phone, source, status, created_at
       FROM leads
       WHERE id = $1`,
      [leadId],
      { tenantId }
    );

    return result.rows[0] || null;
  }

  async updateLead(
    tenantId: string,
    leadId: string,
    data: Partial<{ name: string; email: string; phone: string; source: string; status: string }>
  ) {
    const fields = [];
    const values = [leadId];
    let paramCount = 2;

    if (data.name !== undefined) {
      fields.push(`name = $${paramCount++}`);
      values.push(data.name);
    }
    if (data.email !== undefined) {
      fields.push(`email = $${paramCount++}`);
      values.push(data.email);
    }
    if (data.phone !== undefined) {
      fields.push(`phone = $${paramCount++}`);
      values.push(data.phone);
    }
    if (data.source !== undefined) {
      fields.push(`source = $${paramCount++}`);
      values.push(data.source);
    }
    if (data.status !== undefined) {
      fields.push(`status = $${paramCount++}`);
      values.push(data.status);
    }

    if (fields.length === 0) {
      return this.getLead(tenantId, leadId);
    }

    const result = await this.db.query(
      `UPDATE leads
       SET ${fields.join(', ')}, updated_at = now()
       WHERE id = $1
       RETURNING id, tenant_id, name, email, phone, source, status, created_at, updated_at`,
      values,
      { tenantId }
    );

    return result.rows[0] || null;
  }

  async deleteLead(tenantId: string, leadId: string) {
    const result = await this.db.query(
      `DELETE FROM leads WHERE id = $1 RETURNING id`,
      [leadId],
      { tenantId }
    );

    return result.rows.length > 0;
  }
}
