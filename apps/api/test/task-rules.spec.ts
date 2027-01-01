import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inDays, taskKit, type TaskKit } from './task-kit.js';

/** How a task is made and what it holds (TSK-01, TSK-08, TSK-13, TSK-15), as the Bitrix24 pages say. */
describe('Task rules', () => {
  let k: TaskKit;
  beforeAll(async () => { k = await taskKit('rules'); });
  afterAll(() => k.end());
  const no = { status: 403 };

  it('several assignees get one whole task each, and each shows the others', async () => {
    const t = (await k.tasks.createTask(k.as('carol'), { title: 'Read the policy', responsible_ids: [k.id.dev, k.id.hina, k.id.omar], helper_ids: [k.id.hina], checklist: ['Read'] })) as any;
    expect(t.created_ids).toHaveLength(3);
    expect(t.responsible_id).toBe(k.id.dev);
    expect(t.same_tasks.map((x: any) => x.responsible_id)).toEqual([k.id.hina, k.id.omar]);
    const hinas = await k.tasks.getTask(k.as('carol'), t.created_ids[1]);
    expect(hinas).toMatchObject({ helper_ids: [], checklist: [{ text: 'Read' }] });
    // Each assignee has their own; a colleague's is not theirs to see.
    expect((await k.tasks.getTask(k.as('omar'), t.created_ids[2])).same_tasks).toEqual([]);
    expect(((await k.tasks.createTask(k.as('carol'), { title: 'One', responsible_ids: [k.id.dev] })) as any).created_ids).toBeUndefined();
    await expect(k.tasks.createTask(k.as('carol'), { title: 'x', responsible_ids: ['nobody'] })).rejects.toMatchObject({ status: 400 });
  });

  it('naming another creator makes you the assignee; only an admin sets it for someone else', async () => {
    const mine = await k.tasks.createTask(k.as('dev'), { title: 'Boss asked me', created_by: k.id.carol, responsible_id: k.id.omar });
    expect(mine).toMatchObject({ created_by: k.id.carol, responsible_id: k.id.dev });
    expect(await k.tasks.createTask(k.as('boss'), { title: 'For Carol', created_by: k.id.carol, responsible_id: k.id.omar })).toMatchObject({ created_by: k.id.carol, responsible_id: k.id.omar });
    await expect(k.tasks.createTask(k.as('dev'), { title: 'x', created_by: k.id.bob })).rejects.toMatchObject({ status: 400 });
  });

  it('a start and a duration give the end', async () => {
    const t = await k.tasks.createTask(k.as('carol'), { title: 'Plan', plan_start: '2027-02-26', plan_days: 5 } as any);
    expect(t.plan_end).toBe('2027-03-02');
    await expect(k.tasks.createTask(k.as('carol'), { title: 'Plan', plan_days: 5 } as any)).rejects.toThrow(/start date/);
  });

  it('checklists nest as deep as needed, hold people and files, and are the creator’s to change', async () => {
    const t = await k.tasks.createTask(k.as('carol'), { title: 'Nest', responsible_id: k.id.dev, checklists: [{ name: 'Plan', numbered: true, watcher_ids: [k.id.omar], items: [{ text: 'a', items: [{ text: 'b', items: [{ text: 'c', helper_ids: [k.id.hina] }] }] }, { text: 'z' }] }] });
    const item = (x: any, text: string) => x.checklist.find((i: any) => i.text === text);
    expect(item(t, 'c').parent_item_id).toBe(item(t, 'b').id);
    expect(t).toMatchObject({ helper_ids: [k.id.hina], watcher_ids: [k.id.omar], checklists: [{ numbered: true }] });
    // The assignee ticks, and everything under the item goes with it; changing the list is not theirs by default.
    let r = await k.tasks.updateChecklistItem(k.as('dev'), t.id, item(t, 'a').id, { is_done: true });
    expect(r.checklist.filter((i: any) => i.is_done).map((i: any) => i.text)).toEqual(['a', 'b', 'c']);
    await expect(k.tasks.addChecklistItem(k.as('dev'), t.id, { text: 'x' })).rejects.toMatchObject(no);
    await expect(k.tasks.updateChecklist(k.as('dev'), t.id, t.checklists[0].id, { numbered: false })).rejects.toMatchObject(no);
    await expect(k.tasks.updateChecklistItem(k.as('carol'), t.id, item(t, 'a').id, { parent_item_id: item(t, 'c').id })).rejects.toThrow(/under itself/);
    // A moved item takes what is under it along.
    const two = await k.tasks.addChecklist(k.as('carol'), t.id, { name: 'Second' });
    r = await k.tasks.updateChecklistItem(k.as('carol'), t.id, item(t, 'b').id, { checklist_id: two.checklists[1].id });
    expect(r.checklists[1].items.map((i: any) => i.text)).toEqual(['b', 'c']);
    r = await k.tasks.updateChecklistItem(k.as('carol'), t.id, item(t, 'z').id, { helper_ids: [k.id.dev], watcher_ids: [k.id.boss] });
    expect(r.watcher_ids).toContain(k.id.boss);
    r = await k.work.addFile(k.as('dev'), t.id, { name: 'a.txt', type: 'text/plain', item_id: item(t, 'z').id }, Buffer.from('hi'));
    expect(r).toMatchObject({ files: [], item_files: [{ name: 'a.txt', checklist_item_id: item(t, 'z').id }] });
    const other = await k.tasks.createTask(k.as('dev'), { title: 'Other' });
    await expect(k.work.addFile(k.as('dev'), other.id, { name: 'a.txt', item_id: item(t, 'z').id }, Buffer.from('hi'))).rejects.toThrow(/not found/);
  });

  it('reminds by email through the outbox, and in the app otherwise', async () => {
    const t = await k.tasks.createTask(k.as('carol'), { title: 'Call <b>Sharma</b>', responsible_id: k.id.dev, deadline: inDays(1) });
    await k.timer.addReminder(k.as('carol'), t.id, { recipient: 'responsible', channel: 'email', before_minutes: 60 });
    await k.timer.addReminder(k.as('carol'), t.id, { recipient: 'creator', before_minutes: 60 });
    await expect(k.timer.addReminder(k.as('carol'), t.id, { channel: 'pigeon', before_minutes: 60 })).rejects.toMatchObject({ status: 400 });
    await k.timer.sweep(new Date(Date.now() + 86_300_000), k.tenant);
    const mail = (await k.admin.query(`SELECT * FROM report_outbox WHERE tenant_id = $1`, [k.tenant])).rows;
    expect(mail).toHaveLength(1);
    expect(mail[0]).toMatchObject({ to_user_id: k.id.dev });
    expect(mail[0].html).toContain('&lt;b&gt;Sharma');
    expect(mail[0].html).toContain(`/tasks/${t.id}`);
    expect((await k.told('dev')).filter((n) => n.type === 'task_reminder')).toHaveLength(0);
    expect((await k.told('carol')).filter((n) => n.type === 'task_reminder')).toHaveLength(1);
  });

  it('a message made into a task brings the chat’s people in as observers', async () => {
    const chat = (await k.admin.query(`INSERT INTO chats (tenant_id, kind, name, created_by) VALUES ($1, 'group', 'Site', $2) RETURNING id`, [k.tenant, k.id.carol])).rows[0].id;
    for (const n of ['carol', 'dev', 'hina'] as const) await k.admin.query(`INSERT INTO chat_members (tenant_id, chat_id, user_id) VALUES ($1, $2, $3)`, [k.tenant, chat, k.id[n]]);
    const m = (await k.admin.query(`INSERT INTO messages (tenant_id, chat_id, author_id, body) VALUES ($1, $2, $3, 'Fix the gate') RETURNING id`, [k.tenant, chat, k.id.dev])).rows[0].id;
    const t = await k.tasks.createTask(k.as('carol'), { title: 'Fix the gate', responsible_id: k.id.dev, source_message_id: m });
    expect(t.watcher_ids).toEqual([k.id.hina]);
  });

  it('offers a deadline of five working days and the quick choices', async () => {
    const d = (await k.work.defaults(k.as('dev'))) as any;
    expect(d.days).toBe(5);
    expect(Object.keys(d.presets)).toEqual(['today', 'tomorrow', 'this_week', 'in_a_week', 'next_week', 'two_weeks', 'this_month']);
  });
});
