import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { hasRight, requireRight } from '../common/access.js';
import { normalizePhone } from '../common/db-helpers.js';
import { DatabaseService } from '../database/database.service.js';

type Ctx = { tenantId: string; userId: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Lines added in one go, and rows removed in one go. */
export const MAX_LINES = 500;
const PAGE = 50;

/**
 * The exceptions list (CRM-35): phone numbers and emails that never create a lead or deal on their own from an incoming email or
 * call. Seeing it and changing it are two rights (200); the channels that open new records (phase 9) ask isBlocked().
 */
@Injectable()
export class ExceptionsService {
  constructor(private db: DatabaseService) {}

  private async allowed(ctx: Ctx) {
    await requireRight(this.db, ctx, 'exceptions', 'manage the exceptions list');
  }

  async list(ctx: Ctx, raw: Record<string, unknown>) {
    await requireRight(this.db, ctx, 'exceptions_view', 'see the exceptions list');
    const canEdit = await hasRight(this.db, ctx, 'exceptions');
    const search = typeof raw.search === 'string' ? raw.search.trim().slice(0, 100) : '';
    const skip = Math.max(parseInt(String(raw.skip ?? '0'), 10) || 0, 0);
    const take = Math.min(Math.max(parseInt(String(raw.take ?? PAGE), 10) || PAGE, 1), 200);
    const kind = raw.kind === 'phone' || raw.kind === 'email' ? raw.kind : '';
    const like = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const digits = search.replace(/\D/g, '');
    const where = `($1 = '' OR e.value ILIKE $2 OR e.comment ILIKE $2 OR (length($3) >= 4 AND e.kind = 'phone' AND e.key LIKE '%' || $3 || '%')) AND ($4 = '' OR e.kind = $4)`;
    const r = await this.db.query(
      `SELECT e.id, e.kind, e.value, e.comment, e.lead_id, e.created_by, e.created_at, COALESCE(u.full_name, u.email) AS created_by_name,
              (SELECT l.name FROM leads l WHERE l.id = e.lead_id) AS lead_name, count(*) OVER ()::int AS full_count
         FROM crm_exceptions e LEFT JOIN tenant_members() u ON u.id = e.created_by
        WHERE ${where} ORDER BY e.created_at DESC, e.id LIMIT ${take} OFFSET ${skip}`,
      [search, like, digits, kind],
      ctx
    );
    let total: number = r.rows[0]?.full_count ?? 0;
    if (r.rows.length === 0 && skip > 0) total = (await this.db.query(`SELECT count(*)::int AS n FROM crm_exceptions e WHERE ${where}`, [search, like, digits, kind], ctx)).rows[0].n;
    const all = (await this.db.query(`SELECT count(*)::int AS n FROM crm_exceptions`, [], ctx)).rows[0].n as number;
    return { entries: r.rows.map(({ full_count: _c, ...e }) => e), total, all_count: all, can_edit: canEdit };
  }

  /**
   * One entry per line: a phone number or an email, then optionally a comment after "|" or ";", whichever comes first. A line that is neither is returned with the
   * reason, and does not stop the others; one already on the list is counted, not added twice.
   */
  async add(ctx: Ctx, body: { text?: unknown; comment?: unknown }) {
    await this.allowed(ctx);
    const text = typeof body?.text === 'string' ? body.text : '';
    const shared = typeof body?.comment === 'string' ? body.comment.trim().slice(0, 300) : '';
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) throw new BadRequestException('Type at least one phone number or email, one per line');
    if (lines.length > MAX_LINES) throw new BadRequestException(`Add at most ${MAX_LINES} lines at a time`);
    const rejected: { line: string; reason: string }[] = [];
    const entries = new Map<string, { kind: 'phone' | 'email'; value: string; key: string; comment: string | null }>();
    for (const line of lines) {
      const bar = line.search(/[|;]/);
      const value = (bar < 0 ? line : line.slice(0, bar)).trim();
      const comment = ((bar < 0 ? '' : line.slice(bar + 1).trim()) || shared).slice(0, 300) || null;
      if (value.includes('@')) {
        if (!EMAIL.test(value) || value.length > 254) rejected.push({ line, reason: 'Not a valid email' });
        else if (!entries.has(`email:${value.toLowerCase()}`)) entries.set(`email:${value.toLowerCase()}`, { kind: 'email', value, key: value.toLowerCase(), comment });
      } else {
        const key = normalizePhone(value);
        if (!key) rejected.push({ line, reason: 'Not a 10-digit Indian mobile number' });
        else if (!entries.has(`phone:${key}`)) entries.set(`phone:${key}`, { kind: 'phone', value, key, comment });
      }
    }
    const list = [...entries.values()];
    let added = 0;
    if (list.length) {
      const r = await this.db.query(
        `INSERT INTO crm_exceptions (tenant_id, kind, value, key, comment, created_by)
         SELECT $1, x.kind, x.value, x.key, x.comment, $2 FROM unnest($3::text[], $4::text[], $5::text[], $6::text[]) AS x(kind, value, key, comment)
         ON CONFLICT (tenant_id, kind, key) DO NOTHING RETURNING id`,
        [ctx.tenantId, ctx.userId, list.map((e) => e.kind), list.map((e) => e.value), list.map((e) => e.key), list.map((e) => e.comment)],
        ctx
      );
      added = r.rows.length;
    }
    return { added, already_listed: list.length - added, rejected };
  }

  /**
   * Every phone number and email of a deal's contact and company, from the deal's menu. They are read here, as the person, so nothing the
   * person cannot see is added or told. The deal, the contact and the company stay as they are.
   */
  async addFromDeal(ctx: Ctx, dealId: string) {
    await this.allowed(ctx);
    if (!UUID.test(String(dealId))) throw new NotFoundException('Deal not found');
    const deal = (
      await this.db.query(
        `SELECT d.name, c.phone AS c_phone, c.email AS c_email, c.phones AS c_phones, c.emails AS c_emails, o.phone AS o_phone, o.email AS o_email, o.phones AS o_phones, o.emails AS o_emails
           FROM deals d
           LEFT JOIN contacts c ON c.id = d.contact_id AND c.deleted_at IS NULL
           LEFT JOIN companies o ON o.id = d.company_id AND o.deleted_at IS NULL
          WHERE d.id = $1 AND d.deleted_at IS NULL`,
        [dealId],
        ctx
      )
    ).rows[0];
    if (!deal) throw new NotFoundException('Deal not found');
    const more = (points: unknown) => (Array.isArray(points) ? points.map((p) => (typeof p === 'string' ? p : p?.value)) : []);
    const all = [deal.c_phone, ...more(deal.c_phones), deal.c_email, ...more(deal.c_emails), deal.o_phone, ...more(deal.o_phones), deal.o_email, ...more(deal.o_emails)];
    // A bar or a semicolon inside a value would start a comment.
    const values = [...new Set(all.filter((v): v is string => typeof v === 'string').map((v) => v.replace(/[|;\r\n]/g, ' ').trim()).filter(Boolean))];
    if (values.length === 0) throw new BadRequestException('The contact and company of this deal have no phone number or email that you can see');
    return this.add(ctx, { text: values.join('\n'), comment: `From the deal “${String(deal.name).slice(0, 200)}”` });
  }

  async setComment(ctx: Ctx, id: string, comment: unknown) {
    await this.allowed(ctx);
    if (!UUID.test(id)) throw new NotFoundException('Entry not found');
    const text = typeof comment === 'string' ? comment.trim().slice(0, 300) : '';
    const r = await this.db.query(`UPDATE crm_exceptions SET comment = $2 WHERE id = $1 RETURNING id, comment`, [id, text || null], ctx);
    if (!r.rows[0]) throw new NotFoundException('Entry not found');
    return r.rows[0];
  }

  async remove(ctx: Ctx, ids: unknown) {
    await this.allowed(ctx);
    const list = Array.isArray(ids) ? [...new Set(ids.filter((x): x is string => typeof x === 'string' && UUID.test(x)))] : [];
    if (list.length === 0) throw new BadRequestException('Choose at least one entry to remove');
    if (list.length > MAX_LINES) throw new BadRequestException(`Remove at most ${MAX_LINES} entries at a time`);
    const r = await this.db.query(`DELETE FROM crm_exceptions WHERE id = ANY($1::uuid[]) RETURNING id`, [list], ctx);
    return { removed: r.rows.length };
  }

  /** For the channels that open a new lead or deal from a stranger: true when this phone or email must be ignored. */
  async isBlocked(tenantId: string, who: { phone?: string | null; email?: string | null }): Promise<boolean> {
    const r = await this.db.query(`SELECT crm_exception_blocked($1, $2, $3) AS blocked`, [tenantId, who.phone ?? null, who.email ?? null], { tenantId, system: true });
    return r.rows[0].blocked === true;
  }
}
