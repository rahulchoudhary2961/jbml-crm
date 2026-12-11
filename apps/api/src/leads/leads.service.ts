import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { normalizeLowercase, normalizePhone } from '../common/db-helpers.js';
import { AssignmentRulesService } from '../assignment-rules/assignment-rules.service.js';

export const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'unqualified', 'converted'] as const;
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const LEAD_COLUMNS = `id, tenant_id, name, email, phone, source, status, gstin, owner_id, assigned_rule, notes,
                      created_at, updated_at`;

type LeadInput = {
  name?: string;
  email?: string;
  phone?: string;
  source?: string;
  gstin?: string;
  owner_id?: string;
  notes?: string;
};

function cleanGstin(gstin: unknown): string | null {
  if (gstin === undefined || gstin === null || gstin === '') return null;
  if (typeof gstin !== 'string') throw new BadRequestException('GSTIN must be text');
  const g = gstin.trim().toUpperCase();
  if (!GSTIN.test(g)) throw new BadRequestException('GSTIN must be 15 characters, like 27AAPFU0939F1ZV');
  return g;
}

function cleanStatus(status: unknown): string {
  if (typeof status !== 'string' || !(LEAD_STATUSES as readonly string[]).includes(status)) {
    throw new BadRequestException(`Status must be one of: ${LEAD_STATUSES.join(', ')}`);
  }
  return status;
}

@Injectable()
export class LeadsService {
  constructor(
    private db: DatabaseService,
    private rules: AssignmentRulesService
  ) {}

  private async assertActiveMember(tenantId: string, userId: string | null | undefined) {
    if (!userId) return;
    const r = await this.db.query(
      `SELECT 1 FROM tenant_members() WHERE id = $1 AND status = 'active'`,
      [userId],
      { tenantId }
    );
    if (r.rows.length === 0) throw new BadRequestException('The owner must be an active member of this company');
  }

  /** Leads that share a phone, email or GSTIN (CRM-01). */
  async getDuplicates(tenantId: string, phone?: string, email?: string, gstin?: string, excludeId?: string) {
    const phoneNorm = normalizePhone(phone);
    const emailLower = normalizeLowercase(email);
    const gst = gstin ? String(gstin).trim().toUpperCase() : null;

    const conditions: string[] = [];
    const params: unknown[] = [tenantId];
    if (phoneNorm) conditions.push(`phone_normalized = $${params.push(phoneNorm)}`);
    if (emailLower) conditions.push(`email_lower = $${params.push(emailLower)}`);
    if (gst) conditions.push(`gstin = $${params.push(gst)}`);
    if (conditions.length === 0) return [];

    const exclude = excludeId ? ` AND id <> $${params.push(excludeId)}` : '';
    const result = await this.db.query(
      `SELECT id, name, email, phone, source, status, owner_id, created_at
       FROM leads
       WHERE tenant_id = $1 AND (${conditions.join(' OR ')})${exclude}
       ORDER BY created_at DESC`,
      params,
      { tenantId }
    );
    return result.rows;
  }

  async createLead(tenantId: string, data: LeadInput, creatorId?: string) {
    const name = typeof data?.name === 'string' ? data.name.trim() : '';
    if (!name) throw new BadRequestException('Lead name is required');
    if (name.length > 200) throw new BadRequestException('Lead name is too long');
    const gstin = cleanGstin(data.gstin);
    await this.assertActiveMember(tenantId, data.owner_id);

    const result = await this.db.query(
      `INSERT INTO leads (tenant_id, name, email, phone, phone_normalized, email_lower,
                          source, gstin, owner_id, assigned_at, notes, status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $9::uuid IS NOT NULL THEN now() END, $10, 'new', now())
       RETURNING ${LEAD_COLUMNS}`,
      [
        tenantId,
        name,
        data.email?.trim() || null,
        data.phone?.trim() || null,
        normalizePhone(data.phone),
        normalizeLowercase(data.email),
        data.source?.trim() || null,
        gstin,
        data.owner_id || null,
        data.notes?.trim() || null,
      ],
      { tenantId }
    );
    let lead = result.rows[0];

    // Assignment rules give every new lead without an owner one at once (CRM-04).
    if (!lead.owner_id) {
      const assigned = await this.rules.assignLead(tenantId, lead.id, lead.source ?? undefined);
      if (assigned.assigned_to_user_id) {
        lead = (await this.getLead(tenantId, lead.id)) ?? lead;
      } else if (creatorId) {
        // No rule fits: a lead someone adds by hand is theirs.
        lead = (await this.updateLead(tenantId, lead.id, { owner_id: creatorId })) ?? lead;
      }
    }

    const duplicates = await this.getDuplicates(tenantId, data.phone, data.email, gstin ?? undefined, lead.id);
    return { ...lead, duplicates };
  }

  async getLeads(tenantId: string, { skip = 0, take = 1000 } = {}) {
    const result = await this.db.query(
      `SELECT ${LEAD_COLUMNS} FROM leads ORDER BY created_at DESC LIMIT $1 OFFSET $2`,
      [Math.min(Math.max(take, 1), 5000), Math.max(skip, 0)],
      { tenantId }
    );
    const countResult = await this.db.query(`SELECT COUNT(*) as count FROM leads`, [], { tenantId });
    return { leads: result.rows, total: parseInt(countResult.rows[0].count) };
  }

  async getLead(tenantId: string, leadId: string) {
    const result = await this.db.query(`SELECT ${LEAD_COLUMNS} FROM leads WHERE id = $1`, [leadId], { tenantId });
    return result.rows[0] || null;
  }

  async updateLead(tenantId: string, leadId: string, data: Partial<LeadInput & { status: string }>) {
    const allowed = ['name', 'email', 'phone', 'source', 'status', 'gstin', 'owner_id', 'notes'];
    const unknown = Object.keys(data ?? {}).filter((k) => !allowed.includes(k));
    if (unknown.length) throw new BadRequestException(`Unknown field(s): ${unknown.join(', ')}`);

    const fields: string[] = [];
    const values: unknown[] = [leadId];
    const set = (sql: string, value: unknown) => fields.push(sql.replace('?', `$${values.push(value)}`));

    if (data.name !== undefined) {
      if (!String(data.name).trim()) throw new BadRequestException('Lead name is required');
      set('name = ?', String(data.name).trim());
    }
    if (data.email !== undefined) {
      set('email = ?', data.email?.trim() || null);
      set('email_lower = ?', normalizeLowercase(data.email));
    }
    if (data.phone !== undefined) {
      set('phone = ?', data.phone?.trim() || null);
      set('phone_normalized = ?', normalizePhone(data.phone));
    }
    if (data.source !== undefined) set('source = ?', data.source?.trim() || null);
    if (data.notes !== undefined) set('notes = ?', data.notes?.trim() || null);
    if (data.gstin !== undefined) set('gstin = ?', cleanGstin(data.gstin));
    if (data.status !== undefined) {
      set('status = ?', cleanStatus(data.status));
      fields.push('status_updated_at = now()');
    }
    if (data.owner_id !== undefined) {
      await this.assertActiveMember(tenantId, data.owner_id);
      set('owner_id = ?', data.owner_id || null);
      fields.push('assigned_at = now()', 'assigned_rule = NULL');
    }

    if (fields.length === 0) return this.getLead(tenantId, leadId);
    const result = await this.db.query(
      `UPDATE leads SET ${fields.join(', ')}, updated_at = now() WHERE id = $1 RETURNING ${LEAD_COLUMNS}`,
      values,
      { tenantId }
    );
    return result.rows[0] || null;
  }

  async deleteLead(tenantId: string, leadId: string) {
    const result = await this.db.query(`DELETE FROM leads WHERE id = $1 RETURNING id`, [leadId], { tenantId });
    return result.rows.length > 0;
  }

  /** Bulk assign, change status or delete in one statement (CRM-03: 500 records in under 10 s). */
  async bulk(tenantId: string, body: { ids?: string[]; action?: string; owner_id?: string | null; status?: string }) {
    const ids = Array.isArray(body?.ids) ? [...new Set(body.ids.filter((x) => typeof x === 'string'))] : [];
    if (ids.length === 0) throw new BadRequestException('Select at least one lead');
    if (ids.length > 5000) throw new BadRequestException('Select at most 5,000 leads at a time');

    let result;
    switch (body.action) {
      case 'assign':
        await this.assertActiveMember(tenantId, body.owner_id);
        result = await this.db.query(
          `UPDATE leads SET owner_id = $2, assigned_at = now(), assigned_rule = NULL, updated_at = now()
           WHERE id = ANY($1::uuid[]) RETURNING id`,
          [ids, body.owner_id || null],
          { tenantId }
        );
        break;
      case 'status':
        result = await this.db.query(
          `UPDATE leads SET status = $2, status_updated_at = now(), updated_at = now()
           WHERE id = ANY($1::uuid[]) RETURNING id`,
          [ids, cleanStatus(body.status)],
          { tenantId }
        );
        break;
      case 'delete':
        result = await this.db.query(`DELETE FROM leads WHERE id = ANY($1::uuid[]) RETURNING id`, [ids], { tenantId });
        break;
      default:
        throw new BadRequestException('action must be assign, status or delete');
    }
    return { updated: result.rows.length };
  }

  /**
   * Import rows from an Excel/CSV sheet (CRM-01). Rows that match an existing lead
   * (phone, email or GSTIN) are skipped unless allowDuplicates is set.
   * One multi-row insert, so 5,000 rows finish well inside a minute.
   */
  async importLeads(
    tenantId: string,
    body: { rows?: LeadInput[]; allowDuplicates?: boolean; source?: string }
  ) {
    const rows = Array.isArray(body?.rows) ? body.rows : [];
    if (rows.length === 0) throw new BadRequestException('The file has no rows');
    if (rows.length > 5000) throw new BadRequestException('Import at most 5,000 rows at a time');

    const errors: { row: number; message: string }[] = [];
    const clean: { name: string; email: string | null; phone: string | null; pn: string | null; el: string | null; source: string | null; gstin: string | null; row: number }[] = [];
    rows.forEach((r, i) => {
      const name = String(r?.name ?? '').trim();
      if (!name) return errors.push({ row: i + 2, message: 'Name is empty' });
      let gstin: string | null = null;
      try {
        gstin = cleanGstin(r.gstin);
      } catch {
        return errors.push({ row: i + 2, message: 'GSTIN is not valid' });
      }
      clean.push({
        name: name.slice(0, 200),
        email: r.email ? String(r.email).trim() : null,
        phone: r.phone ? String(r.phone).trim() : null,
        pn: normalizePhone(r.phone ? String(r.phone) : undefined),
        el: normalizeLowercase(r.email ? String(r.email).trim() : undefined),
        source: (r.source ? String(r.source).trim() : body.source?.trim()) || 'Excel import',
        gstin,
        row: i + 2,
      });
    });

    return this.db.transaction(async (client) => {
      // Duplicates against existing leads and within the file itself.
      const existing = await client.query(
        `SELECT phone_normalized, email_lower, gstin FROM leads
         WHERE phone_normalized = ANY($1::text[]) OR email_lower = ANY($2::text[]) OR gstin = ANY($3::text[])`,
        [clean.map((c) => c.pn).filter(Boolean), clean.map((c) => c.el).filter(Boolean), clean.map((c) => c.gstin).filter(Boolean)]
      );
      const seen = new Set<string>();
      for (const e of existing.rows) {
        if (e.phone_normalized) seen.add(`p:${e.phone_normalized}`);
        if (e.email_lower) seen.add(`e:${e.email_lower}`);
        if (e.gstin) seen.add(`g:${e.gstin}`);
      }
      const toInsert: typeof clean = [];
      const duplicates: { row: number; name: string }[] = [];
      for (const c of clean) {
        const keys = [c.pn && `p:${c.pn}`, c.el && `e:${c.el}`, c.gstin && `g:${c.gstin}`].filter(Boolean) as string[];
        if (!body.allowDuplicates && keys.some((k) => seen.has(k))) {
          duplicates.push({ row: c.row, name: c.name });
          continue;
        }
        keys.forEach((k) => seen.add(k));
        toInsert.push(c);
      }

      let created = 0;
      if (toInsert.length > 0) {
        const r = await client.query(
          `INSERT INTO leads (tenant_id, name, email, phone, phone_normalized, email_lower, source, gstin, status)
           SELECT $1, n, e, p, pn, el, s, g, 'new'
           FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[])
                AS t(n, e, p, pn, el, s, g)
           RETURNING id, source`,
          [
            tenantId,
            toInsert.map((c) => c.name),
            toInsert.map((c) => c.email),
            toInsert.map((c) => c.phone),
            toInsert.map((c) => c.pn),
            toInsert.map((c) => c.el),
            toInsert.map((c) => c.source),
            toInsert.map((c) => c.gstin),
          ]
        );
        created = r.rows.length;
      }
      return { created, duplicates, errors };
    }, { tenantId }).then(async (res) => {
      // Give the new leads owners through the assignment rules (CRM-04).
      await this.rules.assignUnowned(tenantId);
      return res;
    });
  }
}
