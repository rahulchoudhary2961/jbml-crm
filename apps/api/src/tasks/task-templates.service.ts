import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { istParts } from '../automation/timing.js';
import { DatabaseService } from '../database/database.service.js';
import { cleanRepeat } from './recurrence.js';
import { schedule, startOnClose, taskFromTemplate, yesterday } from './recurrence-runs.js';
import { openTask, requireTaskRight, UUID, type Ctx } from './task-access.js';
import { cleanChecklists, cleanFields, cleanId, cleanIds, cleanInt, cleanTitle } from './task-fields.js';
import { TasksService } from './tasks.service.js';

const MAX_TEMPLATES = 200;
/** What a template does not keep: moments of one task, not of the kind of task. */
const NOT_KEPT = ['deadline', 'plan_start', 'plan_end', 'deadline_max_date', 'in_scrum'];

/** The part of a new task that a template keeps, checked like the form itself. */
function cleanData(raw: unknown, sub = false): Record<string, unknown> {
  const d = (raw ?? {}) as Record<string, any>;
  const fields = cleanFields({ ...d, title: undefined });
  for (const k of NOT_KEPT) delete fields[k];
  const out: Record<string, unknown> = { ...fields };
  for (const k of ['responsible_id', 'project_id', 'related_id'] as const) if (d[k]) out[k] = cleanId(d[k], k);
  if (d.related_id && typeof d.related_type === 'string') out.related_type = d.related_type;
  else delete out.related_id;
  for (const k of ['helper_ids', 'watcher_ids'] as const) if (d[k]?.length) out[k] = cleanIds(d[k], k);
  const lists = cleanChecklists(d.checklist, d.checklists);
  if (lists.length) out.checklists = lists;
  if (d.custom && typeof d.custom === 'object' && !Array.isArray(d.custom)) out.custom = d.custom;
  const days = cleanInt(d.deadline_days, 'Days to the deadline', 0, 365);
  if (days !== null) out.deadline_days = days;
  if (!sub && Array.isArray(d.subtasks) && d.subtasks.length) {
    if (d.subtasks.length > 50) throw new BadRequestException('A template can have at most 50 subtasks');
    out.subtasks = d.subtasks.map((s: any) => ({ ...cleanData(s, true), title: cleanTitle(s?.title) }));
  }
  if (JSON.stringify(out).length > 200_000) throw new BadRequestException('The template is too long');
  return out;
}

/** Task templates and recurring tasks (TSK-07). Everyone uses them; the author, admins and roles with the right change them. */
@Injectable()
export class TaskTemplatesService {
  constructor(private db: DatabaseService, private tasks: TasksService) {}

  private async load(client: PoolClient, id: string, lock = false) {
    const t = UUID.test(id) ? (await client.query(`SELECT * FROM task_templates WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0] : null;
    if (t) return t;
    // Seen but not changeable is a refusal, not "not found".
    if (lock && UUID.test(id) && (await client.query(`SELECT 1 FROM task_templates WHERE id = $1`, [id])).rows.length) throw new ForbiddenException("You cannot change someone else's template");
    throw new NotFoundException('Template not found');
  }

  async list(ctx: Ctx, recurring?: boolean) {
    const r = await this.db.query(
      `SELECT t.*, (SELECT count(*) FROM task_template_runs x WHERE x.template_id = t.id AND x.task_id IS NOT NULL)::int AS runs,
              COALESCE(task_template_level(t.id, t.created_by) = 'full', false) AS can_edit, (task_template_level(t.id, t.created_by) = 'full' OR task_right('tpl_delete', false)) AS can_delete
         FROM task_templates t WHERE ($1::boolean IS NULL OR (t.repeat IS NOT NULL) = $1) ORDER BY lower(t.title), t.created_at`,
      [recurring ?? null], ctx
    );
    const may = await this.db.query(`SELECT task_right('tpl_create', false) AS ok`, [], ctx);
    return { templates: r.rows, can_create: may.rows[0].ok as boolean };
  }

  async get(ctx: Ctx, id: string) {
    return this.db.transaction(async (client) => {
      const t = await this.load(client, id);
      const history = await client.query(
        `SELECT x.run_key, x.created_at, k.id, k.number, k.title, k.status, k.responsible_id, k.deadline, k.completed_at FROM task_template_runs x LEFT JOIN tasks k ON k.id = x.task_id WHERE x.template_id = $1 ORDER BY x.created_at DESC LIMIT 100`,
        [id]
      );
      return { ...t, history: history.rows };
    }, ctx);
  }

  async create(ctx: Ctx, body: { title?: unknown; data?: unknown; repeat?: unknown; from_task_id?: string }) {
    const repeat = cleanRepeat(body?.repeat, istParts(new Date()).date);
    return this.db.transaction(async (client) => {
      await requireTaskRight(client, 'tpl_create', 'create task templates');
      if ((await client.query(`SELECT count(*)::int AS n FROM task_templates`)).rows[0].n >= MAX_TEMPLATES) throw new BadRequestException(`A company can have at most ${MAX_TEMPLATES} templates. Delete one first.`);
      const src = body?.from_task_id ? await this.tasks.loadTask(client, (await openTask(client, body.from_task_id)).id, ctx) : null;
      const data = cleanData(src ? this.dataOf(src) : body?.data);
      const title = cleanTitle(body?.title ?? src?.title);
      const id = (await client.query(`INSERT INTO task_templates (tenant_id, title, data, repeat, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [ctx.tenantId, title, JSON.stringify(data), repeat && JSON.stringify(repeat), ctx.userId])).rows[0].id as string;
      // The task a series is made from is its first copy.
      if (src && repeat) {
        const mine = await client.query(`UPDATE tasks SET template_id = $2 WHERE id = $1 AND template_id IS NULL RETURNING id`, [src.id, id]);
        if (!mine.rows.length) throw new BadRequestException('This task already belongs to a recurring task');
      }
      await this.plan(client, ctx, id);
      return this.load(client, id);
    }, ctx);
  }

  /** What a template keeps of an existing task. */
  private dataOf(t: Record<string, any>) {
    const pick = (x: any) => ({ text: x.text, is_important: x.is_important, assignee_id: x.assignee_id });
    return {
      ...t, deadline_days: t.deadline ? Math.min(365, Math.max(0, Math.round((new Date(t.deadline).getTime() - new Date(t.created_at).getTime()) / 86_400_000))) : null, checklist: undefined,
      checklists: t.checklists.map((l: any) => ({ name: l.name, items: l.items.filter((i: any) => !i.parent_item_id).map((i: any) => ({ ...pick(i), items: l.items.filter((s: any) => s.parent_item_id === i.id).map(pick) })) })),
      subtasks: t.subtasks.map((s: any) => ({ title: s.title, responsible_id: s.responsible_id })),
    };
  }

  private async plan(client: PoolClient, ctx: Ctx, id: string) {
    const t = await this.load(client, id);
    await schedule(client, t, yesterday());
    if (t.repeat?.kind === 'on_close' && !t.paused) await startOnClose(this.tasks, client, ctx.tenantId, id);
    // The time today may already be gone: today's copy is then not made late, the next one is.
    if (t.repeat && t.repeat.kind !== 'on_close') {
      const s = (await client.query(`SELECT next_run, next_run_at FROM task_templates WHERE id = $1`, [id])).rows[0];
      if (s.next_run && new Date(s.next_run_at) < new Date()) await schedule(client, t, s.next_run);
    }
  }

  async update(ctx: Ctx, id: string, body: { title?: unknown; data?: unknown; repeat?: unknown; paused?: unknown }) {
    return this.db.transaction(async (client) => {
      const t = await this.load(client, id, true);
      const title = body?.title !== undefined ? cleanTitle(body.title) : t.title;
      const data = body?.data !== undefined ? cleanData(body.data) : t.data;
      const repeat = body?.repeat !== undefined ? cleanRepeat(body.repeat, istParts(new Date()).date) : t.repeat;
      const paused = body?.paused !== undefined ? body.paused === true : t.paused;
      await client.query(`UPDATE task_templates SET title = $2, data = $3, repeat = $4, paused = $5, last_error = NULL, updated_at = now() WHERE id = $1`, [id, title, JSON.stringify(data), repeat && JSON.stringify(repeat), paused]);
      // A new title alone does not move the schedule; dates passed while paused are not made up.
      if (body?.repeat !== undefined || (t.paused && !paused)) await this.plan(client, ctx, id);
      return this.load(client, id);
    }, ctx);
  }

  async remove(ctx: Ctx, id: string) {
    return this.db.transaction(async (client) => {
      await this.load(client, id);
      if (!(await client.query(`DELETE FROM task_templates WHERE id = $1`, [id])).rowCount) throw new ForbiddenException("You cannot delete someone else's template");
      return { deleted: true };
    }, ctx);
  }

  /** A task from the template now, with what the person changed. */
  async use(ctx: Ctx, id: string, over: Record<string, unknown>) {
    return this.db.transaction(async (client) => {
      const t = await this.load(client, id);
      const taskId = await taskFromTemplate(this.tasks, client, ctx.tenantId, t, { by: ctx.userId, over: over ?? {} });
      return this.tasks.loadTask(client, taskId, ctx);
    }, ctx);
  }
}
