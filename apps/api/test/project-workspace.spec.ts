import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { taskKit, type TaskKit } from './task-kit.js';

// Projects as in Bitrix24 (TSK-03, TSK-18, COL-03; 25991003, 25977611, 24633004, 26002835, 25990819, 25417622).
describe('Projects: main chat, chats inside, people and permissions', () => {
  let k: TaskKit;
  beforeAll(async () => { k = await taskKit('pw'); });
  afterAll(() => k.end());
  const no = (status: number) => ({ status });
  const make = (body: Record<string, unknown> = {}, who: 'boss' | 'carol' = 'carol') => k.projects.createProject(k.as(who), { name: `P ${Math.random()}`, ...body });
  const read = async (who: 'boss' | 'carol' | 'dev' | 'hina' | 'omar', chat: string) => (await k.messenger.getMessages(k.as(who), chat)).messages;

  it('a project starts with its main chat, and leaving it closes every chat inside', async () => {
    const p = await make({ is_private: true, member_ids: [k.id.dev, k.id.hina] });
    const chat = p.chat_id as string;
    expect(p.in_chat).toBe(true);
    const room = (await k.rooms.create(k.as('carol'), p.id, { name: 'Designers', member_ids: [k.id.dev] })).id;
    await k.messenger.send(k.as('dev'), chat, { body: 'hello' });
    await k.messenger.send(k.as('dev'), room, { body: 'layouts' });
    // Messenger shows the main chat only; what is new inside is a number beside it. Hina is not in the group chat and sees nothing of it.
    const of = async (w: 'carol' | 'hina') => (await k.messenger.listChats(k.as(w))).chats.filter((c: any) => c.project_id === p.id);
    expect(await of('carol')).toMatchObject([{ id: chat, unread: 1, other_unread: 1 }]);
    expect(await of('hina')).toMatchObject([{ id: chat, unread: 1, other_unread: 0 }]);
    expect((await k.rooms.list(k.as('hina'), p.id)).chats.map((c: any) => c.id)).toEqual([chat]);
    await expect(k.messenger.getMessages(k.as('hina'), room)).rejects.toMatchObject(no(404));
    await expect(k.messenger.leave(k.as('dev'), chat)).rejects.toMatchObject(no(400));
    await expect(k.messenger.removeMember(k.as('carol'), chat, k.id.dev)).rejects.toMatchObject(no(400));
    await k.projects.removeMember(k.as('carol'), p.id, k.id.dev);
    for (const c of [chat, room]) await expect(k.messenger.getMessages(k.as('dev'), c)).rejects.toMatchObject(no(404));
    await expect(k.rooms.list(k.as('dev'), p.id)).rejects.toMatchObject(no(404));
    expect((await read('carol', chat)).filter((m: any) => m.kind === 'event').map((m: any) => m.event.type)).toEqual(['left']);
    // Renaming the project renames its main chat only.
    await k.projects.updateProject(k.as('carol'), p.id, { name: 'Renamed' });
    expect((await k.rooms.list(k.as('carol'), p.id)).chats.map((c: any) => c.name).sort()).toEqual(['Designers', 'Renamed']);
  });

  it('a chat of a project is no way around the right to invite', async () => {
    const p = await make({ is_private: true, member_ids: [k.id.dev] });
    const room = (await k.rooms.create(k.as('dev'), p.id, { name: 'Ours' })).id;
    for (const c of [room, p.chat_id as string]) await expect(k.messenger.addMembers(k.as('dev'), c, [k.id.omar])).rejects.toMatchObject(no(403));
    await expect(k.rooms.create(k.as('dev'), p.id, { name: 'Other', member_ids: [k.id.omar] })).rejects.toMatchObject(no(403));
    // Nor does the database allow it by itself.
    await expect(k.db.query(`INSERT INTO chat_members (tenant_id, chat_id, user_id) VALUES ($1, $2, $3)`, [k.tenant, room, k.id.omar], k.as('dev'))).rejects.toThrow(/people of the project/);
    await expect(k.projects.getProject(k.as('omar'), p.id)).rejects.toMatchObject(no(404));
    await k.messenger.addMembers(k.as('carol'), p.chat_id as string, [k.id.omar]);
    expect((await k.projects.getProject(k.as('omar'), p.id)).members).toHaveLength(3);
  });

  it('moves a group chat in, for its maker who may invite, and its people join', async () => {
    const p = await make({ is_private: true, member_ids: [k.id.dev] });
    const mine = (await k.messenger.createGroup(k.as('carol'), { name: 'Old group', member_ids: [k.id.omar] })).id;
    const devs = (await k.messenger.createGroup(k.as('dev'), { name: 'Dev group', member_ids: [k.id.carol] })).id;
    await expect(k.rooms.move(k.as('dev'), p.id, { chat_id: devs })).rejects.toMatchObject(no(403));
    await expect(k.rooms.move(k.as('carol'), p.id, { chat_id: devs })).rejects.toMatchObject(no(403));
    expect((await k.rooms.movable(k.as('carol'), p.id)).chats.find((c: any) => c.id === mine)).toMatchObject({ joining: [k.id.omar] });
    await k.rooms.move(k.as('carol'), p.id, { chat_id: mine });
    expect((await k.rooms.list(k.as('omar'), p.id)).chats.map((c: any) => c.id).sort()).toEqual([mine, p.chat_id].sort());
    expect((await k.messenger.listChats(k.as('omar'))).chats.some((c: any) => c.id === mine)).toBe(false);
    await expect(k.rooms.move(k.as('carol'), p.id, { chat_id: mine })).rejects.toMatchObject(no(400));
  });

  it('who may write in the main chat, and what new members read of it', async () => {
    const p = await make({ member_ids: [k.id.dev], permissions: { write: 'moderators' }, history_for_new: false });
    const chat = p.chat_id as string;
    await k.messenger.send(k.as('carol'), chat, { body: 'before' });
    await expect(k.messenger.send(k.as('dev'), chat, { body: 'x' })).rejects.toMatchObject(no(403));
    await expect(k.db.query(`INSERT INTO messages (tenant_id, chat_id, author_id, body) VALUES ($1, $2, $3, 'x')`, [k.tenant, chat, k.id.dev], k.as('dev'))).rejects.toThrow(/row-level security/);
    // An event cannot be made up either.
    await expect(k.db.query(`INSERT INTO messages (tenant_id, chat_id, author_id, body, kind, event) VALUES ($1, $2, $3, '', 'event', '{"type":"joined"}')`, [k.tenant, chat, k.id.carol], k.as('carol'))).rejects.toThrow(/row-level security/);
    await k.projects.addMember(k.as('carol'), p.id, { user_id: k.id.hina });
    await k.messenger.send(k.as('carol'), chat, { body: 'after' });
    expect((await read('hina', chat)).map((m: any) => m.body).filter(Boolean)).toEqual(['after']);
    expect((await read('dev', chat)).map((m: any) => m.body).filter(Boolean)).toEqual(['before', 'after']);
  });

  it('messages delete themselves; replies and older messages stay', async () => {
    const p = await make({ member_ids: [k.id.dev], auto_delete_hours: 24 });
    const chat = p.chat_id as string;
    const first = (await k.messenger.send(k.as('carol'), chat, { body: 'secret @dev' })).id;
    expect((await k.told('dev')).find((n) => n.type === 'mention')!.title).not.toContain('secret');
    await expect(k.messenger.setAutoDelete(k.as('dev'), chat, { hours: null })).rejects.toMatchObject(no(403));
    await k.messenger.setAutoDelete(k.as('carol'), chat, { hours: null });
    await k.messenger.send(k.as('dev'), chat, { body: 'reply', parent_id: first });
    await k.admin.query(`UPDATE messages SET expires_at = now() - interval '1 second' WHERE id = $1`, [first]);
    const bodies = async () => (await read('carol', chat)).map((m: any) => m.body).filter(Boolean);
    expect(await bodies()).toEqual(['reply']);
    await k.timer.sweep(new Date(), k.tenant);
    expect((await k.admin.query(`SELECT count(*)::int AS n FROM messages WHERE id = $1`, [first])).rows[0].n).toBe(0);
    expect(await bodies()).toEqual(['reply']);
    expect((await read('dev', chat)).filter((m: any) => m.event?.type === 'auto_delete').map((m: any) => m.event.hours)).toEqual([24, null]);
    // Either person of a one-to-one chat may switch it on.
    const d = (await k.messenger.openDirect(k.as('dev'), k.id.hina)).id;
    await k.messenger.setAutoDelete(k.as('hina'), d, { hours: 1 });
    expect((await k.messenger.getMessages(k.as('dev'), d)).chat.auto_delete_hours).toBe(1);
  });

  it('tells of tasks in the main chat, by name only to those who may see them', async () => {
    const p = await make({ member_ids: [k.id.dev, k.id.hina], permissions: { view: 'moderators' } });
    const undo = await k.employee({ dept_view: false, other_view: false });
    const t = await k.tasks.createTask(k.as('carol'), { title: 'Salary list', project_id: p.id, responsible_id: k.id.dev });
    const seen = async (w: 'dev' | 'hina') => { const v = await k.messenger.getMessages(k.as(w), p.chat_id as string); return [v.messages.map((m: any) => m.event?.type), v.event_tasks.map((x: any) => x.title), JSON.stringify(v).includes('Salary')]; };
    expect(await seen('dev')).toEqual([['task_created'], ['Salary list'], true]);
    expect(await seen('hina')).toEqual([['task_created'], [], false]);
    await k.projects.updateProject(k.as('carol'), p.id, { notify: { task_done: false } });
    await k.tasks.updateTask(k.as('dev'), t.id, { status: 'done' });
    expect((await seen('dev'))[0]).toEqual(['task_created']);
    await undo();
  });

  it('a department joins as a whole: later joiners follow, leavers stay', async () => {
    const d = (await k.admin.query(`INSERT INTO departments (tenant_id, name) VALUES ($1, 'Design') RETURNING id`, [k.tenant])).rows[0].id;
    const sub = (await k.admin.query(`INSERT INTO departments (tenant_id, name, parent_id) VALUES ($1, 'Icons', $2) RETURNING id`, [k.tenant, d])).rows[0].id;
    const put = (u: string, dep: string) => k.admin.query(`INSERT INTO department_members (tenant_id, department_id, user_id) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, user_id) DO UPDATE SET department_id = EXCLUDED.department_id`, [k.tenant, dep, u]);
    await put(k.id.dev, sub);
    const p = await make({ is_private: true, department_ids: [d] });
    const who = async () => (await k.projects.getProject(k.as('carol'), p.id)).members.map((m) => m.user_id).sort();
    expect(await who()).toEqual([k.id.carol, k.id.dev].sort());
    await put(k.id.hina, d);
    expect(await who()).toEqual([k.id.carol, k.id.dev, k.id.hina].sort());
    expect((await k.told('hina'))[0]).toMatchObject({ type: 'project_added' });
    await k.admin.query(`DELETE FROM department_members WHERE user_id = $1`, [k.id.hina]);
    expect(await who()).toContain(k.id.hina);
    // The people of another project, once.
    const copy = await make({ project_ids: [p.id] });
    expect(copy.members).toHaveLength(3);
    const q = await make({ is_private: true, member_ids: [k.id.omar] });
    await expect(k.projects.addMember(k.as('omar'), q.id, { department_ids: [d] })).rejects.toMatchObject(no(403));
  });

  it('owner: chosen at the start, changed by a moderator, and by an admin from outside', async () => {
    const p = await make({ is_private: true, owner_id: k.id.dev, moderator_ids: [k.id.hina], member_ids: [k.id.omar] });
    const role = async (u: string) => (await k.admin.query(`SELECT role FROM project_members WHERE project_id = $1 AND user_id = $2`, [p.id, u])).rows[0]?.role;
    expect([await role(k.id.dev), await role(k.id.carol)]).toEqual(['owner', 'member']);
    await expect(k.projects.setOwner(k.as('omar'), p.id, { user_id: k.id.omar })).rejects.toMatchObject(no(403));
    await expect(k.projects.updateProject(k.as('hina'), p.id, { default_tool: 'feed' })).rejects.toMatchObject(no(403));
    await k.projects.updateProject(k.as('hina'), p.id, { owner_id: k.id.hina });
    expect([await role(k.id.hina), await role(k.id.dev)]).toEqual(['owner', 'moderator']);
    // Boss is not in it: knows its name and owner, can name another owner, and still cannot open it.
    expect((await k.projects.closed(k.as('boss'))).projects).toContainEqual({ id: p.id, name: p.name, owner_id: k.id.hina });
    expect((await k.projects.closed(k.as('omar'))).projects).toEqual([]);
    await k.projects.setOwner(k.as('boss'), p.id, { user_id: k.id.omar });
    expect(await role(k.id.omar)).toBe('owner');
    await expect(k.projects.getProject(k.as('boss'), p.id)).rejects.toMatchObject(no(404));
    await expect(k.projects.setOwner(k.bob, p.id, { user_id: k.id.bob })).rejects.toMatchObject({ status: expect.any(Number) });
    expect(await role(k.id.omar)).toBe('owner');
  });

  it('someone outside a private project gets their one task and nothing else', async () => {
    const p = await make({ is_private: true });
    const t = await k.tasks.createTask(k.as('carol'), { title: 'Just this', project_id: p.id, responsible_id: k.id.dev });
    const other = await k.tasks.createTask(k.as('carol'), { title: 'Not this', project_id: p.id });
    expect((await k.tasks.getTask(k.as('dev'), t.id)).title).toBe('Just this');
    await expect(k.tasks.getTask(k.as('dev'), other.id)).rejects.toMatchObject(no(404));
    await expect(k.projects.getProject(k.as('dev'), p.id)).rejects.toMatchObject(no(404));
    await expect(k.messenger.getMessages(k.as('dev'), p.chat_id as string)).rejects.toMatchObject(no(404));
    // A member with open tasks can be taken out: their own task stays with them.
    await k.projects.addMember(k.as('carol'), p.id, { user_id: k.id.dev });
    await k.projects.removeMember(k.as('carol'), p.id, k.id.dev);
    expect((await k.tasks.getTask(k.as('dev'), t.id)).title).toBe('Just this');
  });

  it('"view tasks where the user is an assignee" can be taken away, and permissions put back', async () => {
    const p = await make({ member_ids: [k.id.dev], permissions: { view: 'moderators', view_own: 'moderators' } });
    const t = await k.tasks.createTask(k.as('carol'), { title: 'Blind', project_id: p.id, responsible_id: k.id.dev });
    await expect(k.tasks.getTask(k.as('dev'), t.id)).rejects.toMatchObject(no(404));
    expect((await k.tasks.getTask(k.as('carol'), t.id)).title).toBe('Blind');
    const back = await k.projects.updateProject(k.as('carol'), p.id, { permissions: null });
    expect(back.permissions).toMatchObject({ view: 'all', view_own: 'all', invite: 'moderators' });
    expect((await k.tasks.getTask(k.as('dev'), t.id)).title).toBe('Blind');
  });

  it('a picture: a real one only, by those who run the project, and closed with the project', async () => {
    const p = await make({ is_private: true, member_ids: [k.id.dev] });
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
    await expect(k.rooms.setPicture(k.as('carol'), p.id, Buffer.from('<svg onload=alert(1)>'))).rejects.toMatchObject(no(400));
    await expect(k.rooms.setPicture(k.as('dev'), p.id, png)).rejects.toMatchObject(no(403));
    const { avatar_id } = await k.rooms.setPicture(k.as('carol'), p.id, png);
    expect((await k.rooms.picture(k.as('dev'), p.id)).contentType).toBe('image/png');
    await expect(k.rooms.picture(k.as('omar'), p.id)).rejects.toMatchObject(no(404));
    await k.rooms.removePicture(k.as('carol'), p.id);
    expect((await k.admin.query(`SELECT 1 FROM stored_files WHERE id = $1`, [avatar_id])).rows).toEqual([]);
  });

  it('deleting a project leaves its chats to the people in them', async () => {
    const p = await make({ member_ids: [k.id.dev] });
    const room = (await k.rooms.create(k.as('carol'), p.id, { name: 'Left over', member_ids: [k.id.dev] })).id;
    await k.projects.deleteProject(k.as('carol'), p.id);
    const left = (await k.messenger.listChats(k.as('dev'))).chats.filter((c: any) => [room, p.chat_id].includes(c.id));
    expect(left.map((c: any) => [c.project_id, c.member_ids.length])).toEqual([[null, 2], [null, 2]]);
  });
});
