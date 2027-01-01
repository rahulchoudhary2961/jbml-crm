import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';

type Ctx = { tenantId: string; userId?: string };

/** In-app notifications (COL-12). Nobody is notified about their own actions. */
@Injectable()
export class NotificationsService {
  constructor(private db: DatabaseService) {}

  /** Notify people; use the caller's transaction when given so it commits with the change. */
  async notify(
    ctx: Ctx,
    userIds: (string | null | undefined)[],
    n: { type: string; title: string; link?: string },
    client?: PoolClient
  ) {
    const to = [...new Set(userIds.filter((u): u is string => !!u && u !== ctx.userId))];
    if (to.length === 0) return;
    const sql = `INSERT INTO notifications (tenant_id, user_id, actor_id, type, title, link)
                 SELECT $1, u, $2, $3, $4, $5 FROM unnest($6::uuid[]) AS u
                 WHERE u IN (SELECT id FROM project_people() WHERE status = 'active')`;
    const params = [ctx.tenantId, ctx.userId ?? null, n.type, n.title.slice(0, 300), n.link ?? null, to];
    if (client) await client.query(sql, params);
    else await this.db.query(sql, params, ctx);
  }

  /**
   * Tells people about one part of a group action that is sent in batches: `run` names the action, and all its parts make one
   * message whose number grows. In `one` and `many`, {n} stands for the number.
   */
  async notifyRun(ctx: Ctx, userIds: (string | null | undefined)[], run: string, n: { type: string; count: number; one: string; many: string; link?: string }) {
    const to = [...new Set(userIds.filter((u): u is string => !!u && u !== ctx.userId))];
    if (to.length === 0 || n.count < 1) return;
    await this.db.query('SELECT crm_notify_run($1::uuid[], $2, $3, $4, $5, $6, $7)', [to, run, n.type, n.count, n.one, n.many, n.link ?? null], ctx);
  }

  async list(ctx: Ctx, take = 30) {
    const [items, unread] = await Promise.all([
      this.db.query(
        `SELECT id, actor_id, type, title, link, read_at, created_at FROM notifications
         ORDER BY created_at DESC LIMIT $1`,
        [Math.min(take, 100)],
        ctx
      ),
      this.db.query(`SELECT count(*)::int AS n FROM notifications WHERE read_at IS NULL`, [], ctx),
    ]);
    return { notifications: items.rows, unread: unread.rows[0].n };
  }

  async markRead(ctx: Ctx, ids?: string[]) {
    if (ids?.length) {
      await this.db.query(`UPDATE notifications SET read_at = now() WHERE id = ANY($1::uuid[]) AND read_at IS NULL`, [ids], ctx);
    } else {
      await this.db.query(`UPDATE notifications SET read_at = now() WHERE read_at IS NULL`, [], ctx);
    }
    return this.list(ctx);
  }
}
