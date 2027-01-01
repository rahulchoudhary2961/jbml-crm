import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { taskKit } from './task-kit.js';

/** Automation of tasks (TSK-21; 21051536): rules and triggers for a project, a person's Planner and the statuses of their tasks. */
describe('task automation', () => {
  let k: Awaited<ReturnType<typeof taskKit>>;
  beforeAll(async () => { k = await taskKit('Automation'); });
  afterAll(async () => { await k.end(); });
  const make = (who: 'carol' | 'dev', body: any = {}) => k.tasks.createTask(k.as(who), { title: 'Visit the site', responsible_id: k.id.dev, ...body });
  const tick = (ms = 0) => k.timer.sweep(new Date(Date.now() + ms), k.tenant);
  const HOUR = 3_600_000;
  const states = async (ruleId: string) => (await k.admin.query('SELECT state, note FROM task_rule_runs WHERE rule_id = $1 ORDER BY created_at', [ruleId])).rows;

  it('runs in order: one rule waits for the one before, another does not, and leaving the stage drops what still waits', async () => {
    const p = await k.projects.createProject(k.as('carol'), { name: 'Order', member_ids: [k.id.dev, k.id.omar] });
    const [todo, doing] = p.stages;
    const add = (type: string, config: any, more: any = {}) => k.rules.add(k.as('carol'), { scope: 'project', project_id: p.id, place: doing.id, type, config, ...more });
    const late = await add('observers', { people: [k.id.omar] }, { timing: { kind: 'delay', amount: 1, unit: 'hours' } });
    const held = await add('comment', { message: '{title} is for {assignee}' });
    const free = await add('priority', { priority: 'high' }, { after_previous: false });
    const t = await make('carol', { project_id: p.id });
    await k.tasks.moveTask(k.as('dev'), t.id, { stage_id: doing.id });
    expect(await k.tasks.getTask(k.as('carol'), t.id)).toMatchObject({ priority: 'high', watcher_ids: [] });
    expect([await states(late.id), await states(held.id), await states(free.id)].map((x) => x[0].state)).toEqual(['due', 'waiting', 'done']);
    await tick();
    expect((await states(late.id))[0].state).toBe('due');
    await tick(2 * HOUR);
    const after = await k.tasks.getTask(k.as('carol'), t.id);
    expect(after.watcher_ids).toEqual([k.id.omar]);
    expect((await states(held.id))[0].state).toBe('done');
    expect((await k.admin.query('SELECT body FROM task_comments WHERE task_id = $1', [t.id])).rows[0].body).toBe('Visit the site is for Dev Test');
    const u = await make('carol', { project_id: p.id });
    await k.tasks.moveTask(k.as('dev'), u.id, { stage_id: doing.id });
    await k.tasks.moveTask(k.as('dev'), u.id, { stage_id: todo.id });
    expect((await states(late.id)).at(-1)).toMatchObject({ state: 'cancelled' });
    await tick(2 * HOUR);
    expect((await k.tasks.getTask(k.as('carol'), u.id)).watcher_ids).toEqual([]);
  });

  it('a condition decides, and only people with the right set rules up', async () => {
    const p = await k.projects.createProject(k.as('carol'), { name: 'Conditions', member_ids: [k.id.dev] });
    const body = { scope: 'project', project_id: p.id, place: p.stages[0].id, type: 'deadline', config: { days: 2 }, conditions: [[{ field: 'priority', op: 'eq', value: 'high' }]] };
    await expect(k.rules.add(k.as('dev'), body)).rejects.toMatchObject({ status: 403 });
    await expect(k.rules.add(k.bob, body)).rejects.toMatchObject({ status: 404 });
    const r = await k.rules.add(k.as('carol'), body);
    await expect(k.rules.change(k.as('dev'), r.id, { config: { days: 9 } })).rejects.toMatchObject({ status: 403 });
    await expect(k.rules.remove(k.as('dev'), r.id)).rejects.toMatchObject({ status: 403 });
    expect((await make('carol', { project_id: p.id })).deadline).toBeNull();
    expect((await make('carol', { project_id: p.id, priority: 'high' })).deadline).toBeTruthy();
    expect((await states(r.id)).map((x) => x.state)).toEqual(['skipped', 'done']);
    await k.admin.query(`UPDATE task_roles SET rights = rights - 'task_automation' WHERE tenant_id = $1 AND system_key = 'employee'`, [k.tenant]);
    await expect(k.rules.add(k.as('carol'), body)).rejects.toMatchObject({ status: 403 });
    await expect(k.rules.add(k.as('carol'), { scope: 'status', place: 'done', type: 'comment', config: { message: 'x' } })).rejects.toMatchObject({ status: 403 });
    await k.admin.query(`UPDATE task_roles SET rights = rights || '{"task_automation":true}' WHERE tenant_id = $1 AND system_key = 'employee'`, [k.tenant]);
    expect((await k.rules.board(k.as('dev'), { scope: 'project', project_id: p.id })).can_edit).toBe(false);
  });

  it('triggers move a task forward, and back only when allowed', async () => {
    const p = await k.projects.createProject(k.as('carol'), { name: 'Triggers', member_ids: [k.id.dev] });
    const [todo, doing, review] = p.stages;
    const trigger = (place: string, type: string, config: any, more: any = {}) => k.rules.add(k.as('carol'), { scope: 'project', project_id: p.id, place, kind: 'trigger', type, config, ...more });
    const soon = await trigger(doing.id, 'deadline_soon', { amount: 2, unit: 'hours' });
    const late = await trigger(review.id, 'overdue', {});
    const back = await trigger(todo.id, 'field', { field: 'responsible_id' });
    const t = await make('carol', { project_id: p.id, deadline: new Date(Date.now() + 3 * HOUR).toISOString() });
    await tick();
    expect(await k.tasks.getTask(k.as('carol'), t.id)).toMatchObject({ stage_id: todo.id });
    await tick(1.5 * HOUR);
    expect(await k.tasks.getTask(k.as('carol'), t.id)).toMatchObject({ stage_id: doing.id });
    await tick(4 * HOUR);
    await tick(4 * HOUR);
    expect(await k.tasks.getTask(k.as('carol'), t.id)).toMatchObject({ stage_id: review.id });
    expect([(await states(soon.id)).length, (await states(late.id)).length]).toEqual([1, 1]);
    await k.tasks.updateTask(k.as('carol'), t.id, { responsible_id: k.id.carol });
    expect(await k.tasks.getTask(k.as('carol'), t.id)).toMatchObject({ stage_id: review.id });
    expect((await states(back.id))[0]).toMatchObject({ state: 'skipped', note: 'That would move the task back' });
    await k.rules.change(k.as('carol'), back.id, { allow_back: true });
    await k.tasks.updateTask(k.as('carol'), t.id, { responsible_id: k.id.dev });
    expect(await k.tasks.getTask(k.as('carol'), t.id)).toMatchObject({ stage_id: todo.id, status: 'new' });
  });

  it('a person’s own rules are theirs alone, and can do no more than the person can', async () => {
    await k.rules.add(k.as('dev'), { scope: 'status', place: 'in_progress', type: 'chat', config: { people: ['responsible', 'creator'], title: 'About {number}' } });
    const grab = await k.rules.add(k.as('hina'), { scope: 'status', place: 'in_progress', type: 'assign', config: { person: k.id.hina } });
    const t = await make('carol', { watcher_ids: [k.id.hina] });
    await k.tasks.updateTask(k.as('dev'), t.id, { status: 'in_progress' });
    expect(await k.tasks.getTask(k.as('carol'), t.id)).toMatchObject({ status: 'in_progress', responsible_id: k.id.dev });
    expect((await states(grab.id))[0].state).toBe('failed');
    const chats = (await k.messenger.listChats(k.as('carol'))).chats.filter((c: any) => c.name === `About #${t.number}`);
    expect(chats).toHaveLength(1);
    expect((await k.rules.board(k.as('carol'), { scope: 'status' })).places.every((p) => !p.rules.length)).toBe(true);
    await expect(k.rules.change(k.as('boss'), grab.id, { config: { person: k.id.boss } })).rejects.toMatchObject({ status: 404 });
    await expect(k.rules.remove(k.as('carol'), grab.id)).rejects.toMatchObject({ status: 404 });
    // A task dev has no part in sets nothing off.
    const other = await k.tasks.createTask(k.as('omar'), { title: 'Alone', responsible_id: k.id.omar });
    await k.tasks.updateTask(k.as('omar'), other.id, { status: 'in_progress' });
    expect((await states(grab.id))).toHaveLength(1);
    await k.rules.remove(k.as('hina'), grab.id);
  });

  it('the Planner has its own rules: a task coming to a stage, and a trigger that brings it there', async () => {
    const [first, week] = (await k.planner.stages(k.as('dev'))).stages;
    await k.rules.add(k.as('dev'), { scope: 'planner', place: week.id, type: 'status', config: { status: 'in_progress' } });
    await k.rules.add(k.as('dev'), { scope: 'planner', place: week.id, kind: 'trigger', type: 'field', config: { field: 'priority' } });
    const t = await make('carol');
    await k.planner.place(k.as('dev'), t.id, { stage_id: week.id });
    expect((await k.tasks.getTask(k.as('dev'), t.id)).status).toBe('in_progress');
    const u = await make('carol');
    await k.tasks.updateTask(k.as('carol'), u.id, { priority: 'high' });
    expect((await k.admin.query('SELECT stage_id FROM task_planner_places WHERE task_id = $1 AND user_id = $2', [u.id, k.id.dev])).rows[0].stage_id).toBe(week.id);
    expect((await k.tasks.getTask(k.as('dev'), u.id)).status).toBe('in_progress');
    await expect(k.rules.add(k.as('carol'), { scope: 'planner', place: first.id, type: 'comment', config: { message: 'x' } })).rejects.toMatchObject({ status: 404 });
  });

  it('rules that set each other off stop, and a rule does not feed on the tasks it makes', async () => {
    const p = await k.projects.createProject(k.as('carol'), { name: 'Circles', member_ids: [k.id.dev] });
    const [todo, doing] = p.stages;
    const add = (place: string, type: string, config: any, more: any = {}) => k.rules.add(k.as('carol'), { scope: 'project', project_id: p.id, place, type, config, ...more });
    await add(todo.id, 'task', { title: 'Next of {title}' });
    await add(todo.id, 'task', { title: 'Later' }, { timing: { kind: 'delay', amount: 1, unit: 'hours' }, after_previous: false });
    await add(doing.id, 'move', { stage_id: p.stages[2].id });
    await add(p.stages[2].id, 'move', { stage_id: doing.id });
    const t = await make('carol', { project_id: p.id });
    for (let i = 1; i <= 4; i++) await tick(i * 2 * HOUR);
    const n = (await k.admin.query('SELECT count(*)::int AS n FROM tasks WHERE project_id = $1', [p.id])).rows[0].n;
    expect(n).toBeGreaterThanOrEqual(3);
    expect(n).toBeLessThanOrEqual(6);
    await k.tasks.moveTask(k.as('dev'), t.id, { stage_id: doing.id });
    expect([doing.id, p.stages[2].id]).toContain((await k.tasks.getTask(k.as('carol'), t.id)).stage_id);
  });

  it('a project’s rules also work from the timer, when nobody is there: a chat, a post, a comment and a task', async () => {
    const p = await k.projects.createProject(k.as('carol'), { name: 'Later', member_ids: [k.id.dev] });
    const timing = { kind: 'delay', amount: 1, unit: 'hours' };
    const add = (type: string, config: any) => k.rules.add(k.as('carol'), { scope: 'project', project_id: p.id, place: p.stages[1].id, type, config, timing, after_previous: false });
    const ids = [await add('chat', { people: ['responsible'], title: 'Talk {number}' }), await add('post', { message: 'Started: {title}' }), await add('comment', { message: 'Hello' }), await add('subtask', { title: 'Next' }), await add('assign', { person: 'creator' }), await add('notify', { people: ['responsible'] }), await add('observers', { people: [k.id.carol, k.id.dev] })];
    const t = await make('carol', { project_id: p.id });
    await k.tasks.moveTask(k.as('dev'), t.id, { stage_id: p.stages[1].id });
    await tick(2 * HOUR);
    for (const r of ids) expect(await states(r.id)).toEqual([{ state: 'done', note: null }]);
    expect((await k.content.feed(k.as('dev'), p.id, {})).posts).toHaveLength(1);
    expect((await k.rooms.list(k.as('dev'), p.id)).chats.some((c: any) => c.name === `Talk #${t.number}`)).toBe(true);
  });

  it('a completed task is posted in the project’s feed, a broken rule never stops the change, and old rows keep their order', async () => {
    const p = await k.projects.createProject(k.as('carol'), { name: 'Posts', member_ids: [k.id.dev] });
    const done = p.stages.at(-1)!;
    const a = await k.rules.add(k.as('carol'), { scope: 'project', project_id: p.id, place: done.id, type: 'post', config: { message: '{title} is completed' } });
    const b = await k.rules.add(k.as('carol'), { scope: 'project', project_id: p.id, place: done.id, type: 'assign', config: { person: k.id.omar } });
    await k.rules.change(k.as('carol'), b.id, { position: 0 });
    expect((await k.rules.board(k.as('dev'), { scope: 'project', project_id: p.id })).places.at(-1)!.rules.map((r: any) => r.id)).toEqual([b.id, a.id]);
    await k.admin.query(`UPDATE memberships SET status = 'deactivated' WHERE user_id = $1 AND tenant_id = $2`, [k.id.omar, k.tenant]);
    const t = await make('carol', { project_id: p.id });
    await k.tasks.updateTask(k.as('dev'), t.id, { status: 'done' });
    await k.admin.query(`UPDATE memberships SET status = 'active' WHERE user_id = $1 AND tenant_id = $2`, [k.id.omar, k.tenant]);
    expect((await k.content.feed(k.as('dev'), p.id, {})).posts.map((x: any) => x.body)).toEqual(['Visit the site is completed']);
    const log = (await k.rules.runs(k.as('carol'), { scope: 'project', project_id: p.id })).runs;
    expect(log.map((r: any) => r.state).sort()).toEqual(['done', 'skipped']);
  });
});
