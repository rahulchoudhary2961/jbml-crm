import { BadRequestException, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { BIN_TABLES, showDeleted, type BinType } from '../common/recycle.js';
import { DatabaseService } from '../database/database.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const BIN_DAYS = 30;
const MAX_ITEMS = 500;
type Who = { tenantId: string; userId: string };
type Item = { type: BinType; id: string };

/** The type check shared by restore and purge: a list of up to 500 records, each with a known kind. */
function cleanItems(raw: unknown): Item[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new BadRequestException('Choose at least one record');
  if (raw.length > MAX_ITEMS) throw new BadRequestException(`Choose at most ${MAX_ITEMS} records at a time`);
  return raw.map((x) => {
    const it = x as { type?: unknown; id?: unknown };
    if (typeof it?.type !== 'string' || !(it.type in BIN_TABLES)) throw new BadRequestException('Unknown kind of record');
    if (typeof it.id !== 'string' || !UUID.test(it.id)) throw new BadRequestException('Unknown record');
    return { type: it.type as BinType, id: it.id };
  });
}

/**
 * The recycle bin (CRM-29), after Bitrix24's CRM Recycle Bin: deleted leads, deals, contacts, companies and quotes are kept for
 * 30 days with their timeline, products and links, and can be restored. Everyone sees what they deleted; owners and admins see
 * everything, and only they destroy records early. Records older than 30 days are destroyed by a timer and whenever a bin is opened.
 */
@Injectable()
export class RecycleBinService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;

  constructor(private db: DatabaseService) {}

  onModuleInit() {
    // Every few hours, and once at start: it is one statement and does nothing when the bin is empty of old records.
    this.timer = setInterval(() => void this.purgeExpired().catch(() => {}), 6 * 3600 * 1000);
    this.timer.unref?.();
    void this.purgeExpired().catch(() => {});
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Destroys records that have been in the bin for more than 30 days, in every company. */
  async purgeExpired(): Promise<number> {
    return (await this.db.query(`SELECT crm_purge_recycle_bin() AS n`)).rows[0].n as number;
  }

  /** What is in the bin for this person: their own deletions, or everything for an admin. */
  async list(ctx: Who, admin: boolean, opts: { type?: unknown; q?: unknown } = {}) {
    if (opts.type !== undefined && opts.type !== '' && !(String(opts.type) in BIN_TABLES)) throw new BadRequestException('Unknown kind of record');
    const type = opts.type ? String(opts.type) : null;
    const q = typeof opts.q === 'string' ? opts.q.trim().slice(0, 100) : '';
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    await this.purgeExpired().catch(() => {});
    return this.db.transaction(async (client) => {
      await showDeleted(client);
      const all = `
        SELECT 'lead' AS type, l.id, crm_lead_name(l.name, l.first_name, l.last_name, l.salutation, l.company_name) AS name, COALESCE(l.phone, l.email, l.company_name) AS detail, l.deleted_at, l.deleted_by FROM leads l WHERE l.deleted_at IS NOT NULL
        UNION ALL
        SELECT 'contact', p.id, crm_person_name(p.first_name, p.last_name, p.salutation), COALESCE(p.email, p.phone), p.deleted_at, p.deleted_by FROM contacts p WHERE p.deleted_at IS NOT NULL
        UNION ALL
        SELECT 'company', c.id, c.name, COALESCE(c.gstin, c.phone, c.email), c.deleted_at, c.deleted_by FROM companies c WHERE c.deleted_at IS NOT NULL
        UNION ALL
        SELECT 'deal', d.id, d.name, d.status, d.deleted_at, d.deleted_by FROM deals d WHERE d.deleted_at IS NOT NULL
        UNION ALL
        SELECT 'quote', i.id, i.invoice_number, i.bill_to_name, i.deleted_at, i.deleted_by FROM invoices i WHERE i.deleted_at IS NOT NULL AND i.invoice_type = 'quote'
        UNION ALL
        SELECT 'item', it.id, it.title, rt.name, it.deleted_at, it.deleted_by FROM crm_items it JOIN crm_record_types rt ON rt.id = it.record_type_id WHERE it.deleted_at IS NOT NULL
        UNION ALL
        -- A subtask that went with its task comes back with it, so only the task is listed.
        SELECT 'task', t.id, t.title, '#' || t.number, t.deleted_at, t.deleted_by FROM tasks t WHERE t.deleted_at IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM tasks u WHERE u.id = t.parent_task_id AND u.deleted_at = t.deleted_at)`;
      // An admin sees everything; everyone else sees what they deleted themselves.
      const counts = (await client.query(`SELECT b.type, count(*)::int AS n FROM (${all}) b WHERE ($1::boolean OR b.deleted_by = $2) GROUP BY b.type`, [admin, ctx.userId])).rows;
      const rows = (
        await client.query(
          `SELECT b.type, b.id, b.name, b.detail, b.deleted_at, b.deleted_by, m.full_name AS deleted_by_name, m.email AS deleted_by_email,
                  GREATEST(0, CEIL(EXTRACT(EPOCH FROM (b.deleted_at + interval '${BIN_DAYS} days' - now())) / 86400))::int AS days_left
           FROM (${all}) b LEFT JOIN tenant_members() m ON m.id = b.deleted_by
           WHERE ($1::boolean OR b.deleted_by = $2)
             AND ($3::text IS NULL OR b.type = $3)
             AND ($4 = '' OR b.name ILIKE $5 OR b.detail ILIKE $5)
           ORDER BY b.deleted_at DESC LIMIT 500`,
          [admin, ctx.userId, type, q, like]
        )
      ).rows;
      return { rows, counts };
    }, ctx).then(({ rows, counts }) => ({
      items: rows.map((r: Record<string, any>) => ({
        type: r.type as BinType,
        id: r.id as string,
        name: r.name as string,
        detail: (r.detail as string | null) ?? null,
        deleted_at: r.deleted_at as string,
        deleted_by: (r.deleted_by as string | null) ?? null,
        deleted_by_name: (r.deleted_by_name as string | null) ?? (r.deleted_by_email as string | null) ?? null,
        // Whole days left before it is destroyed, counted by the database's clock.
        days_left: r.days_left as number,
      })),
      counts: Object.fromEntries(counts.map((c: { type: string; n: number }) => [c.type, c.n])) as Record<string, number>,
      days: BIN_DAYS,
    }));
  }

  /** Takes records out of the bin, with their links and history as they were. Only those the person may see, and within 30 days. */
  async restore(ctx: Who, admin: boolean, raw: unknown) {
    const items = cleanItems(raw);
    return this.db.transaction(async (client) => {
      await showDeleted(client);
      let restored = 0;
      const back: Item[] = [];
      for (const type of Object.keys(BIN_TABLES) as BinType[]) {
        const ids = items.filter((i) => i.type === type).map((i) => i.id);
        if (!ids.length) continue;
        const r = await client.query(
          `UPDATE ${BIN_TABLES[type]} SET deleted_at = NULL, deleted_by = NULL
           WHERE id = ANY($1::uuid[]) AND deleted_at IS NOT NULL AND deleted_at > now() - interval '${BIN_DAYS} days'
             AND ($2::boolean OR deleted_by = $3) ${type === 'quote' ? "AND invoice_type = 'quote'" : ''}
           RETURNING id`,
          [ids, admin, ctx.userId]
        );
        restored += r.rows.length;
        back.push(...r.rows.map((x: { id: string }) => ({ type, id: x.id })));
      }
      return { restored, skipped: items.length - restored, items: back };
    }, ctx);
  }

  /** Destroys records for good: chosen ones, or the whole bin. Owners and admins only (the controller checks). */
  async purge(ctx: Who, body: { items?: unknown; all?: unknown }) {
    const items = body?.all === true ? null : cleanItems(body?.items);
    return this.db.transaction(async (client) => {
      await showDeleted(client);
      let removed = 0;
      for (const type of Object.keys(BIN_TABLES) as BinType[]) {
        const ids = items ? items.filter((i) => i.type === type).map((i) => i.id) : null;
        if (ids && !ids.length) continue;
        const r = await client.query(
          `DELETE FROM ${BIN_TABLES[type]} WHERE deleted_at IS NOT NULL ${ids ? 'AND id = ANY($1::uuid[])' : ''} ${type === 'quote' ? "AND invoice_type = 'quote'" : ''}`,
          ids ? [ids] : []
        );
        removed += r.rowCount ?? 0;
      }
      return { removed };
    }, ctx);
  }
}
