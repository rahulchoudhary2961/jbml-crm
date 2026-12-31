import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DatabaseService } from '../database/database.service.js';
import { PeopleService } from '../tasks/people.service.js';
import { TasksService } from '../tasks/tasks.service.js';
import { lockInScope } from '../common/access.js';
import { NotificationsService } from './notifications.service.js';
import { chatRecord, observeFromChat, type ObservedType } from './observers.js';

type Ctx = { tenantId: string; userId: string };

/** Messenger (COL-03). RLS keeps every chat visible to its members only. */
@Injectable()
export class ChatService {
  constructor(
    private db: DatabaseService,
    private people: PeopleService,
    private tasks: TasksService,
    private notifications: NotificationsService
  ) {}

  async listChats(ctx: Ctx) {
    const r = await this.db.query(
      `SELECT c.id, c.kind, c.name, c.created_by, c.record_type, c.last_message_at, me.muted, me.last_read_at,
              (SELECT array_agg(m.user_id) FROM chat_members m WHERE m.chat_id = c.id) AS member_ids,
              (SELECT json_build_object('body', x.body, 'author_id', x.author_id, 'created_at', x.created_at, 'deleted', x.deleted_at IS NOT NULL)
                 FROM messages x WHERE x.chat_id = c.id ORDER BY x.created_at DESC LIMIT 1) AS last_message,
              (SELECT count(*)::int FROM messages x WHERE x.chat_id = c.id AND x.created_at > me.last_read_at
                 AND x.author_id <> $1 AND x.deleted_at IS NULL) AS unread
       FROM chats c JOIN chat_members me ON me.chat_id = c.id AND me.user_id = $1
       ORDER BY c.last_message_at DESC`,
      [ctx.userId],
      ctx
    );
    return { chats: r.rows, unread_total: r.rows.filter((c) => !c.muted).reduce((s, c) => s + c.unread, 0) };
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

  async createGroup(ctx: Ctx, body: { name?: string; member_ids?: string[] }) {
    const name = String(body?.name ?? '').trim();
    if (!name) throw new BadRequestException('Give the group a name');
    const members = [...new Set([ctx.userId, ...(Array.isArray(body?.member_ids) ? body.member_ids : [])])];
    const id = randomUUID();
    await this.db.transaction(async (client) => {
      await this.people.assertMembers(client, members);
      await client.query(`INSERT INTO chats (id, tenant_id, kind, name, created_by) VALUES ($1, $2, 'group', $3, $4)`, [id, ctx.tenantId, name.slice(0, 100), ctx.userId]);
      for (const u of members) {
        await client.query(`INSERT INTO chat_members (tenant_id, chat_id, user_id) VALUES ($1, $2, $3)`, [ctx.tenantId, id, u]);
      }
      await this.notifications.notify(ctx, members, { type: 'chat_added', title: `You were added to the group “${name}”`, link: `/messenger?chat=${id}` }, client);
    }, ctx);
    return { id };
  }

  private async assertMember(chatId: string, ctx: Ctx) {
    const r = await this.db.query(`SELECT kind, name, created_by, record_type, record_id FROM chats WHERE id = $1 AND is_chat_member(id)`, [chatId], ctx);
    if (!r.rows[0]) throw new NotFoundException('Chat not found');
    return r.rows[0] as { kind: string; name: string | null; created_by: string; record_type: ObservedType | null; record_id: string | null };
  }

  async getMessages(ctx: Ctx, chatId: string) {
    const chat = await this.assertMember(chatId, ctx);
    const [members, messages, tasks] = await Promise.all([
      this.db.query(`SELECT user_id, last_read_at, muted FROM chat_members WHERE chat_id = $1`, [chatId], ctx),
      this.db.query(
        `SELECT id, author_id, CASE WHEN deleted_at IS NULL THEN body ELSE '' END AS body, parent_id, mentions,
                created_at, edited_at, deleted_at IS NOT NULL AS deleted
         FROM messages WHERE chat_id = $1 ORDER BY created_at LIMIT 2000`,
        [chatId],
        ctx
      ),
      this.db.query(
        `SELECT t.id, t.number, t.title, t.status, t.source_message_id FROM tasks t
         WHERE t.source_message_id IN (SELECT id FROM messages WHERE chat_id = $1)`,
        [chatId],
        ctx
      ),
    ]);
    const record = chat.record_type && chat.record_id ? await chatRecord(this.db, ctx, chat.record_type, chat.record_id) : null;
    return { chat: { id: chatId, kind: chat.kind, name: chat.name, created_by: chat.created_by, record }, members: members.rows, messages: messages.rows, tasks: tasks.rows };
  }

  async send(ctx: Ctx, chatId: string, body: { body?: string; parent_id?: string }) {
    const text = String(body?.body ?? '').trim();
    if (!text) throw new BadRequestException('Type a message first');
    if (text.length > 10000) throw new BadRequestException('Message is too long');
    const chat = await this.assertMember(chatId, ctx);
    const id = await this.db.transaction(async (client) => {
      if (body.parent_id) {
        const p = await client.query(`SELECT 1 FROM messages WHERE id = $1 AND chat_id = $2`, [body.parent_id, chatId]);
        if (!p.rows[0]) throw new BadRequestException('That message is not in this chat');
      }
      // @first-name or @email-name mentions people in this chat.
      const members = (await client.query(`SELECT user_id FROM chat_members WHERE chat_id = $1`, [chatId])).rows.map((r) => r.user_id as string);
      const people = (await this.people.listWith(client)).filter((p) => members.includes(p.id));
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
      await this.notifications.notify(ctx, mentions, {
        type: 'mention',
        title: `${me} mentioned you${chat.kind === 'group' ? ` in ${chat.name}` : ''}: “${text.slice(0, 80)}”`,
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
      ? await this.db.query(`UPDATE messages SET deleted_at = now() WHERE id = $1 AND author_id = $2 AND deleted_at IS NULL RETURNING id`, [messageId, ctx.userId], ctx)
      : await this.db.query(
          `UPDATE messages SET body = $3, edited_at = now() WHERE id = $1 AND author_id = $2 AND deleted_at IS NULL RETURNING id`,
          [messageId, ctx.userId, (() => { const t = String(body?.body ?? '').trim(); if (!t) throw new BadRequestException('Message cannot be empty'); return t; })()],
          ctx
        );
    if (!r.rows[0]) throw new ForbiddenException('You can only change your own messages');
    return { ok: true };
  }

  /** Without `showHistory` the new people see only what is written from now on. In a record's chat they become its observers. */
  async addMembers(ctx: Ctx, chatId: string, ids: string[], showHistory = true) {
    const chat = await this.assertMember(chatId, ctx);
    if (chat.kind !== 'group') throw new BadRequestException('Add people to a group chat, not a one-to-one chat');
    const list = [...new Set(Array.isArray(ids) ? ids : [])];
    await this.db.transaction(async (client) => {
      await this.people.assertMembers(client, list);
      for (const u of list) {
        await client.query(`INSERT INTO chat_members (tenant_id, chat_id, user_id, history_from) VALUES ($1, $2, $3, CASE WHEN $4 THEN NULL ELSE now() END) ON CONFLICT DO NOTHING`, [ctx.tenantId, chatId, u, showHistory]);
      }
      if (chat.record_type && chat.record_id) await observeFromChat(client, ctx, chat.record_type, chat.record_id, list);
      await this.notifications.notify(ctx, list, { type: 'chat_added', title: `You were added to the group “${chat.name}”`, link: `/messenger?chat=${chatId}` }, client);
    }, ctx);
    return this.getMessages(ctx, chatId);
  }

  /** Takes someone out of a group: its maker may, and in a record's chat whoever may change the record. They stay the record's observer. */
  async removeMember(ctx: Ctx, chatId: string, userId: string) {
    if (userId === ctx.userId) return this.leave(ctx, chatId);
    const chat = await this.assertMember(chatId, ctx);
    if (chat.kind !== 'group') throw new BadRequestException('You can only take people out of group chats');
    await this.db.transaction(async (client) => {
      const tables = { lead: 'leads', deal: 'deals', contact: 'contacts', company: 'companies', invoice: 'invoices', item: 'crm_items' } as const;
      const may = chat.created_by === ctx.userId || (chat.record_type && chat.record_id && (await lockInScope(client, tables[chat.record_type], [chat.record_id])).length > 0);
      if (!may) throw new ForbiddenException(chat.record_type ? 'Only the person who started this chat, or someone who may change the record, can take people out' : 'Only the person who made this group can take people out');
      const r = await client.query(`DELETE FROM chat_members WHERE chat_id = $1 AND user_id = $2`, [chatId, userId]);
      if (!r.rowCount) throw new NotFoundException('They are not in this chat');
    }, ctx);
    return this.getMessages(ctx, chatId);
  }

  async leave(ctx: Ctx, chatId: string) {
    const chat = await this.assertMember(chatId, ctx);
    if (chat.kind !== 'group') throw new BadRequestException('You can only leave group chats');
    await this.db.query(`DELETE FROM chat_members WHERE chat_id = $1 AND user_id = $2`, [chatId, ctx.userId], ctx);
    return { left: true };
  }

  /** TSK-06: a task from a chat message that links back to it. */
  async taskFromMessage(ctx: Ctx, messageId: string, body: { title?: string; responsible_id?: string; deadline?: string }) {
    const m = await this.db.query(`SELECT id, chat_id, body FROM messages WHERE id = $1 AND deleted_at IS NULL`, [messageId], ctx);
    if (!m.rows[0]) throw new NotFoundException('Message not found');
    const msg = m.rows[0];
    const task = await this.tasks.createTask(ctx, {
      title: body?.title?.trim() || String(msg.body).split('\n')[0].slice(0, 120),
      description: msg.body,
      responsible_id: body?.responsible_id,
      deadline: body?.deadline,
      source_message_id: msg.id,
    }, { enforceCustom: false });
    return task;
  }
}
