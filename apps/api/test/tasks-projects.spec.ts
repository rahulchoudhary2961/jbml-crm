import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inDays, taskKit, type TaskKit } from './task-kit.js';

/** Projects (TSK-18), board rules (TSK-21), flows (TSK-20), the list (TSK-16), custom fields (TSK-17) and reports (TSK-11, TSK-12, TSK-19). */
describe('Projects, lists and reports', () => {
  let k: TaskKit;
  beforeAll(async () => { k = await taskKit('Proj'); });
  afterAll(() => k.end());
  const make = (over: Record<string, unknown> = {}) => k.tasks.createTask(k.as('carol'), { title: 'Job', responsible_id: k.id.dev, ...over } as any);

  it('only the owner changes permissions, and people outside cannot find a private project (TSK-18)', async () => {
    const p = await k.projects.createProject(k.as('carol'), { name: 'Hidden Fort', is_private: true, goal: 'G', tags: ['x'], start_date: '2027-01-01', due_date: '2027-02-01', moderator_ids: [k.id.hina], member_ids: [k.id.dev] });
    expect(p.can).toMatchObject({ permissions: true, settings: true });
    await k.projects.updateProject(k.as('hina'), p.id, { goal: 'By a moderator' });
    for (const who of ['hina', 'dev'] as const) await expect(k.projects.updateProject(k.as(who), p.id, { permissions: { edit: 'all' } })).rejects.toMatchObject({ status: 403 });
    await expect(k.projects.updateProject(k.as('dev'), p.id, { name: 'x' })).rejects.toMatchObject({ status: 403 });
    const t = await make({ project_id: p.id, title: 'Hidden Fort wall' });
    // Neither a colleague nor the company's owner finds it, in any list or by its address.
    for (const who of ['omar', 'boss'] as const) {
      expect((await k.projects.listProjects(k.as(who), { archived: 'all', search: 'Hidden' }))).toHaveLength(0);
      expect((await k.tasks.listTasks(k.as(who), { view: 'all', filter: 'any', search: 'Hidden' })).counts.total).toBe(0);
      for (const call of [() => k.projects.getProject(k.as(who), p.id), () => k.projects.join(k.as(who), p.id), () => k.content.files(k.as(who), p.id), () => k.planning.scrum(k.as(who), p.id), () => k.planning.gantt(k.as(who), { project_id: p.id }), () => k.tasks.getTask(k.as(who), t.id)]) {
        await expect(call()).rejects.toMatchObject({ status: 404 });
      }
    }
    // A member may be allowed to change tasks by the owner.
    await expect(k.tasks.updateTask(k.as('hina'), t.id, { title: 'ok' })).resolves.toBeTruthy();
    const other = await k.tasks.createTask(k.as('carol'), { title: 'Carol’s', project_id: p.id });
    await expect(k.tasks.updateTask(k.as('dev'), other.id, { title: 'x' })).rejects.toMatchObject({ status: 403 });
    await k.projects.updateProject(k.as('carol'), p.id, { permissions: { edit: 'all', view: 'moderators' } });
    // "View" for moderators only: a member still sees their own.
    expect((await k.tasks.listTasks(k.as('dev'), { view: 'all', filter: 'any', project_id: p.id })).tasks.map((x) => x.id)).toEqual([t.id]);
    // Handing over, then leaving.
    await expect(k.projects.removeMember(k.as('carol'), p.id, k.id.carol)).rejects.toThrow(/another owner/);
    await k.projects.setRole(k.as('carol'), p.id, k.id.hina, { role: 'owner' });
    await k.tasks.updateTask(k.as('hina'), other.id, { responsible_id: k.id.hina });
    expect(await k.projects.removeMember(k.as('carol'), p.id, k.id.carol)).toEqual({ left: true });
    // Whoever leaves with an open task keeps that one task (25977611), and nothing else of the private project.
    expect(await k.projects.removeMember(k.as('dev'), p.id, k.id.dev)).toEqual({ left: true });
    expect((await k.tasks.getTask(k.as('dev'), t.id)).id).toBe(t.id);
    await expect(k.projects.getProject(k.as('dev'), p.id)).rejects.toMatchObject({ status: 404 });
  });

  it('joins, leaves, archives, and keeps the chat the same as the project (TSK-18)', async () => {
    const p = await k.projects.createProject(k.as('carol'), { name: 'Open one', member_ids: [k.id.dev] });
    await expect(k.projects.openChat(k.as('omar'), p.id)).rejects.toMatchObject({ status: 403 });
    const chat = await k.projects.openChat(k.as('dev'), p.id);
    expect(await k.projects.openChat(k.as('carol'), p.id)).toEqual(chat);
    const inChat = async () => (await k.admin.query(`SELECT user_id FROM chat_members WHERE chat_id = $1`, [chat.id])).rows.map((r) => r.user_id).sort();
    await expect(k.tasks.createTask(k.as('omar'), { title: 'x', project_id: p.id })).rejects.toMatchObject({ status: 403 });
    await k.projects.join(k.as('omar'), p.id);
    expect(await inChat()).toEqual([k.id.carol, k.id.dev, k.id.omar].sort());
    await k.projects.removeMember(k.as('omar'), p.id, k.id.omar);
    expect(await inChat()).toEqual([k.id.carol, k.id.dev].sort());
    await k.projects.updateProject(k.as('carol'), p.id, { archived: true });
    await expect(make({ project_id: p.id })).rejects.toThrow(/archived/);
    expect((await k.projects.listProjects(k.as('dev'))).map((x: any) => x.id)).not.toContain(p.id);
    expect((await k.projects.listProjects(k.as('dev'), { archived: '1' })).map((x: any) => x.id)).toContain(p.id);
  });

  it('a task lands in the column of its status, also when no column was named (TSK-04)', async () => {
    const p = await k.projects.createProject(k.as('carol'), { name: 'Columns', member_ids: [k.id.dev] });
    const [todo, , , done] = p.stages;
    const t = await make({ project_id: p.id });
    expect(t.stage_id).toBe(todo.id);
    const outside = await make({});
    expect(await k.tasks.updateTask(k.as('carol'), outside.id, { project_id: p.id })).toMatchObject({ stage_id: todo.id });
    expect(await k.tasks.updateTask(k.as('dev'), t.id, { status: 'done' })).toMatchObject({ stage_id: done.id });
    // The status it already has, in a second column of that status: the card stays where it was put.
    const more = await k.projects.addStage(k.as('carol'), p.id, { name: 'Later', status: 'new' });
    const later = more.stages.at(-1)!;
    await k.tasks.moveTask(k.as('carol'), outside.id, { stage_id: later.id });
    expect(await k.tasks.updateTask(k.as('carol'), outside.id, { title: 'Same place' })).toMatchObject({ stage_id: later.id });
  });

  it('a card entering a column runs each rule once (TSK-21), and a column that goes leaves its cards’ status alone', async () => {
    const p = await k.projects.createProject(k.as('carol'), { name: 'Rules', member_ids: [k.id.dev, k.id.omar, k.id.hina] });
    const review = p.stages[2];
    const add = (type: string, config: any) => k.rules.add(k.as('carol'), { scope: 'project', project_id: p.id, place: review.id, type, config });
    await add('assign', { person: k.id.omar });
    await add('observers', { people: [k.id.hina] });
    await add('subtask', { title: 'Check photos' });
    await add('deadline', { days: 1 });
    await add('notify', { people: ['creator'], message: 'Ready' });
    await expect(k.rules.add(k.as('dev'), { scope: 'project', project_id: p.id, place: review.id, type: 'notify', config: { people: ['creator'] } })).rejects.toMatchObject({ status: 403 });
    const t = await make({ project_id: p.id });
    await k.tasks.moveTask(k.as('dev'), t.id, { stage_id: review.id });
    const after = await k.tasks.getTask(k.as('carol'), t.id);
    expect(after).toMatchObject({ responsible_id: k.id.omar, watcher_ids: [k.id.hina] });
    expect(after.subtasks).toHaveLength(1);
    expect(after.deadline).toBeTruthy();
    // Moving within the column is not entering it.
    await k.tasks.moveTask(k.as('omar'), t.id, { stage_id: review.id, position: 5 });
    expect((await k.tasks.getTask(k.as('carol'), t.id)).subtasks).toHaveLength(1);
    expect((await k.told('carol')).filter((n) => n.type === 'task_rule')).toHaveLength(1);
    // A status no column has keeps the card where it is.
    expect(await k.tasks.updateTask(k.as('omar'), t.id, { status: 'waiting' })).toMatchObject({ status: 'waiting', stage_id: review.id });
    const extra = (await k.projects.addStage(k.as('carol'), p.id, { name: 'Second look', status: 'review' })).stages.at(-1)!;
    const u = await make({ project_id: p.id, stage_id: extra.id, needs_approval: true, require_result: true });
    await k.projects.deleteStage(k.as('carol'), p.id, extra.id);
    expect(await k.tasks.getTask(k.as('carol'), u.id)).toMatchObject({ status: 'review', stage_id: review.id });
  });

  it('two tasks sent to a flow at once go to two different people (TSK-20)', async () => {
    const f = await k.flows.save(k.as('boss'), null, { name: 'Repairs', owner_id: k.id.hina, member_ids: [k.id.dev, k.id.omar], planned_days: 2 });
    await expect(k.flows.save(k.as('dev'), f.id, { name: 'Mine' })).rejects.toMatchObject({ status: 403 });
    const sent = await Promise.all([1, 2].map((n) => k.tasks.createTask(k.as('carol'), { title: `Fix ${n}`, flow_id: f.id })));
    expect(new Set(sent.map((t) => t.responsible_id))).toEqual(new Set([k.id.dev, k.id.omar]));
    expect(sent[0].deadline).toBeTruthy();
    await k.flows.save(k.as('hina'), f.id, { distribution: 'self' });
    const w = await k.tasks.createTask(k.as('carol'), { title: 'Who wants it', flow_id: f.id });
    expect(w).toMatchObject({ responsible_id: k.id.hina, flow_waiting: true });
    const took = await Promise.allSettled([k.flows.give(k.as('dev'), f.id, w.id, {}), k.flows.give(k.as('omar'), f.id, w.id, {})]);
    expect(took.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(k.flows.give(k.as('carol'), f.id, w.id, {})).rejects.toMatchObject({ status: 403 });
    const row = (await k.flows.list(k.as('carol'))).flows[0];
    expect(row).toMatchObject({ waiting: 0, in_work: 3, efficiency: 100, can_edit: false });
    await k.admin.query(`UPDATE tasks SET deadline = NULL WHERE id = $1`, [w.id]);
    expect((await k.flows.list(k.as('carol'))).flows[0]).toMatchObject({ efficiency: 100 });
    expect((await k.flows.list(k.bob)).flows).toHaveLength(0);
  });

  it('counts match the list for every view and filter, and group actions name what they could not change (TSK-16)', async () => {
    const mine = await make({ title: 'Visit Sharma', tags: ['Site'], deadline: inDays(-1), checklist: ['Measure kitchen'] });
    const theirs = await k.tasks.createTask(k.as('omar'), { title: 'Not yours', watcher_ids: [k.id.carol] });
    await k.tasks.addComment(k.as('dev'), mine.id, { body: 'on it' });
    for (const who of ['carol', 'dev'] as const) for (const view of ['involved', 'responsible', 'assisting', 'created', 'following', 'all']) for (const filter of ['overdue', 'almost', 'due_today', 'deferred', 'open', 'done', 'unread', 'review', 'favourite', 'focus']) {
      const r = await k.tasks.listTasks(k.as(who), { view, filter });
      expect(r.counts.total, `${who} ${view} ${filter}`).toBe(r.tasks.length);
      expect(r.counts[filter], `${who} ${view} ${filter}`).toBe(r.tasks.length);
    }
    const find = async (q: Record<string, string>) => (await k.tasks.listTasks(k.as('carol'), { view: 'all', ...q })).tasks.map((t) => t.id);
    for (const search of ['sharma', `#${mine.number}`, 'measure kitchen', 'site', 'Dev Test']) expect(await find({ search }), search).toContain(mine.id);
    expect(await find({ search: '100%' })).toEqual([]);
    expect(await find({ tag: 'site', responsible: k.id.dev, status: 'new,in_progress', due_to: '2099-01-01' })).toEqual([mine.id]);
    // Unread until opened.
    expect(await find({ filter: 'unread' })).toContain(mine.id);
    await k.work.mark(k.as('carol'), mine.id, { read: true });
    expect(await find({ filter: 'unread' })).not.toContain(mine.id);

    const r = await k.work.bulk(k.as('carol'), { ids: [mine.id, theirs.id], action: 'move_deadline', value: 2 });
    expect(r).toMatchObject({ done: 1, skipped: [{ id: theirs.id, title: 'Not yours' }] });
    expect(r.skipped[0].reason).toBeTruthy();
    expect(await k.work.bulk(k.as('carol'), { ids: [mine.id, theirs.id], action: 'add_watcher', value: k.id.hina })).toMatchObject({ done: 1, skipped: [{ id: theirs.id }] });
    // A muted task stays quiet, but a mention gets through.
    await k.work.bulk(k.as('hina'), { ids: [mine.id], action: 'mute' });
    const before = (await k.told('hina')).length;
    await k.tasks.addComment(k.as('dev'), mine.id, { body: 'quiet' });
    expect((await k.told('hina')).length).toBe(before);
    await k.tasks.addComment(k.as('dev'), mine.id, { body: 'look @hina' });
    expect((await k.told('hina'))[0].type).toBe('mention');
  });

  it('exports the list it shows and imports rows, naming the ones it cannot (TSK-16)', async () => {
    const res = await k.io.importTasks(k.as('carol'), { rows: [
      { title: 'From a sheet', responsible: 'Dev Test', deadline: '31/12/2026 18:30', priority: 'High', status: 'In progress', tags: 'a, b', checklist: 'one; two' },
      { title: '' }, { title: 'x', responsible: 'Nobody' }, { title: 'x', deadline: '32/12/2026' },
    ] });
    expect(res.created).toBe(1);
    expect(res.errors.map((e) => e.row)).toEqual([3, 4, 5]);
    const csv = (await k.io.exportTasks(k.as('carol'), { view: 'all', search: 'From a sheet' })).csv!;
    expect(csv).toContain('From a sheet');
    expect(csv).toMatch(/31[ -]Dec[ -]2026/);
    const undo = await k.employee({ tasks_export: false });
    await expect(k.io.exportTasks(k.as('dev'), {})).rejects.toMatchObject({ status: 403 });
    await undo();
  });

  it('a required custom field stops a save until it is filled in (TSK-17)', async () => {
    const f = (await k.admin.query(`INSERT INTO custom_fields (tenant_id, entity, code, label, type, required_stages) VALUES ($1, 'task', 'cf_0123456789', 'Site', 'text', '{*}') RETURNING code`, [k.tenant])).rows[0].code;
    await expect(make()).rejects.toThrow(/Fill in the Site/);
    const t = await make({ custom: { [f]: 'Pune' } });
    await expect(k.tasks.updateTask(k.as('carol'), t.id, { custom: { [f]: '' } })).rejects.toThrow(/Fill in the Site/);
    expect((await k.tasks.listTasks(k.as('carol'), { view: 'all', [f]: 'pun' })).tasks.map((x) => x.id)).toEqual([t.id]);
    // Work that has no form is not stopped by it.
    expect(await k.tasks.createTask(k.as('carol'), { title: 'By a rule' }, { system: true })).toBeTruthy();
    await k.admin.query(`DELETE FROM custom_fields WHERE tenant_id = $1`, [k.tenant]);
  });

  it('reports add up to the entries on the tasks (TSK-11), and judge deadlines (TSK-12, TSK-19)', async () => {
    const p = await k.projects.createProject(k.as('carol'), { name: 'Report', member_ids: [k.id.dev, k.id.omar] });
    await k.departments.save(k.as('boss'), null, { name: 'Works', member_ids: [k.id.dev] });
    const [a, b, c] = [await make({ project_id: p.id, deadline: inDays(1) }), await make({ project_id: p.id, deadline: inDays(1) }), await make({ project_id: p.id, deadline: inDays(1), responsible_id: k.id.omar })];
    for (const [t, who, m] of [[a, 'dev', 30], [a, 'dev', 45], [b, 'dev', 15], [c, 'omar', 60]] as const) await k.work.addTime(k.as(who), t.id, { minutes: m, started_at: new Date(Date.now() - 7_200_000).toISOString() });
    const q = { from: inDays(-3).slice(0, 10), to: inDays(3).slice(0, 10), project_id: p.id };
    const time = await k.reports.time(k.as('carol'), q);
    const onTasks = (await k.tasks.listTasks(k.as('carol'), { view: 'all', filter: 'any', project_id: p.id })).tasks.reduce((n, t) => n + t.time_spent, 0);
    expect(time.total).toBe(150 * 60);
    expect(onTasks).toBe(time.total);
    for (const part of [time.people, time.projects, time.tasks]) expect(part.reduce((n, r) => n + r.seconds, 0)).toBe(time.total);

    await k.tasks.updateTask(k.as('dev'), a.id, { status: 'done' });
    await k.admin.query(`UPDATE tasks SET deadline = now() - interval '1 hour' WHERE id = ANY($1)`, [[b.id, c.id]]);
    await k.tasks.updateTask(k.as('omar'), c.id, { status: 'done' });
    const on = await k.reports.onTime(k.as('carol'), q);
    expect(on.total).toEqual({ due: 3, on_time: 1, share: 33 });
    expect(on.people.find((r: any) => r.user_id === k.id.dev)).toMatchObject({ due: 2, on_time: 1, share: 50 });
    expect(on.departments.find((r: any) => r.name === 'Works')).toMatchObject({ due: 2, on_time: 1 });
    const e = (await k.reports.efficiency(k.as('carol'), q)).people.find((r: any) => r.user_id === k.id.dev);
    expect(e).toMatchObject({ tasks: 2, late: 1, efficiency: 50 });
    // The number opens the tasks behind it.
    const behind = (await k.reports.efficiencyTasks(k.as('carol'), k.id.dev, q)).tasks;
    expect(behind.map((t: any) => [t.id, t.late])).toEqual([[b.id, true], [a.id, false]]);
    // A task with no deadline cannot be late: it counts as in time.
    await make({ deadline: null, project_id: p.id });
    expect((await k.reports.efficiency(k.as('carol'), q)).people.find((r: any) => r.user_id === k.id.dev)).toMatchObject({ tasks: 3, late: 1, efficiency: 67 });
    // Moving the deadline afterwards does not wash it out.
    await k.tasks.updateTask(k.as('carol'), b.id, { deadline: inDays(2) });
    expect((await k.reports.efficiency(k.as('carol'), q)).people.find((r: any) => r.user_id === k.id.dev)).toMatchObject({ late: 1 });
  });
});
