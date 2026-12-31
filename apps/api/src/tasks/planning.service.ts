import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { companyTime } from '../automation/company-time.js';
import { addDays, istParts } from '../automation/timing.js';
import { withCompanyWide } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';
import { lateBy, LINK_KINDS, shiftDependents, type LinkKind } from './dependencies.js';
import { projectCan, requireProject, taskFor, openTask, UUID, type Ctx, type Q } from './task-access.js';
import { cleanDay, cleanId, cleanIds, cleanText, oneOf } from './task-fields.js';
import { CARD_COLUMNS, CARD_JOINS } from './task-list.js';
import { TasksService } from './tasks.service.js';
import { isWorking } from './working-days.js';

/** Hours of work planned for one person in one week, against what the company's working week holds. */
type Load = { user_id: string; planned_hours: number; capacity_hours: number; tasks: number };

/** Dependencies, the Gantt chart and the team's workload (TSK-09), and Scrum (TSK-10). */
@Injectable()
export class PlanningService {
  constructor(private db: DatabaseService, private tasks: TasksService) {}

  // ---- dependencies ---------------------------------------------------------------------------------------------------------------

  /** Makes a task wait for another. A task planned too early for the link moves later at once, and what hangs on it moves too. */
  async link(ctx: Ctx, taskId: string, body: { task_id?: string; kind?: string; direction?: string }) {
    const other = cleanId(body?.task_id, 'task_id');
    if (!other) throw new BadRequestException('Choose a task');
    if (other === taskId) throw new BadRequestException('A task cannot depend on itself');
    const kind = oneOf(body?.kind ?? 'finish_start', LINK_KINDS, 'kind') as LinkKind;
    const [from, to] = body?.direction === 'blocks' ? [taskId, other] : [other, taskId];
    return this.db.transaction(async (client) => {
      await openTask(client, from);
      const { task } = await taskFor(client, to, ['edit'], 'change what this task depends on');
      // One link at a time in a company, so two people cannot close a circle between them.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`task-links:${ctx.tenantId}`]);
      await withCompanyWide(client, async () => {
        const loop = await client.query(
          `WITH RECURSIVE down AS (SELECT $1::uuid AS id UNION SELECT d.successor_id FROM down JOIN task_dependencies d ON d.predecessor_id = down.id) SELECT 1 FROM down WHERE id = $2`, [to, from]
        );
        if (loop.rows.length) throw new BadRequestException('That would make a circle: the other task already waits for this one');
        await client.query(`INSERT INTO task_dependencies (tenant_id, predecessor_id, successor_id, kind) VALUES ($1, $2, $3, $4) ON CONFLICT (predecessor_id, successor_id) DO UPDATE SET kind = EXCLUDED.kind`, [ctx.tenantId, from, to, kind]);
        const p = (await client.query(`SELECT number, plan_start, plan_end FROM tasks WHERE id = $1`, [from])).rows[0];
        await this.tasks.addHistory(client, ctx, to, 'depends_on', null, `#${p.number}`);
        const by = lateBy(kind, p, task as any);
        if (by) {
          await this.tasks.write(client, ctx, task, { plan_start: task.plan_start && addDays(task.plan_start, by), plan_end: task.plan_end && addDays(task.plan_end, by) });
          await shiftDependents(this.tasks, client, ctx, task);
        }
      });
      return this.tasks.loadTask(client, taskId, ctx);
    }, ctx);
  }

  async unlink(ctx: Ctx, taskId: string, otherId: string) {
    return this.db.transaction(async (client) => {
      const l = UUID.test(otherId) && UUID.test(taskId)
        ? (await client.query(`SELECT predecessor_id, successor_id FROM task_dependencies WHERE (predecessor_id = $1 AND successor_id = $2) OR (predecessor_id = $2 AND successor_id = $1)`, [taskId, otherId])).rows[0] : null;
      if (!l) throw new NotFoundException('That link is no longer there');
      await taskFor(client, l.successor_id, ['edit'], 'change what this task depends on');
      const p = await openTask(client, l.predecessor_id);
      await client.query(`DELETE FROM task_dependencies WHERE predecessor_id = $1 AND successor_id = $2`, [l.predecessor_id, l.successor_id]);
      await this.tasks.addHistory(client, ctx, l.successor_id, 'depends_on', `#${p.number}`, null);
      return this.tasks.loadTask(client, taskId, ctx);
    }, ctx);
  }

  // ---- Gantt ----------------------------------------------------------------------------------------------------------------------

  /** The tasks of one project, or the person's own, with their links. Tasks without planned dates come too, to be put on the chart. */
  async gantt(ctx: Ctx, q: { project_id?: string }) {
    return this.db.transaction(async (client) => {
      if (q.project_id) await requireProject(client, q.project_id, 'view', 'see the tasks of this project');
      const me = '$1::uuid';
      const rows = await client.query(
        `SELECT ${CARD_COLUMNS(me)}, (task_rights(t.id) ->> 'edit')::boolean AS can_edit FROM tasks t ${CARD_JOINS(me)}
          WHERE ${q.project_id ? 't.project_id = $2' : `$2::uuid IS NULL AND t.status <> 'done' AND (t.responsible_id = ${me} OR t.created_by = ${me} OR EXISTS (SELECT 1 FROM task_participants p WHERE p.task_id = t.id AND p.user_id = ${me} AND p.role = 'helper'))`}
          ORDER BY COALESCE(t.plan_start, t.plan_end) NULLS LAST, t.number LIMIT 501`,
        [ctx.userId, q.project_id ?? null]
      );
      const tasks = rows.rows.slice(0, 500);
      const links = await client.query(`SELECT predecessor_id, successor_id, kind FROM task_dependencies WHERE predecessor_id = ANY($1::uuid[]) AND successor_id = ANY($1::uuid[])`, [tasks.map((t) => t.id)]);
      const time = await companyTime(client);
      return { tasks, links: links.rows, cut: rows.rows.length > 500, work_days: time.schedule.days, days_off: [...time.daysOff], workload: await this.workload(client, q.project_id ?? null, time) };
    }, ctx);
  }

  /**
   * This week's planned hours per person against the working week. A task's planned time (8 hours a day when it has none) is spread evenly
   * over its working days. Everyone's tasks that this person can see are counted, not only the project's, so nobody looks free who is not.
   */
  private async workload(client: Q, projectId: string | null, time: Awaited<ReturnType<typeof companyTime>>): Promise<{ week_start: string; people: Load[] }> {
    const today = istParts(new Date());
    const monday = addDays(today.date, 1 - today.dow);
    const week = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
    const hour = (s: string) => Number(s.slice(0, 2)) + Number(s.slice(3)) / 60;
    const capacity = week.filter((d) => isWorking(d, time)).length * Math.min(8, hour(time.schedule.end) - hour(time.schedule.start));
    const rows = await client.query(
      `SELECT t.responsible_id, COALESCE(t.plan_start, t.plan_end) AS s, COALESCE(t.plan_end, t.plan_start) AS e, t.time_estimate_minutes AS m FROM tasks t
        WHERE t.status <> 'done' AND NOT t.is_milestone AND COALESCE(t.plan_start, t.plan_end) <= $2::date AND COALESCE(t.plan_end, t.plan_start) >= $1::date
          AND ($3::uuid IS NULL OR t.responsible_id IN (SELECT user_id FROM project_members WHERE project_id = $3) OR t.responsible_id IN (SELECT x.responsible_id FROM tasks x WHERE x.project_id = $3))`,
      [monday, week[6], projectId]
    );
    const by = new Map<string, Load>();
    for (const r of rows.rows) {
      const all: string[] = [];
      for (let d = r.s as string, i = 0; d <= r.e && i < 1500; i++, d = addDays(d, 1)) if (isWorking(d, time)) all.push(d);
      const here = all.filter((d) => d >= monday && d <= week[6]).length;
      const hours = all.length ? ((r.m ? r.m / 60 : all.length * 8) * here) / all.length : 0;
      const l = by.get(r.responsible_id) ?? { user_id: r.responsible_id, planned_hours: 0, capacity_hours: capacity, tasks: 0 };
      l.planned_hours += hours;
      l.tasks++;
      by.set(r.responsible_id, l);
    }
    return { week_start: monday, people: [...by.values()].map((l) => ({ ...l, planned_hours: Math.round(l.planned_hours * 10) / 10 })).sort((a, b) => b.planned_hours - a.planned_hours) };
  }

  // ---- Scrum ----------------------------------------------------------------------------------------------------------------------

  /** The project's backlog and sprints, with the numbers of the running one. */
  async scrum(ctx: Ctx, projectId: string) {
    return this.db.transaction(async (client) => {
      await requireProject(client, projectId, 'view', 'see the sprints of this project');
      const sprints = (await client.query(`SELECT * FROM sprints WHERE project_id = $1 ORDER BY (status = 'completed'), (status = 'planned'), COALESCE(completed_at, created_at) DESC, created_at`, [projectId])).rows;
      const me = '$1::uuid';
      const items = (await client.query(
        `SELECT ${CARD_COLUMNS(me)} FROM tasks t ${CARD_JOINS(me)} LEFT JOIN sprints s ON s.id = t.sprint_id
          WHERE t.project_id = $2 AND t.in_scrum AND (t.sprint_id IS NULL AND t.status <> 'done' OR s.status <> 'completed') ORDER BY t.board_position, t.created_at LIMIT 1000`,
        [ctx.userId, projectId]
      )).rows;
      const active = sprints.find((s) => s.status === 'active');
      const done = sprints.filter((s) => s.status === 'completed' && s.summary);
      return {
        sprints, backlog: items.filter((t) => !t.sprint_id), items: items.filter((t) => t.sprint_id),
        burndown: active ? this.burndown(active, items.filter((t) => t.sprint_id === active.id)) : null,
        // The mean of the last three finished sprints.
        velocity: done.length ? Math.round(done.slice(0, 3).reduce((n, s) => n + s.summary.done, 0) / Math.min(3, done.length)) : null,
        can_manage: await projectCan(client, projectId, 'edit'), can_create: await projectCan(client, projectId, 'create'),
      };
    }, ctx);
  }

  /** Points left at the end of each day so far, beside an even pace. Reckoned from when each story was finished. */
  private burndown(sprint: Record<string, any>, items: Record<string, any>[]) {
    const pts = (t: Record<string, any>) => t.story_points ?? 0;
    const committed = items.reduce((n, t) => n + pts(t), 0);
    const doneItems = items.filter((t) => t.status === 'done');
    const today = istParts(new Date()).date;
    const start = sprint.start_date ?? istParts(new Date(sprint.started_at)).date;
    const end = sprint.end_date ?? addDays(start, 13);
    const last = sprint.status === 'completed' ? istParts(new Date(sprint.completed_at ?? Date.now())).date : today;
    const days: { date: string; left: number | null; ideal: number }[] = [];
    const to = last > end ? last : end;
    const span = Math.max(1, Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000));
    for (let d = start, i = 0; d <= to && i < 120; i++, d = addDays(d, 1)) {
      const gone = doneItems.filter((t) => istParts(new Date(t.completed_at)).date <= d).reduce((n, t) => n + pts(t), 0);
      days.push({ date: d, left: d <= last ? committed - gone : null, ideal: Math.max(0, Math.round(committed * (1 - i / span) * 10) / 10) });
    }
    const done = doneItems.reduce((n, t) => n + pts(t), 0);
    return { committed, done, left: committed - done, stories: items.length, stories_done: doneItems.length, days };
  }

  private async sprintFor(client: PoolClient, projectId: string, id: string) {
    await requireProject(client, projectId, 'edit', 'manage the sprints of this project');
    const s = UUID.test(id) ? (await client.query(`SELECT * FROM sprints WHERE id = $1 AND project_id = $2 FOR UPDATE`, [id, projectId])).rows[0] : null;
    if (!s) throw new NotFoundException('Sprint not found');
    return s;
  }

  async saveSprint(ctx: Ctx, projectId: string, id: string | null, body: { name?: string; goal?: string; start_date?: string; end_date?: string }) {
    return this.db.transaction(async (client) => {
      if (!id) await requireProject(client, projectId, 'edit', 'manage the sprints of this project');
      const cur = id ? await this.sprintFor(client, projectId, id) : null;
      if (cur?.status === 'completed') throw new BadRequestException('A completed sprint cannot be changed');
      const n = (await client.query(`SELECT count(*)::int AS n FROM sprints WHERE project_id = $1`, [projectId])).rows[0].n as number;
      const val = <T>(k: keyof typeof body, clean: (v: unknown) => T): T => (body?.[k] !== undefined ? clean(body[k]) : (cur?.[k] ?? null));
      const name = val('name', (v) => cleanText(v, 'The name', 100)) ?? `Sprint ${n + 1}`;
      const goal = val('goal', (v) => cleanText(v, 'The goal', 1000));
      const start = val('start_date', (v) => cleanDay(v, 'The first day'));
      const end = val('end_date', (v) => cleanDay(v, 'The last day'));
      if (start && end && end < start) throw new BadRequestException('The sprint ends before it starts');
      if (cur) await client.query(`UPDATE sprints SET name = $2, goal = $3, start_date = $4, end_date = $5 WHERE id = $1`, [id, name, goal, start, end]);
      else await client.query(`INSERT INTO sprints (tenant_id, project_id, name, goal, start_date, end_date) VALUES ($1, $2, $3, $4, $5, $6)`, [ctx.tenantId, projectId, name, goal, start, end]);
    }, ctx).then(() => this.scrum(ctx, projectId));
  }

  async startSprint(ctx: Ctx, projectId: string, id: string) {
    await this.db.transaction(async (client) => {
      const s = await this.sprintFor(client, projectId, id);
      if (s.status !== 'planned') throw new BadRequestException('This sprint has already started');
      if ((await client.query(`SELECT 1 FROM sprints WHERE project_id = $1 AND status = 'active'`, [projectId])).rows.length) throw new ConflictException('Another sprint is running. Complete it first.');
      if (!(await client.query(`SELECT 1 FROM tasks WHERE sprint_id = $1 LIMIT 1`, [id])).rows.length) throw new BadRequestException('Add stories from the backlog first');
      const today = istParts(new Date()).date;
      const start = s.start_date ?? today;
      await client.query(`UPDATE sprints SET status = 'active', started_at = now(), start_date = $2, end_date = $3 WHERE id = $1`, [id, start, s.end_date ?? addDays(start, 13)]);
    }, ctx);
    return this.scrum(ctx, projectId);
  }

  /** Closes the sprint. Unfinished stories go to the backlog or to another sprint, as chosen (TSK-10). */
  async completeSprint(ctx: Ctx, projectId: string, id: string, body: { move_to?: string }) {
    await this.db.transaction(async (client) => {
      const s = await this.sprintFor(client, projectId, id);
      if (s.status !== 'active') throw new BadRequestException('This sprint is not running');
      let target: string | null = null;
      if (body?.move_to === 'new') {
        const n = (await client.query(`SELECT count(*)::int AS n FROM sprints WHERE project_id = $1`, [projectId])).rows[0].n as number;
        target = (await client.query(`INSERT INTO sprints (tenant_id, project_id, name) VALUES ($1, $2, $3) RETURNING id`, [ctx.tenantId, projectId, `Sprint ${n + 1}`])).rows[0].id;
      } else if (body?.move_to && body.move_to !== 'backlog') {
        target = cleanId(body.move_to, 'move_to');
        if (!(await client.query(`SELECT 1 FROM sprints WHERE id = $1 AND project_id = $2 AND status = 'planned'`, [target, projectId])).rows.length) throw new BadRequestException('Choose a sprint that has not started');
      }
      // Every story, also one the person cannot open, or the numbers and the sprint would not agree.
      await withCompanyWide(client, async () => {
        const items = (await client.query(`SELECT id, status, story_points, completed_at, sprint_id FROM tasks WHERE sprint_id = $1`, [id])).rows;
        const { days, committed, done, stories, stories_done } = this.burndown({ ...s, status: 'completed', completed_at: new Date() }, items);
        await client.query(`UPDATE sprints SET status = 'completed', completed_at = now(), summary = $2 WHERE id = $1`, [id, JSON.stringify({ committed, done, stories, stories_done, days })]);
        const to = target ? (await client.query(`SELECT name FROM sprints WHERE id = $1`, [target])).rows[0].name : null;
        for (const t of items.filter((x) => x.status !== 'done')) {
          await client.query(`UPDATE tasks SET sprint_id = $2, updated_at = now() WHERE id = $1`, [t.id, target]);
          await this.tasks.addHistory(client, ctx, t.id, 'sprint_id', s.name, to);
        }
      });
    }, ctx);
    return this.scrum(ctx, projectId);
  }

  async removeSprint(ctx: Ctx, projectId: string, id: string) {
    await this.db.transaction(async (client) => {
      const s = await this.sprintFor(client, projectId, id);
      if (s.status === 'active') throw new BadRequestException('Complete the sprint first');
      if (s.status === 'completed') throw new BadRequestException('A completed sprint is kept: the velocity is worked out from it');
      await client.query(`DELETE FROM sprints WHERE id = $1`, [id]);
    }, ctx);
    return this.scrum(ctx, projectId);
  }

  /** Puts tasks of the project into the backlog or a sprint, in this order, or takes them out of Scrum. */
  async place(ctx: Ctx, projectId: string, body: { task_ids?: unknown; to?: string }) {
    const ids = cleanIds(body?.task_ids, 'task_ids');
    if (!ids.length || ids.length > 500) throw new BadRequestException('Choose the tasks to move');
    await this.db.transaction(async (client) => {
      await requireProject(client, projectId, 'move', 'move tasks in this project');
      const sprint = body?.to && !['backlog', 'out'].includes(body.to) ? cleanId(body.to, 'to') : null;
      const s = sprint ? (await client.query(`SELECT name, status FROM sprints WHERE id = $1 AND project_id = $2`, [sprint, projectId])).rows[0] : null;
      if (sprint && !s) throw new BadRequestException('Sprint not found');
      if (s?.status === 'completed') throw new BadRequestException('That sprint is already completed');
      // What is in the running sprint is the team's promise: changing it takes the right to manage it.
      const touchesActive = s?.status === 'active' || (await client.query(`SELECT 1 FROM tasks t JOIN sprints x ON x.id = t.sprint_id WHERE t.id = ANY($1::uuid[]) AND x.status = 'active' AND x.id IS DISTINCT FROM $2 LIMIT 1`, [ids, sprint])).rows.length > 0;
      if (touchesActive && !(await projectCan(client, projectId, 'edit'))) throw new ForbiddenException('Only a manager of the project can change the running sprint');
      const rows = (await client.query(`SELECT t.id, t.sprint_id, x.name AS from_name, x.status AS from_status FROM tasks t LEFT JOIN sprints x ON x.id = t.sprint_id WHERE t.id = ANY($1::uuid[]) AND t.project_id = $2`, [ids, projectId])).rows;
      if (rows.length !== ids.length) throw new BadRequestException('Some of those tasks are not in this project');
      if (rows.some((r) => r.from_status === 'completed' && r.sprint_id !== sprint)) throw new BadRequestException('A task of a completed sprint stays in it');
      await withCompanyWide(client, async () => {
        await client.query(
          `UPDATE tasks t SET sprint_id = $2, in_scrum = $3, board_position = o.n, updated_at = now() FROM unnest($1::uuid[]) WITH ORDINALITY o(id, n) WHERE t.id = o.id`,
          [ids, sprint, body?.to !== 'out']
        );
        for (const r of rows) if (r.sprint_id !== sprint) await this.tasks.addHistory(client, ctx, r.id, 'sprint_id', r.from_name, s?.name ?? null);
      });
    }, ctx);
    return this.scrum(ctx, projectId);
  }
}
