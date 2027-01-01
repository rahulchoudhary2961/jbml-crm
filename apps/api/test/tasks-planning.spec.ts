import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { istParts } from '../src/automation/timing.js';
import { inDays, taskKit, type TaskKit } from './task-kit.js';

/** Templates and recurring tasks (TSK-07), reminders and escalation (TSK-08), dependencies (TSK-09), Scrum (TSK-10). */
describe('Task planning', () => {
  let k: TaskKit;
  beforeAll(async () => { k = await taskKit('Plan'); });
  afterAll(() => k.end());
  const make = (over: Record<string, unknown> = {}) => k.tasks.createTask(k.as('carol'), { title: 'Job', responsible_id: k.id.dev, ...over } as any);
  const copies = async (id: string) => (await k.admin.query(`SELECT * FROM tasks WHERE template_id = $1 ORDER BY number`, [id])).rows;

  it('makes the next copy when the current one closes, once, and stops at its number of copies (TSK-07)', async () => {
    const t = await k.templates.create(k.as('carol'), { title: 'Stock count', data: { responsible_id: k.id.dev, deadline_days: 2, checklist: ['Fridge'], subtasks: [{ title: 'Print list' }] }, repeat: { kind: 'on_close', end_kind: 'after', max_runs: 2 } });
    let c = (await copies(t.id)) as any[];
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ title: 'Stock count', responsible_id: k.id.dev, created_by: k.id.carol });
    expect(c[0].deadline).toBeTruthy();
    expect((await k.tasks.getTask(k.as('carol'), c[0].id)).subtasks).toHaveLength(1);
    await k.tasks.updateTask(k.as('dev'), c[0].id, { status: 'done' });
    expect(await copies(t.id)).toHaveLength(2);
    // Reopened and closed again: not twice.
    await k.tasks.updateTask(k.as('dev'), c[0].id, { status: 'in_progress' });
    await k.tasks.updateTask(k.as('dev'), c[0].id, { status: 'done' });
    c = await copies(t.id);
    expect(c).toHaveLength(2);
    await k.tasks.updateTask(k.as('dev'), c[1].id, { status: 'done' });
    expect(await copies(t.id)).toHaveLength(2);
    // A one-off from the template is no part of the series.
    const see = await k.role({ tpl_dept_view: true }, 'omar');
    await k.templates.use(k.as('omar'), t.id, { title: 'Extra count' });
    await see();
    expect(await copies(t.id)).toHaveLength(2);
  });

  it('makes a missed date once and no date twice, on schedule (TSK-07)', async () => {
    const t = await k.templates.create(k.as('carol'), { title: 'Daily report', data: {}, repeat: { kind: 'daily', time: '09:00' } });
    await k.admin.query(`UPDATE task_templates SET next_run = CURRENT_DATE - 2, next_run_at = now() - interval '2 days', repeat = repeat || jsonb_build_object('start', (CURRENT_DATE - 2)::text) WHERE id = $1`, [t.id]);
    const now = new Date();
    await Promise.all([k.timer.sweep(now, k.tenant), k.timer.sweep(now, k.tenant)]);
    await k.timer.sweep(now, k.tenant);
    const keys = (await k.templates.get(k.as('carol'), t.id)).history.map((h: any) => h.run_key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBeGreaterThanOrEqual(2);
    expect((await copies(t.id)).length).toBe(keys.length);
    // Paused: nothing. A copy that cannot be made is named on the template, and its author is told.
    await k.templates.update(k.as('carol'), t.id, { paused: true });
    await k.admin.query(`UPDATE task_templates SET next_run = CURRENT_DATE - 5, next_run_at = now() - interval '5 days', data = $2 WHERE id = $1`, [t.id, JSON.stringify({ responsible_id: k.id.bob })]);
    await k.timer.sweep(new Date(), k.tenant);
    expect((await copies(t.id)).length).toBe(keys.length);
    await k.admin.query(`UPDATE task_templates SET paused = false WHERE id = $1`, [t.id]);
    await k.timer.sweep(new Date(), k.tenant);
    expect((await k.templates.get(k.as('carol'), t.id)).last_error).toMatch(/active member/);
    expect((await k.told('carol')).some((n) => n.type === 'task_repeat_failed')).toBe(true);
    await expect(k.templates.update(k.as('dev'), t.id, { title: 'Mine' })).rejects.toMatchObject({ status: 404 });
    await expect(k.templates.get(k.bob, t.id)).rejects.toMatchObject({ status: 404 });
    await k.templates.remove(k.as('carol'), t.id);
  });

  it('reminds before the deadline, again when it moves, and escalates up the department tree as it is now (TSK-08)', async () => {
    const t = await make({ deadline: inDays(1) });
    await k.timer.addReminder(k.as('carol'), t.id, { recipient: 'responsible', before_minutes: 60 });
    await k.timer.sweep(new Date(), k.tenant);
    expect((await k.told('dev')).filter((n) => n.type === 'task_reminder')).toHaveLength(0);
    const nearly = new Date(Date.now() + 86_400_000 - 30 * 60_000);
    await k.timer.sweep(nearly, k.tenant);
    await k.timer.sweep(nearly, k.tenant);
    expect((await k.told('dev')).filter((n) => n.type === 'task_reminder')).toHaveLength(1);
    await k.tasks.updateTask(k.as('carol'), t.id, { deadline: inDays(3) });
    await k.timer.sweep(new Date(Date.now() + 3 * 86_400_000 - 60_000), k.tenant);
    expect((await k.told('dev')).filter((n) => n.type === 'task_reminder')).toHaveLength(2);

    // Dev heads their own department, so the head above is told.
    const top = (await k.departments.save(k.as('boss'), null, { name: 'All', head_id: k.id.omar })).departments[0];
    await k.departments.save(k.as('boss'), null, { name: 'Field', parent_id: top.id, head_id: k.id.dev, member_ids: [k.id.dev] });
    const late = await make({ title: 'Late one', deadline: new Date(Date.now() - 3_600_000).toISOString() });
    await k.timer.sweep(new Date(), k.tenant);
    expect((await k.told('dev')).filter((n) => n.type === 'task_overdue' && n.link.endsWith(late.id))).toHaveLength(1);
    expect((await k.told('omar')).filter((n) => n.type === 'task_escalated')).toHaveLength(0);
    // The tree changes before the time comes: escalation follows it.
    await k.departments.save(k.as('boss'), top.id, { head_id: k.id.hina });
    const next = new Date(Date.now() + 24 * 3_600_000);
    await k.timer.sweep(next, k.tenant);
    await k.timer.sweep(next, k.tenant);
    expect((await k.told('hina')).filter((n) => n.type === 'task_escalated' && n.link.endsWith(late.id))).toHaveLength(1);
    expect((await k.told('omar')).filter((n) => n.type === 'task_escalated')).toHaveLength(0);
    await expect(k.departments.save(k.as('boss'), top.id, { parent_id: (await k.departments.list(k.as('boss'))).departments.find((d: any) => d.name === 'Field').id })).rejects.toThrow(/under itself/);
  });

  it('moving a task moves the ones that depend on it, and a circle is refused (TSK-09)', async () => {
    const day = (t: any) => [t.plan_start, t.plan_end];
    const a = await make({ title: 'A', plan_start: '2027-03-01', plan_end: '2027-03-03' });
    const b = await make({ title: 'B', plan_start: '2027-03-02', plan_end: '2027-03-04', deadline: '2027-03-10T10:00:00Z' });
    const c = await make({ title: 'C', plan_start: '2027-03-06', plan_end: '2027-03-06' });
    // Too early for the link: B moves behind A at once.
    await k.planning.link(k.as('carol'), b.id, { task_id: a.id });
    expect(day(await k.tasks.getTask(k.as('carol'), b.id))).toEqual(['2027-03-04', '2027-03-06']);
    await k.planning.link(k.as('carol'), c.id, { task_id: b.id });
    expect(day(await k.tasks.getTask(k.as('carol'), c.id))).toEqual(['2027-03-07', '2027-03-07']);
    await expect(k.planning.link(k.as('carol'), a.id, { task_id: c.id })).rejects.toThrow(/circle/);
    await k.tasks.updateTask(k.as('carol'), a.id, { plan_start: '2027-03-05', plan_end: '2027-03-07' });
    const [b2, c2] = [await k.tasks.getTask(k.as('carol'), b.id), await k.tasks.getTask(k.as('carol'), c.id)];
    expect([day(b2), day(c2)]).toEqual([['2027-03-08', '2027-03-10'], ['2027-03-11', '2027-03-11']]);
    expect(new Date(b2.deadline).toISOString()).toBe('2027-03-10T10:00:00.000Z');
    await expect(k.tasks.updateTask(k.as('carol'), b.id, { plan_start: '2027-03-01', plan_end: '2027-03-02' })).rejects.toThrow(/too early/);
    // Back again: the distance is kept.
    await k.tasks.updateTask(k.as('carol'), a.id, { plan_start: '2027-03-01', plan_end: '2027-03-03' });
    expect(day(await k.tasks.getTask(k.as('carol'), c.id))).toEqual(['2027-03-07', '2027-03-07']);
    const g = await k.planning.gantt(k.as('dev'), {});
    expect(g.links).toHaveLength(2);
    await expect(k.planning.link(k.as('omar'), c.id, { task_id: a.id })).rejects.toMatchObject({ status: 404 });
  });

  it('counts this week’s planned hours per person', async () => {
    const today = istParts(new Date());
    const p = await k.projects.createProject(k.as('carol'), { name: 'Load', member_ids: [k.id.omar] });
    await make({ project_id: p.id, responsible_id: k.id.omar, plan_start: today.date, plan_end: today.date, time_estimate_minutes: 180 });
    const w = (await k.planning.gantt(k.as('carol'), { project_id: p.id })).workload;
    const load = w.people.find((x) => x.user_id === k.id.omar)!;
    // A day off holds no work.
    expect(load.planned_hours).toBe(today.dow === 7 ? 0 : 3);
    expect(load.capacity_hours).toBe(48);
  });

  it('closing a sprint sends unfinished stories where it is told, and keeps its numbers (TSK-10)', async () => {
    const p = await k.projects.createProject(k.as('carol'), { name: 'Scrum', member_ids: [k.id.dev] });
    const story = (points: number) => make({ project_id: p.id, story_points: points, in_scrum: true });
    const [a, b, c] = [await story(3), await story(5), await story(2)];
    let s = await k.planning.scrum(k.as('dev'), p.id);
    expect(s.backlog.map((t) => t.id).sort()).toEqual([a.id, b.id, c.id].sort());
    s = await k.planning.saveSprint(k.as('carol'), p.id, null, { goal: 'Ship it' });
    const sprint = s.sprints[0];
    await expect(k.planning.startSprint(k.as('dev'), p.id, sprint.id)).rejects.toMatchObject({ status: 403 });
    await k.planning.place(k.as('dev'), p.id, { task_ids: [a.id, b.id, c.id], to: sprint.id });
    await k.planning.startSprint(k.as('carol'), p.id, sprint.id);
    await expect(k.planning.place(k.as('dev'), p.id, { task_ids: [a.id], to: 'backlog' })).rejects.toMatchObject({ status: 403 });
    await k.tasks.updateTask(k.as('dev'), a.id, { status: 'done' });
    s = await k.planning.scrum(k.as('dev'), p.id);
    expect(s.burndown).toMatchObject({ committed: 10, done: 3, left: 7, stories: 3, stories_done: 1 });
    expect(s.burndown!.days.find((d) => d.date === istParts(new Date()).date)!.left).toBe(7);
    s = await k.planning.completeSprint(k.as('carol'), p.id, sprint.id, { move_to: 'new' });
    const next = s.sprints.find((x) => x.status === 'planned')!;
    expect(s.items.map((t) => [t.id, t.sprint_id]).sort()).toEqual([[b.id, next.id], [c.id, next.id]].sort());
    expect(s.sprints.find((x) => x.id === sprint.id)!.summary).toMatchObject({ committed: 10, done: 3 });
    expect(s.velocity).toBe(3);
    await k.planning.startSprint(k.as('carol'), p.id, next.id);
    s = await k.planning.completeSprint(k.as('carol'), p.id, next.id, { move_to: 'backlog' });
    expect(s.backlog.map((t) => t.id).sort()).toEqual([b.id, c.id].sort());
    await expect(k.planning.scrum(k.bob, p.id)).rejects.toMatchObject({ status: 404 });
  });

  it('keeps the new tables to their own company', async () => {
    for (const table of ['task_templates', 'task_template_runs', 'task_overdues', 'sprints', 'task_dependencies']) {
      expect((await k.db.query(`SELECT count(*)::int AS n FROM ${table}`, [], k.bob)).rows[0].n, table).toBe(0);
      expect((await k.db.query(`SELECT count(*)::int AS n FROM ${table}`, [], k.as('carol'))).rows[0].n, table).toBeGreaterThan(0);
    }
  });
});
