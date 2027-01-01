import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { companyTime } from '../automation/company-time.js';
import { cleanFileName } from '../activities/activity-files.service.js';
import { showDeleted } from '../common/recycle.js';
import { withCompanyWide } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';
import { FileStorage } from '../documents/storage.js';
import { deadlinePresets, inWorkingDays } from './working-days.js';
import { openTask, taskFor, taskRights, UUID, type Ctx } from './task-access.js';
import { cleanId, cleanIds, cleanInt, cleanMoment, cleanTags, cleanText, oneOf } from './task-fields.js';
import { TasksService } from './tasks.service.js';

export const MAX_TASK_FILES = 100;
export const MAX_BULK = 200;
export const BULK_ACTIONS = ['complete', 'start', 'deadline', 'move_deadline', 'no_approval', 'responsible', 'creator', 'add_helper', 'add_watcher', 'mute', 'unmute', 'favourite', 'unfavourite', 'project', 'add_tags', 'delete'] as const;
export const cleanType = (v: unknown) => (typeof v === 'string' && v.length <= 100 && /^[a-z0-9][\w.+-]*\/[a-z0-9][\w.+-]*$/i.test(v) ? v.toLowerCase() : 'application/octet-stream');

/** The work around a task: time (TSK-11), summaries (TSK-13), files (TSK-01), each person's own marks and group actions (TSK-16). */
@Injectable()
export class TaskWorkService {
  constructor(private db: DatabaseService, private storage: FileStorage, private tasks: TasksService) {}

  private run(ctx: Ctx, taskId: string, fn: (client: PoolClient) => Promise<unknown>) {
    return this.db.transaction(async (client) => {
      await fn(client);
      return this.tasks.loadTask(client, taskId, ctx);
    }, ctx);
  }

  // ---- time ---------------------------------------------------------------------------------------------------------------------

  /** Starts the person's timer here and stops the one they had running elsewhere: one per person. */
  startTimer(ctx: Ctx, taskId: string) {
    return this.run(ctx, taskId, async (client) => {
      const { task, rights } = await taskFor(client, taskId, ['work'], 'record time on this task');
      if (task.status === 'done') throw new BadRequestException('This task is completed. Reopen it to record time.');
      if (task.status === 'review') throw new BadRequestException('This task is waiting for review');
      // The person's own timers, wherever they run: also on a task they have since lost sight of.
      await withCompanyWide(client, () =>
        client.query(`UPDATE task_time_entries SET ended_at = now(), seconds = GREATEST(0, extract(epoch FROM now() - started_at))::int WHERE user_id = $1 AND ended_at IS NULL AND task_id <> $2`, [ctx.userId, taskId])
      );
      const running = await client.query(`SELECT 1 FROM task_time_entries WHERE user_id = $1 AND ended_at IS NULL`, [ctx.userId]);
      if (!running.rows.length) await client.query(`INSERT INTO task_time_entries (tenant_id, task_id, user_id, source) VALUES ($1, $2, $3, 'timer')`, [ctx.tenantId, taskId, ctx.userId]);
      if (!task.track_time) await client.query(`UPDATE tasks SET track_time = true WHERE id = $1`, [taskId]);
      if (task.status !== 'in_progress') await this.tasks.changeStatus(client, ctx, taskId, 'in_progress', { rights });
    });
  }

  stopTimer(ctx: Ctx, taskId: string) {
    return this.run(ctx, taskId, async (client) => {
      await openTask(client, taskId);
      const r = await client.query(`UPDATE task_time_entries SET ended_at = now(), seconds = GREATEST(0, extract(epoch FROM now() - started_at))::int WHERE task_id = $1 AND user_id = $2 AND ended_at IS NULL`, [taskId, ctx.userId]);
      if (!r.rowCount) throw new BadRequestException('Your timer is not running on this task');
    });
  }

  /** The task the person's timer runs on, for the bar at the top of the screen. */
  async running(ctx: Ctx) {
    const r = await this.db.query(`SELECT t.id, t.number, t.title, e.started_at FROM task_time_entries e JOIN tasks t ON t.id = e.task_id WHERE e.user_id = $1 AND e.ended_at IS NULL`, [ctx.userId], ctx);
    return { timer: r.rows[0] ?? null };
  }

  private cleanEntry(body: { started_at?: unknown; minutes?: unknown; comment?: unknown }) {
    const start = cleanMoment(body?.started_at, 'started_at') ?? new Date().toISOString();
    const minutes = cleanInt(body?.minutes, 'Minutes', 1, 1440);
    if (minutes === null) throw new BadRequestException('Enter how long it took');
    if (new Date(start) > new Date()) throw new BadRequestException('Time cannot be recorded for a day still to come');
    return { start, minutes, comment: cleanText(body?.comment, 'The comment', 1000) };
  }

  addTime(ctx: Ctx, taskId: string, body: { started_at?: string; minutes?: number; comment?: string }) {
    const e = this.cleanEntry(body);
    return this.run(ctx, taskId, async (client) => {
      const { task } = await taskFor(client, taskId, ['work'], 'record time on this task');
      await client.query(
        `INSERT INTO task_time_entries (tenant_id, task_id, user_id, source, started_at, ended_at, seconds, comment) VALUES ($1, $2, $3, 'manual', $4::timestamptz, $4::timestamptz + make_interval(mins => $5::int), $5::int * 60, $6)`,
        [ctx.tenantId, taskId, ctx.userId, e.start, e.minutes, e.comment]
      );
      if (!task.track_time) await client.query(`UPDATE tasks SET track_time = true WHERE id = $1`, [taskId]);
      await this.tasks.addHistory(client, ctx, taskId, 'time_added', null, `${e.minutes} min`);
    });
  }

  private async ownEntry(client: PoolClient, ctx: Ctx, taskId: string, id: string) {
    await openTask(client, taskId);
    const e = UUID.test(id) ? (await client.query(`SELECT * FROM task_time_entries WHERE id = $1 AND task_id = $2 FOR UPDATE`, [id, taskId])).rows[0] : null;
    if (!e) throw new NotFoundException('Time record not found');
    if (e.user_id !== ctx.userId && !(await taskRights(client, taskId)).edit) throw new ForbiddenException("You cannot change someone else's time");
    if (!e.ended_at) throw new BadRequestException('Stop the timer first');
    return e;
  }

  updateTime(ctx: Ctx, taskId: string, id: string, body: { started_at?: string; minutes?: number; comment?: string }) {
    const e = this.cleanEntry(body);
    return this.run(ctx, taskId, async (client) => {
      const was = await this.ownEntry(client, ctx, taskId, id);
      await client.query(`UPDATE task_time_entries SET started_at = $2::timestamptz, ended_at = $2::timestamptz + make_interval(mins => $3::int), seconds = $3::int * 60, comment = $4 WHERE id = $1`, [id, e.start, e.minutes, e.comment]);
      await this.tasks.addHistory(client, ctx, taskId, 'time_changed', `${Math.round(was.seconds / 60)} min`, `${e.minutes} min`);
    });
  }

  removeTime(ctx: Ctx, taskId: string, id: string) {
    return this.run(ctx, taskId, async (client) => {
      const was = await this.ownEntry(client, ctx, taskId, id);
      await client.query(`DELETE FROM task_time_entries WHERE id = $1`, [id]);
      await this.tasks.addHistory(client, ctx, taskId, 'time_removed', `${Math.round(was.seconds / 60)} min`, null);
    });
  }

  // ---- status summaries -----------------------------------------------------------------------------------------------------------

  addResult(ctx: Ctx, taskId: string, body: { body?: string; comment_id?: string }) {
    return this.run(ctx, taskId, async (client) => {
      const { task } = await taskFor(client, taskId, ['work'], 'add a summary to this task');
      const commentId = cleanId(body?.comment_id, 'comment_id');
      const c = commentId ? (await client.query(`SELECT body FROM task_comments WHERE id = $1 AND task_id = $2 AND deleted_at IS NULL`, [commentId, taskId])).rows[0] : null;
      if (commentId && !c) throw new BadRequestException('Comment not found');
      const text = cleanText(body?.body ?? c?.body, 'The summary', 10_000);
      if (!text) throw new BadRequestException('Write the summary first');
      await client.query(`INSERT INTO task_results (tenant_id, task_id, author_id, body, comment_id) VALUES ($1, $2, $3, $4, $5)`, [ctx.tenantId, taskId, ctx.userId, text, commentId]);
      await this.tasks.addHistory(client, ctx, taskId, 'result_added', null, text.slice(0, 200));
      await this.tasks.tell(client, ctx, taskId, [task.created_by], 'task_result', `New status summary: ${task.title}`);
      await this.tasks.announce(client, ctx, taskId, 'result_added', 'added a status summary', [task.created_by]);
    });
  }

  private async ownResult(client: PoolClient, ctx: Ctx, taskId: string, id: string) {
    await openTask(client, taskId);
    const r = UUID.test(id) ? (await client.query(`SELECT * FROM task_results WHERE id = $1 AND task_id = $2 FOR UPDATE`, [id, taskId])).rows[0] : null;
    if (!r) throw new NotFoundException('Summary not found');
    if (r.author_id !== ctx.userId && !(await taskRights(client, taskId)).admin) throw new ForbiddenException('Only its author can change a summary');
  }

  updateResult(ctx: Ctx, taskId: string, id: string, body: { body?: string }) {
    return this.run(ctx, taskId, async (client) => {
      await this.ownResult(client, ctx, taskId, id);
      const text = cleanText(body?.body, 'The summary', 10_000);
      if (!text) throw new BadRequestException('Write the summary first');
      await client.query(`UPDATE task_results SET body = $2, updated_at = now() WHERE id = $1`, [id, text]);
      await this.tasks.addHistory(client, ctx, taskId, 'result_changed', null, text.slice(0, 200));
    });
  }

  removeResult(ctx: Ctx, taskId: string, id: string) {
    return this.run(ctx, taskId, async (client) => {
      await this.ownResult(client, ctx, taskId, id);
      await client.query(`DELETE FROM task_results WHERE id = $1`, [id]);
      await this.tasks.addHistory(client, ctx, taskId, 'result_removed', null, null);
    });
  }

  // ---- files ----------------------------------------------------------------------------------------------------------------------

  /** Whoever sees a task may add a file to it, as with a comment; a file on a summary belongs to the summary's author. */
  private async room(client: PoolClient, ctx: Ctx, taskId: string, resultId: string | null, itemId: string | null) {
    await openTask(client, taskId, true);
    if (itemId && !(await client.query(`SELECT 1 FROM task_checklist_items WHERE id = $1 AND task_id = $2`, [itemId, taskId])).rows.length) throw new BadRequestException('Checklist item not found');
    if (resultId) await this.ownResult(client, ctx, taskId, resultId);
    const n = (await client.query(`SELECT count(*)::int AS n FROM task_files WHERE task_id = $1`, [taskId])).rows[0].n as number;
    if (n >= MAX_TASK_FILES) throw new HttpException({ statusCode: 402, limit: true, message: `A task can have at most ${MAX_TASK_FILES} files. Remove one to add another.` }, HttpStatus.PAYMENT_REQUIRED);
  }

  async addFile(ctx: Ctx, taskId: string, given: { name?: unknown; type?: unknown; result_id?: unknown; item_id?: unknown; message?: unknown }, data: Buffer) {
    const name = cleanFileName(given.name);
    const type = cleanType(given.type);
    const resultId = cleanId(given.result_id, 'result_id');
    const itemId = cleanId(given.item_id, 'item_id');
    if (!data.length) throw new BadRequestException('That file is empty');
    // Asked before the bytes are kept, so a refusal leaves nothing behind, and again when the file is written down.
    await this.db.transaction((client) => this.room(client, ctx, taskId, resultId, itemId), ctx);
    const stored = await this.storage.put(ctx, 'tasks', type, data);
    try {
      return await this.run(ctx, taskId, async (client) => {
        await this.room(client, ctx, taskId, resultId, itemId);
        await client.query(`INSERT INTO task_files (tenant_id, task_id, result_id, file_id, name, content_type, size_bytes, created_by, checklist_item_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [ctx.tenantId, taskId, resultId, stored.id, name, type, data.length, ctx.userId, itemId]);
        // A file for a message shows with the message itself.
        if (given.message !== '1') await this.tasks.addHistory(client, ctx, taskId, 'file_added', null, name);
      });
    } catch (err) {
      await this.storage.delete(ctx, stored.id).catch(() => undefined);
      throw err;
    }
  }

  async readFile(ctx: Ctx, taskId: string, fileId: string) {
    const f = UUID.test(taskId) && UUID.test(fileId) ? (await this.db.query(`SELECT file_id, name, content_type FROM task_files WHERE id = $1 AND task_id = $2`, [fileId, taskId], ctx)).rows[0] : null;
    const stored = f && (await this.storage.get(ctx, f.file_id));
    if (!stored) throw new NotFoundException('File not found. It may have been removed.');
    return { data: stored.data, contentType: f.content_type as string, filename: f.name as string };
  }

  removeFile(ctx: Ctx, taskId: string, fileId: string) {
    return this.run(ctx, taskId, async (client) => {
      await openTask(client, taskId);
      const f = UUID.test(fileId) ? (await client.query(`SELECT name, created_by FROM task_files WHERE id = $1 AND task_id = $2`, [fileId, taskId])).rows[0] : null;
      if (!f) throw new NotFoundException('File not found. It may have been removed already.');
      if (f.created_by !== ctx.userId && !(await taskRights(client, taskId)).admin) throw new ForbiddenException('Only the person who added a file, or an admin, can remove it');
      await client.query(`DELETE FROM task_files WHERE id = $1`, [fileId]);
      await this.tasks.addHistory(client, ctx, taskId, 'file_removed', f.name, null);
    });
  }

  // ---- each person's own marks ------------------------------------------------------------------------------------------------------

  /** Opened now (its chat is read), a favourite, or muted: this person's marks only. */
  async mark(ctx: Ctx, taskId: string, body: { read?: boolean; favourite?: boolean; muted?: boolean }) {
    for (const k of ['read', 'favourite', 'muted'] as const) if (body?.[k] !== undefined && typeof body[k] !== 'boolean') throw new BadRequestException(`${k} must be true or false`);
    return this.db.transaction(async (client) => {
      await openTask(client, taskId);
      const r = await client.query(
        `INSERT INTO task_user_state AS s (tenant_id, task_id, user_id, last_read_at, favourite, muted) VALUES ($1, $2, $3, CASE WHEN $4::boolean THEN now() END, COALESCE($5::boolean, false), COALESCE($6::boolean, false))
         ON CONFLICT (task_id, user_id) DO UPDATE SET last_read_at = CASE WHEN $4 THEN now() ELSE s.last_read_at END, favourite = COALESCE($5, s.favourite), muted = COALESCE($6, s.muted), auto_muted = s.auto_muted AND $6::boolean IS NULL
         RETURNING favourite, muted, last_read_at`,
        [ctx.tenantId, taskId, ctx.userId, body?.read ?? false, body?.favourite ?? null, body?.muted ?? null]
      );
      return r.rows[0];
    }, ctx);
  }

  async readAll(ctx: Ctx) {
    const r = await this.db.query(
      `INSERT INTO task_user_state AS s (tenant_id, task_id, user_id, last_read_at)
       SELECT t.tenant_id, t.id, $1, now() FROM tasks t JOIN my_unread() un ON un.task_id = t.id
       ON CONFLICT (task_id, user_id) DO UPDATE SET last_read_at = now()`,
      [ctx.userId], ctx
    );
    return { read: r.rowCount ?? 0 };
  }

  // ---- group actions ----------------------------------------------------------------------------------------------------------------

  /** One action on the chosen tasks, each on its own: the ones it could not change come back by name with the reason. */
  async bulk(ctx: Ctx, body: { ids?: unknown; action?: unknown; value?: any }) {
    const ids = cleanIds(body?.ids, 'ids');
    if (!ids.length) throw new BadRequestException('Choose at least one task');
    if (ids.length > MAX_BULK) throw new BadRequestException(`Choose at most ${MAX_BULK} tasks at a time`);
    const action = oneOf(body?.action, BULK_ACTIONS, 'action');
    const v = body.value;
    if (action === 'move_deadline' && !Number.isInteger(v)) throw new BadRequestException('Enter how many days to move the deadline by');
    const tags = action === 'add_tags' ? cleanTags(v) : [];
    const person = ['responsible', 'creator', 'add_helper', 'add_watcher'].includes(action) ? cleanId(v, 'The person') : null;
    if (['responsible', 'creator', 'add_helper', 'add_watcher'].includes(action) && !person) throw new BadRequestException('Choose a person');
    const deadline = action === 'deadline' ? cleanMoment(v) : null;
    const project = action === 'project' ? cleanId(v, 'The project') : null;

    let done = 0;
    const waiting: string[] = [];
    const skipped: { id: string; number: number | null; title: string; reason: string }[] = [];
    const seen = new Map((await this.db.query(`SELECT id, number, title FROM tasks WHERE id = ANY($1::uuid[])`, [ids], ctx)).rows.map((r) => [r.id as string, r]));
    for (const id of ids) {
      const t = seen.get(id);
      try {
        if (!t) throw new NotFoundException('Not found, or out of your reach');
        if (action === 'delete') {
          // A subtask that went to the bin with its parent a moment ago is done too.
          const gone = await this.db.transaction(async (c) => { await showDeleted(c); return (await c.query(`SELECT deleted_at FROM tasks WHERE id = $1`, [id])).rows[0]?.deleted_at; }, ctx);
          if (!gone) await this.tasks.deleteTask(ctx, id);
        } else if (action === 'mute' || action === 'unmute') await this.mark(ctx, id, { muted: action === 'mute' });
        else if (action === 'favourite' || action === 'unfavourite') await this.mark(ctx, id, { favourite: action === 'favourite' });
        else if (action === 'add_helper' || action === 'add_watcher') {
          const role = action === 'add_helper' ? 'helper' : 'watcher';
          const now = (await this.db.query(`SELECT user_id FROM task_participants WHERE task_id = $1 AND role = $2`, [id, role], ctx)).rows.map((r) => r.user_id as string);
          await this.tasks.setParticipants(ctx, id, { [`${role}_ids`]: [...new Set([...now, person!])] });
        } else {
          await this.db.transaction(async (client) => {
            const task = await openTask(client, id, true);
            const change: Record<string, unknown> = {};
            if (action === 'complete') change.status = 'done';
            if (action === 'start') change.status = 'in_progress';
            if (action === 'deadline') change.deadline = deadline;
            if (action === 'move_deadline') {
              if (!task.deadline) throw new BadRequestException('It has no deadline');
              change.deadline = new Date(new Date(task.deadline).getTime() + v * 86_400_000).toISOString();
            }
            if (action === 'no_approval') change.needs_approval = false;
            if (action === 'responsible') change.responsible_id = person;
            if (action === 'creator') change.created_by = person;
            if (action === 'project') change.project_id = project;
            if (action === 'add_tags') change.tags = [...new Set([...task.tags, ...tags])];
            await this.tasks.updateIn(client, ctx, id, change);
            if (action === 'complete') {
              const s = (await withCompanyWide(client, () => client.query(`SELECT status FROM tasks WHERE id = $1`, [id]))).rows[0].status;
              if (s === 'review') waiting.push(task.title);
            }
          }, ctx);
        }
        done++;
      } catch (err) {
        if (!(err instanceof HttpException)) throw err;
        const r = err.getResponse() as string | { message?: string | string[] };
        skipped.push({ id, number: t?.number ?? null, title: t?.title ?? 'A task', reason: typeof r === 'string' ? r : [r.message].flat().join(', ') });
      }
    }
    return { done, skipped, sent_to_review: waiting };
  }

  /** The default deadline the form offers: so many working days from now, or none. */
  async defaults(ctx: Ctx) {
    return this.db.transaction(async (client) => {
      const s = (await client.query(`SELECT default_deadline_days AS d FROM task_settings`)).rows[0];
      const days = s ? (s.d as number | null) : 5;
      return { deadline: days ? await inWorkingDays(client, days) : null, days, presets: await deadlinePresets(client), workday_start: (await companyTime(client)).schedule.start };
    }, ctx);
  }
}
