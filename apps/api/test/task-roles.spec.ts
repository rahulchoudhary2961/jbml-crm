import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { taskKit, type TaskKit } from './task-kit.js';

/** Access permissions of tasks (TSK-14), right by right: what each allows, and that without it the answer is no. */
describe('Task access permissions', () => {
  let k: TaskKit;
  type Who = Parameters<TaskKit['as']>[0];
  const make = (by: Who, to: Who, extra: object = {}) => k.tasks.createTask(k.as(by), { title: 'Job', responsible_id: k.id[to], ...extra } as any);
  const edit = (who: Who, id: string, body: object) => k.tasks.updateTask(k.as(who), id, body as any);
  const no = { status: 403 };
  const hidden = { status: 404 };

  beforeAll(async () => {
    k = await taskKit('roles');
    // carol and dev work in Sales under hina; omar in Works, which he heads.
    await k.departments.save(k.as('boss'), null, { name: 'Sales', head_id: k.id.hina, member_ids: [k.id.carol, k.id.dev] });
    await k.departments.save(k.as('boss'), null, { name: 'Works', head_id: k.id.omar, member_ids: [k.id.omar] });
  });
  afterAll(() => k.end());

  it('every company has the three standard roles, and only people with the right see or change them', async () => {
    const all = (await k.roles.list(k.as('boss'))) as any;
    expect(all.roles.map((r: any) => r.system_key)).toEqual(['full', 'supervisor', 'employee']);
    for (const call of [() => k.roles.list(k.as('dev')), () => k.roles.create(k.as('dev'), { name: 'Mine' }), () => k.roles.update(k.as('dev'), all.roles[2].id, { rights: { other_view: true } })]) await expect(call()).rejects.toMatchObject(no);
    // The database refuses on its own.
    await expect(k.db.query(`INSERT INTO task_roles (tenant_id, name) VALUES ($1, 'Sneaky')`, [k.tenant], k.as('dev'))).rejects.toThrow(/row-level security/);
    expect((await k.db.query(`UPDATE task_roles SET rights = '{"other_view":true}'`, [], k.as('dev'))).rowCount).toBe(0);
    await expect(k.roles.remove(k.as('boss'), all.roles[2].id)).rejects.toThrow(/stay/);
    await expect(k.roles.update(k.as('boss'), all.roles[0].id, { rights: { dept_view: false } })).rejects.toThrow(/always allows/);
    await expect(k.roles.update(k.bob, all.roles[2].id, { name: 'x' })).rejects.toMatchObject(hidden);
    const undo = await k.role({ task_access: true }, 'dev');
    expect(((await k.roles.list(k.as('dev'))) as any).roles).toHaveLength(4);
    await undo();
  });

  it('makes, copies, renames, gives and deletes roles', async () => {
    const all = (await k.roles.list(k.as('boss'))) as any;
    const lead = (await k.roles.create(k.as('boss'), { name: 'Team lead', copy_of: all.roles[2].id, rights: { tpl_delete: true }, members: [{ type: 'user', id: k.id.dev }] })) as any;
    const role = () => k.roles.list(k.as('boss')).then((a: any) => a.roles.find((r: any) => r.id === lead.id));
    expect(await role()).toMatchObject({ rights: { creator_delete: true, tpl_delete: true }, members: [{ type: 'user', id: k.id.dev }] });
    await expect(k.roles.create(k.as('boss'), { name: 'team LEAD' })).rejects.toThrow(/already/);
    await expect(k.roles.create(k.as('boss'), { name: 'Odd', rights: { nothing: true } })).rejects.toThrow(/Unknown right/);
    await expect(k.roles.update(k.as('boss'), lead.id, { members: [{ type: 'user', id: k.id.bob }] })).rejects.toThrow(/does not exist/);
    await k.roles.update(k.as('boss'), lead.id, { name: 'Leads', members: [{ type: 'group', id: 'supervisors' }] });
    expect(await role()).toMatchObject({ name: 'Leads', members: [{ type: 'group', id: 'supervisors' }] });
    await k.roles.remove(k.as('boss'), lead.id);
    expect(await role()).toBeUndefined();
  });

  it('employees see only their own tasks; heads see, change and pass on those of their people', async () => {
    const t = await make('carol', 'carol');
    await expect(k.tasks.getTask(k.as('dev'), t.id)).rejects.toMatchObject(hidden);
    await expect(k.tasks.getTask(k.as('omar'), t.id)).rejects.toMatchObject(hidden);
    expect((await k.tasks.listTasks(k.as('dev'), { view: 'all', filter: 'any' })).tasks.map((x) => x.id)).not.toContain(t.id);
    expect(await edit('hina', t.id, { title: 'From the head', responsible_id: k.id.dev })).toMatchObject({ title: 'From the head', responsible_id: k.id.dev });
  });

  it('a role reaches a person through their department, their project or a predefined group, and the widest role wins', async () => {
    const t = await make('carol', 'carol');
    const sees = () => k.tasks.getTask(k.as('dev'), t.id).then(() => true, () => false);
    const role = (await k.roles.create(k.as('boss'), { name: 'Viewers', rights: { dept_view: true } })) as any;
    const give = (members: object[]) => k.roles.update(k.as('boss'), role.id, { members });
    expect(await sees()).toBe(false);
    const sales = ((await k.departments.list(k.as('boss'))) as any).departments.find((d: any) => d.name === 'Sales').id;
    const p = await k.projects.createProject(k.as('boss'), { name: 'Role project', member_ids: [k.id.dev] });
    for (const m of [{ type: 'department', id: sales }, { type: 'project', id: p.id }, { type: 'group', id: 'everyone' }, { type: 'user', id: k.id.dev }]) {
      await give([m]);
      expect(await sees(), m.type).toBe(true);
    }
    await give([{ type: 'group', id: 'supervisors' }]);
    expect(await sees()).toBe(false);
    await k.roles.remove(k.as('boss'), role.id);
  });

  it('own department and other departments: view, edit, edit completed, delete, each on its own', async () => {
    const own = await make('carol', 'carol');
    const other = await make('omar', 'omar');
    for (const [side, t, wrong] of [['dept', own, other], ['other', other, own]] as const) {
      let undo = await k.role({ [`${side}_view`]: true }, 'dev');
      await k.tasks.getTask(k.as('dev'), t.id);
      await expect(k.tasks.getTask(k.as('dev'), wrong.id)).rejects.toMatchObject(hidden);
      await expect(edit('dev', t.id, { title: 'x' })).rejects.toMatchObject(no);
      await expect(k.tasks.deleteTask(k.as('dev'), t.id)).rejects.toMatchObject(no);
      await undo();
      undo = await k.role({ [`${side}_view`]: true, [`${side}_edit`]: true }, 'dev');
      await edit('dev', t.id, { title: 'By role' });
      await edit('boss', t.id, { status: 'done' });
      await expect(edit('dev', t.id, { title: 'After' })).rejects.toMatchObject(no);
      await undo();
      undo = await k.role({ [`${side}_view`]: true, [`${side}_edit_done`]: true, [`${side}_delete`]: true }, 'dev');
      await edit('dev', t.id, { title: 'After' });
      await k.tasks.deleteTask(k.as('dev'), t.id);
      await undo();
    }
  });

  it('assigning: to colleagues, to their head, to other departments and their heads, and always inside a project', async () => {
    const undo = await k.employee({ dept_assign: false, dept_assign_head: false, other_assign: false, other_assign_head: false });
    await make('dev', 'dev');
    for (const to of ['carol', 'hina', 'omar'] as const) await expect(make('dev', to), to).rejects.toThrow(/assign tasks to/);
    await expect(make('dev', 'dev', { helper_ids: [k.id.carol] })).rejects.toMatchObject(no);
    for (const [right, to] of [['dept_assign', 'carol'], ['dept_assign_head', 'hina'], ['other_assign_head', 'omar']] as const) {
      const take = await k.role({ [right]: true }, 'dev');
      await make('dev', to);
      for (const rest of (['carol', 'hina', 'omar'] as const).filter((x) => x !== to)) await expect(make('dev', rest), `${right} ${rest}`).rejects.toMatchObject(no);
      await take();
    }
    const take = await k.role({ other_assign: true }, 'omar');
    await make('omar', 'dev');
    await take();
    const p = await k.projects.createProject(k.as('boss'), { name: 'Shared', member_ids: [k.id.dev, k.id.carol] });
    await make('dev', 'carol', { project_id: p.id });
    // The head gives work to their people without any role.
    await make('hina', 'dev');
    await undo();
  });

  it('assignee: editing, delegating, adding participants, and checklists', async () => {
    const t = await make('carol', 'dev', { checklist: ['First'] });
    await expect(edit('dev', t.id, { title: 'x' })).rejects.toMatchObject(no);
    const undo = await k.employee({ assignee_edit: true });
    await edit('dev', t.id, { title: 'Mine to edit' });
    await undo();

    let off = await k.employee({ assignee_delegate: false, assignee_change: false, assignee_participants: false });
    await expect(edit('dev', t.id, { responsible_id: k.id.omar })).rejects.toMatchObject(no);
    await expect(k.tasks.setParticipants(k.as('dev'), t.id, { helper_ids: [k.id.omar] })).rejects.toMatchObject(no);
    await off();
    await k.tasks.setParticipants(k.as('dev'), t.id, { helper_ids: [k.id.hina] });

    const item = t.checklists[0].items[0].id;
    // Checklists are the creator's; a role lets the assignee add to them, or change them.
    await expect(k.tasks.addChecklistItem(k.as('dev'), t.id, { text: 'Third' })).rejects.toMatchObject(no);
    off = await k.employee({ assignee_checklist_add: true });
    await k.tasks.updateChecklistItem(k.as('dev'), t.id, item, { is_done: true });
    await expect(k.tasks.updateChecklistItem(k.as('dev'), t.id, item, { text: 'x' })).rejects.toThrow(/you added/);
    await expect(k.tasks.deleteChecklist(k.as('dev'), t.id, t.checklists[0].id)).rejects.toMatchObject(no);
    const mine = (await k.tasks.addChecklistItem(k.as('dev'), t.id, { text: 'Second' })).checklist.find((i: any) => i.text === 'Second');
    await k.tasks.updateChecklistItem(k.as('dev'), t.id, mine.id, { text: 'Second, better' });
    await off();
    off = await k.employee({ assignee_checklist_edit: true });
    await k.tasks.updateChecklistItem(k.as('dev'), t.id, item, { text: 'First, changed', is_done: false });
    await off();

    // Changing the assignee without the right to delegate hands the task over completely.
    off = await k.employee({ assignee_delegate: false });
    expect(await edit('dev', t.id, { responsible_id: k.id.omar })).toMatchObject({ out_of_reach: true });
    await off();
  });

  it('creator: editing a completed task and deleting', async () => {
    const t = await make('carol', 'dev');
    await edit('carol', t.id, { status: 'done' });
    const off = await k.employee({ creator_edit_done: false, creator_delete: false });
    await expect(edit('carol', t.id, { title: 'x' })).rejects.toMatchObject(no);
    await expect(k.tasks.deleteTask(k.as('carol'), t.id)).rejects.toMatchObject(no);
    await off();
    await edit('carol', t.id, { title: 'x' });
    await k.tasks.deleteTask(k.as('carol'), t.id);
  });

  it('general, templates and flows', async () => {
    const off = await k.employee({ tasks_export: false, tasks_import: false, tpl_create: false, task_flows: false });
    await expect(k.io.exportTasks(k.as('dev'), {})).rejects.toMatchObject(no);
    await expect(k.io.importTasks(k.as('dev'), { rows: [{ title: 'x' }] } as any)).rejects.toMatchObject(no);
    await expect(k.templates.create(k.as('dev'), { title: 'T', data: {} })).rejects.toMatchObject(no);
    await expect(k.flows.save(k.as('dev'), null, { name: 'F', member_ids: [k.id.dev] })).rejects.toMatchObject(no);
    await off();

    const titles = async (n: Who) => (await k.templates.list(k.as(n))).templates.map((t) => t.title);
    const made = (await k.templates.create(k.as('carol'), { title: 'Carol’s', data: {} })) as any;
    expect(await titles('omar')).not.toContain('Carol’s');
    for (const [right, who] of [['tpl_dept_view', 'dev'], ['tpl_other_view', 'omar']] as const) {
      const undo = await k.role({ [right]: true }, who);
      expect(await titles(who)).toContain('Carol’s');
      await expect(k.templates.update(k.as(who), made.id, { title: 'x' })).rejects.toMatchObject(no);
      await undo();
    }
    for (const [right, who] of [['tpl_dept_edit', 'dev'], ['tpl_other_edit', 'omar']] as const) {
      const undo = await k.role({ [right]: true }, who);
      await k.templates.update(k.as(who), made.id, { title: 'Carol’s' });
      await undo();
    }
    const undo = await k.role({ tpl_dept_view: true, tpl_delete: true }, 'dev');
    await k.templates.remove(k.as('dev'), made.id);
    await undo();
  });

  it('someone outside a private project sees the task they are given and nothing else of it', async () => {
    const p = await k.projects.createProject(k.as('carol'), { name: 'Quiet', is_private: true, member_ids: [] });
    const other = await make('carol', 'carol', { project_id: p.id });
    const t = await make('carol', 'omar', { project_id: p.id });
    expect(await k.tasks.getTask(k.as('omar'), t.id)).toMatchObject({ id: t.id, project_name: null });
    await expect(k.tasks.getTask(k.as('omar'), other.id)).rejects.toMatchObject(hidden);
    await expect(k.projects.getProject(k.as('omar'), p.id)).rejects.toMatchObject(hidden);
    // A public project is open to everyone, whatever the view rights say.
    const open = await k.projects.createProject(k.as('carol'), { name: 'Open' });
    const o = await make('carol', 'carol', { project_id: open.id });
    await k.tasks.getTask(k.as('omar'), o.id);
  });

  it('a required summary is not asked of the creator, an admin or the head, only of the others', async () => {
    for (const who of ['carol', 'boss', 'hina'] as const) await edit(who, (await make('carol', 'dev', { require_result: true })).id, { status: 'done' });
    await expect(edit('dev', (await make('carol', 'dev', { require_result: true })).id, { status: 'done' })).rejects.toThrow(/summary/);
  });
});
