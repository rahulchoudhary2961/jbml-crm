import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { PoolClient } from 'pg';
import { cleanFileName } from '../activities/activity-files.service.js';
import { NotificationsService } from '../collab/notifications.service.js';
import { DatabaseService } from '../database/database.service.js';
import { FileStorage } from '../documents/storage.js';
import { projectCan, requireProject, UUID, type Ctx } from './task-access.js';
import { cleanDay, cleanIds, cleanMoment, cleanText, oneOf } from './task-fields.js';
import { cleanType } from './task-work.service.js';

const PAGE = 20;
const DAY = 86_400_000;
const MAX_FILES = 1000;
type State = 'pending' | 'published' | 'hidden';

/** The feed, the calendar and the files of a project (25991003, 25977611, 25990819). Row-level security holds the same permissions. */
@Injectable()
export class ProjectContentService {
  constructor(private db: DatabaseService, private notifications: NotificationsService, private storage: FileStorage) {}

  /** An archived project can be read, not added to. */
  private async open(client: PoolClient, projectId: string, action: string, what: string) {
    await requireProject(client, projectId, action, what);
    const p = (await client.query(`SELECT name, archived_at FROM projects WHERE id = $1`, [projectId])).rows[0];
    if (p.archived_at) throw new BadRequestException('This project is archived. Restore it first.');
    return p as { name: string };
  }

  // ---- feed -------------------------------------------------------------------------------------------------------------------------

  /** Whether this person's words are read at once or wait for approval. */
  private async publishes(client: PoolClient, projectId: string, kind: 'post' | 'comment'): Promise<State> {
    if (await projectCan(client, projectId, `${kind}_create`)) return 'published';
    if (await projectCan(client, projectId, `${kind}_premod`)) return 'pending';
    throw new ForbiddenException(kind === 'post' ? 'You do not have permission to write in the feed of this project' : 'You do not have permission to comment in this project');
  }

  /** Tells those who decide that something waits. */
  private async waits(client: PoolClient, ctx: Ctx, projectId: string, action: string, title: string) {
    const r = await client.query(
      `SELECT m.user_id FROM project_members m JOIN projects p ON p.id = m.project_id WHERE p.id = $1 AND (m.role = 'owner' OR (m.role = 'moderator' AND COALESCE(p.permissions ->> $2, 'moderators') <> 'owner'))`, [projectId, action]);
    await this.notifications.notify(ctx, r.rows.map((x) => x.user_id), { type: 'project_post_waits', title, link: `/projects/${projectId}?tab=feed` }, client);
  }

  async feed(ctx: Ctx, projectId: string, q: { skip?: string; waiting?: string } = {}) {
    const skip = Math.max(0, Number.parseInt(q.skip ?? '0', 10) || 0);
    return this.db.transaction(async (client) => {
      await requireProject(client, projectId, 'post_view', 'read the feed of this project');
      const posts = (await client.query(
        `SELECT id, author_id, body, status, created_at, edited_at FROM project_posts p WHERE project_id = $1 AND (NOT $2 OR status = 'pending' OR EXISTS (SELECT 1 FROM project_post_comments c WHERE c.post_id = p.id AND c.status = 'pending'))
          ORDER BY created_at DESC, id LIMIT $3 OFFSET $4`, [projectId, q.waiting === '1', PAGE + 1, skip])).rows;
      const more = posts.length > PAGE;
      const page = posts.slice(0, PAGE);
      const comments = (await client.query(`SELECT id, post_id, author_id, body, status, created_at, edited_at FROM project_post_comments WHERE post_id = ANY($1::uuid[]) ORDER BY created_at, id`, [page.map((p) => p.id)])).rows;
      const waiting = (await client.query(
        `SELECT (SELECT count(*) FROM project_posts WHERE project_id = $1 AND status = 'pending')::int + (SELECT count(*) FROM project_post_comments c JOIN project_posts p ON p.id = c.post_id WHERE p.project_id = $1 AND c.status = 'pending')::int AS n`, [projectId])).rows[0].n as number;
      return { posts: page.map((p) => ({ ...p, comments: comments.filter((c) => c.post_id === p.id) })), more, waiting };
    }, ctx);
  }

  async addPost(ctx: Ctx, projectId: string, body: { body?: unknown }) {
    const text = cleanText(body?.body, 'The post', 20_000);
    if (!text) throw new BadRequestException('Write something first');
    return this.db.transaction(async (client) => {
      const p = await this.open(client, projectId, 'post_view', 'read the feed of this project');
      const status = await this.publishes(client, projectId, 'post');
      const id = (await client.query(`INSERT INTO project_posts (tenant_id, project_id, author_id, body, status) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [ctx.tenantId, projectId, ctx.userId, text, status])).rows[0].id as string;
      if (status === 'pending') await this.waits(client, ctx, projectId, 'post_hide', `A post waits for approval in ${p.name}`);
      return { id, status };
    }, ctx);
  }

  private async post(client: PoolClient, projectId: string, id: string) {
    const r = UUID.test(projectId) && UUID.test(id) ? (await client.query(`SELECT * FROM project_posts WHERE id = $1 AND project_id = $2`, [id, projectId])).rows[0] : null;
    if (!r) throw new NotFoundException('Post not found. It may have been deleted.');
    return r as { id: string; author_id: string; status: State; body: string };
  }

  /** Changes the words, which is for the author and whoever moderates posts; or hides or approves it. */
  async changePost(ctx: Ctx, projectId: string, id: string, body: { body?: unknown; status?: unknown }) {
    return this.db.transaction(async (client) => {
      const was = await this.post(client, projectId, id);
      const p = await this.open(client, projectId, 'post_view', 'read the feed of this project');
      if (body?.body !== undefined) {
        const text = cleanText(body.body, 'The post', 20_000);
        if (!text) throw new BadRequestException('A post cannot be empty. Delete it instead.');
        const moderates = await projectCan(client, projectId, 'post_moderate');
        if (was.author_id !== ctx.userId && !moderates) throw new ForbiddenException('You can only change your own posts');
        // What was approved is not what it says now: without the right to publish, it waits again. So does one that was hidden.
        const status = moderates || was.status === 'pending' ? was.status : was.status === 'hidden' ? 'pending' : await this.publishes(client, projectId, 'post');
        await client.query(`UPDATE project_posts SET body = $2, edited_at = now(), status = $3 WHERE id = $1`, [id, text, status]);
        if (status === 'pending' && was.status !== 'pending') await this.waits(client, ctx, projectId, 'post_hide', `A changed post waits for approval in ${p.name}`);
      }
      if (body?.status !== undefined) {
        const status = oneOf(body.status, ['published', 'hidden'] as const, 'status');
        await requireProject(client, projectId, 'post_hide', 'hide or approve posts in this project');
        await client.query(`UPDATE project_posts SET status = $2 WHERE id = $1`, [id, status]);
        if (status === 'published' && was.status === 'pending') await this.notifications.notify(ctx, [was.author_id], { type: 'project_post_approved', title: `Your post in ${p.name} was approved`, link: `/projects/${projectId}?tab=feed` }, client);
      }
      return { id };
    }, ctx);
  }
  async removePost(ctx: Ctx, projectId: string, id: string) {
    return this.db.transaction(async (client) => {
      const was = await this.post(client, projectId, id);
      if (was.author_id !== ctx.userId) await requireProject(client, projectId, 'post_moderate', 'delete the posts of others');
      await client.query(`DELETE FROM project_posts WHERE id = $1`, [id]);
      return { deleted: true };
    }, ctx);
  }

  async addComment(ctx: Ctx, projectId: string, postId: string, body: { body?: unknown }) {
    const text = cleanText(body?.body, 'The comment', 5000);
    if (!text) throw new BadRequestException('Write something first');
    return this.db.transaction(async (client) => {
      const post = await this.post(client, projectId, postId);
      const p = await this.open(client, projectId, 'comment_view', 'read the comments of this project');
      const status = await this.publishes(client, projectId, 'comment');
      const id = (await client.query(`INSERT INTO project_post_comments (tenant_id, post_id, author_id, body, status) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [ctx.tenantId, postId, ctx.userId, text, status])).rows[0].id as string;
      if (status === 'pending') await this.waits(client, ctx, projectId, 'comment_moderate', `A comment waits for approval in ${p.name}`);
      else await this.notifications.notify(ctx, [post.author_id], { type: 'project_comment', title: `New comment on your post in ${p.name}`, link: `/projects/${projectId}?tab=feed` }, client);
      return { id, status };
    }, ctx);
  }
  private async comment(client: PoolClient, projectId: string, postId: string, id: string) {
    await this.post(client, projectId, postId);
    const c = UUID.test(id) ? (await client.query(`SELECT * FROM project_post_comments WHERE id = $1 AND post_id = $2`, [id, postId])).rows[0] : null;
    if (!c) throw new NotFoundException('Comment not found. It may have been deleted.');
    return c as { id: string; author_id: string; status: State };
  }
  async changeComment(ctx: Ctx, projectId: string, postId: string, id: string, body: { body?: unknown; status?: unknown }) {
    return this.db.transaction(async (client) => {
      const was = await this.comment(client, projectId, postId, id);
      const p = await this.open(client, projectId, 'comment_view', 'read the comments of this project');
      if (body?.body !== undefined) {
        if (was.author_id !== ctx.userId) throw new ForbiddenException('You can only change your own comments');
        const text = cleanText(body.body, 'The comment', 5000);
        if (!text) throw new BadRequestException('A comment cannot be empty. Delete it instead.');
        const status = (await projectCan(client, projectId, 'comment_moderate')) || was.status === 'pending' ? was.status : was.status === 'hidden' ? 'pending' : await this.publishes(client, projectId, 'comment');
        await client.query(`UPDATE project_post_comments SET body = $2, edited_at = now(), status = $3 WHERE id = $1`, [id, text, status]);
        if (status === 'pending' && was.status !== 'pending') await this.waits(client, ctx, projectId, 'comment_moderate', `A changed comment waits for approval in ${p.name}`);
      }
      if (body?.status !== undefined) {
        const status = oneOf(body.status, ['published', 'hidden'] as const, 'status');
        await requireProject(client, projectId, 'comment_moderate', 'hide or approve comments in this project');
        await client.query(`UPDATE project_post_comments SET status = $2 WHERE id = $1`, [id, status]);
      }
      return { id };
    }, ctx);
  }
  async removeComment(ctx: Ctx, projectId: string, postId: string, id: string) {
    return this.db.transaction(async (client) => {
      const was = await this.comment(client, projectId, postId, id);
      if (was.author_id !== ctx.userId) await requireProject(client, projectId, 'comment_moderate', 'delete the comments of others');
      await client.query(`DELETE FROM project_post_comments WHERE id = $1`, [id]);
      return { deleted: true };
    }, ctx);
  }

  // ---- calendar ---------------------------------------------------------------------------------------------------------------------

  private cleanMeeting(body: Record<string, unknown>, all: boolean) {
    const out: Record<string, unknown> = {};
    if (all || body.title !== undefined) {
      const t = cleanText(body.title, 'The title', 200);
      if (!t) throw new BadRequestException('Give the meeting a title');
      out.title = t;
    }
    if (body.description !== undefined) out.description = cleanText(body.description, 'The description', 5000);
    if (body.location !== undefined) out.location = cleanText(body.location, 'The place', 300);
    for (const k of ['starts_at', 'ends_at'] as const) if (all || body[k] !== undefined) {
      const at = cleanMoment(body[k], k);
      if (!at) throw new BadRequestException('Choose when the meeting starts and ends');
      out[k] = at;
    }
    return out;
  }
  private static times(starts: unknown, ends: unknown) {
    const [a, b] = [new Date(starts as string).getTime(), new Date(ends as string).getTime()];
    if (b <= a) throw new BadRequestException('The meeting ends before it starts');
    if (b - a > 31 * DAY) throw new BadRequestException('A meeting can be at most 31 days long');
  }

  /** Meetings that touch these days, in India time. */
  async meetings(ctx: Ctx, projectId: string, q: { from?: string; to?: string }) {
    const from = cleanDay(q.from, 'from'), to = cleanDay(q.to, 'to');
    if (!from || !to || to < from || Date.parse(to) - Date.parse(from) > 400 * DAY) throw new BadRequestException('Choose the days to show');
    return this.db.transaction(async (client) => {
      await requireProject(client, projectId, 'calendar_view', 'see the calendar of this project');
      return { meetings: (await client.query(`${MEETING} WHERE e.project_id = $1 AND e.starts_at < ($3::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata' AND e.ends_at > $2::date::timestamp AT TIME ZONE 'Asia/Kolkata' ORDER BY e.starts_at, e.id LIMIT 500`, [projectId, from, to])).rows };
    }, ctx);
  }
  private async meeting(client: PoolClient, projectId: string, id: string) {
    const m = UUID.test(projectId) && UUID.test(id) ? (await client.query(`${MEETING} WHERE e.id = $1 AND e.project_id = $2`, [id, projectId])).rows[0] : null;
    if (!m) throw new NotFoundException('Meeting not found. It may have been cancelled.');
    return m as Record<string, any>;
  }
  getMeeting(ctx: Ctx, projectId: string, id: string) {
    return this.db.transaction((client) => this.meeting(client, projectId, id), ctx);
  }
  private async members(client: PoolClient, projectId: string, ids: string[]) {
    const n = (await client.query(`SELECT count(*)::int AS n FROM project_members m JOIN project_people() t ON t.id = m.user_id AND t.status = 'active' WHERE m.project_id = $1 AND m.user_id = ANY($2::uuid[])`, [projectId, ids])).rows[0].n;
    if (n !== ids.length) throw new BadRequestException('Only people of the project can be invited. Add them to the project first.');
  }

  /** A meeting, with a chat of its own for the people invited. */
  async addMeeting(ctx: Ctx, projectId: string, body: Record<string, unknown>) {
    const row = this.cleanMeeting(body ?? {}, true);
    ProjectContentService.times(row.starts_at, row.ends_at);
    const people = [...new Set([ctx.userId, ...cleanIds(body?.user_ids, 'user_ids')])];
    return this.db.transaction(async (client) => {
      const p = await this.open(client, projectId, 'calendar_add', 'add meetings to this project');
      if (!(await client.query(`SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2`, [projectId, ctx.userId])).rows.length) throw new ForbiddenException('Join the project to add a meeting');
      await this.members(client, projectId, people);
      const chat = randomUUID(), id = randomUUID();
      await client.query(`INSERT INTO chats (id, tenant_id, kind, name, created_by, project_id) VALUES ($1, $2, 'group', $3, $4, $5)`, [chat, ctx.tenantId, (row.title as string).slice(0, 100), ctx.userId, projectId]);
      for (const u of people) await client.query(`INSERT INTO chat_members (tenant_id, chat_id, user_id) VALUES ($1, $2, $3)`, [ctx.tenantId, chat, u]);
      Object.assign(row, { id, tenant_id: ctx.tenantId, project_id: projectId, created_by: ctx.userId, chat_id: chat });
      await client.query(`INSERT INTO project_meetings (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
      for (const u of people) await client.query(`INSERT INTO project_meeting_people (tenant_id, meeting_id, user_id, answer) VALUES ($1, $2, $3, $4)`, [ctx.tenantId, id, u, u === ctx.userId ? 'yes' : 'invited']);
      await this.tell(client, ctx, people, 'meeting_invited', `Meeting in ${p.name}: ${row.title as string}, ${when(row.starts_at as string)}`, projectId, id);
      return this.meeting(client, projectId, id);
    }, ctx);
  }
  private tell(client: PoolClient, ctx: Ctx, to: string[], type: string, title: string, projectId: string, id: string) {
    return this.notifications.notify(ctx, to, { type, title, link: `/projects/${projectId}?tab=calendar&meeting=${id}` }, client);
  }

  /** The organiser, or whoever may change meetings here, changes it; its people change with it in the meeting's chat. */
  async changeMeeting(ctx: Ctx, projectId: string, id: string, body: Record<string, unknown>) {
    const row = this.cleanMeeting(body ?? {}, false);
    const people = body?.user_ids === undefined ? null : cleanIds(body.user_ids, 'user_ids');
    return this.db.transaction(async (client) => {
      const was = await this.meeting(client, projectId, id);
      const p = await this.open(client, projectId, 'calendar_view', 'see the calendar of this project');
      if (!was.may_edit) throw new ForbiddenException('Only the organiser, or someone who may change meetings in this project, can do that');
      ProjectContentService.times(row.starts_at ?? was.starts_at, row.ends_at ?? was.ends_at);
      const cols = Object.keys(row);
      if (cols.length) await client.query(`UPDATE project_meetings SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...Object.values(row)]);
      const before = (was.people as { user_id: string }[]).map((x) => x.user_id);
      let now = before;
      if (people) {
        now = [...new Set([was.created_by as string, ...people])].filter((u) => u !== was.created_by || before.includes(u));
        const fresh = now.filter((u) => !before.includes(u)), gone = before.filter((u) => !now.includes(u));
        await this.members(client, projectId, fresh);
        for (const u of fresh) await client.query(`INSERT INTO project_meeting_people (tenant_id, meeting_id, user_id) VALUES ($1, $2, $3)`, [ctx.tenantId, id, u]);
        await client.query(`DELETE FROM project_meeting_people WHERE meeting_id = $1 AND user_id = ANY($2::uuid[])`, [id, gone]);
        await client.query(`SELECT project_meeting_chat_sync($1)`, [id]);
        await this.tell(client, ctx, fresh, 'meeting_invited', `Meeting in ${p.name}: ${(row.title ?? was.title) as string}, ${when((row.starts_at ?? was.starts_at) as string)}`, projectId, id);
        await this.tell(client, ctx, gone, 'meeting_cancelled', `You are no longer invited to: ${was.title}`, projectId, id);
      }
      if (row.title) await client.query(`SELECT project_meeting_chat_sync($1)`, [id]);
      const moved = (row.starts_at && new Date(row.starts_at as string).getTime() !== new Date(was.starts_at).getTime()) || (row.ends_at && new Date(row.ends_at as string).getTime() !== new Date(was.ends_at).getTime());
      if (moved) {
        // A new time is a new question.
        await client.query(`SELECT project_meeting_ask_again($1)`, [id]);
        await this.tell(client, ctx, now.filter((u) => before.includes(u)), 'meeting_moved', `Meeting moved: ${(row.title ?? was.title) as string}, ${when((row.starts_at ?? was.starts_at) as string)}`, projectId, id);
      }
      return this.meeting(client, projectId, id);
    }, ctx);
  }
  async answer(ctx: Ctx, projectId: string, id: string, body: { answer?: unknown }) {
    const answer = oneOf(body?.answer, ['yes', 'no'] as const, 'answer');
    return this.db.transaction(async (client) => {
      const m = await this.meeting(client, projectId, id);
      const r = await client.query(`UPDATE project_meeting_people SET answer = $3 WHERE meeting_id = $1 AND user_id = $2`, [id, ctx.userId, answer]);
      if (!r.rowCount) throw new ForbiddenException('You are not invited to this meeting');
      const me = (await client.query(`SELECT COALESCE(full_name, email) AS name FROM project_people() WHERE id = $1`, [ctx.userId])).rows[0]?.name ?? 'Someone';
      await this.tell(client, ctx, [m.created_by], 'meeting_answer', `${me} ${answer === 'yes' ? 'will attend' : 'will not attend'}: ${m.title}`, projectId, id);
      return this.meeting(client, projectId, id);
    }, ctx);
  }
  /** Cancels it. Its chat stays in the project with the people who were invited. */
  async removeMeeting(ctx: Ctx, projectId: string, id: string) {
    return this.db.transaction(async (client) => {
      const m = await this.meeting(client, projectId, id);
      if (!m.may_edit) throw new ForbiddenException('Only the organiser, or someone who may change meetings in this project, can do that');
      await client.query(`DELETE FROM project_meetings WHERE id = $1`, [id]);
      await this.notifications.notify(ctx, (m.people as { user_id: string }[]).map((x) => x.user_id), { type: 'meeting_cancelled', title: `Meeting cancelled: ${m.title}`, link: `/projects/${projectId}?tab=calendar` }, client);
      return { deleted: true };
    }, ctx);
  }

  // ---- files ------------------------------------------------------------------------------------------------------------------------

  /** Files kept with the project, and those of its tasks the person can see. */
  async files(ctx: Ctx, projectId: string) {
    return this.db.transaction(async (client) => {
      await requireProject(client, projectId, 'files_view', 'see the files of this project');
      const r = await client.query(
        `SELECT * FROM (
           SELECT f.id, NULL::uuid AS task_id, NULL::int AS task_number, NULL::text AS task_title, f.name, f.content_type AS type, f.size_bytes AS size, f.created_by AS added_by, f.created_at AS added_at,
                  (f.created_by = $2 OR project_can(f.project_id, 'files_delete')) AS may_delete FROM project_files f WHERE f.project_id = $1
           UNION ALL SELECT f.id, f.task_id, t.number, t.title, f.name, f.content_type, f.size_bytes, f.created_by, f.created_at, false FROM task_files f JOIN tasks t ON t.id = f.task_id WHERE t.project_id = $1) x
          ORDER BY added_at DESC LIMIT 500`, [projectId, ctx.userId]);
      return { files: r.rows };
    }, ctx);
  }
  async addFile(ctx: Ctx, projectId: string, given: { name?: unknown; type?: unknown }, data: Buffer) {
    const name = cleanFileName(given.name);
    const type = cleanType(given.type);
    if (!data.length) throw new BadRequestException('That file is empty');
    const room = async (client: PoolClient) => {
      await this.open(client, projectId, 'files_add', 'add files to this project');
      if ((await client.query(`SELECT count(*)::int AS n FROM project_files WHERE project_id = $1`, [projectId])).rows[0].n >= MAX_FILES) throw new BadRequestException(`A project can keep at most ${MAX_FILES.toLocaleString('en-IN')} files of its own`);
    };
    // Asked before the bytes are kept, so a refusal leaves nothing behind, and again when the file is written down.
    await this.db.transaction(room, ctx);
    const stored = await this.storage.put(ctx, 'projects', type, data);
    try {
      return await this.db.transaction(async (client) => {
        await room(client);
        const id = randomUUID();
        await client.query(`INSERT INTO project_files (id, tenant_id, project_id, file_id, name, content_type, size_bytes, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [id, ctx.tenantId, projectId, stored.id, name, type, data.length, ctx.userId]);
        return { id };
      }, ctx);
    } catch (err) {
      await this.storage.delete(ctx, stored.id).catch(() => undefined);
      throw err;
    }
  }
  async readFile(ctx: Ctx, projectId: string, id: string) {
    const f = UUID.test(projectId) && UUID.test(id) ? (await this.db.query(`SELECT file_id, name, content_type FROM project_files WHERE id = $1 AND project_id = $2`, [id, projectId], ctx)).rows[0] : null;
    const stored = f && (await this.storage.get(ctx, f.file_id));
    if (!stored) throw new NotFoundException('File not found. It may have been removed.');
    return { data: stored.data as Buffer, contentType: f.content_type as string, filename: f.name as string };
  }
  async removeFile(ctx: Ctx, projectId: string, id: string) {
    return this.db.transaction(async (client) => {
      const f = UUID.test(projectId) && UUID.test(id) ? (await client.query(`SELECT created_by FROM project_files WHERE id = $1 AND project_id = $2`, [id, projectId])).rows[0] : null;
      if (!f) throw new NotFoundException('File not found. It may have been removed.');
      if (f.created_by !== ctx.userId) await requireProject(client, projectId, 'files_delete', 'remove the files of others');
      await client.query(`DELETE FROM project_files WHERE id = $1`, [id]);
      return { deleted: true };
    }, ctx);
  }
}

const MEETING = `SELECT e.id, e.project_id, e.title, e.description, e.location, e.starts_at, e.ends_at, e.created_by, e.chat_id, COALESCE(is_chat_member(e.chat_id), false) AS in_chat, project_meeting_can(e.id, 'edit') AS may_edit,
  COALESCE((SELECT json_agg(json_build_object('user_id', p.user_id, 'answer', p.answer) ORDER BY p.user_id = e.created_by DESC, p.user_id) FROM project_meeting_people p WHERE p.meeting_id = e.id), '[]') AS people FROM project_meetings e`;
const when = (iso: string | Date) => `${new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date(iso))} IST`;
