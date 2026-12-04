import { Injectable, ConflictException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

@Injectable()
export class LeadsService {
  constructor(private db: DatabaseService) {}

  private normalizePhone(phone?: string): string | null {
    if (!phone) return null;
    const cleaned = phone.replace(/\D/g, '');
    if (cleaned.length === 10) return `+91${cleaned}`;
    if (cleaned.length === 12 && cleaned.startsWith('91')) return `+${cleaned}`;
    return cleaned.length === 12 ? `+${cleaned}` : null;
  }

  private normalizeLowercase(value?: string): string | null {
    return value ? value.toLowerCase() : null;
  }

  async checkDuplicates(
    tenantId: string,
    phone?: string,
    email?: string,
    gstin?: string
  ): Promise<{ has_duplicates: boolean; duplicate_ids: string[] }> {
    const phoneNorm = this.normalizePhone(phone);
    const emailLower = this.normalizeLowercase(email);

    const conditions = [];
    const params: any[] = [tenantId];
    let paramCount = 2;

    if (phoneNorm) {
      conditions.push(`(phone_normalized = $${paramCount})`);
      params.push(phoneNorm);
      paramCount++;
    }
    if (emailLower) {
      conditions.push(`(email_lower = $${paramCount})`);
      params.push(emailLower);
      paramCount++;
    }
    if (gstin) {
      conditions.push(`(gstin = $${paramCount})`);
      params.push(gstin);
      paramCount++;
    }

    if (conditions.length === 0) {
      return { has_duplicates: false, duplicate_ids: [] };
    }

    // Note: This method uses queryNoContext which won't apply RLS.
    // It should only be used for internal duplicate detection logic.
    // For client-side duplicate suggestions, use getDuplicates() instead.
    const result = await this.db.queryNoContext(
      `SELECT id FROM leads
       WHERE tenant_id = $1 AND (${conditions.join(' OR ')})`,
      params
    );

    return {
      has_duplicates: result.rows.length > 0,
      duplicate_ids: result.rows.map((r) => r.id),
    };
  }

  async getDuplicates(tenantId: string, phone?: string, email?: string, gstin?: string) {
    const phoneNorm = this.normalizePhone(phone);
    const emailLower = this.normalizeLowercase(email);

    const conditions = [];
    const params: any[] = [];
    let paramCount = 1;

    if (phoneNorm) {
      conditions.push(`phone_normalized = $${paramCount++}`);
      params.push(phoneNorm);
    }
    if (emailLower) {
      conditions.push(`email_lower = $${paramCount++}`);
      params.push(emailLower);
    }
    if (gstin) {
      conditions.push(`gstin = $${paramCount++}`);
      params.push(gstin);
    }

    if (conditions.length === 0) {
      return [];
    }

    const result = await this.db.query(
      `SELECT id, name, email, phone, source, status, created_at
       FROM leads
       WHERE tenant_id = $1 AND (${conditions.join(' OR ')})
       ORDER BY created_at DESC`,
      [tenantId, ...params],
      { tenantId }
    );

    return result.rows;
  }

  async createLead(
    tenantId: string,
    data: {
      name: string;
      email?: string;
      phone?: string;
      source?: string;
      gstin?: string;
      owner_id?: string;
    }
  ) {
    const phoneNorm = this.normalizePhone(data.phone);
    const emailLower = this.normalizeLowercase(data.email);

    const result = await this.db.query(
      `INSERT INTO leads (
        tenant_id, name, email, phone, phone_normalized, email_lower,
        source, gstin, owner_id, status, created_at
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
       RETURNING id, tenant_id, name, email, phone, source, status,
                 gstin, owner_id, created_at`,
      [
        tenantId,
        data.name,
        data.email,
        data.phone,
        phoneNorm,
        emailLower,
        data.source || null,
        data.gstin || null,
        data.owner_id || null,
        'new',
      ],
      { tenantId }
    );

    return result.rows[0];
  }

  async getLeads(tenantId: string, { skip = 0, take = 50 } = {}) {
    const result = await this.db.query(
      `SELECT id, tenant_id, name, email, phone, source, status,
              gstin, owner_id, created_at, updated_at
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
      `SELECT id, tenant_id, name, email, phone, source, status,
              gstin, owner_id, created_at, updated_at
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
    data: Partial<{
      name: string;
      email: string;
      phone: string;
      source: string;
      status: string;
      gstin: string;
      owner_id: string;
    }>
  ) {
    const fields = [];
    const values: unknown[] = [leadId];
    let paramCount = 2;

    if (data.name !== undefined) {
      fields.push(`name = $${paramCount++}`);
      values.push(data.name);
    }
    if (data.email !== undefined) {
      fields.push(`email = $${paramCount++}`);
      values.push(data.email);
      fields.push(`email_lower = $${paramCount++}`);
      values.push(this.normalizeLowercase(data.email));
    }
    if (data.phone !== undefined) {
      fields.push(`phone = $${paramCount++}`);
      values.push(data.phone);
      fields.push(`phone_normalized = $${paramCount++}`);
      values.push(this.normalizePhone(data.phone));
    }
    if (data.source !== undefined) {
      fields.push(`source = $${paramCount++}`);
      values.push(data.source);
    }
    if (data.status !== undefined) {
      fields.push(`status = $${paramCount++}`);
      values.push(data.status);
      fields.push(`status_updated_at = now()`);
    }
    if (data.gstin !== undefined) {
      fields.push(`gstin = $${paramCount++}`);
      values.push(data.gstin);
    }
    if (data.owner_id !== undefined) {
      fields.push(`owner_id = $${paramCount++}`);
      values.push(data.owner_id);
      fields.push(`assigned_at = now()`);
    }

    if (fields.length === 0) {
      return this.getLead(tenantId, leadId);
    }

    const result = await this.db.query(
      `UPDATE leads
       SET ${fields.join(', ')}, updated_at = now()
       WHERE id = $1
       RETURNING id, tenant_id, name, email, phone, source, status,
                 gstin, owner_id, created_at, updated_at`,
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
