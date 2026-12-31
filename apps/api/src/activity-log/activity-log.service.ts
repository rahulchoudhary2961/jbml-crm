import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { csvText } from '../exports/csv.js';
import type { Entry } from './rules.js';

type Ctx = { tenantId: string; userId: string };
type Filters = { category?: string; person?: string; from?: string; to?: string; cursor?: string };

const CATEGORIES = ['admin', 'signin', 'export', 'view', 'delete'];
const PAGE = 100;
/** The most one download holds; narrower dates get the rest. */
const EXPORT_LIMIT = 20000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAMES: Record<string, string> = {
  lead: `(SELECT name FROM leads WHERE id = $7::uuid)`,
  deal: `(SELECT name FROM deals WHERE id = $7::uuid)`,
  contact: `(SELECT concat_ws(' ', first_name, last_name) FROM contacts WHERE id = $7::uuid)`,
  company: `(SELECT name FROM companies WHERE id = $7::uuid)`,
};

@Injectable()
export class ActivityLogService {
  constructor(private db: DatabaseService) {}

  async add(ctx: Ctx, e: Entry, ip?: string) {
    // Record views are logged only when the company has switched that on, and repeats within the grouping time count once.
    if (e.category === 'view') {
      if (!e.recordId || !UUID.test(e.recordId)) return;
      const s = (await this.db.query(`SELECT log_record_views, view_group_minutes FROM crm_settings`, [], ctx)).rows[0];
      if (!s?.log_record_views) return;
      const seen = await this.db.query(
        `SELECT 1 FROM activity_log WHERE tenant_id = $1 AND record_id = $2 AND user_id = $3 AND category = 'view' AND at > now() - make_interval(mins => $4) LIMIT 1`,
        [ctx.tenantId, e.recordId, ctx.userId, s.view_group_minutes],
        ctx
      );
      if (seen.rows.length) return;
    }
    const detail = e.category === 'view' ? `COALESCE(${NAMES[e.recordType ?? ''] ?? 'NULL'}, $5::text)` : '$5::text';
    await this.db.query(
      `INSERT INTO activity_log (tenant_id, user_id, user_name, category, action, detail, record_type, record_id, ip)
       VALUES ($1, $2, (SELECT COALESCE(full_name, email) FROM users WHERE id = $2), $3, $4, left(${detail}, 500), $6, $7, left($8, 100))`,
      // Every number is named in the statement, so that none is left without a type: for a view $5 is the fallback name.
      [ctx.tenantId, ctx.userId, e.category, e.action, e.category === 'view' ? null : e.detail ?? null, e.recordType ?? null, e.recordId ?? null, ip ?? null],
      ctx
    );
  }

  private async requireAdmin(ctx: Ctx) {
    const r = await this.db.query(`SELECT role FROM memberships WHERE tenant_id = $1 AND user_id = $2 AND status = 'active'`, [ctx.tenantId, ctx.userId], ctx);
    if (!['owner', 'admin'].includes(r.rows[0]?.role)) throw new ForbiddenException('Only the owner or an admin can see the activity log');
  }

  private async rows(ctx: Ctx, f: Filters, limit: number) {
    if (f.category && !CATEGORIES.includes(f.category)) throw new BadRequestException('Unknown kind of entry');
    if (f.person && !UUID.test(f.person)) throw new BadRequestException('Choose a person from the list');
    for (const d of [f.from, f.to]) if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new BadRequestException('Dates must look like 2026-12-31');
    if (f.cursor && !/^\d{1,18}$/.test(f.cursor)) throw new BadRequestException('Bad page marker');
    const r = await this.db.query(
      `SELECT id::text, at, user_id, user_name, category, action, detail, record_type, record_id, ip FROM activity_log
        WHERE tenant_id = $1 AND ($2::text IS NULL OR category = $2) AND ($3::uuid IS NULL OR user_id = $3)
          AND ($4::date IS NULL OR at >= ($4::date)::timestamp AT TIME ZONE 'Asia/Kolkata')
          AND ($5::date IS NULL OR at < ($5::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
          AND ($6::bigint IS NULL OR activity_log.id < $6)
        ORDER BY activity_log.id DESC LIMIT $7`,
      [ctx.tenantId, f.category || null, f.person || null, f.from || null, f.to || null, f.cursor || null, limit],
      ctx
    );
    return r.rows;
  }

  async list(ctx: Ctx, f: Filters) {
    await this.requireAdmin(ctx);
    const rows = await this.rows(ctx, f, PAGE + 1);
    const people = await this.db.query(
      // Through the function: the app may read only its own membership row directly.
      `SELECT id, COALESCE(full_name, email) AS name FROM tenant_members() ORDER BY 2`,
      [],
      ctx
    );
    const s = (await this.db.query(`SELECT log_record_views, view_group_minutes FROM crm_settings`, [], ctx)).rows[0];
    return {
      entries: rows.slice(0, PAGE),
      next: rows.length > PAGE ? (rows[PAGE - 1].id as string) : null,
      people: people.rows,
      settings: { log_record_views: s?.log_record_views ?? false, view_group_minutes: s?.view_group_minutes ?? 60 },
    };
  }

  async export(ctx: Ctx, f: Filters) {
    await this.requireAdmin(ctx);
    const rows = await this.rows(ctx, { ...f, cursor: undefined }, EXPORT_LIMIT);
    return {
      filename: 'activity-log.csv',
      csv: csvText(
        ['When (IST)', 'Person', 'Kind', 'What happened', 'Detail', 'IP address'],
        rows.map((r) => [new Date(r.at).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }), r.user_name, r.category, r.action, r.detail, r.ip])
      ),
      truncated: rows.length === EXPORT_LIMIT,
    };
  }

  async saveSettings(ctx: Ctx, body: any) {
    await this.requireAdmin(ctx);
    const on = body?.log_record_views;
    const mins = body?.view_group_minutes;
    if (typeof on !== 'boolean') throw new BadRequestException('log_record_views must be true or false');
    if (!Number.isInteger(mins) || mins < 1 || mins > 1440) throw new BadRequestException('Group views within 1 to 1440 minutes');
    await this.db.query(
      `INSERT INTO crm_settings (tenant_id, log_record_views, view_group_minutes) VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id) DO UPDATE SET log_record_views = $2, view_group_minutes = $3, updated_at = now()`,
      [ctx.tenantId, on, mins],
      ctx
    );
    return { log_record_views: on, view_group_minutes: mins };
  }

  /** A file the browser built itself (the dashboard's CSV): the browser says so, and it is logged like any export. */
  async browserExport(ctx: Ctx, what: unknown) {
    if (typeof what !== 'string' || !what.trim()) throw new BadRequestException('Say what was exported');
    await this.add(ctx, { category: 'export', action: `Exported ${what.trim().slice(0, 100)}` });
    return { logged: true };
  }
}
