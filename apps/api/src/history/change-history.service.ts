import { BadRequestException, Injectable } from '@nestjs/common';
import { requireRight } from '../common/access.js';
import { showDeleted } from '../common/recycle.js';
import { DatabaseService } from '../database/database.service.js';
import { LINKED } from './history.service.js';

type Ctx = { tenantId: string; userId: string };
export const CHANGE_KINDS = ['lead', 'deal', 'contact', 'company', 'quote', 'invoice', 'item'] as const;
type Kind = (typeof CHANGE_KINDS)[number];

const PAGE = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Conversations and to-dos are on each record's own timeline; this page is about changes to the records. */
const NOT_CHANGES = `('note', 'call', 'meeting', 'email', 'whatsapp', 'activity', 'enquiry')`;

const day = (v: unknown, what: string): string | null => {
  if (v === undefined || v === null || v === '') return null;
  const at = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : null;
  if (!at || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== v) throw new BadRequestException(`${what} must be a day such as 2026-04-01`);
  return v as string;
};

/**
 * The full change history (ADM-05, Settings): who changed what and when, over every kind of record, newest first. For people with the
 * right "See the full change history", and only about records their roles let them see: each line is joined to its record, which row
 * security then hides or shows. Records in the recycle bin are included, because who deleted something is what people come here for.
 */
@Injectable()
export class ChangeHistoryService {
  constructor(private db: DatabaseService) {}

  async list(ctx: Ctx, q: { person?: unknown; kind?: unknown; from?: unknown; to?: unknown; cursor?: unknown } = {}) {
    await requireRight(this.db, ctx, 'history', 'see the full change history');
    const kind = q.kind === undefined || q.kind === '' ? null : (q.kind as Kind);
    if (kind !== null && !CHANGE_KINDS.includes(kind)) throw new BadRequestException(`kind must be one of: ${CHANGE_KINDS.join(', ')}`);
    // "system": changes nobody made by hand, such as a web form's or a timer's.
    const person = q.person === undefined || q.person === '' ? null : q.person;
    if (person !== null && person !== 'system' && (typeof person !== 'string' || !UUID.test(person))) throw new BadRequestException('person must be someone from the team');
    const from = day(q.from, 'From');
    const to = day(q.to, 'To');
    if (from && to && from > to) throw new BadRequestException('The first day must not be after the last day');
    let at: string | null = null;
    let after: string | null = null;
    if (q.cursor !== undefined && q.cursor !== '') {
      const m = typeof q.cursor === 'string' ? /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z)\|(.+)$/.exec(q.cursor) : null;
      if (!m || !UUID.test(m[2]) || Number.isNaN(Date.parse(m[1]))) throw new BadRequestException('cursor is not valid');
      [at, after] = [m[1], m[2]];
    }

    const params: unknown[] = [];
    const p = (v: unknown) => `$${params.push(v)}`;
    /** The filters for one source of lines; each source is read newest first and only as far as one page needs. */
    const page = (time: string, id: string, user: string) => {
      const w: string[] = [];
      if (person === 'system') w.push(`${user} IS NULL`);
      else if (person) w.push(`${user} = ${p(person)}::uuid`);
      // Days are days in India.
      if (from) w.push(`${time} >= (${p(from)}::date::timestamp AT TIME ZONE 'Asia/Kolkata')`);
      if (to) w.push(`${time} < ((${p(to)}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`);
      if (at) w.push(`(${time}, ${id}) < (${p(at)}::timestamptz, ${p(after)}::uuid)`);
      return `${w.length ? `AND ${w.join(' AND ')} ` : ''}ORDER BY ${time} DESC, ${id} DESC LIMIT ${PAGE + 1}`;
    };
    const sources: string[] = [];
    const wants = (...k: Kind[]) => kind === null || k.includes(kind);
    const none = 'NULL::text';
    for (const [k, table, lines, col] of [['lead', 'leads', 'lead_activities', 'lead_id'], ['deal', 'deals', 'deal_activities', 'deal_id']] as const) {
      if (!wants(k)) continue;
      sources.push(
        `SELECT h.id, '${k}' AS type, r.id AS record_id, r.name::text AS record, r.deleted_at IS NOT NULL AS in_bin, NULL::uuid AS record_type_id, h.activity_type::text AS kind, ${none} AS field,
                h.old_value::text AS old_value, h.new_value::text AS new_value, ${k === 'lead' ? 'h.body' : 'h.body::text'} AS body, h.user_id, h.created_at, ${k === 'deal' ? 'r.currency::text' : none} AS currency
           FROM ${lines} h JOIN ${table} r ON r.id = h.${col} WHERE h.activity_type NOT IN ${NOT_CHANGES} ${page('h.created_at', 'h.id', 'h.user_id')}`,
        // Leads and deals write no line of their own when they are deleted; the bin knows who did it and when.
        `SELECT r.id, '${k}', r.id, r.name::text, true, NULL::uuid, 'deleted', ${none}, ${none}, ${none}, ${none}, r.deleted_by, r.deleted_at, ${none}
           FROM ${table} r WHERE r.deleted_at IS NOT NULL ${page('r.deleted_at', 'r.id', 'r.deleted_by')}`
      );
    }
    if (wants('contact', 'company', 'quote', 'invoice', 'item')) {
      const only = kind === null ? '' : kind === 'quote' || kind === 'invoice' ? `AND i.invoice_type = '${kind}'` : `AND h.${kind}_id IS NOT NULL`;
      sources.push(
        `SELECT h.id, CASE WHEN h.contact_id IS NOT NULL THEN 'contact' WHEN h.company_id IS NOT NULL THEN 'company' WHEN h.item_id IS NOT NULL THEN 'item' ELSE i.invoice_type::text END,
                COALESCE(h.contact_id, h.company_id, h.invoice_id, h.item_id),
                CASE WHEN c.id IS NOT NULL THEN crm_person_name(c.first_name, c.last_name, c.salutation) ELSE COALESCE(co.name, i.invoice_number, it.title)::text END,
                COALESCE(c.deleted_at, co.deleted_at, i.deleted_at, it.deleted_at) IS NOT NULL, it.record_type_id, h.kind, h.field, h.old_value, h.new_value, h.body, h.user_id, h.created_at, ${none}
           FROM crm_history h
           LEFT JOIN contacts c ON c.id = h.contact_id LEFT JOIN companies co ON co.id = h.company_id
           LEFT JOIN invoices i ON i.id = h.invoice_id LEFT JOIN crm_items it ON it.id = h.item_id
          WHERE h.kind NOT IN ${NOT_CHANGES} AND COALESCE(c.id, co.id, i.id, it.id) IS NOT NULL ${only} ${page('h.created_at', 'h.id', 'h.user_id')}`
      );
    }
    return this.db.transaction(async (client) => {
      await showDeleted(client);
      const r = await client.query(
        `WITH page AS (SELECT * FROM (${sources.map((s) => `(${s})`).join(' UNION ALL ')}) x (id, type, record_id, record, in_bin, record_type_id, kind, field, old_value, new_value, body, user_id, created_at, currency) ORDER BY created_at DESC, id DESC LIMIT ${PAGE + 1})
         SELECT h.id, h.type, h.record_id, NULLIF(h.record, '') AS record, h.in_bin, h.record_type_id, t.name AS record_type, h.kind, h.field, h.body, h.user_id,
                COALESCE(u.full_name, u.email) AS user_name, h.created_at, h.currency,
                CASE WHEN h.type = 'lead' AND h.kind = 'status_change' THEN COALESCE((SELECT s.name FROM lead_stages s WHERE s.code = h.old_value), h.old_value)
                     WHEN h.kind = 'stage_change' THEN (SELECT s.name FROM pipeline_stages s WHERE s.id::text = h.old_value)
                     WHEN h.kind IN ('contact_change', 'company_change', 'copied') THEN NULL ELSE ${LINKED('old_value')} END AS old_value,
                CASE WHEN h.type = 'lead' AND h.kind = 'status_change' THEN COALESCE((SELECT s.name FROM lead_stages s WHERE s.code = h.new_value), h.new_value)
                     WHEN h.kind = 'stage_change' THEN (SELECT s.name FROM pipeline_stages s WHERE s.id::text = h.new_value)
                     WHEN h.kind IN ('contact_change', 'company_change', 'copied') THEN NULL ELSE ${LINKED('new_value')} END AS new_value,
                (SELECT COALESCE(o.full_name, o.email) FROM tenant_members() o WHERE h.kind = 'owner_change' AND o.id::text = h.old_value) AS old_owner,
                (SELECT COALESCE(o.full_name, o.email) FROM tenant_members() o WHERE h.kind = 'owner_change' AND o.id::text = h.new_value) AS new_owner,
                to_char(h.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
           FROM page h LEFT JOIN tenant_members() u ON u.id = h.user_id LEFT JOIN crm_record_types t ON t.id = h.record_type_id
          ORDER BY h.created_at DESC, h.id DESC`,
        params
      );
      const rows = r.rows.slice(0, PAGE);
      const last = rows[rows.length - 1];
      return {
        lines: rows.map(({ cursor_at: _c, ...x }) => x),
        next: r.rows.length > PAGE && last ? `${last.cursor_at}|${last.id}` : null,
      };
    }, ctx);
  }
}
