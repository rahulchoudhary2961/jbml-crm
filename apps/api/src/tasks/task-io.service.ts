import { BadRequestException, HttpException, Injectable } from '@nestjs/common';
import { canSee, CustomFieldsService } from '../custom-fields/custom-fields.service.js';
import { DatabaseService } from '../database/database.service.js';
import { allPages, cleanFormat, customCell, exportFile, EXPORT_CAP, linkedNames, peopleNames, type Cell, type Row } from '../exports/table.js';
import { istToUtc } from '../automation/timing.js';
import { requireTaskRight, type Ctx } from './task-access.js';
import { TASK_PRIORITIES, TASK_STATUSES } from './task-fields.js';
import { TasksService, type CreateTaskInput } from './tasks.service.js';
import type { ListQuery } from './task-list.js';

export const MAX_IMPORT = 1000;
const STATUS = { new: 'New', in_progress: 'In progress', waiting: 'Deferred', review: 'In review', done: 'Done' } as const;
const PRIORITY = { low: 'Low', normal: 'Normal', high: 'High' } as const;
const text = (v: unknown) => (v === null || v === undefined ? '' : String(v as string).trim());
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "31 Dec 2026", "31/12/2026 18:30" or "2026-12-31", in India's time. Without a time it is the end of the working day, 19:00. */
export function readMoment(raw: string): string | null {
  if (!raw) return null;
  const m = /^(?:(\d{4})-(\d{1,2})-(\d{1,2})|(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})|(\d{1,2})[ -]([a-z]{3})[a-z]*[ -,]*(\d{4}))(?:[ T,]+(\d{1,2}):(\d{2})(?::\d{2})?)?$/i.exec(raw);
  const [y, mo, d] = !m ? [0, 0, 0] : m[1] ? [+m[1], +m[2], +m[3]] : m[4] ? [+m[6], +m[5], +m[4]] : [+m[9], MONTHS.indexOf(m[8].toLowerCase()) + 1, +m[7]];
  const at = new Date(Date.UTC(y, mo - 1, d));
  const [hh, mm] = m?.[10] ? [+m[10], +m[11]] : [19, 0];
  if (!m || mo < 1 || at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== d || hh > 23 || mm > 59) throw new BadRequestException(`Deadline: “${raw}” is not a date. Write it as 31 Dec 2026 or 31/12/2026 18:30`);
  return istToUtc(at.toISOString().slice(0, 10), `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`).toISOString();
}

/** Tasks out to Excel or CSV and in from a sheet (TSK-16). */
@Injectable()
export class TaskIoService {
  constructor(private db: DatabaseService, private tasks: TasksService, private cf: CustomFieldsService) {}

  async exportTasks(ctx: Ctx, query: Record<string, string>) {
    const { skip: _s, take: _t, format: asked, ...f } = query;
    const format = cleanFormat(asked);
    await this.db.transaction((client) => requireTaskRight(client, 'tasks_export', 'export tasks'), ctx);
    const defs = (await this.cf.defs(ctx.tenantId, 'task')).filter((d) => canSee(d, ctx.userId));
    const people = await peopleNames(this.db, ctx);
    const who = (id: unknown) => people.get(String(id ?? '')) ?? '';
    const { rows, total } = await allPages(200, async (skip) => {
      const r = await this.tasks.listTasks(ctx, { ...f, skip, take: 200 } as ListQuery);
      return { rows: r.tasks as Row[], total: r.counts.total as number };
    });
    const parts = new Map<string, { helper: string[]; watcher: string[] }>();
    for (let i = 0; i < rows.length; i += 5000) {
      const r = await this.db.query(`SELECT task_id, user_id, role FROM task_participants WHERE task_id = ANY($1::uuid[])`, [rows.slice(i, i + 5000).map((x) => x.id)], ctx);
      for (const p of r.rows) {
        if (!parts.has(p.task_id)) parts.set(p.task_id, { helper: [], watcher: [] });
        parts.get(p.task_id)![p.role as 'helper' | 'watcher'].push(who(p.user_id));
      }
    }
    const records = await linkedNames(this.db, ctx, defs, rows);
    const hours = (s: number | null): Cell => (s ? Math.round((s / 3600) * 100) / 100 : '');
    const header = ['Number', 'Title', 'Status', 'Priority', 'Responsible', 'Created by', 'Helpers', 'Watchers', 'Project', 'Deadline', 'Created', 'Completed', 'Tags', 'Linked to', 'Planned hours', 'Hours spent', ...defs.map((d) => d.label)];
    const cells = rows.map((t): Cell[] => [
      t.number, t.title, STATUS[t.status as keyof typeof STATUS], PRIORITY[t.priority as keyof typeof PRIORITY], who(t.responsible_id), who(t.created_by), (parts.get(t.id)?.helper ?? []).join(', '), (parts.get(t.id)?.watcher ?? []).join(', '),
      t.project_name, { time: t.deadline }, { time: t.created_at }, { time: t.completed_at }, (t.tags as string[]).join(', '), t.related_name, hours(t.time_estimate_minutes && t.time_estimate_minutes * 60), hours(t.time_spent), ...defs.map((d) => customCell(d, t, people, records)),
    ]);
    return { ...(await exportFile(format, 'tasks', 'Tasks', header, cells)), rows: rows.length, total, capped: total > EXPORT_CAP };
  }

  /** Rows of a sheet as tasks. A row that cannot come in is named with the reason and the rest go in. */
  async importTasks(ctx: Ctx, body: { rows?: unknown }) {
    const rows = body?.rows;
    if (!Array.isArray(rows) || !rows.length) throw new BadRequestException('There are no rows to import');
    if (rows.length > MAX_IMPORT) throw new BadRequestException(`Import at most ${MAX_IMPORT.toLocaleString('en-IN')} rows at a time`);
    await this.db.transaction((client) => requireTaskRight(client, 'tasks_import', 'import tasks'), ctx);
    const defs = await this.cf.defs(ctx.tenantId, 'task');
    const people = (await this.db.query(`SELECT id, COALESCE(full_name, '') AS name, email FROM project_people() WHERE status = 'active'`, [], ctx)).rows;
    const projects = (await this.db.query(`SELECT id, name FROM projects WHERE archived_at IS NULL`, [], ctx)).rows;
    const one = <T>(found: T[], what: string, name: string): T => {
      if (!found.length) throw new BadRequestException(`${what}: “${name}” was not found`);
      if (found.length > 1) throw new BadRequestException(`${what}: ${found.length} have the name “${name}”`);
      return found[0];
    };
    const person = (what: string, name: string) => {
      const byEmail = people.filter((p) => p.email.toLowerCase() === name.toLowerCase());
      return one(byEmail.length ? byEmail : people.filter((p) => p.name.trim().toLowerCase() === name.toLowerCase()), what, name).id as string;
    };
    const list = (v: unknown) => text(v).split(/[,;]/).map((x) => x.trim()).filter(Boolean);
    const word = <T extends string>(map: Record<T, string>, keys: readonly T[], what: string, v: string): T | undefined => {
      if (!v) return undefined;
      const k = keys.find((x) => x === v.toLowerCase().replace(' ', '_') || map[x].toLowerCase() === v.toLowerCase());
      if (!k) throw new BadRequestException(`${what}: “${v}” is not one of ${keys.map((x) => map[x]).join(', ')}`);
      return k;
    };
    let created = 0;
    const errors: { row: number; message: string }[] = [];
    for (const [i, r] of (rows as Record<string, any>[]).entries()) {
      try {
        const custom = r?.custom && typeof r.custom === 'object' ? (await this.cf.clean(ctx, 'task', r.custom, { lenient: true, defs })).custom : {};
        const input: CreateTaskInput = {
          title: text(r?.title), description: text(r?.description) || null, deadline: readMoment(text(r?.deadline)), tags: list(r?.tags), custom,
          status: word(STATUS, TASK_STATUSES, 'Status', text(r?.status)), priority: word(PRIORITY, TASK_PRIORITIES, 'Priority', text(r?.priority)),
          responsible_id: text(r?.responsible) ? person('Responsible', text(r.responsible)) : undefined,
          helper_ids: list(r?.helpers).map((n) => person('Helpers', n)), watcher_ids: list(r?.watchers).map((n) => person('Watchers', n)),
          project_id: text(r?.project) ? (one(projects.filter((p) => p.name.trim().toLowerCase() === text(r.project).toLowerCase()), 'Project', text(r.project)).id as string) : null,
          checklist: text(r?.checklist).split(/\n|;/).map((x) => x.trim()).filter(Boolean),
        };
        await this.tasks.createTask(ctx, input);
        created++;
      } catch (err) {
        if (!(err instanceof HttpException)) throw err;
        errors.push({ row: i + 2, message: err.message });
      }
    }
    return { created, errors };
  }
}
