import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { openTask, taskRights, UUID, type Ctx } from './task-access.js';
import { cleanText } from './task-fields.js';
import { IS_OVERDUE, listTasks } from './task-list.js';

const PAGE = 100;
/** Where a page starts: the moment as the database has it, and the id, as several changes are made at one moment. */
const CURSOR = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?[+-]\d\d(?::\d\d)?)\|([0-9a-f-]{36})$/;

/** The chat of a task (TSK-05): its messages and its changes in one line of time, and the list of every task chat of a person. */
@Injectable()
export class TaskChatService {
  constructor(private db: DatabaseService) {}

  /** The newest part of a task's chat, or what came before the `before` of the last page. */
  async chat(ctx: Ctx, taskId: string, q: { before?: string } = {}) {
    const from = q.before ? CURSOR.exec(q.before) : null;
    if (q.before && (!from || !UUID.test(from[2]))) throw new BadRequestException('before is the one the last page gave');
    return this.db.transaction(async (client) => {
      await openTask(client, taskId);
      const task = (await client.query(
        `SELECT t.id, t.number, t.title, t.status, t.deadline, t.responsible_id, t.created_by, ${IS_OVERDUE} AS is_overdue, COALESCE(s.muted, false) AS muted, s.last_read_at
           FROM tasks t LEFT JOIN task_user_state s ON s.task_id = t.id AND s.user_id = $2 WHERE t.id = $1`, [taskId, ctx.userId]
      )).rows[0];
      const rights = await taskRights(client, taskId);
      const line = (await client.query(
        `SELECT *, created_at::text AS at FROM (SELECT id, 'message' AS kind, created_at FROM task_comments WHERE task_id = $1 UNION ALL SELECT id, 'change', created_at FROM task_history WHERE task_id = $1) x
          WHERE ($2::timestamptz IS NULL OR (created_at, id) < ($2, $3::uuid)) ORDER BY created_at DESC, id DESC LIMIT $4`, [taskId, from?.[1] ?? null, from?.[2] ?? null, PAGE + 1]
      )).rows;
      const more = line.length > PAGE;
      const page = line.slice(0, PAGE).reverse();
      const ids = (kind: string) => page.filter((x) => x.kind === kind).map((x) => x.id as string);
      const messages = new Map((await this.messages(client, ctx, `c.id = ANY($2::uuid[])`, [ids('message')])).map((m) => [m.id as string, m]));
      const changes = new Map((await client.query(`SELECT id, actor_id, field, old_value, new_value, created_at FROM task_history WHERE id = ANY($1::uuid[])`, [ids('change')])).rows.map((h) => [h.id as string, h]));
      return {
        task: { ...task, may_work: rights.work || rights.edit },
        items: page.map((x) => ({ kind: x.kind, ...(x.kind === 'message' ? messages.get(x.id) : changes.get(x.id)) })),
        before: more ? `${page[0].at}|${page[0].id}` : null,
        pinned: await this.messages(client, ctx, `c.task_id = $2 AND c.pinned_at IS NOT NULL AND c.deleted_at IS NULL`, [taskId]),
        favourites: await this.messages(client, ctx, `c.task_id = $2 AND c.deleted_at IS NULL AND EXISTS (SELECT 1 FROM task_comment_favourites f WHERE f.comment_id = c.id AND f.user_id = $1)`, [taskId]),
      };
    }, ctx);
  }

  private async messages(client: PoolClient, ctx: Ctx, where: string, args: unknown[]): Promise<Record<string, any>[]> {
    return (await client.query(
      `SELECT c.id, c.author_id, CASE WHEN c.deleted_at IS NULL THEN c.body ELSE '' END AS body, c.mentions, c.created_at, c.edited_at, c.deleted_at IS NOT NULL AS deleted, c.pinned_at IS NOT NULL AS pinned,
              EXISTS (SELECT 1 FROM task_comment_favourites f WHERE f.comment_id = c.id AND f.user_id = $1) AS favourite,
              EXISTS (SELECT 1 FROM task_results r WHERE r.comment_id = c.id) AS is_summary,
              (SELECT json_build_object('id', p.id, 'author_id', p.author_id, 'body', CASE WHEN p.deleted_at IS NULL THEN left(p.body, 200) ELSE '' END, 'deleted', p.deleted_at IS NOT NULL) FROM task_comments p WHERE p.id = c.parent_id) AS parent,
              CASE WHEN c.deleted_at IS NULL THEN COALESCE((SELECT json_agg(json_build_object('id', f.id, 'name', f.name, 'type', f.content_type, 'size', f.size_bytes) ORDER BY f.created_at) FROM task_files f WHERE f.comment_id = c.id), '[]') ELSE '[]' END AS files
         FROM task_comments c WHERE ${where} ORDER BY c.created_at`, [ctx.userId, ...args]
    )).rows;
  }

  private async message(client: PoolClient, taskId: string, id: string) {
    await openTask(client, taskId);
    const m = UUID.test(id) ? (await client.query(`SELECT * FROM task_comments WHERE id = $1 AND task_id = $2 AND deleted_at IS NULL FOR UPDATE`, [id, taskId])).rows[0] : null;
    if (!m) throw new NotFoundException('Message not found. It may have been deleted.');
    return m;
  }

  /** Edit or delete one's own message; pin it for everyone; keep it among one's own favourites. */
  async change(ctx: Ctx, taskId: string, id: string, body: { body?: unknown; pinned?: unknown; favourite?: unknown }) {
    for (const k of ['pinned', 'favourite'] as const) if (body?.[k] !== undefined && typeof body[k] !== 'boolean') throw new BadRequestException(`${k} must be true or false`);
    return this.db.transaction(async (client) => {
      const m = await this.message(client, taskId, id);
      if (body?.body !== undefined) {
        if (m.author_id !== ctx.userId) throw new ForbiddenException('You can only change your own messages');
        const text = cleanText(body.body, 'The message', 10_000);
        if (!text) throw new BadRequestException('A message cannot be empty. Delete it instead.');
        if (text !== m.body) await client.query(`UPDATE task_comments SET body = $2, edited_at = now() WHERE id = $1`, [id, text]);
      }
      if (body?.pinned !== undefined) await client.query(`UPDATE task_comments SET pinned_at = CASE WHEN $2 THEN COALESCE(pinned_at, now()) END, pinned_by = CASE WHEN $2 THEN $3::uuid END WHERE id = $1`, [id, body.pinned, ctx.userId]);
      if (body?.favourite === true) await client.query(`INSERT INTO task_comment_favourites (tenant_id, comment_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [ctx.tenantId, id, ctx.userId]);
      if (body?.favourite === false) await client.query(`DELETE FROM task_comment_favourites WHERE comment_id = $1 AND user_id = $2`, [id, ctx.userId]);
      return { id };
    }, ctx);
  }

  remove(ctx: Ctx, taskId: string, id: string) {
    return this.db.transaction(async (client) => {
      const m = await this.message(client, taskId, id);
      if (m.author_id !== ctx.userId) throw new ForbiddenException('You can only delete your own messages');
      // Its files go with it. The bytes stay where they are, as with a file removed by hand.
      await client.query(`DELETE FROM task_files WHERE comment_id = $1`, [id]);
      await client.query(`UPDATE task_comments SET deleted_at = now(), pinned_at = NULL, pinned_by = NULL WHERE id = $1`, [id]);
      return { deleted: true };
    }, ctx);
  }

  /** Every task the person takes part in as a chat, the newest message or change first, with what is new in each. */
  list(ctx: Ctx, q: { search?: string; skip?: string; unread?: string } = {}) {
    return this.db.transaction(async (client) => {
      const r = await listTasks(client, ctx, { view: 'involved', filter: q.unread === '1' ? 'unread' : 'any', search: q.search, skip: q.skip, take: 40, sort: 'updated', dir: 'desc' });
      const last = new Map((await client.query(
        `SELECT t.id, x.* FROM unnest($1::uuid[]) t(id) CROSS JOIN LATERAL (
           SELECT * FROM (SELECT 'message' AS kind, author_id AS who, CASE WHEN deleted_at IS NULL THEN left(body, 200) END AS body, NULL AS field, NULL AS old_value, NULL AS new_value, created_at FROM task_comments WHERE task_id = t.id ORDER BY created_at DESC LIMIT 1) m
           UNION ALL SELECT * FROM (SELECT 'change', actor_id, NULL, field, old_value, left(new_value, 500), created_at FROM task_history WHERE task_id = t.id ORDER BY created_at DESC LIMIT 1) h
           ORDER BY created_at DESC, kind DESC LIMIT 1) x`, [r.tasks.map((t) => t.id)]
      )).rows.map(({ id, ...x }) => [id as string, x]));
      return {
        chats: r.tasks.map((t) => ({ id: t.id, number: t.number, title: t.title, status: t.status, is_overdue: t.is_overdue, muted: t.muted, unread: t.unread_count, loud: t.loud_count, activity_at: t.last_activity_at, last: last.get(t.id) ?? null })),
        total: r.counts.total, unread_total: await this.total(client),
      };
    }, ctx);
  }

  private async total(client: PoolClient): Promise<number> {
    return (await client.query(`SELECT COALESCE(sum(un.loud), 0)::int AS n FROM my_unread() un JOIN tasks t ON t.id = un.task_id`)).rows[0].n;
  }
  /** The number beside Tasks in the menu. */
  counter(ctx: Ctx) {
    return this.db.transaction(async (client) => ({ unread_total: await this.total(client) }), ctx);
  }
}
