import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inDays, taskKit, type TaskKit } from './task-kit.js';

type Who = 'boss' | 'carol' | 'dev' | 'hina' | 'omar';

describe('The task chat as in Bitrix24 (TSK-05)', () => {
  let k: TaskKit;
  beforeAll(async () => { k = await taskKit('taskchat'); });
  afterAll(() => k.end());
  /** Boss sets it, Dev does it, Carol takes part, Hina observes. Omar has nothing to do with it. */
  const make = (body: Record<string, unknown> = {}) => k.tasks.createTask(k.as('boss'), { title: 'Site visit', responsible_id: k.id.dev, helper_ids: [k.id.carol], watcher_ids: [k.id.hina], ...body });
  const news = async (who: Who, id: string) => { const c = (await k.chat.list(k.as(who))).chats.find((x) => x.id === id); return c ? [c.unread, c.loud] : null; };
  const readAll = async (id: string) => { for (const w of ['boss', 'dev', 'carol', 'hina'] as const) await k.work.mark(k.as(w), id, { read: true }); };
  const say = async (who: Who, id: string, body: Record<string, unknown> | string) => {
    await k.tasks.addComment(k.as(who), id, typeof body === 'string' ? { body } : body);
    return (await k.chat.chat(k.as(who), id)).items.filter((i) => i.kind === 'message').at(-1) as Record<string, any>;
  };

  it('shows messages and changes in one line of time, in pages', async () => {
    const t = await make();
    await say('boss', t.id, 'first');
    await k.tasks.updateTask(k.as('boss'), t.id, { title: 'Site visit, Pune' });
    await say('dev', t.id, 'second');
    const c = await k.chat.chat(k.as('dev'), t.id);
    expect(c.items.map((i: any) => (i.kind === 'message' ? i.body : i.field))).toEqual(['created', 'first', 'title', 'second']);
    expect(c.before).toBeNull();
    await k.admin.query(`INSERT INTO task_comments (tenant_id, task_id, author_id, body, created_at) SELECT $1, $2, $3, 'old ' || n, now() - interval '1 day' + n * interval '1 second' FROM generate_series(1, 120) n`, [k.tenant, t.id, k.id.boss]);
    const newest = await k.chat.chat(k.as('dev'), t.id);
    expect(newest.items).toHaveLength(100);
    const older = await k.chat.chat(k.as('dev'), t.id, { before: newest.before! });
    expect(new Set([...newest.items, ...older.items].map((i: any) => i.id)).size).toBe(124);
    await expect(k.chat.chat(k.as('dev'), t.id, { before: 'yesterday' })).rejects.toThrow(/before/);
    expect(older.before).toBeNull();
  });

  it('a message can answer another, be edited and deleted by its author only, and be pinned or kept', async () => {
    const t = await make();
    const m = await say('boss', t.id, 'Bring the drawings');
    const answer = await say('dev', t.id, { body: 'Will do', parent_id: m.id });
    expect(answer.parent).toMatchObject({ id: m.id, body: 'Bring the drawings', author_id: k.id.boss });
    await expect(k.chat.change(k.as('dev'), t.id, m.id, { body: 'x' })).rejects.toThrow(/your own/);
    await expect(k.chat.remove(k.as('dev'), t.id, m.id)).rejects.toThrow(/your own/);
    await k.chat.change(k.as('boss'), t.id, m.id, { body: 'Bring both drawings' });
    await k.chat.change(k.as('carol'), t.id, m.id, { pinned: true, favourite: true });
    const seen = await k.chat.chat(k.as('hina'), t.id);
    expect(seen.pinned.map((x) => [x.id, x.body])).toEqual([[m.id, 'Bring both drawings']]);
    expect(seen.pinned[0].edited_at).toBeTruthy();
    expect(seen.favourites).toEqual([]);
    expect((await k.chat.chat(k.as('carol'), t.id)).favourites).toHaveLength(1);
    await k.chat.remove(k.as('boss'), t.id, m.id);
    const after = await k.chat.chat(k.as('carol'), t.id);
    expect(after.pinned).toEqual([]);
    expect(after.favourites).toEqual([]);
    const gone = after.items.find((i: any) => i.id === m.id) as any;
    expect(gone).toMatchObject({ deleted: true, body: '' });
    expect((after.items.find((i: any) => i.id === answer.id) as any).parent).toMatchObject({ deleted: true, body: '' });
    await expect(k.work.addResult(k.as('dev'), t.id, { comment_id: m.id })).rejects.toThrow();
    const other = await make();
    await expect(k.tasks.addComment(k.as('dev'), other.id, { body: 'x', parent_id: answer.id })).rejects.toThrow(/not in this task/);
  });

  it('files go with a message, and a message may be files only', async () => {
    const t = await make();
    const f = (await k.work.addFile(k.as('hina'), t.id, { name: 'plan.pdf', type: 'application/pdf' }, Buffer.from('hello'))).files[0];
    const m = await say('hina', t.id, { file_ids: [f.id] });
    expect(m.files).toMatchObject([{ id: f.id, name: 'plan.pdf' }]);
    await expect(k.tasks.addComment(k.as('hina'), t.id, { file_ids: [f.id] })).rejects.toThrow(/Attach it again/);
    await expect(k.tasks.addComment(k.as('hina'), t.id, { body: '  ' })).rejects.toThrow(/Write something/);
    await expect(k.chat.change(k.as('hina'), t.id, m.id, { body: '' })).rejects.toThrow(/empty/);
    await k.chat.remove(k.as('hina'), t.id, m.id);
    expect((await k.tasks.getTask(k.as('hina'), t.id)).files).toEqual([]);
  });

  it('each part in a task is told its own changes', async () => {
    const t = await make();
    expect([await news('dev', t.id), await news('carol', t.id), await news('hina', t.id), await news('boss', t.id)].map((x) => x![1] > 0)).toEqual([true, true, true, false]);
    await readAll(t.id);
    await k.tasks.updateTask(k.as('boss'), t.id, { priority: 'high' });
    expect([await news('dev', t.id), await news('carol', t.id), await news('hina', t.id)]).toEqual([[1, 1], [1, 1], [0, 0]]);
    await readAll(t.id);
    await k.tasks.updateTask(k.as('dev'), t.id, { status: 'in_progress' });
    expect([await news('boss', t.id), await news('carol', t.id), await news('hina', t.id), await news('dev', t.id)]).toEqual([[1, 1], [1, 1], [1, 1], [0, 0]]);
    await readAll(t.id);
    await k.work.addResult(k.as('dev'), t.id, { body: 'Measured the site' });
    expect([await news('boss', t.id), await news('carol', t.id), await news('hina', t.id)]).toEqual([[1, 1], [1, 1], [0, 0]]);
    // In the bell as well, as one line until it is read.
    expect((await k.told('carol')).filter((n) => n.type === 'task_changed' && n.link === `/tasks/${t.id}`)).toHaveLength(1);
    expect((await k.told('carol'))[0].title).toBe('Dev Test added a status summary: Site visit');
  });

  it('the creator hears that a checklist is finished', async () => {
    const t = await make({ checklists: [{ name: 'Before going', items: [{ text: 'Call' }, { text: 'Pack' }] }] });
    await readAll(t.id);
    const items = (await k.tasks.getTask(k.as('dev'), t.id)).checklists[0].items;
    await k.tasks.updateChecklistItem(k.as('dev'), t.id, items[0].id, { is_done: true });
    expect(await news('boss', t.id)).toEqual([0, 0]);
    await k.tasks.updateChecklistItem(k.as('dev'), t.id, items[1].id, { is_done: true });
    expect(await news('boss', t.id)).toEqual([1, 1]);
    expect((await k.told('boss'))[0].title).toMatch(/finished a checklist/);
  });

  it('an observer\'s chat is quiet until they write; a mention is heard at once', async () => {
    const t = await make();
    await readAll(t.id);
    await say('dev', t.id, 'On my way');
    expect([await news('hina', t.id), await news('carol', t.id)]).toEqual([[1, 0], [1, 1]]);
    await say('dev', t.id, '@hina please look');
    expect(await news('hina', t.id)).toEqual([2, 1]);
    await say('hina', t.id, 'Looked');
    await k.work.mark(k.as('hina'), t.id, { read: true });
    await say('dev', t.id, 'Thanks');
    expect(await news('hina', t.id)).toEqual([1, 1]);
    // Muted by hand: nothing but mentions.
    await k.work.mark(k.as('hina'), t.id, { read: true, muted: true });
    await say('dev', t.id, 'Done here');
    await k.tasks.updateTask(k.as('dev'), t.id, { status: 'in_progress' });
    expect(await news('hina', t.id)).toEqual([2, 0]);
    await k.work.mark(k.as('hina'), t.id, { muted: false });
    expect(await news('hina', t.id)).toEqual([2, 2]);
  });

  it('whoever joins later starts from that moment', async () => {
    const t = await make({ watcher_ids: [] });
    await say('dev', t.id, 'Old talk');
    await k.tasks.setParticipants(k.as('boss'), t.id, { watcher_ids: [k.id.omar] });
    expect(await news('omar', t.id)).toEqual([0, 0]);
    expect((await k.chat.chat(k.as('omar'), t.id)).items.length).toBeGreaterThan(1);
  });

  it('lists every chat of the person, newest first, with a search and a total', async () => {
    await k.work.readAll(k.as('carol'));
    expect((await k.chat.counter(k.as('carol'))).unread_total).toBe(0);
    const a = await make({ title: 'Alpha chat' });
    const b = await make({ title: 'Beta chat', deadline: inDays(-1) });
    await say('dev', a.id, 'hello there');
    const l = await k.chat.list(k.as('carol'));
    expect(l.chats.slice(0, 2).map((c) => c.id)).toEqual([a.id, b.id]);
    expect(l.chats[0].last).toMatchObject({ kind: 'message', body: 'hello there', who: k.id.dev });
    expect(l.chats[1]).toMatchObject({ is_overdue: true, last: { kind: 'change' } });
    expect(l.unread_total).toBeGreaterThan(1);
    expect((await k.chat.list(k.as('carol'), { search: 'Beta chat' })).chats.map((c) => c.id)).toEqual([b.id]);
    await k.work.readAll(k.as('carol'));
    expect((await k.chat.list(k.as('carol'), { unread: '1' })).chats).toEqual([]);
  });

  it('nobody outside the task reads, writes or keeps anything in it', async () => {
    const t = await make();
    const m = await say('dev', t.id, 'Between us');
    for (const who of [k.as('omar'), k.bob]) {
      await expect(k.chat.chat(who, t.id)).rejects.toThrow(/not found/i);
      await expect(k.chat.change(who, t.id, m.id, { favourite: true })).rejects.toThrow(/not found/i);
      await expect(k.tasks.addComment(who, t.id, { body: 'hi' })).rejects.toThrow(/not found/i);
      expect((await k.chat.list(who)).chats.map((c) => c.id)).not.toContain(t.id);
    }
  });
});
