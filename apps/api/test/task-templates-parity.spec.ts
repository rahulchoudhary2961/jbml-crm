import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { taskKit, type TaskKit } from './task-kit.js';

describe('Task templates as in Bitrix24 (TSK-07)', () => {
  let k: TaskKit;
  beforeAll(async () => { k = await taskKit('tpl'); });
  afterAll(() => k.end());
  const make = (body: Record<string, unknown>, who: 'boss' | 'carol' = 'boss') => k.templates.create(k.as(who), { title: 'Monthly report', data: {}, ...body });
  const sees = async (who: 'carol' | 'dev' | 'hina', id: string) => (await k.templates.list(k.as(who))).templates.find((t) => t.id === id);

  it('each template says who uses it and who changes it', async () => {
    const t = await make({ data: {} });
    expect(await sees('carol', t.id)).toBeUndefined();
    await k.templates.update(k.as('boss'), t.id, { access: [{ type: 'user', id: k.id.carol, level: 'read' }, { type: 'user', id: k.id.hina, level: 'full' }] });
    expect(await sees('carol', t.id)).toMatchObject({ can_edit: false });
    expect(await sees('hina', t.id)).toMatchObject({ can_edit: true });
    expect(await sees('dev', t.id)).toBeUndefined();
    await expect(k.templates.get(k.as('dev'), t.id)).rejects.toThrow(/not found/);
    await expect(k.templates.update(k.as('carol'), t.id, { title: 'Mine' })).rejects.toThrow(/someone else/);
    await expect(k.templates.update(k.as('carol'), t.id, { access: [] })).rejects.toThrow(/someone else/);
    expect((await k.templates.get(k.as('carol'), t.id)).access).toBeUndefined();
    await k.templates.update(k.as('hina'), t.id, { title: 'Report' });
    // A department, and then everyone.
    const d = (await k.admin.query(`INSERT INTO departments (tenant_id, name) VALUES ($1, 'Sales') RETURNING id`, [k.tenant])).rows[0].id;
    await k.admin.query(`INSERT INTO department_members (tenant_id, department_id, user_id) VALUES ($1, $2, $3)`, [k.tenant, d, k.id.dev]);
    await k.templates.update(k.as('boss'), t.id, { access: [{ type: 'department', id: d, level: 'read' }] });
    expect(await sees('dev', t.id)).toBeDefined();
    expect(await sees('carol', t.id)).toBeUndefined();
    await k.templates.update(k.as('boss'), t.id, { access: [{ type: 'everyone', level: 'read' }] });
    expect(await sees('carol', t.id)).toBeDefined();
    expect((await k.templates.get(k.as('boss'), t.id)).access).toEqual([{ type: 'everyone', id: null, level: 'read', name: 'All employees' }]);
    await k.templates.update(k.as('boss'), t.id, { access: [{ type: 'everyone', level: 'full' }] });
    expect(await sees('carol', t.id)).toMatchObject({ can_edit: true });
    await expect(k.templates.update(k.as('boss'), t.id, { access: [{ type: 'user', id: k.id.bob, level: 'read' }] })).rejects.toThrow(/does not exist/);
    await expect(k.templates.get(k.bob, t.id)).rejects.toThrow(/not found/);
  });

  it('keeps files and reminders, and gives every task its own copy of them', async () => {
    const t = await make({ data: { deadline_days: 3, reminders: [{ recipient: 'responsible', channel: 'app', before_minutes: 60 }] }, access: [{ type: 'user', id: k.id.carol, level: 'read' }] });
    const f = (await k.templates.addFile(k.as('boss'), t.id, { name: 'form.pdf', type: 'application/pdf' }, Buffer.from('blank'))).files[0];
    await k.templates.addFile(k.as('boss'), t.id, { name: 'old.txt', type: 'text/plain' }, Buffer.from('old'));
    await expect(k.templates.addFile(k.as('carol'), t.id, { name: 'x.txt', type: 'text/plain' }, Buffer.from('x'))).rejects.toThrow(/someone else/);
    await expect(k.templates.removeFile(k.as('carol'), t.id, f.id)).rejects.toThrow(/someone else/);
    const old = (await k.templates.get(k.as('carol'), t.id)).files.find((x: any) => x.name === 'old.txt')!;
    const made = await k.templates.use(k.as('carol'), t.id, { skip_files: [old.id] });
    expect(made.files.map((x: any) => x.name)).toEqual(['form.pdf']);
    expect(made.reminders).toMatchObject([{ recipient: 'responsible', before_minutes: 60 }]);
    await k.templates.removeFile(k.as('boss'), t.id, f.id);
    expect((await k.work.readFile(k.as('carol'), made.id, made.files[0].id)).data.toString()).toBe('blank');
    await expect(k.templates.readFile(k.as('dev'), t.id, old.id)).rejects.toThrow(/not found/);
    // The form sends its own reminders.
    expect((await k.templates.use(k.as('carol'), t.id, { reminders: [] })).reminders).toEqual([]);
    // A template made from a task takes its files along.
    const back = await k.templates.create(k.as('carol'), { from_task_id: made.id });
    expect((await k.templates.get(k.as('carol'), back.id)).files.map((x: any) => x.name)).toEqual(['form.pdf']);
  });

  it('several assignees get a task each; the form may choose others', async () => {
    const t = await make({ data: { responsible_ids: [k.id.carol, k.id.dev] } });
    const made = await k.templates.use(k.as('boss'), t.id, {});
    expect(made.created_ids).toHaveLength(2);
    expect(made.same_tasks).toHaveLength(1);
    const one = await k.templates.use(k.as('boss'), t.id, { responsible_id: k.id.hina });
    expect(one.created_ids).toBeUndefined();
    expect(one.responsible_id).toBe(k.id.hina);
  });

  it('a series for several people waits for the last of them before it makes the next copies', async () => {
    const t = await make({ data: { responsible_ids: [k.id.carol, k.id.dev] }, repeat: { kind: 'on_close' } });
    const of = async () => (await k.admin.query(`SELECT id, responsible_id, status FROM tasks WHERE template_id = $1 ORDER BY created_at, number`, [t.id])).rows;
    const first = await of();
    expect(first).toHaveLength(2);
    await k.tasks.updateTask(k.as('carol'), first.find((x) => x.responsible_id === k.id.carol)!.id, { status: 'done' });
    expect(await of()).toHaveLength(2);
    await k.tasks.updateTask(k.as('dev'), first.find((x) => x.responsible_id === k.id.dev)!.id, { status: 'done' });
    expect(await of()).toHaveLength(4);
  });

  it('subtask templates belong to a main one and come along when asked', async () => {
    const main = await make({ title: 'Annual report' });
    const a = await make({ title: 'January', parent_id: main.id, data: { responsible_id: k.id.dev } });
    const deep = await make({ title: 'First week', parent_id: a.id });
    await make({ title: 'February', parent_id: main.id });
    await expect(k.templates.update(k.as('boss'), main.id, { parent_id: deep.id })).rejects.toThrow(/under itself/);
    expect((await k.templates.use(k.as('boss'), main.id, {})).subtasks).toEqual([]);
    const made = await k.templates.use(k.as('boss'), main.id, { title: 'Annual report 2026', with_subtasks: true });
    expect(made.title).toBe('Annual report 2026');
    expect(made.subtasks.map((s: any) => s.title).sort()).toEqual(['February', 'January']);
    const jan = await k.tasks.getTask(k.as('boss'), made.subtasks.find((s: any) => s.title === 'January').id);
    expect(jan).toMatchObject({ responsible_id: k.id.dev, subtasks: [{ title: 'First week' }] });
    // Nobody hangs a subtask template under a main one they may not change.
    await k.templates.update(k.as('boss'), main.id, { access: [{ type: 'user', id: k.id.carol, level: 'read' }] });
    await expect(make({ title: 'Mine', parent_id: main.id }, 'carol')).rejects.toThrow(/someone else/);
    await make({ title: 'March', parent_id: main.id });
    expect((await k.templates.use(k.as('carol'), main.id, { with_subtasks: true })).subtasks.map((s: any) => s.title)).toEqual(['March']);
  });

  it('every new employee gets the task, once; it is chosen only when the template is made', async () => {
    const t = await make({ title: 'Read the handbook', for_new_users: true, data: { deadline_days: 2 } });
    await expect(k.templates.update(k.as('boss'), t.id, { for_new_users: false })).rejects.toThrow(/chosen when the template is made/);
    await expect(make({ for_new_users: true, repeat: { kind: 'daily' } })).rejects.toThrow(/new employees/);
    const undo = await k.employee({ other_assign: false });
    await expect(make({ for_new_users: true }, 'carol')).rejects.toThrow(/permission/).finally(undo);
    const nina = (await k.admin.query(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Nina Test') RETURNING id`, [`nina.tpl${Date.now()}@example.com`])).rows[0].id as string;
    try {
      await k.admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, 'member')`, [nina, k.tenant]);
      await k.timer.sweep(new Date(), k.tenant);
      await k.timer.sweep(new Date(), k.tenant);
      const hers = (await k.admin.query(`SELECT title, created_by, deadline FROM tasks WHERE responsible_id = $1`, [nina])).rows;
      expect(hers).toMatchObject([{ title: 'Read the handbook', created_by: k.id.boss }]);
      expect((await k.admin.query(`SELECT 1 FROM task_newcomers WHERE tenant_id = $1`, [k.tenant])).rows).toEqual([]);
      expect((await k.admin.query(`SELECT count(*)::int AS n FROM tasks WHERE tenant_id = $1 AND title = 'Read the handbook'`, [k.tenant])).rows[0].n).toBe(1);
      // Nobody in the company can queue or see newcomers.
      expect((await k.db.query(`SELECT * FROM task_newcomers`, [], k.as('boss'))).rows).toEqual([]);
    } finally {
      await k.admin.query(`DELETE FROM tasks WHERE responsible_id = $1`, [nina]);
      await k.admin.query(`DELETE FROM memberships WHERE user_id = $1`, [nina]);
      await k.admin.query(`DELETE FROM users WHERE id = $1`, [nina]);
    }
  });

  it('a task that makes itself is asked for its rights when it is set up, and starts with the working day', async () => {
    const t = await make({ repeat: { kind: 'daily' }, data: { created_by: k.id.dev } });
    expect(t.repeat.time).toBe((await k.work.defaults(k.as('boss'))).workday_start);
    await k.admin.query(`UPDATE task_templates SET next_run = current_date - 1, next_run_at = now() - interval '1 hour' WHERE id = $1`, [t.id]);
    await k.timer.sweep(new Date(), k.tenant);
    const made = (await k.admin.query(`SELECT id, created_by FROM tasks WHERE template_id = $1`, [t.id])).rows;
    expect(made.length).toBeGreaterThan(0);
    expect(made[0].created_by).toBe(k.id.dev);
    const undo = await k.employee({ dept_assign: false, other_assign: false, dept_assign_head: false, other_assign_head: false });
    try {
      await expect(make({ repeat: { kind: 'daily' }, data: { responsible_id: k.id.dev } }, 'carol')).rejects.toThrow(/permission to assign/);
      const mine = await make({ data: { responsible_id: k.id.dev } }, 'carol');
      await expect(k.templates.update(k.as('carol'), mine.id, { repeat: { kind: 'daily' } })).rejects.toThrow(/permission to assign/);
      await expect(k.templates.use(k.as('carol'), mine.id, {})).rejects.toThrow(/permission to assign/);
    } finally { await undo(); }
    // Another creator makes the person who is no admin the assignee, as in the task form.
    expect((await make({ data: { created_by: k.id.boss, responsible_id: k.id.dev } }, 'carol')).data).toMatchObject({ created_by: k.id.boss, responsible_id: k.id.carol });
  });

  it('the task shows its recurrence, and who may change it', async () => {
    const src = await k.tasks.createTask(k.as('boss'), { title: 'Water the plants', responsible_id: k.id.carol });
    const t = await k.templates.create(k.as('boss'), { from_task_id: src.id, repeat: { kind: 'weekly', weekdays: [1] }, access: [{ type: 'everyone', level: 'read' }] });
    expect(await k.tasks.getTask(k.as('boss'), src.id)).toMatchObject({ template_id: t.id, template_can_edit: true, template_paused: false });
    expect(await k.tasks.getTask(k.as('carol'), src.id)).toMatchObject({ template_can_edit: false });
    await k.templates.update(k.as('boss'), t.id, { paused: true });
    expect((await k.tasks.getTask(k.as('boss'), src.id)).template_paused).toBe(true);
  });
});
