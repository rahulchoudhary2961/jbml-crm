import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

@Injectable()
export class ContactsService {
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

  async getContacts(tenantId: string, { companyId, skip = 0, take = 50 }: { companyId?: string; skip?: number; take?: number } = {}) {
    let query = `SELECT id, company_id, first_name, last_name, email, phone_normalized,
                        title, created_at FROM contacts WHERE tenant_id = $1`;
    const params: any[] = [tenantId];
    let paramCount = 2;

    if (companyId) {
      query += ` AND company_id = $${paramCount}`;
      params.push(companyId);
      paramCount++;
    }

    query += ` ORDER BY created_at DESC LIMIT $${paramCount} OFFSET $${paramCount + 1}`;
    params.push(take, skip);

    const result = await this.db.query(query, params, { tenantId });

    const countResult = await this.db.query(
      `SELECT COUNT(*) as count FROM contacts WHERE tenant_id = $1${companyId ? ` AND company_id = $2` : ''}`,
      companyId ? [tenantId, companyId] : [tenantId],
      { tenantId }
    );

    return {
      contacts: result.rows,
      total: parseInt(countResult.rows[0].count),
    };
  }

  async createContact(
    tenantId: string,
    data: {
      company_id?: string;
      first_name: string;
      last_name?: string;
      email?: string;
      phone?: string;
      title?: string;
      department?: string;
    }
  ) {
    const result = await this.db.query(
      `INSERT INTO contacts (
        tenant_id, company_id, first_name, last_name, email, phone_normalized,
        email_lower, title, department
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, company_id, first_name, last_name, email, phone_normalized,
                 title, created_at`,
      [
        tenantId,
        data.company_id || null,
        data.first_name,
        data.last_name || null,
        data.email || null,
        this.normalizePhone(data.phone),
        this.normalizeLowercase(data.email),
        data.title || null,
        data.department || null,
      ],
      { tenantId }
    );

    return result.rows[0];
  }

  async getContact(tenantId: string, contactId: string) {
    const result = await this.db.query(
      `SELECT id, company_id, first_name, last_name, email, phone_normalized,
              title, department, billing_address, shipping_address, created_at
       FROM contacts WHERE id = $1`,
      [contactId],
      { tenantId }
    );

    return result.rows[0] || null;
  }

  async updateContact(
    tenantId: string,
    contactId: string,
    data: Partial<{
      first_name: string;
      last_name: string;
      email: string;
      phone: string;
      title: string;
      department: string;
      billing_address: string;
      shipping_address: string;
    }>
  ) {
    const fields: any[] = [];
    const values: unknown[] = [contactId];
    let paramCount = 2;

    Object.entries(data).forEach(([key, value]) => {
      if (value !== undefined) {
        if (key === 'phone') {
          fields.push(`phone_normalized = $${paramCount++}`);
          values.push(this.normalizePhone(value));
        } else if (key === 'email') {
          fields.push(`email = $${paramCount++}`);
          values.push(value);
          fields.push(`email_lower = $${paramCount++}`);
          values.push(this.normalizeLowercase(value));
        } else {
          fields.push(`${key} = $${paramCount++}`);
          values.push(value);
        }
      }
    });

    if (fields.length === 0) {
      return this.getContact(tenantId, contactId);
    }

    const result = await this.db.query(
      `UPDATE contacts SET ${fields.join(', ')}, updated_at = now() WHERE id = $1
       RETURNING id, company_id, first_name, last_name, email, phone_normalized,
                 title, created_at`,
      values,
      { tenantId }
    );

    return result.rows[0] || null;
  }

  async deleteContact(tenantId: string, contactId: string) {
    const result = await this.db.query(
      `DELETE FROM contacts WHERE id = $1 RETURNING id`,
      [contactId],
      { tenantId }
    );

    return result.rows.length > 0;
  }
}
