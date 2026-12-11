import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { assertLinked, buildUpdate, normalizeLowercase, normalizePhone } from '../common/db-helpers.js';

const COLUMNS = `p.id, p.company_id, p.first_name, p.last_name, p.email, p.phone_normalized, p.title,
                 p.department, p.billing_address, p.shipping_address, p.is_primary, p.created_at,
                 c.name AS company_name`;

type ContactInput = {
  company_id?: string | null;
  first_name?: string;
  last_name?: string;
  email?: string;
  phone?: string;
  title?: string;
  department?: string;
  billing_address?: string;
  shipping_address?: string;
};

function checkEmail(email: unknown) {
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email as string).trim())) {
    throw new BadRequestException('Enter a valid email address');
  }
}
function checkPhone(phone: unknown) {
  if (phone && !normalizePhone(String(phone as string))) {
    throw new BadRequestException('Enter a 10-digit Indian phone number');
  }
}

@Injectable()
export class ContactsService {
  constructor(private db: DatabaseService) {}

  async getContacts(tenantId: string, { companyId, skip = 0, take = 1000 }: { companyId?: string; skip?: number; take?: number } = {}) {
    const params: unknown[] = [Math.min(take, 5000), skip];
    const where = companyId ? `WHERE p.company_id = $${params.push(companyId)}` : '';
    const result = await this.db.query(
      `SELECT ${COLUMNS} FROM contacts p LEFT JOIN companies c ON c.id = p.company_id
       ${where} ORDER BY p.first_name, p.last_name LIMIT $1 OFFSET $2`,
      params,
      { tenantId }
    );
    const countResult = await this.db.query(
      `SELECT COUNT(*) as count FROM contacts${companyId ? ' WHERE company_id = $1' : ''}`,
      companyId ? [companyId] : [],
      { tenantId }
    );
    return { contacts: result.rows, total: parseInt(countResult.rows[0].count) };
  }

  async createContact(tenantId: string, data: ContactInput) {
    const first = String(data?.first_name ?? '').trim();
    if (!first) throw new BadRequestException('First name is required');
    checkEmail(data.email);
    checkPhone(data.phone);
    await assertLinked(this.db, tenantId, 'companies', data.company_id, 'company');
    const result = await this.db.query(
      `INSERT INTO contacts (tenant_id, company_id, first_name, last_name, email, phone_normalized,
                             email_lower, title, department, billing_address, shipping_address)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING id`,
      [
        tenantId,
        data.company_id || null,
        first,
        data.last_name?.trim() || null,
        data.email?.trim() || null,
        normalizePhone(data.phone),
        normalizeLowercase(data.email),
        data.title?.trim() || null,
        data.department?.trim() || null,
        data.billing_address?.trim() || null,
        data.shipping_address?.trim() || null,
      ],
      { tenantId }
    );
    return this.getContact(tenantId, result.rows[0].id);
  }

  async getContact(tenantId: string, contactId: string) {
    const result = await this.db.query(
      `SELECT ${COLUMNS} FROM contacts p LEFT JOIN companies c ON c.id = p.company_id WHERE p.id = $1`,
      [contactId],
      { tenantId }
    );
    return result.rows[0] || null;
  }

  async updateContact(tenantId: string, contactId: string, data: ContactInput) {
    const { phone, email, ...rest } = data ?? {};
    const update = buildUpdate(rest, [
      'company_id', 'first_name', 'last_name', 'title', 'department', 'billing_address', 'shipping_address',
    ]);
    if (rest.first_name !== undefined && !String(rest.first_name).trim()) {
      throw new BadRequestException('First name is required');
    }
    if (rest.company_id !== undefined) {
      await assertLinked(this.db, tenantId, 'companies', rest.company_id, 'company');
      const i = update.fields.findIndex((f) => f.startsWith('company_id '));
      if (i >= 0) update.values[i] = rest.company_id || null;
    }
    const fields = update.fields;
    const values: unknown[] = [contactId, ...update.values];
    if (phone !== undefined) {
      checkPhone(phone);
      fields.push(`phone_normalized = $${values.push(normalizePhone(phone))}`);
    }
    if (email !== undefined) {
      checkEmail(email);
      fields.push(`email = $${values.push(email?.trim() || null)}`);
      fields.push(`email_lower = $${values.push(normalizeLowercase(email))}`);
    }
    if (fields.length === 0) return this.getContact(tenantId, contactId);
    const result = await this.db.query(
      `UPDATE contacts SET ${fields.join(', ')}, updated_at = now() WHERE id = $1 RETURNING id`,
      values,
      { tenantId }
    );
    return result.rows[0] ? this.getContact(tenantId, contactId) : null;
  }

  async deleteContact(tenantId: string, contactId: string) {
    const result = await this.db.query(`DELETE FROM contacts WHERE id = $1 RETURNING id`, [contactId], { tenantId });
    return result.rows.length > 0;
  }

  /**
   * Import people from a sheet. A "company" column links to an existing company
   * with that name, or creates it.
   */
  async importContacts(
    tenantId: string,
    body: { rows?: { name?: string; first_name?: string; last_name?: string; email?: string; phone?: string; title?: string; company?: string }[] }
  ) {
    const rows = Array.isArray(body?.rows) ? body.rows : [];
    if (rows.length === 0) throw new BadRequestException('The file has no rows');
    if (rows.length > 5000) throw new BadRequestException('Import at most 5,000 rows at a time');
    const errors: { row: number; message: string }[] = [];

    return this.db.transaction(async (client) => {
      const companies = new Map<string, string>(
        (await client.query(`SELECT id, lower(name) AS name FROM companies`)).rows.map((r) => [r.name as string, r.id as string])
      );
      let created = 0;
      let companiesCreated = 0;
      for (const [i, r] of rows.entries()) {
        let first = String(r.first_name ?? '').trim();
        let last = String(r.last_name ?? '').trim();
        if (!first && r.name) [first, last] = [String(r.name).trim().split(/\s+/)[0], String(r.name).trim().split(/\s+/).slice(1).join(' ')];
        if (!first) {
          errors.push({ row: i + 2, message: 'Name is empty' });
          continue;
        }
        if (r.phone && !normalizePhone(String(r.phone))) {
          errors.push({ row: i + 2, message: 'Phone is not a 10-digit number' });
          continue;
        }
        let companyId: string | null = null;
        const companyName = String(r.company ?? '').trim();
        if (companyName) {
          companyId = companies.get(companyName.toLowerCase()) ?? null;
          if (!companyId) {
            companyId = (
              await client.query(`INSERT INTO companies (tenant_id, name) VALUES ($1, $2) RETURNING id`, [tenantId, companyName.slice(0, 200)])
            ).rows[0].id as string;
            companies.set(companyName.toLowerCase(), companyId);
            companiesCreated++;
          }
        }
        await client.query(
          `INSERT INTO contacts (tenant_id, company_id, first_name, last_name, email, phone_normalized, email_lower, title)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            tenantId,
            companyId,
            first.slice(0, 100),
            last || null,
            r.email ? String(r.email).trim() : null,
            normalizePhone(r.phone ? String(r.phone) : undefined),
            normalizeLowercase(r.email ? String(r.email).trim() : undefined),
            r.title ? String(r.title).trim() : null,
          ]
        );
        created++;
      }
      return { created, companies_created: companiesCreated, errors };
    }, { tenantId });
  }
}
