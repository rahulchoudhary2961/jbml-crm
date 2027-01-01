import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { taskKit, type TaskKit } from './task-kit.js';

// The feed, calendar and files of a project (TSK-18; 25977611, 25990819).
describe('Projects: feed, calendar and files', () => {
  let k: TaskKit;
  beforeAll(async () => { k = await taskKit('pc'); });
  afterAll(() => k.end());
  const no = (status: number) => ({ status });
  const make = (body: Record<string, unknown> = {}) => k.projects.createProject(k.as('carol'), { name: `P ${Math.random()}`, is_private: true, member_ids: [k.id.dev, k.id.hina], ...body });
  const at = (h: number) => new Date(Date.UTC(2027, 2, 10, h)).toISOString();
  const march = { from: '2027-03-01', to: '2027-03-31' };
  const events = async (chat: string) => (await k.messenger.getMessages(k.as('carol'), chat)).messages.map((m: any) => m.event?.type).filter(Boolean);

  it('a post that needs approval is read by its author and those who decide, until approved', async () => {
    const p = await make({ permissions: { post_create: 'moderators' } });
    const post = await k.content.addPost(k.as('dev'), p.id, { body: 'Draft' });
    expect(post.status).toBe('pending');
    const sees = async (w: 'carol' | 'dev' | 'hina') => (await k.content.feed(k.as(w), p.id)).posts.map((x) => x.status);
    expect([await sees('dev'), await sees('carol'), await sees('hina')]).toEqual([['pending'], ['pending'], []]);
    expect((await k.told('carol'))[0].type).toBe('project_post_waits');
    await expect(k.content.changePost(k.as('dev'), p.id, post.id, { status: 'published' })).rejects.toMatchObject(no(403));
    await expect(k.db.query(`UPDATE project_posts SET status = 'published' WHERE id = $1`, [post.id], k.as('dev'))).rejects.toThrow(/row-level security/);
    expect(await events(p.chat_id as string)).toEqual([]);
    await k.content.changePost(k.as('carol'), p.id, post.id, { status: 'published' });
    expect(await sees('hina')).toEqual(['published']);
    expect(await events(p.chat_id as string)).toEqual(['post']);
    // Changing it afterwards needs a new yes.
    await k.content.changePost(k.as('dev'), p.id, post.id, { body: 'Other words' });
    expect(await sees('hina')).toEqual([]);
    await k.content.changePost(k.as('carol'), p.id, post.id, { status: 'published' });
    await k.content.changePost(k.as('carol'), p.id, post.id, { status: 'hidden' });
    expect(await sees('hina')).toEqual([]);
    expect(await events(p.chat_id as string)).toEqual(['post']);
  });

  it('posts and comments of others: only for those who moderate', async () => {
    const p = await make({ permissions: { comment_create: 'moderators' } });
    const post = await k.content.addPost(k.as('dev'), p.id, { body: 'Hello' });
    await expect(k.content.changePost(k.as('hina'), p.id, post.id, { body: 'x' })).rejects.toMatchObject(no(403));
    await expect(k.content.changePost(k.as('hina'), p.id, post.id, { status: 'hidden' })).rejects.toMatchObject(no(403));
    await expect(k.content.removePost(k.as('hina'), p.id, post.id)).rejects.toMatchObject(no(403));
    const c = await k.content.addComment(k.as('hina'), p.id, post.id, { body: 'Hm' });
    expect(c.status).toBe('pending');
    expect((await k.content.feed(k.as('dev'), p.id)).posts[0].comments).toEqual([]);
    expect((await k.content.feed(k.as('carol'), p.id, { waiting: '1' })).waiting).toBe(1);
    await expect(k.content.changeComment(k.as('hina'), p.id, post.id, c.id, { status: 'published' })).rejects.toMatchObject(no(403));
    await k.content.changeComment(k.as('carol'), p.id, post.id, c.id, { status: 'published' });
    expect((await k.content.feed(k.as('dev'), p.id)).posts[0].comments).toHaveLength(1);
    await k.content.removePost(k.as('carol'), p.id, post.id);
    await k.projects.updateProject(k.as('carol'), p.id, { permissions: { post_create: 'owner', post_premod: 'owner', post_view: 'owner' } });
    await expect(k.content.addPost(k.as('dev'), p.id, { body: 'x' })).rejects.toMatchObject(no(403));
    await expect(k.content.feed(k.as('dev'), p.id)).rejects.toMatchObject(no(403));
  });

  it('outside a private project all of it is closed; a public one can only be read', async () => {
    const p = await make(), open = await make({ is_private: false });
    for (const x of [p, open]) { await k.content.addPost(k.as('carol'), x.id, { body: 'Post' }); await k.content.addMeeting(k.as('carol'), x.id, { title: 'M', starts_at: at(8), ends_at: at(9) }); await k.content.addFile(k.as('carol'), x.id, { name: 'a.txt', type: 'text/plain' }, Buffer.from('a')); }
    const all = (who: any, id: string) => [() => k.content.feed(who, id), () => k.content.meetings(who, id, march), () => k.content.files(who, id)];
    for (const r of all(k.as('omar'), p.id)) await expect(r()).rejects.toMatchObject(no(404));
    for (const r of all(k.bob, open.id)) await expect(r()).rejects.toMatchObject(no(404));
    for (const t of ['project_posts', 'project_meetings', 'project_files']) expect((await k.db.query(`SELECT count(*)::int AS n FROM ${t} WHERE project_id = $1`, [p.id], k.as('omar'))).rows[0].n).toBe(0);
    for (const r of all(k.as('omar'), open.id)) await expect(r()).resolves.toBeTruthy();
    await expect(k.content.addPost(k.as('omar'), open.id, { body: 'x' })).rejects.toMatchObject(no(403));
    await expect(k.content.addMeeting(k.as('omar'), open.id, { title: 'x', starts_at: at(8), ends_at: at(9) })).rejects.toMatchObject(no(403));
    await expect(k.content.addFile(k.as('omar'), open.id, { name: 'a', type: 'text/plain' }, Buffer.from('a'))).rejects.toMatchObject(no(403));
  });

  it('a meeting has its own chat, for the people invited', async () => {
    const p = await make();
    await expect(k.content.addMeeting(k.as('carol'), p.id, { title: 'M', starts_at: at(9), ends_at: at(8) })).rejects.toMatchObject(no(400));
    await expect(k.content.addMeeting(k.as('carol'), p.id, { title: 'M', starts_at: at(8), ends_at: at(9), user_ids: [k.id.omar] })).rejects.toMatchObject(no(400));
    const m = await k.content.addMeeting(k.as('dev'), p.id, { title: 'Review', starts_at: at(8), ends_at: at(9), user_ids: [k.id.hina] });
    expect(m).toMatchObject({ in_chat: true, people: expect.arrayContaining([{ user_id: k.id.dev, answer: 'yes' }, { user_id: k.id.hina, answer: 'invited' }]) });
    expect((await k.rooms.list(k.as('hina'), p.id)).chats.find((c: any) => c.id === m.chat_id)).toMatchObject({ name: 'Review', meeting: { id: m.id } });
    expect((await k.rooms.list(k.as('carol'), p.id)).chats).toHaveLength(1);
    expect((await k.content.answer(k.as('hina'), p.id, m.id, { answer: 'yes' })).people.every((x: any) => x.answer === 'yes')).toBe(true);
    await expect(k.content.answer(k.as('carol'), p.id, m.id, { answer: 'no' })).rejects.toMatchObject(no(403));
    await expect(k.content.changeMeeting(k.as('hina'), p.id, m.id, { title: 'x' })).rejects.toMatchObject(no(403));
    const moved = await k.content.changeMeeting(k.as('dev'), p.id, m.id, { title: 'Review 2', starts_at: at(10), ends_at: at(11), user_ids: [k.id.hina, k.id.carol] });
    expect(moved.people.filter((x: any) => x.answer === 'invited')).toHaveLength(2);
    expect((await k.rooms.list(k.as('carol'), p.id)).chats.map((c: any) => c.name)).toContain('Review 2');
    await k.content.changeMeeting(k.as('dev'), p.id, m.id, { user_ids: [k.id.carol] });
    await expect(k.messenger.getMessages(k.as('hina'), m.chat_id)).rejects.toMatchObject(no(404));
    expect((await k.content.meetings(k.as('hina'), p.id, march)).meetings).toHaveLength(1);
    expect((await k.content.meetings(k.as('hina'), p.id, { from: '2027-03-11', to: '2027-03-31' })).meetings).toHaveLength(0);
    await k.content.removeMeeting(k.as('carol'), p.id, m.id);
    expect((await k.told('dev'))[0].type).toBe('meeting_cancelled');
    expect((await k.messenger.getMessages(k.as('carol'), m.chat_id)).chat.name).toBe('Review 2');
  });

  it('a closed calendar still shows the people invited their meeting', async () => {
    const p = await make({ permissions: { calendar_view: 'moderators', calendar_add: 'moderators' } });
    const m = await k.content.addMeeting(k.as('carol'), p.id, { title: 'Secret', starts_at: at(8), ends_at: at(9), user_ids: [k.id.hina] });
    expect((await k.content.getMeeting(k.as('hina'), p.id, m.id)).title).toBe('Secret');
    await expect(k.content.getMeeting(k.as('dev'), p.id, m.id)).rejects.toMatchObject(no(404));
    await expect(k.content.addMeeting(k.as('dev'), p.id, { title: 'x', starts_at: at(8), ends_at: at(9) })).rejects.toMatchObject(no(403));
    expect(JSON.stringify(await k.messenger.getMessages(k.as('dev'), p.chat_id as string))).not.toContain('Secret');
  });

  it('files of the project and of its tasks in one list; removing those of others takes the right', async () => {
    const p = await make();
    const f = await k.content.addFile(k.as('dev'), p.id, { name: 'plan.txt', type: 'text/plain' }, Buffer.from('plan'));
    const t = await k.tasks.createTask(k.as('carol'), { title: 'T', project_id: p.id });
    await k.work.addFile(k.as('carol'), t.id, { name: 'task.txt', type: 'text/plain' }, Buffer.from('task'));
    expect((await k.content.files(k.as('hina'), p.id)).files.map((x: any) => [x.name, x.may_delete]).sort()).toEqual([['plan.txt', false], ['task.txt', false]]);
    expect((await k.content.readFile(k.as('hina'), p.id, f.id)).data.toString()).toBe('plan');
    await expect(k.content.removeFile(k.as('hina'), p.id, f.id)).rejects.toMatchObject(no(403));
    await k.content.removeFile(k.as('carol'), p.id, f.id);
    await k.projects.updateProject(k.as('carol'), p.id, { archived: true });
    await expect(k.content.addFile(k.as('dev'), p.id, { name: 'x', type: 'text/plain' }, Buffer.from('x'))).rejects.toMatchObject(no(400));
  });
});
