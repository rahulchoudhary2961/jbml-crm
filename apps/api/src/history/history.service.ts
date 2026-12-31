import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { lockInScope } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';

type Ctx = { tenantId: string; userId: string };

/** The records whose timelines live in crm_history (leads and deals keep their own). */
export const HISTORY_PARENTS = {
  contact: { col: 'contact_id', table: 'contacts' },
  company: { col: 'company_id', table: 'companies' },
  invoice: { col: 'invoice_id', table: 'invoices' },
  // An item of a company's own record type (CRM-47).
  item: { col: 'item_id', table: 'crm_items' },
} as const;
export type HistoryParent = keyof typeof HISTORY_PARENTS;
export const LOGGED = ['note', 'call', 'meeting', 'email', 'whatsapp'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE = 50;
/** A contact's company is stored as its id and named here, under the reader's own reach: a company they cannot see is not named. */
export const LINKED = (col: string) =>
  `CASE WHEN h.field = 'Company' AND h.${col} ~ '^[0-9a-f-]{36}$'
        THEN COALESCE((SELECT c.name FROM companies c WHERE c.id = h.${col}::uuid), 'a company you cannot see')
        WHEN h.field IN ('Link added', 'Link removed') AND h.${col} ~ '^(contact|company|deal|item):[0-9a-f-]{36}$'
        THEN COALESCE(CASE split_part(h.${col}, ':', 1)
               WHEN 'contact' THEN (SELECT 'Contact: ' || crm_person_name(c.first_name, c.last_name, c.salutation) FROM contacts c WHERE c.id = split_part(h.${col}, ':', 2)::uuid)
               WHEN 'company' THEN (SELECT 'Company: ' || c.name FROM companies c WHERE c.id = split_part(h.${col}, ':', 2)::uuid)
               WHEN 'deal' THEN (SELECT 'Deal: ' || d.name FROM deals d WHERE d.id = split_part(h.${col}, ':', 2)::uuid)
               ELSE (SELECT t.name || ': ' || i.title FROM crm_items i JOIN crm_record_types t ON t.id = i.record_type_id WHERE i.id = split_part(h.${col}, ':', 2)::uuid) END,
             'a record you cannot see')
        ELSE h.${col} END`;

/**
 * The timeline of a contact, company, quote or invoice (CRM-34): what changed and who did it, notes, and logged calls,
 * meetings and messages, newest first, paged by a (time, id) cursor. Visibility follows the record: a line is readable
 * exactly when its parent is (row-level security), so a person who cannot see the contact gets "not found".
 */
@Injectable()
export class HistoryService {
  constructor(private db: DatabaseService) {}

  private parent(type: unknown) {
    if (typeof type !== 'string' || !(type in HISTORY_PARENTS)) throw new BadRequestException(`type must be one of: ${Object.keys(HISTORY_PARENTS).join(', ')}`);
    return HISTORY_PARENTS[type as HistoryParent];
  }

  async list(ctx: Ctx, type: unknown, recordId: unknown, cursor?: unknown) {
    const p = this.parent(type);
    if (typeof recordId !== 'string' || !UUID.test(recordId)) throw new BadRequestException('id must be a record id');
    let at: string | null = null;
    let after: string | null = null;
    if (cursor !== undefined && cursor !== '') {
      const m = typeof cursor === 'string' ? /^(.+)\|([0-9a-f-]{36})$/i.exec(cursor) : null;
      if (!m || Number.isNaN(Date.parse(m[1]))) throw new BadRequestException('cursor is not valid');
      [at, after] = [m[1], m[2]];
    }
    return this.db.transaction(async (client) => {
      if ((await client.query(`SELECT 1 FROM ${p.table} WHERE id = $1`, [recordId])).rows.length === 0) throw new NotFoundException('Record not found');
      const r = await client.query(
        `SELECT h.id, h.kind, h.field, ${LINKED('old_value')} AS old_value, ${LINKED('new_value')} AS new_value, h.body, h.user_id, COALESCE(u.full_name, u.email) AS user_name,
                to_char(h.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at, h.created_at,
                (SELECT COALESCE(o.full_name, o.email) FROM tenant_members() o WHERE h.kind = 'owner_change' AND o.id::text = h.old_value) AS old_owner,
                (SELECT COALESCE(o.full_name, o.email) FROM tenant_members() o WHERE h.kind = 'owner_change' AND o.id::text = h.new_value) AS new_owner
           FROM crm_history h LEFT JOIN tenant_members() u ON u.id = h.user_id
          WHERE h.${p.col} = $1 AND ($2::timestamptz IS NULL OR (h.created_at, h.id) < ($2::timestamptz, $3::uuid))
          ORDER BY h.created_at DESC, h.id DESC LIMIT ${PAGE + 1}`,
        [recordId, at, after]
      );
      const rows = r.rows.slice(0, PAGE);
      const last = rows[rows.length - 1];
      return {
        lines: rows.map(({ cursor_at: _c, ...x }) => x),
        next: r.rows.length > PAGE && last ? `${last.cursor_at}|${last.id}` : null,
      };
    }, ctx);
  }

  /** A note or a logged call, meeting, email or WhatsApp message. Needs the right to change the record. */
  async add(ctx: Ctx, type: unknown, recordId: unknown, body: { type?: unknown; body?: unknown }) {
    const p = this.parent(type);
    if (typeof recordId !== 'string' || !UUID.test(recordId)) throw new BadRequestException('id must be a record id');
    const kind = body?.type ?? 'note';
    if (typeof kind !== 'string' || !(LOGGED as readonly string[]).includes(kind)) throw new BadRequestException(`type must be one of: ${LOGGED.join(', ')}`);
    const text = typeof body?.body === 'string' ? body.body.trim() : '';
    if (!text) throw new BadRequestException('Write something first');
    if (text.length > 5000) throw new BadRequestException('Keep it under 5,000 characters');
    await this.db.transaction(async (client) => {
      if ((await lockInScope(client, p.table, [recordId])).length === 0) {
        if ((await client.query(`SELECT 1 FROM ${p.table} WHERE id = $1`, [recordId])).rows.length) throw new ForbiddenException('You can see this record but not change it, so you cannot add to its timeline.');
        throw new NotFoundException('Record not found');
      }
      await client.query(`INSERT INTO crm_history (tenant_id, ${p.col}, kind, body, user_id) VALUES ($1, $2, $3, $4, $5)`, [ctx.tenantId, recordId, kind, text, ctx.userId]);
    }, ctx);
    return this.list(ctx, type, recordId);
  }
}
