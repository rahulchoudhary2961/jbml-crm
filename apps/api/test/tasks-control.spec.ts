import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RecycleBinService } from '../src/recycle-bin/recycle-bin.service.js';
import { inDays, taskKit, type TaskKit } from './task-kit.js';

/** Control of a task (TSK-13), rights and the recycle bin (TSK-14), checklists (TSK-15), files (TSK-01) and time (TSK-11). */
describe('Task control and rights', () => {
  let k: TaskKit;
  beforeAll(async () => { k = await taskKit('Ctl'); });
  afterAll(() => k.end());
  const make = (over: Record<string, unknown> = {}, by: 'carol' | 'boss' | 'dev' = 'carol') => k.tasks.createTask(k.as(by), { title: 'Job', responsible_id: k.id.dev, ...over } as any);
  const status = async (id: string) => (await k.admin.query(`SELECT status FROM tasks WHERE id = $1`, [id])).rows[0].status as string;

  it('a task with approval finished by its assignee waits in review, from every screen, until the creator accepts it or sends it back (TSK-13)', async () => {
    const p = await k.projects.createProject(k.as('carol'), { name: 'Board', member_ids: [k.id.dev, k.id.omar] });
    const col = (s: string) => p.stages.find((x) => x.status === s)!.id;
    // The page, a board and a group action.
    const page = await make({ needs_approval: true });
    expect((await k.tasks.updateTask(k.as('dev'), page.id, { status: 'done' }) as any).status).toBe('review');
    const board = await make({ needs_approval: true, project_id: p.id });
    expect(await k.tasks.moveTask(k.as('dev'), board.id, { stage_id: col('done') })).toMatchObject({ status: 'review', stage_id: col('review') });
    const bulk = await make({ needs_approval: true });
    expect(await k.work.bulk(k.as('dev'), { ids: [bulk.id], action: 'complete' })).toMatchObject({ done: 1, sent_to_review: ['Job'] });
    // A subtask closing its parent.
    const parent = await make({ needs_approval: true, auto_complete: true });
    const sub = await k.tasks.createTask(k.as('dev'), { title: 'Part', parent_task_id: parent.id });
    await k.tasks.updateTask(k.as('dev'), sub.id, { status: 'done' });
    expect(await status(parent.id)).toBe('review');
    expect((await k.told('carol')).filter((n) => n.type === 'task_review')).toHaveLength(4);

    // The assignee cannot accept it, nor can a helper-by-project; the creator does, or sends it back.
    await expect(k.tasks.updateTask(k.as('dev'), page.id, { status: 'done' })).rejects.toThrow(/accept/);
    await expect(k.tasks.moveTask(k.as('dev'), board.id, { stage_id: col('done') })).rejects.toThrow(/accept/);
    await k.tasks.updateTask(k.as('carol'), page.id, { status: 'in_progress' });
    expect((await k.told('dev'))[0]).toMatchObject({ type: 'task_returned' });
    await k.tasks.updateTask(k.as('dev'), page.id, { status: 'done' });
    expect((await k.tasks.updateTask(k.as('carol'), page.id, { status: 'done' }) as any).status).toBe('done');
    // An assignee who set the task themselves needs nobody.
    const own = await make({ needs_approval: true }, 'dev');
    expect((await k.tasks.updateTask(k.as('dev'), own.id, { status: 'done' }) as any).status).toBe('done');
  });

  it('asks for the status summary before the task closes, and automation is not asked', async () => {
    const t = await make({ require_result: true });
    await expect(k.tasks.updateTask(k.as('dev'), t.id, { status: 'done' })).rejects.toThrow(/summary/);
    const c = await k.tasks.addComment(k.as('dev'), t.id, { body: 'All done, bill sent' });
    const r = await k.work.addResult(k.as('dev'), t.id, { comment_id: c.comments[0].id });
    expect(r.results[0]).toMatchObject({ body: 'All done, bill sent', author_id: k.id.dev });
    await expect(k.work.updateResult(k.as('carol'), t.id, r.results[0].id, { body: 'x' })).rejects.toThrow(/author/);
    expect((await k.tasks.updateTask(k.as('dev'), t.id, { status: 'done' }) as any).status).toBe('done');
    const auto = await make({ require_result: true, needs_approval: true });
    expect((await k.tasks.updateTask(k.as('dev'), auto.id, { status: 'done' }, { system: true }) as any).status).toBe('done');
  });

  it('keeps the assignee to the deadline rules', async () => {
    const fixed = await make({ deadline: inDays(2), allow_deadline_change: false });
    await expect(k.tasks.updateTask(k.as('dev'), fixed.id, { deadline: inDays(3) })).rejects.toThrow(/does not let/);
    const t = await make({ deadline: inDays(2), deadline_reason_required: true, deadline_max_changes: 1, deadline_max_date: inDays(10) });
    await expect(k.tasks.updateTask(k.as('dev'), t.id, { deadline: inDays(3) })).rejects.toThrow(/reason/);
    await expect(k.tasks.updateTask(k.as('dev'), t.id, { deadline: inDays(12), deadline_reason: 'late' })).rejects.toThrow(/latest/);
    const moved = await k.tasks.updateTask(k.as('dev'), t.id, { deadline: inDays(5), deadline_reason: 'Parts are late' }) as any;
    expect(moved.deadline_changes).toBe(1);
    expect(moved.history.find((h: any) => h.field === 'deadline_reason').new_value).toBe('Parts are late');
    await expect(k.tasks.updateTask(k.as('dev'), t.id, { deadline: inDays(6), deadline_reason: 'again' })).rejects.toThrow(/already been changed 1 time,/);
    // The creator is held to none of it, and does not use up the changes.
    expect(((await k.tasks.updateTask(k.as('carol'), t.id, { deadline: inDays(20) })) as any).deadline_changes).toBe(1);
  });

  it('moves a deadline off a day off when weekends are skipped, keeping the time', async () => {
    // 27 Dec 2026 is a Sunday; the usual week is Monday to Saturday.
    const t = await make({ deadline: '2026-12-27T17:30:00+05:30', skip_weekends: true });
    expect(new Date(t.deadline).toISOString()).toBe('2026-12-28T12:00:00.000Z');
  });

  it('closes subtasks with their task and the task with its last subtask', async () => {
    const down = await make({ auto_complete: true });
    const a = await k.tasks.createTask(k.as('carol'), { title: 'a', parent_task_id: down.id });
    const strict = await k.tasks.createTask(k.as('carol'), { title: 'b', parent_task_id: down.id, require_result: true });
    await k.tasks.updateTask(k.as('dev'), down.id, { status: 'done' });
    expect(await status(a.id)).toBe('done');
    // A subtask that asks for a summary stays open instead of holding the rest up.
    expect(await status(strict.id)).toBe('new');
    const up = await make({ auto_complete: true });
    const one = await k.tasks.createTask(k.as('carol'), { title: 'one', parent_task_id: up.id });
    const two = await k.tasks.createTask(k.as('carol'), { title: 'two', parent_task_id: up.id });
    await k.tasks.updateTask(k.as('carol'), one.id, { status: 'done' });
    expect(await status(up.id)).toBe('new');
    await k.tasks.updateTask(k.as('carol'), two.id, { status: 'done' });
    expect(await status(up.id)).toBe('done');
    await expect(k.tasks.updateTask(k.as('carol'), up.id, { parent_task_id: one.id })).rejects.toThrow(/under itself/);
  });

  it('refuses people without the right, plainly, and lets heads of department and roles in (TSK-14)', async () => {
    const t = await make();
    const followed = await make({ watcher_ids: [k.id.hina] });
    for (const change of [{ title: 'Mine' }, { status: 'done' }, { responsible_id: k.id.omar }]) {
      // A colleague's task is not there for them (231); following it shows it, and still changes nothing.
      await expect(k.tasks.updateTask(k.as('omar'), t.id, change)).rejects.toMatchObject({ status: 404 });
      await expect(k.tasks.updateTask(k.as('hina'), followed.id, change)).rejects.toMatchObject({ status: 403 });
    }
    await expect(k.tasks.deleteTask(k.as('dev'), t.id)).rejects.toMatchObject({ status: 403 });
    await expect(k.tasks.updateTask(k.as('dev'), t.id, { title: 'Mine' })).rejects.toThrow(/permission/);
    // The assignee tags it and passes it on, and stays as a helper.
    await k.tasks.updateTask(k.as('dev'), t.id, { tags: ['urgent'] });
    expect(await k.tasks.updateTask(k.as('dev'), t.id, { responsible_id: k.id.omar })).toMatchObject({ responsible_id: k.id.omar, helper_ids: [k.id.dev] });

    await expect(k.departments.save(k.as('carol'), null, { name: 'Sales' })).rejects.toMatchObject({ status: 403 });
    await k.departments.save(k.as('boss'), null, { name: 'Sales', head_id: k.id.hina, member_ids: [k.id.omar] });
    expect(await k.tasks.updateTask(k.as('hina'), t.id, { title: 'From the head' })).toMatchObject({ title: 'From the head' });
    const undo = await k.role({ dept_view: true, dept_edit: true }, 'dev');
    const u = await make({ responsible_id: k.id.carol }, 'carol');
    expect(await k.tasks.updateTask(k.as('dev'), u.id, { title: 'By role' })).toMatchObject({ title: 'By role' });
    await undo();
  });

  it('without a view right a person has their own tasks and their department’s and projects’', async () => {
    const secret = await make({ responsible_id: k.id.carol, title: 'Not for dev' });
    const mine = await make({ responsible_id: k.id.carol, helper_ids: [k.id.dev] });
    const omars = await make({ responsible_id: k.id.omar });
    const seen = async (n: 'dev' | 'hina') => (await k.tasks.listTasks(k.as(n), { view: 'all', filter: 'any' })).tasks.map((t) => t.id);
    expect(await seen('dev')).toContain(mine.id);
    expect(await seen('dev')).not.toContain(secret.id);
    await expect(k.tasks.getTask(k.as('dev'), secret.id)).rejects.toMatchObject({ status: 404 });
    // Hina heads Omar's department (from the test before).
    expect(await seen('hina')).toContain(omars.id);
    expect(await seen('hina')).not.toContain(secret.id);
  });

  it('a deleted task goes to the recycle bin with its subtasks and comes back with comments and history (TSK-14)', async () => {
    const bin = new RecycleBinService(k.db);
    const t = await make({ checklist: ['x'] });
    const s = await k.tasks.createTask(k.as('dev'), { title: 'Under it', parent_task_id: t.id });
    await k.tasks.addComment(k.as('dev'), t.id, { body: 'keep me' });
    await k.work.startTimer(k.as('dev'), t.id);
    await k.tasks.deleteTask(k.as('carol'), t.id);
    for (const id of [t.id, s.id]) await expect(k.tasks.getTask(k.as('carol'), id)).rejects.toMatchObject({ status: 404 });
    expect((await k.admin.query(`SELECT count(*)::int AS n FROM task_time_entries WHERE task_id = $1 AND ended_at IS NULL`, [t.id])).rows[0].n).toBe(0);
    const listed = (await bin.list(k.as('carol'), false)).items.filter((i) => i.type === 'task');
    expect(listed.map((i) => i.id)).toEqual([t.id]);
    expect(await bin.restore(k.as('carol'), false, [{ type: 'task', id: t.id }])).toMatchObject({ restored: 1 });
    const back = await k.tasks.getTask(k.as('carol'), t.id);
    expect(back.comments[0].body).toBe('keep me');
    expect(back.history.map((h: any) => h.field)).toContain('created');
    expect(back.subtasks.map((x: any) => x.id)).toEqual([s.id]);
  });

  it('copies a checklist with the same items, all open (TSK-15)', async () => {
    const undo = await k.employee({ assignee_checklist_edit: true });
    const t = await make({ checklists: [{ name: 'Visit', items: [{ text: 'Call', is_done: true, is_important: true, items: [{ text: 'Find number', is_done: true }] }, { text: 'Go' }] }] });
    const c = await k.tasks.addChecklist(k.as('dev'), t.id, { copy_of: t.checklists[0].id });
    const plain = (l: any) => l.items.map((i: any) => [i.text, i.is_important, !!i.parent_item_id]);
    expect(plain(c.checklists[1])).toEqual(plain(c.checklists[0]));
    expect(c.checklists[1].items.every((i: any) => !i.is_done)).toBe(true);
    // Ticking an item ticks what is under it; moving puts it where it was dropped.
    const call = c.checklists[1].items.find((i: any) => i.text === 'Call');
    const go = c.checklists[1].items.find((i: any) => i.text === 'Go');
    let r = await k.tasks.updateChecklistItem(k.as('dev'), t.id, call.id, { is_done: true });
    expect(r.checklists[1].items.filter((i: any) => i.is_done)).toHaveLength(2);
    r = await k.tasks.updateChecklistItem(k.as('dev'), t.id, go.id, { position: 0 });
    expect(r.checklists[1].items.filter((i: any) => !i.parent_item_id).map((i: any) => i.text)).toEqual(['Go', 'Call']);
    r = await k.tasks.updateChecklistItem(k.as('dev'), t.id, call.id, { checklist_id: c.checklists[0].id });
    expect(r.checklists[0].items).toHaveLength(5);
    await undo();
  });

  it('runs one timer per person, stops it when the task closes, and keeps files to those who see the task', async () => {
    const [a, b] = [await make(), await make()];
    await k.work.startTimer(k.as('dev'), a.id);
    expect(await k.work.startTimer(k.as('dev'), b.id)).toMatchObject({ status: 'in_progress', track_time: true, timer_user_ids: [k.id.dev] });
    expect((await k.tasks.getTask(k.as('dev'), a.id)).timer_user_ids).toEqual([]);
    await expect(k.work.startTimer(k.as('omar'), a.id)).rejects.toMatchObject({ status: 404 });
    await k.tasks.updateTask(k.as('carol'), b.id, { status: 'done' });
    expect((await k.work.running(k.as('dev'))).timer).toBeNull();
    const e = (await k.work.addTime(k.as('dev'), a.id, { minutes: 90, comment: 'site' })).time_entries.find((x: any) => x.source === 'manual');
    await expect(k.work.removeTime(k.as('omar'), a.id, e.id)).rejects.toMatchObject({ status: 404 });

    const p = await k.projects.createProject(k.as('carol'), { name: 'Private', is_private: true, member_ids: [k.id.dev] });
    const s = await make({ project_id: p.id });
    const f = (await k.work.addFile(k.as('dev'), s.id, { name: 'plan.pdf', type: 'application/pdf' }, Buffer.from('hello'))).files[0];
    expect((await k.work.readFile(k.as('carol'), s.id, f.id)).data.toString()).toBe('hello');
    for (const who of [k.as('omar'), k.bob, k.as('boss')]) await expect(k.work.readFile(who, s.id, f.id)).rejects.toMatchObject({ status: 404 });
    await expect(k.work.removeFile(k.as('carol'), s.id, f.id)).rejects.toMatchObject({ status: 403 });
    await k.work.removeFile(k.as('dev'), s.id, f.id);
  });

  it('keeps every new table to its own company', async () => {
    const t = await make({ checklist: ['x'] });
    await k.work.addTime(k.as('dev'), t.id, { minutes: 5 });
    await k.work.addResult(k.as('dev'), t.id, { body: 'r' });
    await k.work.mark(k.as('dev'), t.id, { favourite: true });
    await k.timer.addReminder(k.as('dev'), t.id, { remind_at: inDays(1) });
    const tables = ['tasks', 'task_checklists', 'task_checklist_items', 'task_results', 'task_time_entries', 'task_user_state', 'task_reminders', 'departments', 'department_members'];
    for (const table of tables) {
      expect((await k.db.query(`SELECT count(*)::int AS n FROM ${table}`, [], k.bob)).rows[0].n, table).toBe(0);
      if (table !== 'task_user_state') expect((await k.db.query(`SELECT count(*)::int AS n FROM ${table}`, [], { tenantId: k.tenant, userId: k.id.dev })).rows[0].n, table).toBeGreaterThan(0);
    }
    for (const call of [() => k.tasks.updateTask(k.bob, t.id, { title: 'x' }), () => k.work.addTime(k.bob, t.id, { minutes: 1 }), () => k.work.mark(k.bob, t.id, { muted: true })]) await expect(call()).rejects.toMatchObject({ status: 404 });
    // One person's marks and reminders are not another's.
    expect((await k.tasks.getTask(k.as('carol'), t.id))).toMatchObject({ favourite: false, reminders: [] });
  });
});
