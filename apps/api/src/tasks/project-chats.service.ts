import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { PoolClient } from 'pg';
import { NotificationsService } from '../collab/notifications.service.js';
import { DatabaseService } from '../database/database.service.js';
import { FileStorage } from '../documents/storage.js';
import { PeopleService } from './people.service.js';
import { projectCan, requireProject, UUID, type Ctx } from './task-access.js';
import { cleanId, cleanIds, cleanInt } from './task-fields.js';

const PICTURES: [string, (b: Buffer) => boolean][] = [
  ['image/png', (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['image/jpeg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/webp', (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP'],
];
export const MAX_PICTURE_BYTES = 2 * 1024 * 1024;

/** The chats inside a project besides its main one (25977611, 26002835), and its picture. */
@Injectable()
export class ProjectChatsService {
  constructor(private db: DatabaseService, private people: PeopleService, private notifications: NotificationsService, private storage: FileStorage) {}

  /** The chats of a project the person is in: the main one first, then the one last written in. Task chats come from /task-chats?project_id=. */
  async list(ctx: Ctx, projectId: string) {
    return this.db.transaction(async (client) => {
      await this.project(client, projectId);
      return {
        chats: (await client.query(
          `SELECT c.id, c.name, c.project_main, c.created_by, c.last_message_at, c.auto_delete_hours, me.muted, (SELECT json_build_object('id', e.id, 'starts_at', e.starts_at) FROM project_meetings e WHERE e.chat_id = c.id) AS meeting, (SELECT count(*)::int FROM chat_members m WHERE m.chat_id = c.id) AS people,
                  (SELECT json_build_object('body', x.body, 'author_id', x.author_id, 'created_at', x.created_at, 'deleted', x.deleted_at IS NOT NULL, 'event', x.event) FROM messages x WHERE x.chat_id = c.id ORDER BY x.created_at DESC LIMIT 1) AS last_message,
                  (SELECT count(*)::int FROM messages x WHERE x.chat_id = c.id AND x.created_at > me.last_read_at AND x.author_id <> $2 AND x.deleted_at IS NULL) AS unread
             FROM chats c JOIN chat_members me ON me.chat_id = c.id AND me.user_id = $2 WHERE c.project_id = $1 ORDER BY c.project_main DESC, c.last_message_at DESC`, [projectId, ctx.userId])).rows,
      };
    }, ctx);
  }

  private async project(client: PoolClient, projectId: string) {
    const p = UUID.test(projectId) ? (await client.query(`SELECT id, name, archived_at, EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid) AS mine FROM projects p WHERE id = $1`, [projectId])).rows[0] : null;
    if (!p) throw new NotFoundException('Project not found');
    if (!p.mine) throw new ForbiddenException('Join the project to use its chats');
    return p as { id: string; name: string; archived_at: string | null };
  }

  /** Brings people into the project, for those who may invite. */
  private async bring(client: PoolClient, ctx: Ctx, p: { id: string; name: string }, ids: string[]) {
    const have = new Set((await client.query(`SELECT user_id FROM project_members WHERE project_id = $1`, [p.id])).rows.map((r) => r.user_id as string));
    const fresh = ids.filter((u) => !have.has(u));
    if (!fresh.length) return;
    if (!(await projectCan(client, p.id, 'invite'))) throw new ForbiddenException('You do not have permission to add people to this project. Ask its owner or a moderator.');
    for (const u of fresh) await client.query(`INSERT INTO project_members (tenant_id, project_id, user_id, role) VALUES ($1, $2, $3, 'member')`, [ctx.tenantId, p.id, u]);
    await this.notifications.notify(ctx, fresh, { type: 'project_added', title: `You were added to the project: ${p.name}`, link: `/projects/${p.id}` }, client);
  }

  /** A group chat for a part of the project. Whoever is named and not in the project yet joins it. */
  async create(ctx: Ctx, projectId: string, body: { name?: unknown; member_ids?: unknown; auto_delete_hours?: unknown }) {
    const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 100) : '';
    if (!name) throw new BadRequestException('Give the chat a name');
    const members = cleanIds(body?.member_ids, 'member_ids').filter((u) => u !== ctx.userId);
    const hours = cleanInt(body?.auto_delete_hours, 'The time until messages are deleted', 1, 8760);
    return this.db.transaction(async (client) => {
      const p = await this.project(client, projectId);
      if (p.archived_at) throw new BadRequestException('This project is archived');
      await this.people.assertMembers(client, members, projectId);
      await this.bring(client, ctx, p, members);
      const id = randomUUID();
      await client.query(`INSERT INTO chats (id, tenant_id, kind, name, created_by, project_id, auto_delete_hours) VALUES ($1, $2, 'group', $3, $4, $5, $6)`, [id, ctx.tenantId, name, ctx.userId, projectId, hours]);
      await client.query(`INSERT INTO chat_members (tenant_id, chat_id, user_id) VALUES ($1, $2, $3)`, [ctx.tenantId, id, ctx.userId]);
      for (const u of members) await client.query(`INSERT INTO chat_members (tenant_id, chat_id, user_id) VALUES ($1, $2, $3)`, [ctx.tenantId, id, u]);
      await this.notifications.notify(ctx, members, { type: 'chat_added', title: `You were added to the chat “${name}” in ${p.name}`, link: `/projects/${projectId}?tab=chat&chat=${id}` }, client);
      return { id };
    }, ctx);
  }

  /** The person's own group chats that could move into a project, with who would join the project by it. */
  async movable(ctx: Ctx, projectId: string) {
    return this.db.transaction(async (client) => {
      await this.project(client, projectId);
      return {
        chats: (await client.query(
          `SELECT c.id, c.name, COALESCE((SELECT array_agg(m.user_id) FROM chat_members m WHERE m.chat_id = c.id AND NOT EXISTS (SELECT 1 FROM project_members x WHERE x.project_id = $1 AND x.user_id = m.user_id)), '{}') AS joining
             FROM chats c WHERE c.kind = 'group' AND c.project_id IS NULL AND c.record_type IS NULL AND c.created_by = $2 AND is_chat_member(c.id) ORDER BY lower(c.name)`, [projectId, ctx.userId])).rows,
      };
    }, ctx);
  }

  /** For the owner of a group chat who may also invite to the project. Everyone in the chat is in the project from then on. */
  async move(ctx: Ctx, projectId: string, body: { chat_id?: unknown }) {
    const chatId = cleanId(body?.chat_id, 'chat_id');
    return this.db.transaction(async (client) => {
      const p = await this.project(client, projectId);
      if (p.archived_at) throw new BadRequestException('This project is archived');
      await requireProject(client, projectId, 'invite', 'move a chat into this project: it takes the right to invite people');
      const c = (await client.query(`SELECT id, kind, created_by, project_id, record_type FROM chats WHERE id = $1 AND is_chat_member(id) FOR UPDATE`, [chatId])).rows[0];
      if (!c) throw new NotFoundException('Chat not found');
      if (c.created_by !== ctx.userId) throw new ForbiddenException('Only the person who made the chat can move it');
      if (c.kind !== 'group' || c.project_id || c.record_type) throw new BadRequestException('Only a group chat that belongs to nothing else can move into a project');
      const ids = (await client.query(`SELECT m.user_id FROM chat_members m JOIN tenant_members() t ON t.id = m.user_id AND t.status = 'active' WHERE m.chat_id = $1`, [chatId])).rows.map((r) => r.user_id as string);
      await this.bring(client, ctx, p, ids);
      // Someone who has left the company is not brought into the project, and so not into its chats.
      await client.query(`DELETE FROM chat_members WHERE chat_id = $1 AND user_id <> ALL($2::uuid[])`, [chatId, ids]);
      await client.query(`UPDATE chats SET project_id = $2 WHERE id = $1`, [chatId, projectId]);
      return { id: chatId };
    }, ctx);
  }

  // ---- the picture ------------------------------------------------------------------------------------------------------------------

  async setPicture(ctx: Ctx, projectId: string, data: Buffer) {
    const type = PICTURES.find(([, is]) => is(data))?.[0];
    if (!type) throw new BadRequestException('Choose a PNG, JPEG or WebP picture');
    await this.db.transaction((client) => requireProject(client, projectId, 'settings', 'change this project'), ctx);
    const stored = await this.storage.put(ctx, 'projects', type, data);
    try {
      await this.db.transaction(async (client) => {
        await requireProject(client, projectId, 'settings', 'change this project');
        await client.query(`UPDATE projects SET avatar_file_id = $2 WHERE id = $1`, [projectId, stored.id]);
      }, ctx);
    } catch (err) {
      await this.storage.delete(ctx, stored.id).catch(() => undefined);
      throw err;
    }
    return { avatar_id: stored.id };
  }
  async removePicture(ctx: Ctx, projectId: string) {
    return this.db.transaction(async (client) => {
      await requireProject(client, projectId, 'settings', 'change this project');
      await client.query(`UPDATE projects SET avatar_file_id = NULL WHERE id = $1`, [projectId]);
      return { avatar_id: null };
    }, ctx);
  }
  async picture(ctx: Ctx, projectId: string) {
    const f = UUID.test(projectId) ? (await this.db.query(`SELECT avatar_file_id AS id FROM projects WHERE id = $1`, [projectId], ctx)).rows[0]?.id : null;
    const stored = f && (await this.storage.get(ctx, f));
    if (!stored) throw new NotFoundException('This project has no picture');
    return { data: stored.data as Buffer, contentType: stored.contentType as string };
  }
}
