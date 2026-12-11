import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { buildUpdate, normalizeLowercase, normalizePhone } from '../common/db-helpers.js';

@Injectable()
export class ContactsService {
  constructor(private db: DatabaseService) {}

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
        normalizePhone(data.phone),
        normalizeLowercase(data.email),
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
    const { phone, email, ...rest } = data ?? {};
    const update = buildUpdate(rest, [
      'company_id', 'first_name', 'last_name', 'title', 'department', 'billing_address',
      'shipping_address',
    ]);
    const fields = update.fields;
    const values: unknown[] = [contactId, ...update.values];
    let paramCount = values.length + 1;

    if (phone !== undefined) {
      fields.push(`phone_normalized = $${paramCount++}`);
      values.push(normalizePhone(phone));
    }
    if (email !== undefined) {
      fields.push(`email = $${paramCount++}`);
      values.push(email || null);
      fields.push(`email_lower = $${paramCount++}`);
      values.push(normalizeLowercase(email));
    }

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
