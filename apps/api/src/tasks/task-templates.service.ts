import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { companyTime } from '../automation/company-time.js';
import { istParts } from '../automation/timing.js';
import { DatabaseService } from '../database/database.service.js';
import { cleanFileName } from '../activities/activity-files.service.js';
import { cleanType } from './task-work.service.js';
import { copyStoredFile, FileStorage } from '../documents/storage.js';
import { cleanRepeat } from './recurrence.js';
import { schedule, startOnClose, taskFromTemplate, yesterday } from './recurrence-runs.js';
import { isAdmin, openTask, requireTaskRight, UUID, type Ctx } from './task-access.js';
import { cleanChecklists, cleanFields, cleanId, cleanIds, cleanInt, cleanTitle, nestItems, oneOf } from './task-fields.js';
import { TasksService } from './tasks.service.js';

const MAX_TEMPLATES = 200;
const MAX_FILES = 100;
const MAX_ACCESS = 200;
const REMIND = ['me', 'responsible', 'creator', 'helpers'] as const;
const ACCESS = { everyone: 'everyone', user: 'user_id', department: 'department_id', project: 'project_id' } as const;
type AccessType = keyof typeof ACCESS;
/** What a template does not keep: moments of one task, not of the kind of task. */
const NOT_KEPT = ['deadline', 'plan_start', 'plan_end', 'deadline_max_date', 'in_scrum'];

/** The part of a new task that a template keeps, checked like the form itself. */
function cleanData(raw: unknown, sub = false): Record<string, unknown> {
  const d = (raw ?? {}) as Record<string, any>;
  // Dates are left out before the rest is checked: an existing task has them as dates, not as text.
  const fields = cleanFields({ ...d, title: undefined, ...Object.fromEntries(NOT_KEPT.map((k) => [k, undefined])) });
  for (const k of NOT_KEPT) delete fields[k];
  const out: Record<string, unknown> = { ...fields };
  for (const k of ['responsible_id', 'project_id', 'related_id', 'created_by'] as const) if (d[k]) out[k] = cleanId(d[k], k);
  if (d.related_id && typeof d.related_type === 'string') out.related_type = d.related_type;
  else delete out.related_id;
  for (const k of ['helper_ids', 'watcher_ids', 'responsible_ids'] as const) if (d[k]?.length) out[k] = cleanIds(d[k], k);
  if ((out.responsible_ids as string[] | undefined)?.length === 1) { out.responsible_id = (out.responsible_ids as string[])[0]; delete out.responsible_ids; }
  if ((out.responsible_ids as string[] | undefined)?.length! > 50) throw new BadRequestException('Choose at most 50 assignees');
  if (!sub && Array.isArray(d.reminders) && d.reminders.length) {
    if (d.reminders.length > 20) throw new BadRequestException('A template can have at most 20 reminders');
    out.reminders = d.reminders.map((r: any) => ({ recipient: oneOf(r?.recipient ?? 'responsible', REMIND, 'recipient'), channel: oneOf(r?.channel ?? 'app', ['app', 'email'] as const, 'channel'), before_minutes: cleanInt(r?.before_minutes, 'Minutes before the deadline', 5, 527_040) ?? 1440 }));
  }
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

/** Task templates and recurring tasks (TSK-07). Each says who may use it and who may change it; its author, admins and roles with the right always may. */
@Injectable()
export class TaskTemplatesService {
  constructor(private db: DatabaseService, private tasks: TasksService, private storage: FileStorage) {}

  private async load(client: PoolClient, id: string, lock = false) {
    const t = UUID.test(id) ? (await client.query(`SELECT * FROM task_templates WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0] : null;
    if (t) return t;
    // Seen but not changeable is a refusal, not "not found".
    if (lock && UUID.test(id) && (await client.query(`SELECT 1 FROM task_templates WHERE id = $1`, [id])).rows.length) throw new ForbiddenException("You cannot change someone else's template");
    throw new NotFoundException('Template not found');
  }

  async list(ctx: Ctx, recurring?: boolean) {
    const r = await this.db.query(
      `SELECT t.*, (SELECT count(*) FROM task_template_files f WHERE f.template_id = t.id)::int AS file_count, (SELECT count(*) FROM task_template_runs x WHERE x.template_id = t.id AND x.task_id IS NOT NULL)::int AS runs,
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
      const full = (await client.query(`SELECT task_template_level($1, $2) = 'full' AS ok`, [id, t.created_by])).rows[0].ok === true;
      return { ...t, history: history.rows, files: await this.files(client, id), can_edit: full, access: full ? await this.access(client, id) : undefined };
    }, ctx);
  }

  private async files(client: PoolClient, id: string) {
    return (await client.query(`SELECT id, name, content_type AS type, size_bytes AS size, created_at AS added_at FROM task_template_files WHERE template_id = $1 ORDER BY created_at`, [id])).rows;
  }

  // ---- who may use and who may change a template ------------------------------------------------------------------------------------

  private async access(client: PoolClient, id: string) {
    return (await client.query(
      `SELECT a.level, CASE WHEN a.everyone THEN 'everyone' WHEN a.user_id IS NOT NULL THEN 'user' WHEN a.department_id IS NOT NULL THEN 'department' ELSE 'project' END AS type,
              COALESCE(a.user_id, a.department_id, a.project_id) AS id, CASE WHEN a.everyone THEN 'All employees' WHEN a.project_id IS NOT NULL THEN COALESCE(p.name, 'A private project') ELSE d.name END AS name
         FROM task_template_access a LEFT JOIN departments d ON d.id = a.department_id LEFT JOIN projects p ON p.id = a.project_id WHERE a.template_id = $1 ORDER BY a.everyone NULLS LAST, name, a.id`, [id]
    )).rows;
  }

  /** The departments and projects access can be given to. People come from the list of people. */
  choices(ctx: Ctx) {
    return this.db.transaction(async (client) => ({
      departments: (await client.query(`SELECT id, name FROM departments ORDER BY lower(name)`)).rows,
      projects: (await client.query(`SELECT id, name FROM projects WHERE archived_at IS NULL ORDER BY lower(name)`)).rows,
    }), ctx);
  }

  private async setAccess(client: PoolClient, ctx: Ctx, id: string, raw: unknown) {
    if (!Array.isArray(raw) || raw.length > MAX_ACCESS) throw new BadRequestException('The access list is not valid');
    const want = new Map<string, { type: AccessType; id: string | null; level: string }>();
    for (const a of raw as { type?: string; id?: string; level?: string }[]) {
      const type = oneOf(a?.type, Object.keys(ACCESS) as AccessType[], 'type');
      if (type !== 'everyone' && !UUID.test(a.id ?? '')) throw new BadRequestException('The access list is not valid');
      want.set(`${type}:${type === 'everyone' ? '' : a.id}`, { type, id: type === 'everyone' ? null : a.id!, level: oneOf(a.level, ['full', 'read'] as const, 'level') });
    }
    const had = new Map((await this.access(client, id)).map((a) => [`${a.type}:${a.id ?? ''}`, a]));
    const there = { user: `SELECT 1 FROM tenant_members() WHERE id = $1`, department: `SELECT 1 FROM departments WHERE id = $1`, project: `SELECT 1 FROM projects WHERE id = $1` };
    for (const [key, a] of had) if (!want.has(key)) await client.query(`DELETE FROM task_template_access WHERE template_id = $1 AND ${a.type === 'everyone' ? 'everyone' : `${ACCESS[a.type as AccessType]} = $2`}`, a.type === 'everyone' ? [id] : [id, a.id]);
    for (const [key, a] of want) {
      if (had.has(key)) {
        if (had.get(key)!.level !== a.level) await client.query(`UPDATE task_template_access SET level = $2 WHERE template_id = $1 AND ${a.type === 'everyone' ? 'everyone' : `${ACCESS[a.type]} = $3`}`, a.type === 'everyone' ? [id, a.level] : [id, a.level, a.id]);
        continue;
      }
      if (a.type !== 'everyone' && !(await client.query(there[a.type], [a.id])).rows.length) throw new BadRequestException(`That ${a.type === 'user' ? 'person' : a.type} does not exist`);
      await client.query(`INSERT INTO task_template_access (tenant_id, template_id, level, ${ACCESS[a.type]}) VALUES ($1, $2, $3, $4)`, [ctx.tenantId, id, a.level, a.type === 'everyone' ? true : a.id]);
    }
  }

  // ---- files -----------------------------------------------------------------------------------------------------------------------

  async addFile(ctx: Ctx, id: string, given: { name?: unknown; type?: unknown }, data: Buffer) {
    const name = cleanFileName(given.name);
    const type = cleanType(given.type);
    if (!data.length) throw new BadRequestException('That file is empty');
    const room = async (client: PoolClient) => {
      await this.load(client, id, true);
      if ((await client.query(`SELECT count(*)::int AS n FROM task_template_files WHERE template_id = $1`, [id])).rows[0].n >= MAX_FILES) throw new BadRequestException(`A template can have at most ${MAX_FILES} files. Remove one to add another.`);
    };
    // Asked before the bytes are kept, so a refusal leaves nothing behind.
    await this.db.transaction(room, ctx);
    const stored = await this.storage.put(ctx, 'tasks', type, data);
    try {
      return await this.db.transaction(async (client) => {
        await room(client);
        await client.query(`INSERT INTO task_template_files (tenant_id, template_id, file_id, name, content_type, size_bytes) VALUES ($1, $2, $3, $4, $5, $6)`, [ctx.tenantId, id, stored.id, name, type, data.length]);
        return { files: await this.files(client, id) };
      }, ctx);
    } catch (err) {
      await this.storage.delete(ctx, stored.id).catch(() => undefined);
      throw err;
    }
  }

  async readFile(ctx: Ctx, id: string, fileId: string) {
    const f = UUID.test(id) && UUID.test(fileId) ? (await this.db.query(`SELECT file_id, name, content_type FROM task_template_files WHERE id = $1 AND template_id = $2`, [fileId, id], ctx)).rows[0] : null;
    const stored = f && (await this.storage.get(ctx, f.file_id));
    if (!stored) throw new NotFoundException('File not found. It may have been removed.');
    return { data: stored.data, contentType: f.content_type as string, filename: f.name as string };
  }

  removeFile(ctx: Ctx, id: string, fileId: string) {
    return this.db.transaction(async (client) => {
      await this.load(client, id, true);
      if (!UUID.test(fileId) || !(await client.query(`DELETE FROM task_template_files WHERE id = $1 AND template_id = $2`, [fileId, id])).rowCount) throw new NotFoundException('File not found. It may have been removed already.');
      return { files: await this.files(client, id) };
    }, ctx);
  }

  // ---- make and change --------------------------------------------------------------------------------------------------------------

  /** Another creator, and work that is given out by itself, follow the same rules as a task made by hand. */
  private async check(client: PoolClient, ctx: Ctx, data: Record<string, any>, alone: boolean, forNew: boolean) {
    if (data.created_by === ctx.userId) delete data.created_by;
    if (data.created_by && !(await isAdmin(client))) {
      data.responsible_id = ctx.userId;
      delete data.responsible_ids;
    }
    if (forNew) {
      delete data.responsible_id;
      delete data.responsible_ids;
      await requireTaskRight(client, 'other_assign', 'give a task to every new employee');
    }
    if (alone || forNew) await this.tasks.assertPlan(client, data.project_id ?? null, [...(data.responsible_ids ?? [data.responsible_id]), ...(data.helper_ids ?? [])].filter(Boolean));
    return data;
  }

  private async cleanParent(client: PoolClient, raw: unknown, self: string | null): Promise<string | null> {
    const id = cleanId(raw, 'parent_id');
    if (!id) return null;
    if ((await this.load(client, id, true)).for_new_users) throw new BadRequestException('A template for new employees has no subtask templates');
    const up = (await client.query(`WITH RECURSIVE u AS (SELECT id, parent_id, 1 AS n FROM task_templates WHERE id = $1 UNION ALL SELECT t.id, t.parent_id, u.n + 1 FROM task_templates t JOIN u ON t.id = u.parent_id WHERE u.n < 20) SELECT id FROM u`, [id])).rows.map((r) => r.id);
    if (self && up.includes(self)) throw new BadRequestException('A template cannot be under itself or its own subtask template');
    if (up.length >= 10) throw new BadRequestException('Subtask templates can go at most 10 levels deep');
    return id;
  }

  async create(ctx: Ctx, body: { title?: unknown; data?: unknown; repeat?: unknown; from_task_id?: string; for_new_users?: unknown; parent_id?: unknown; access?: unknown }) {
    const forNew = body?.for_new_users === true;
    return this.db.transaction(async (client) => {
      await requireTaskRight(client, 'tpl_create', 'create task templates');
      if ((await client.query(`SELECT count(*)::int AS n FROM task_templates`)).rows[0].n >= MAX_TEMPLATES) throw new BadRequestException(`A company can have at most ${MAX_TEMPLATES} templates. Delete one first.`);
      const repeat = cleanRepeat(body?.repeat, istParts(new Date()).date, (await companyTime(client)).schedule.start);
      if (forNew && (repeat || body?.parent_id)) throw new BadRequestException('A template for new employees cannot also repeat or be a subtask template');
      const parent = await this.cleanParent(client, body?.parent_id, null);
      const src = body?.from_task_id ? await this.tasks.loadTask(client, (await openTask(client, body.from_task_id)).id, ctx) : null;
      const data = await this.check(client, ctx, cleanData(src ? this.dataOf(src) : body?.data), !!repeat, forNew);
      const title = cleanTitle(body?.title ?? src?.title);
      const id = (await client.query(`INSERT INTO task_templates (tenant_id, title, data, repeat, created_by, for_new_users, parent_id) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [ctx.tenantId, title, JSON.stringify(data), repeat && JSON.stringify(repeat), ctx.userId, forNew, parent])).rows[0].id as string;
      // A subtask template starts with the access of its main one.
      if (body?.access !== undefined) await this.setAccess(client, ctx, id, body.access);
      else if (parent) await this.setAccess(client, ctx, id, await this.access(client, parent));
      if (src) {
        for (const f of (await client.query(`SELECT file_id, name, content_type, size_bytes FROM task_files WHERE task_id = $1 AND result_id IS NULL AND checklist_item_id IS NULL AND comment_id IS NULL ORDER BY created_at`, [src.id])).rows) {
          await client.query(`INSERT INTO task_template_files (tenant_id, template_id, file_id, name, content_type, size_bytes) VALUES ($1, $2, $3, $4, $5, $6)`, [ctx.tenantId, id, await copyStoredFile(client, ctx.tenantId, f.file_id, 'tasks'), f.name, f.content_type, f.size_bytes]);
        }
      }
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
    return {
      ...t, created_by: undefined, responsible_ids: t.same_tasks.length ? [t.responsible_id, ...t.same_tasks.map((s: any) => s.responsible_id)] : undefined,
      reminders: t.reminders.filter((r: any) => r.before_minutes !== null), deadline_days: t.deadline ? Math.min(365, Math.max(0, Math.round((new Date(t.deadline).getTime() - new Date(t.created_at).getTime()) / 86_400_000))) : null, checklist: undefined,
      checklists: t.checklists.map((l: any) => ({ name: l.name, numbered: l.numbered, helper_ids: l.helper_ids, watcher_ids: l.watcher_ids, items: nestItems(l.items) })),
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

  async update(ctx: Ctx, id: string, body: { title?: unknown; data?: unknown; repeat?: unknown; paused?: unknown; for_new_users?: unknown; parent_id?: unknown; access?: unknown }) {
    return this.db.transaction(async (client) => {
      const t = await this.load(client, id, true);
      const title = body?.title !== undefined ? cleanTitle(body.title) : t.title;
      if (body?.for_new_users !== undefined && body.for_new_users !== t.for_new_users) throw new BadRequestException('Whether new employees get this task is chosen when the template is made, and stays');
      const repeat = body?.repeat !== undefined ? cleanRepeat(body.repeat, istParts(new Date()).date, (await companyTime(client)).schedule.start) : t.repeat;
      if (t.for_new_users && (repeat || body?.parent_id)) throw new BadRequestException('A template for new employees cannot also repeat or be a subtask template');
      const parent = body?.parent_id !== undefined ? await this.cleanParent(client, body.parent_id, id) : t.parent_id;
      const changed = body?.data !== undefined || body?.repeat !== undefined;
      const data = changed ? await this.check(client, ctx, body?.data !== undefined ? cleanData(body.data) : { ...t.data }, !!repeat, t.for_new_users) : t.data;
      const paused = body?.paused !== undefined ? body.paused === true : t.paused;
      await client.query(`UPDATE task_templates SET title = $2, data = $3, repeat = $4, paused = $5, parent_id = $6, last_error = NULL, updated_at = now() WHERE id = $1`, [id, title, JSON.stringify(data), repeat && JSON.stringify(repeat), paused, parent]);
      if (body?.access !== undefined) await this.setAccess(client, ctx, id, body.access);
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

  /** A task from the template now, with what the person changed. `with_subtasks` also uses the subtask templates linked to it; `reminders: []` says the form takes care of the reminders itself. */
  async use(ctx: Ctx, id: string, body: Record<string, unknown>) {
    const { with_subtasks, skip_files, reminders, ...over } = body ?? {};
    const skipFiles = cleanIds(skip_files, 'skip_files');
    return this.db.transaction(async (client) => {
      const t = await this.load(client, id);
      if (reminders !== undefined) t.data = { ...t.data, reminders: [] };
      const ids = await taskFromTemplate(this.tasks, client, ctx.tenantId, t, { by: ctx.userId, over, withLinked: with_subtasks === true, skipFiles });
      const task = await this.tasks.loadTask(client, ids[0], ctx);
      return ids.length > 1 ? { ...task, created_ids: ids } : task;
    }, ctx);
  }
}
