import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { PeopleService } from '../tasks/people.service.js';
import { TasksService } from '../tasks/tasks.service.js';
import { lockInScope } from '../common/access.js';
import { projectCan, UUID } from '../tasks/task-access.js';
import { cleanInt } from '../tasks/task-fields.js';
import { NotificationsService } from './notifications.service.js';
import { chatRecord, observeFromChat, type ObservedType } from './observers.js';

type Ctx = { tenantId: string; userId: string };
type Chat = { id: string; kind: string; name: string | null; created_by: string; record_type: ObservedType | null; record_id: string | null; project_id: string | null; project_main: boolean; auto_delete_hours: number | null };
const PAGE = 300;
const CURSOR = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?[+-]\d\d(?::\d\d)?)\|([0-9a-f-]{36})$/;

/** Messenger (COL-03). RLS keeps every chat visible to its members only. */
@Injectable()
export class ChatService {
  constructor(
    private db: DatabaseService,
    private people: PeopleService,
    private tasks: TasksService,
    private notifications: NotificationsService
  ) {}

  /**
   * The person's chats. Of a project only its main chat is here; the others stay inside the project (26002835). `unread` counts the chat itself,
   * `other_unread` what is new in the group, meeting and task chats of its project. The total leaves task chats out: they have a counter of their own.
   */
  async listChats(ctx: Ctx) {
    return this.db.transaction(async (client) => {
      const r = await client.query(
        `SELECT c.id, c.kind, c.name, c.created_by, c.record_type, c.last_message_at, c.project_id, c.auto_delete_hours, me.muted, me.last_read_at,
                (SELECT avatar_file_id FROM projects p WHERE p.id = c.project_id) AS avatar_id, COALESCE(c.project_id IS NOT NULL AND project_has_guests(c.project_id), false) AS has_guests,
                (SELECT array_agg(m.user_id) FROM chat_members m WHERE m.chat_id = c.id) AS member_ids,
                (SELECT json_build_object('body', x.body, 'author_id', x.author_id, 'created_at', x.created_at, 'deleted', x.deleted_at IS NOT NULL, 'event', x.event)
                   FROM messages x WHERE x.chat_id = c.id ORDER BY x.created_at DESC LIMIT 1) AS last_message,
                (SELECT count(*)::int FROM messages x WHERE x.chat_id = c.id AND x.created_at > me.last_read_at AND x.author_id <> $1 AND x.deleted_at IS NULL) AS unread
         FROM chats c JOIN chat_members me ON me.chat_id = c.id AND me.user_id = $1 WHERE c.project_id IS NULL OR c.project_main
         ORDER BY c.last_message_at DESC`, [ctx.userId]);
      const inside = (await client.query(
        `SELECT c.project_id, count(*)::int AS n FROM chats c JOIN chat_members me ON me.chat_id = c.id AND me.user_id = $1 JOIN messages x ON x.chat_id = c.id AND x.created_at > me.last_read_at AND x.author_id <> $1 AND x.deleted_at IS NULL
          WHERE c.project_id IS NOT NULL AND NOT c.project_main AND NOT me.muted GROUP BY c.project_id`, [ctx.userId])).rows;
      const tasks = r.rows.some((c) => c.project_id) ? (await client.query(`SELECT t.project_id, sum(u.loud)::int AS n FROM my_unread() u JOIN tasks t ON t.id = u.task_id WHERE t.project_id IS NOT NULL AND u.loud > 0 GROUP BY t.project_id`)).rows : [];
      const sum = (rows: any[], id: string) => (rows.find((x) => x.project_id === id)?.n as number) ?? 0;
      const chats = r.rows.map((c) => ({ ...c, other_unread: c.project_id ? sum(inside, c.project_id) + sum(tasks, c.project_id) : 0 }));
      return { chats, unread_total: chats.filter((c) => !c.muted).reduce((n, c) => n + c.unread, 0) + inside.reduce((n, x) => n + x.n, 0) };
    }, ctx);
  }

  /** The one-to-one chat with a colleague, created the first time. */
  async openDirect(ctx: Ctx, otherId: string) {
    if (!otherId || otherId === ctx.userId) throw new BadRequestException('Pick a colleague to chat with');
    return this.db.transaction(async (client) => {
      await this.people.assertMembers(client, [otherId]);
      const key = [ctx.userId, otherId].sort().join(':');
      // Serialise creation of the same pair.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`${ctx.tenantId}:${key}`]);
      const existing = await client.query(`SELECT id FROM chats WHERE direct_key = $1`, [key]);
      if (existing.rows[0]) return { id: existing.rows[0].id as string };
      const id = randomUUID();
      await client.query(
        `INSERT INTO chats (id, tenant_id, kind, direct_key, created_by) VALUES ($1, $2, 'direct', $3, $4)`,
        [id, ctx.tenantId, key, ctx.userId]
      );
      await client.query(
        `INSERT INTO chat_members (tenant_id, chat_id, user_id) VALUES ($1, $2, $3), ($1, $2, $4)`,
        [ctx.tenantId, id, ctx.userId, otherId]
      );
      return { id };
    }, ctx);
  }

  async createGroup(ctx: Ctx, body: { name?: string; member_ids?: string[]; auto_delete_hours?: unknown }) {
    const name = String(body?.name ?? '').trim();
    if (!name) throw new BadRequestException('Give the group a name');
    const members = [...new Set([ctx.userId, ...(Array.isArray(body?.member_ids) ? body.member_ids : [])])];
    const hours = cleanInt(body?.auto_delete_hours, 'The time until messages are deleted', 1, 8760);
    const id = randomUUID();
    await this.db.transaction(async (client) => {
      await this.people.assertMembers(client, members);
      await client.query(`INSERT INTO chats (id, tenant_id, kind, name, created_by, auto_delete_hours) VALUES ($1, $2, 'group', $3, $4, $5)`, [id, ctx.tenantId, name.slice(0, 100), ctx.userId, hours]);
      for (const u of members) {
        await client.query(`INSERT INTO chat_members (tenant_id, chat_id, user_id) VALUES ($1, $2, $3)`, [ctx.tenantId, id, u]);
      }
      await this.notifications.notify(ctx, members, { type: 'chat_added', title: `You were added to the group “${name}”`, link: `/messenger?chat=${id}` }, client);
    }, ctx);
    return { id };
  }

  private async assertMember(chatId: string, ctx: Ctx) {
    const r = UUID.test(chatId) ? await this.db.query(`SELECT id, kind, name, created_by, record_type, record_id, project_id, project_main, auto_delete_hours FROM chats WHERE id = $1 AND is_chat_member(id)`, [chatId], ctx) : null;
    if (!r?.rows[0]) throw new NotFoundException('Chat not found');
    return r.rows[0] as Chat;
  }

  /** The newest part of a chat, or what came before the `before` of the last page. The start of a thread comes with its replies. */
  async getMessages(ctx: Ctx, chatId: string, q: { before?: string } = {}) {
    const from = q.before ? CURSOR.exec(q.before) : null;
    if (q.before && (!from || !UUID.test(from[2]))) throw new BadRequestException('before is the one the last page gave');
    const chat = await this.assertMember(chatId, ctx);
    const view = await this.db.transaction(async (client) => {
      const page = (await client.query(
        `SELECT id, parent_id, created_at::text AS at FROM messages WHERE chat_id = $1 AND ($2::timestamptz IS NULL OR (created_at, id) < ($2, $3::uuid)) ORDER BY created_at DESC, id DESC LIMIT $4`,
        [chatId, from?.[1] ?? null, from?.[2] ?? null, PAGE + 1])).rows;
      const more = page.length > PAGE;
      const shown = page.slice(0, PAGE);
      const messages = (await client.query(
        `SELECT id, author_id, CASE WHEN deleted_at IS NULL THEN body ELSE '' END AS body, parent_id, mentions, created_at, edited_at, deleted_at IS NOT NULL AS deleted, kind, event, expires_at
           FROM messages WHERE chat_id = $1 AND (id = ANY($2::uuid[]) OR id = ANY($3::uuid[]) OR parent_id = ANY($3::uuid[])) ORDER BY created_at, id`,
        [chatId, shown.map((m) => m.id), [...new Set(shown.map((m) => m.parent_id).filter(Boolean))]])).rows;
      // Events name a task or a meeting only to those who may see it.
      const ids = (k: string) => [...new Set(messages.map((m) => m.event?.[k] as string | undefined).filter(Boolean))];
      const about = ids('task_id'), meetings = ids('meeting_id');
      return {
        members: (await client.query(`SELECT user_id, last_read_at, muted FROM chat_members WHERE chat_id = $1`, [chatId])).rows,
        messages,
        tasks: (await client.query(`SELECT t.id, t.number, t.title, t.status, t.source_message_id FROM tasks t WHERE t.source_message_id = ANY($1::uuid[])`, [messages.map((m) => m.id)])).rows,
        event_tasks: about.length ? (await client.query(`SELECT id, number, title FROM tasks WHERE id = ANY($1::uuid[])`, [about])).rows : [],
        event_meetings: meetings.length ? (await client.query(`SELECT id, title, starts_at FROM project_meetings WHERE id = ANY($1::uuid[])`, [meetings])).rows : [],
        before: more ? `${shown.at(-1)!.at}|${shown.at(-1)!.id}` : null,
        project: chat.project_id ? (await client.query(`SELECT id, name, project_has_guests(id) AS has_guests, project_can(id, 'invite') AS may_invite, project_can(id, 'settings') AS may_manage FROM projects WHERE id = $1`, [chat.project_id])).rows[0] ?? null : null,
        rights: (await client.query(`SELECT chat_may_write($1) AS may_write, chat_may_expire($1) AS may_expire`, [chatId])).rows[0] as { may_write: boolean; may_expire: boolean },
      };
    }, ctx);
    const record = chat.record_type && chat.record_id ? await chatRecord(this.db, ctx, chat.record_type, chat.record_id) : null;
    const { project, rights, ...rest } = view;
    return { chat: { id: chatId, kind: chat.kind, name: chat.name, created_by: chat.created_by, record, project, project_main: chat.project_main, auto_delete_hours: chat.auto_delete_hours, ...rights }, ...rest };
  }

  async send(ctx: Ctx, chatId: string, body: { body?: string; parent_id?: string }) {
    const text = String(body?.body ?? '').trim();
    if (!text) throw new BadRequestException('Type a message first');
    if (text.length > 10000) throw new BadRequestException('Message is too long');
    const chat = await this.assertMember(chatId, ctx);
    const id = await this.db.transaction(async (client) => {
      if (!(await client.query(`SELECT chat_may_write($1) AS ok`, [chatId])).rows[0].ok) throw new ForbiddenException('Only some people of this project may write in its main chat');
      if (body.parent_id) {
        const p = await client.query(`SELECT 1 FROM messages WHERE id = $1 AND chat_id = $2 AND kind = 'text'`, [body.parent_id, chatId]);
        if (!p.rows[0]) throw new BadRequestException('That message is not in this chat');
      }
      // @first-name or @email-name mentions people in this chat.
      const members = (await client.query(`SELECT user_id FROM chat_members WHERE chat_id = $1`, [chatId])).rows.map((r) => r.user_id as string);
      const people = (await this.people.listWith(client)).filter((p) => members.includes(p.id) && p.status === 'active');
      const handles = [...text.matchAll(/@([\p{L}\p{N}._-]+)/gu)].map((m) => m[1].toLowerCase());
      const mentions = people
        .filter((p) => handles.some((h) => h === p.email.split('@')[0].toLowerCase() || h === p.name.split(' ')[0].toLowerCase()))
        .map((p) => p.id);
      const r = await client.query(
        `INSERT INTO messages (tenant_id, chat_id, author_id, body, parent_id, mentions) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [ctx.tenantId, chatId, ctx.userId, text, body.parent_id || null, mentions]
      );
      await client.query(`UPDATE chats SET last_message_at = now() WHERE id = $1`, [chatId]);
      await client.query(`UPDATE chat_members SET last_read_at = now() WHERE chat_id = $1 AND user_id = $2`, [chatId, ctx.userId]);
      const me = people.find((p) => p.id === ctx.userId)?.name ?? 'Someone';
      // A message that deletes itself leaves no copy behind in the notifications.
      await this.notifications.notify(ctx, mentions, {
        type: 'mention',
        title: `${me} mentioned you${chat.kind === 'group' ? ` in ${chat.name}` : ''}${chat.auto_delete_hours ? '' : `: “${text.slice(0, 80)}”`}`,
        link: `/messenger?chat=${chatId}`,
      }, client);
      return r.rows[0].id as string;
    }, ctx);
    return { id };
  }

  async markRead(ctx: Ctx, chatId: string) {
    await this.assertMember(chatId, ctx);
    await this.db.query(`UPDATE chat_members SET last_read_at = now() WHERE chat_id = $1 AND user_id = $2`, [chatId, ctx.userId], ctx);
    return { read: true };
  }

  async setMuted(ctx: Ctx, chatId: string, muted: boolean) {
    await this.assertMember(chatId, ctx);
    await this.db.query(`UPDATE chat_members SET muted = $3 WHERE chat_id = $1 AND user_id = $2`, [chatId, ctx.userId, !!muted], ctx);
    return { muted: !!muted };
  }

  async editMessage(ctx: Ctx, messageId: string, body: { body?: string; delete?: boolean }) {
    const r = body?.delete
      ? await this.db.query(`UPDATE messages SET deleted_at = now() WHERE id = $1 AND author_id = $2 AND deleted_at IS NULL AND kind = 'text' RETURNING id`, [messageId, ctx.userId], ctx)
      : await this.db.query(
          `UPDATE messages SET body = $3, edited_at = now() WHERE id = $1 AND author_id = $2 AND deleted_at IS NULL AND kind = 'text' RETURNING id`,
          [messageId, ctx.userId, (() => { const t = String(body?.body ?? '').trim(); if (!t) throw new BadRequestException('Message cannot be empty'); return t; })()],
          ctx
        );
    if (!r.rows[0]) throw new ForbiddenException('You can only change your own messages');
    return { ok: true };
  }

  /** Without `showHistory` the new people see only what is written from now on. In a record's chat they become its observers, and in a project's chat people of the project, which takes the right to invite. */
  async addMembers(ctx: Ctx, chatId: string, ids: string[], showHistory = true) {
    const chat = await this.assertMember(chatId, ctx);
    if (chat.kind !== 'group') throw new BadRequestException('Add people to a group chat, not a one-to-one chat');
    const list = [...new Set(Array.isArray(ids) ? ids : [])];
    await this.db.transaction(async (client) => {
      await this.people.assertMembers(client, list, chat.project_id);
      if (chat.project_id) await this.intoProject(client, ctx, chat.project_id, list);
      for (const u of list) {
        await client.query(`INSERT INTO chat_members (tenant_id, chat_id, user_id, history_from) VALUES ($1, $2, $3, CASE WHEN $4 THEN NULL ELSE now() END) ON CONFLICT DO NOTHING`, [ctx.tenantId, chatId, u, showHistory]);
      }
      if (chat.record_type && chat.record_id) await observeFromChat(client, ctx, chat.record_type, chat.record_id, list);
      await this.notifications.notify(ctx, list, { type: 'chat_added', title: `You were added to the group “${chat.name}”`, link: `/messenger?chat=${chatId}` }, client);
    }, ctx);
    return this.getMessages(ctx, chatId);
  }

  private async intoProject(client: PoolClient, ctx: Ctx, projectId: string, ids: string[]) {
    const have = new Set((await client.query(`SELECT user_id FROM project_members WHERE project_id = $1`, [projectId])).rows.map((r) => r.user_id as string));
    const fresh = ids.filter((u) => !have.has(u));
    if (!fresh.length) return;
    if (!(await projectCan(client, projectId, 'invite'))) throw new ForbiddenException('You do not have permission to add people to this project. Ask its owner or a moderator.');
    for (const u of fresh) await client.query(`INSERT INTO project_members (tenant_id, project_id, user_id, role) VALUES ($1, $2, $3, 'member')`, [ctx.tenantId, projectId, u]);
    const name = (await client.query(`SELECT name FROM projects WHERE id = $1`, [projectId])).rows[0]?.name;
    await this.notifications.notify(ctx, fresh, { type: 'project_added', title: `You were added to the project: ${name}`, link: `/projects/${projectId}` }, client);
  }

  /** Messages delete themselves after this many hours, or stay with null. What was written before keeps the period it had. */
  async setAutoDelete(ctx: Ctx, chatId: string, body: { hours?: unknown }) {
    const hours = cleanInt(body?.hours, 'The time until messages are deleted', 1, 8760);
    await this.assertMember(chatId, ctx);
    if (!(await this.db.query(`SELECT chat_set_auto_delete($1, $2) AS ok`, [chatId, hours], ctx)).rows[0].ok) throw new ForbiddenException('Only the person who made this chat, those who run its project and admins can change this');
    return { auto_delete_hours: hours };
  }

  /** Takes someone out of a group: its maker may, and in a record's chat whoever may change the record. They stay the record's observer. */
  async removeMember(ctx: Ctx, chatId: string, userId: string) {
    if (userId === ctx.userId) return this.leave(ctx, chatId);
    const chat = await this.assertMember(chatId, ctx);
    if (chat.kind !== 'group') throw new BadRequestException('You can only take people out of group chats');
    if (chat.project_main) throw new BadRequestException('Everyone in the project is in its main chat. Remove them from the project instead.');
    await this.db.transaction(async (client) => {
      const tables = { lead: 'leads', deal: 'deals', contact: 'contacts', company: 'companies', invoice: 'invoices', item: 'crm_items' } as const;
      const may = chat.created_by === ctx.userId || (chat.project_id && (await projectCan(client, chat.project_id, 'settings'))) || (chat.record_type && chat.record_id && (await lockInScope(client, tables[chat.record_type], [chat.record_id])).length > 0);
      if (!may) throw new ForbiddenException(chat.record_type ? 'Only the person who started this chat, or someone who may change the record, can take people out' : 'Only the person who made this group can take people out');
      const r = await client.query(`DELETE FROM chat_members WHERE chat_id = $1 AND user_id = $2`, [chatId, userId]);
      if (!r.rowCount) throw new NotFoundException('They are not in this chat');
    }, ctx);
    return this.getMessages(ctx, chatId);
  }

  async leave(ctx: Ctx, chatId: string) {
    const chat = await this.assertMember(chatId, ctx);
    if (chat.kind !== 'group') throw new BadRequestException('You can only leave group chats');
    if (chat.project_main) throw new BadRequestException('This is the main chat of a project. Leave the project instead.');
    await this.db.query(`DELETE FROM chat_members WHERE chat_id = $1 AND user_id = $2`, [chatId, ctx.userId], ctx);
    return { left: true };
  }

  /** TSK-06: a task from a chat message that links back to it. */
  async taskFromMessage(ctx: Ctx, messageId: string, body: { title?: string; responsible_id?: string; deadline?: string; project_id?: string }) {
    const m = await this.db.query(`SELECT id, chat_id, body FROM messages WHERE id = $1 AND deleted_at IS NULL AND kind = 'text'`, [messageId], ctx);
    if (!m.rows[0]) throw new NotFoundException('Message not found');
    const msg = m.rows[0];
    const task = await this.tasks.createTask(ctx, {
      title: body?.title?.trim() || String(msg.body).split('\n')[0].slice(0, 120),
      description: msg.body,
      responsible_id: body?.responsible_id,
      deadline: body?.deadline,
      project_id: body?.project_id,
      source_message_id: msg.id,
    }, { enforceCustom: false });
    return task;
  }
}
