import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SavedViewsService } from '../src/views/saved-views.service.js';
import { inDays, taskKit, type TaskKit } from './task-kit.js';

describe('Views, search and filters of tasks as in Bitrix24 (TSK-02, TSK-16)', () => {
  let k: TaskKit;
  beforeAll(async () => { k = await taskKit('views'); });
  afterAll(() => k.end());
  const make = (who: 'boss' | 'carol' | 'dev', body: Record<string, unknown>) => k.tasks.createTask(k.as(who), { title: 'A task', ...body });
  const ids = async (q: Record<string, string>, who: 'boss' | 'carol' | 'dev' = 'carol') => (await k.tasks.listTasks(k.as(who), q)).tasks.map((t) => t.id as string);

  it('opens on every role of the person, newest change first, and never on tasks of others', async () => {
    const mine = await make('boss', { title: 'For Carol', responsible_id: k.id.carol });
    const watched = await make('boss', { title: 'Carol observes', responsible_id: k.id.dev, watcher_ids: [k.id.carol] });
    const set = await make('carol', { title: 'Set by Carol', responsible_id: k.id.dev });
    const other = await make('boss', { title: 'Not hers', responsible_id: k.id.dev });
    expect(await ids({})).toEqual([set.id, watched.id, mine.id]);
    await k.tasks.addComment(k.as('boss'), mine.id, { body: 'news' });
    expect((await ids({}))[0]).toBe(mine.id);
    expect(await ids({}, 'boss')).toContain(other.id);
    expect(await ids({ view: 'all' })).not.toContain(other.id);
    expect(await ids({ view: 'created' })).toEqual([set.id]);
  });

  it('almost overdue is due tomorrow; deferred work is not chased; favourites combine with any role', async () => {
    const at = (day: number) => { const d = new Date(Date.now() + 5.5 * 3600e3 + day * 86_400e3).toISOString().slice(0, 10); return `${d}T12:00:00+05:30`; };
    const t = await make('carol', { title: 'Tomorrow', deadline: at(1) });
    const late = await make('carol', { title: 'Late', deadline: at(-1) });
    const put = await make('carol', { title: 'Put aside', deadline: at(-1), status: 'waiting' });
    expect(await ids({ filter: 'almost' })).toEqual([t.id]);
    expect(await ids({ filter: 'overdue' })).toEqual([late.id]);
    expect(await ids({ filter: 'deferred' })).toEqual([put.id]);
    await k.work.mark(k.as('carol'), late.id, { favourite: true });
    expect(await ids({ favourite: '1' })).toEqual([late.id]);
    expect(await ids({ favourite: '1', filter: 'almost' })).toEqual([]);
  });

  it('a completed task stays in the list until its messages are read', async () => {
    const t = await make('carol', { title: 'Finished, but talked about', responsible_id: k.id.dev });
    await k.tasks.updateTask(k.as('dev'), t.id, { status: 'done' });
    await k.work.mark(k.as('carol'), t.id, { read: true });
    expect(await ids({ search: 'talked about' })).toEqual([]);
    await k.tasks.addComment(k.as('dev'), t.id, { body: 'one more thing' });
    expect(await ids({ search: 'talked about' })).toEqual([t.id]);
    const r = await k.tasks.listTasks(k.as('carol'), { search: 'talked about' });
    expect(r.counts).toMatchObject({ total: 1, involved: 1, unread: 1 });
    await k.work.mark(k.as('carol'), t.id, { read: true });
    expect(await ids({ search: 'talked about' })).toEqual([]);
  });

  it('sorts by any column, a field of the company included', async () => {
    for (const sort of ['title', 'deadline', 'created', 'updated', 'responsible', 'creator', 'project', 'time', 'tags', 'record', 'number', 'priority', 'status', 'completed']) for (const dir of ['asc', 'desc']) expect((await ids({ view: 'all', filter: 'any', sort, dir })).length, sort).toBeGreaterThan(3);
    await k.admin.query(`INSERT INTO custom_fields (tenant_id, entity, code, label, type) VALUES ($1, 'task', 'cf_0123456789', 'Size', 'number')`, [k.tenant]);
    const made: string[] = [];
    for (const n of [9, 10, 2]) made.push((await make('carol', { title: 'Sized', custom: { cf_0123456789: n } })).id);
    expect(await ids({ search: 'Sized', sort: 'cf_0123456789', dir: 'asc' })).toEqual([made[2], made[0], made[1]]);
    await expect(ids({ sort: 'password' })).rejects.toThrow(/sort/);
  });

  it('the Deadline view has its seven columns, and what is dropped in one gets a working day of that week', async () => {
    const t = await make('carol', { title: 'Columned', deadline: inDays(-2) });
    const done = await make('carol', { title: 'Columned done', status: 'done' });
    const b = await k.planner.board(k.as('carol'), { by: 'deadline', search: 'Columned' });
    expect(b.columns.map((c) => c.id)).toEqual(['late', 'today', 'week', 'next', 'none', 'later', 'done']);
    const col = (id: string) => b.columns.find((c) => c.id === id)!;
    expect(col('late').tasks.map((x) => x.id)).toEqual([t.id]);
    expect(col('done').tasks.map((x) => x.id)).toEqual([done.id]);
    expect(col('late').deadline).toBeUndefined();
    for (const [id, title] of [['today', 'T'], ['next', 'N'], ['none', 'X'], ['later', 'L']]) {
      const to = col(id).deadline;
      // The usual week is Monday to Saturday.
      if (to && id !== 'today') expect(new Date(new Date(to).getTime() + 5.5 * 3600e3).getUTCDay()).toBe(6);
      const made = await make('carol', { title: `Dropped ${title}`, deadline: to });
      const again = await k.planner.board(k.as('carol'), { by: 'deadline', search: `Dropped ${title}` });
      expect(again.columns.find((c) => c.tasks.length)?.id, id).toBe(id);
      expect(again.columns.find((c) => c.id === id)!.tasks[0].id).toBe(made.id);
    }
  });

  it('a long column shows its first cards and its whole count, and brings more on demand', async () => {
    for (let i = 0; i < 33; i++) await make('dev', { title: `Many ${i}` });
    const b = await k.planner.board(k.as('dev'), { by: 'status', search: 'Many' });
    const c = b.columns.find((x) => x.id === 'new')!;
    expect([c.count, c.tasks.length]).toEqual([33, 30]);
    const more = await k.planner.board(k.as('dev'), { by: 'status', search: 'Many', col: 'new', skip: 30 });
    expect(more.columns).toHaveLength(1);
    expect(more.columns[0].tasks).toHaveLength(3);
    expect(new Set([...c.tasks, ...more.columns[0].tasks].map((x) => x.id)).size).toBe(33);
  });

  it('the Planner is the person’s own: two stages at first, and moving a task tells nobody and moves no deadline', async () => {
    const deadline = inDays(3);
    const t = await make('carol', { title: 'Planned', responsible_id: k.id.dev, deadline });
    const both = await Promise.all([k.planner.stages(k.as('dev')), k.planner.stages(k.as('dev'))]);
    expect(both[0].stages.map((s) => s.name)).toEqual(['Not planned', 'To be done this week']);
    expect(both[1].stages).toEqual(both[0].stages);
    const [first, week] = both[0].stages;
    const where = async (who: 'dev' | 'carol') => (await k.planner.board(k.as(who), { by: 'planner', search: 'Planned' })).columns.find((c) => c.tasks.some((x) => x.id === t.id))?.name;
    expect(await where('dev')).toBe('Not planned');
    const told = (await k.told('carol')).length + (await k.told('dev')).length;
    const before = await k.tasks.getTask(k.as('dev'), t.id);
    await k.planner.place(k.as('dev'), t.id, { stage_id: week.id });
    expect(await where('dev')).toBe('To be done this week');
    expect(await where('carol')).toBe('Not planned');
    const after = await k.tasks.getTask(k.as('dev'), t.id);
    expect([after.deadline, after.status, after.history.length]).toEqual([before.deadline, before.status, before.history.length]);
    expect((await k.told('carol')).length + (await k.told('dev')).length).toBe(told);

    // Stages: add after another, rename, colour, move, remove.
    const r = await k.planner.add(k.as('dev'), { name: 'Waiting for client', color: 'warning', after: first.id });
    expect(r.stages.map((s) => s.name)).toEqual(['Not planned', 'Waiting for client', 'To be done this week']);
    const other = await make('dev', { title: 'Never moved' });
    await k.planner.change(k.as('dev'), r.id, { name: 'Client', color: 'danger', position: 0 });
    const b = await k.planner.board(k.as('dev'), { by: 'planner', search: 'Never moved' });
    expect(b.columns.find((c) => c.tasks.some((x) => x.id === other.id))?.name).toBe('Not planned');
    await k.planner.remove(k.as('dev'), week.id);
    expect(await where('dev')).toBe('Client');
    // Nobody reaches another person's stages, nor another company's tasks.
    await expect(k.planner.change(k.as('carol'), first.id, { name: 'Mine now' })).rejects.toMatchObject({ status: 404 });
    await expect(k.planner.place(k.as('carol'), t.id, { stage_id: first.id })).rejects.toMatchObject({ status: 404 });
    await expect(k.planner.place(k.bob, t.id, { stage_id: (await k.planner.stages(k.bob)).stages[0].id })).rejects.toMatchObject({ status: 404 });
    await k.planner.remove(k.as('dev'), first.id);
    await expect(k.planner.remove(k.as('dev'), r.id)).rejects.toThrow(/at least one/);
  });

  it('an admin gives a saved filter to everyone: they use it, and cannot change or delete it', async () => {
    const views = new SavedViewsService(k.db);
    const v = await views.create(k.as('boss'), { entity: 'tasks', name: 'Hot this week', filters: { priority: 'high', favourite: '1' }, layout: 'planner', is_default: true });
    expect(await views.list(k.as('carol'), 'tasks')).toHaveLength(0);
    await views.update(k.as('boss'), v.id, { is_public: true });
    const seen = await views.list(k.as('carol'), 'tasks');
    expect(seen).toMatchObject([{ id: v.id, is_public: true, is_mine: false, is_default: false, layout: 'planner', filters: { priority: 'high', favourite: '1' } }]);
    await expect(views.update(k.as('carol'), v.id, { name: 'x' })).rejects.toMatchObject({ status: 403 });
    await expect(views.remove(k.as('carol'), v.id)).rejects.toMatchObject({ status: 403 });
    const own = await views.create(k.as('carol'), { entity: 'tasks', name: 'Mine' });
    await expect(views.update(k.as('carol'), own.id, { is_public: true })).rejects.toMatchObject({ status: 403 });
    await expect(views.update(k.as('boss'), own.id, { name: 'Taken' })).rejects.toMatchObject({ status: 404 });
    expect(await views.list(k.bob, 'tasks')).toHaveLength(0);
    await views.remove(k.as('boss'), v.id);
    expect(await views.list(k.as('carol'), 'tasks')).toHaveLength(1);
  });
});
