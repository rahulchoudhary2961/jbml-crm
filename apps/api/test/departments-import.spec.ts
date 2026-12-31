import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PeopleService } from '../src/tasks/people.service.js';
import { inDays, taskKit, type TaskKit } from './task-kit.js';

describe('departments from a sheet, and moving them (ADM-07)', () => {
  let k: TaskKit;
  beforeAll(async () => { k = await taskKit('deptimp'); });
  afterAll(async () => { await k.end(); });
  beforeEach(async () => { await k.admin.query(`DELETE FROM departments WHERE tenant_id = $1`, [k.tenant]); });

  const run = (rows: Record<string, string>[], who: 'boss' | 'carol' = 'boss') => k.departments.importRows(k.as(who), { rows });
  const list = async () => (await k.departments.list(k.as('boss'))).departments as any[];
  const named = async (name: string) => (await list()).find((d) => d.name === name);
  const email = async (id: string) => (await k.admin.query(`SELECT email FROM users WHERE id = $1`, [id])).rows[0].email as string;

  it('takes a department listed above its parent, and finds people by email or name', async () => {
    const r = await run([
      { name: 'North', under: 'sales', head: await email(k.id.carol), people: 'Dev Test; Hina Test' },
      { name: 'Sales', head: 'Omar Test', people: '' },
    ]);
    expect(r).toMatchObject({ created: 2, updated: 0, errors: [] });
    const [north, sales] = [await named('North'), await named('Sales')];
    expect(north).toMatchObject({ parent_id: sales.id, head_id: k.id.carol });
    expect([...north.member_ids].sort()).toEqual([k.id.dev, k.id.hina].sort());
    expect(sales).toMatchObject({ parent_id: null, head_id: k.id.omar });
  });

  it('leaves blank cells as they are, takes nobody out, moves the people listed, and changes nothing the second time', async () => {
    await run([{ name: 'Sales', head: 'Omar Test', people: 'Dev Test' }, { name: 'North', under: 'Sales', people: 'Hina Test' }]);
    expect(await run([{ name: 'north', under: '', head: '', people: '' }])).toMatchObject({ created: 0, updated: 0 });
    const sales = await named('Sales');
    expect(await named('North')).toMatchObject({ parent_id: sales.id, member_ids: [k.id.hina] });
    expect(await run([{ name: 'North', people: 'Dev Test' }])).toMatchObject({ created: 0, updated: 1 });
    expect([...(await named('North')).member_ids].sort()).toEqual([k.id.dev, k.id.hina].sort());
    expect((await named('Sales')).member_ids).toEqual([]);
    expect(await run([{ name: 'North', people: 'Dev Test' }])).toMatchObject({ updated: 0 });
  });

  it('writes nothing when any row is wrong, and names every one', async () => {
    await run([{ name: 'Sales' }, { name: 'North', under: 'Sales' }]);
    const before = await list();
    const r = await run([
      { name: 'Support', people: 'Dev Test' },
      { name: '' },
      { name: 'support' },
      { name: 'Stores', under: 'Nowhere', head: 'Nobody Here' },
      { name: 'Accounts', people: 'Dev Test, Bob Test' },
      { name: 'Sales', under: 'North' },
    ]);
    expect(r.created).toBe(0);
    expect(r.errors.map((e) => e.row)).toEqual([3, 4, 5, 5, 6, 6, 7]);
    expect(r.errors.map((e) => e.message).join(' | ')).toMatch(/name.*also on row 2.*no department “Nowhere”/s);
    expect(r.errors.at(-1)!.message).toMatch(/under itself/);
    expect(await list()).toEqual(before);
  });

  it('refuses a circle inside the file', async () => {
    const r = await run([{ name: 'A', under: 'B' }, { name: 'B', under: 'A' }]);
    expect(r.errors.map((e) => e.row)).toEqual([2, 3]);
    expect(await list()).toEqual([]);
  });

  it('knows a person without a full name by the name shown for them', async () => {
    const old = (await k.admin.query(`SELECT full_name, email FROM users WHERE id = $1`, [k.id.hina])).rows[0];
    await k.admin.query(`UPDATE users SET full_name = NULL WHERE id = $1`, [k.id.hina]);
    try {
      const shown = (await new PeopleService(k.db).list(k.tenant, k.id.boss)).find((p) => p.id === k.id.hina)!.name;
      expect(await run([{ name: 'HR', people: shown }])).toMatchObject({ errors: [], created: 1 });
      expect((await named('HR')).member_ids).toEqual([k.id.hina]);
    } finally {
      await k.admin.query(`UPDATE users SET full_name = $2 WHERE id = $1`, [k.id.hina, old.full_name]);
    }
  });

  it('is for owners and admins only, and limits the rows', async () => {
    await expect(run([{ name: 'X' }], 'carol')).rejects.toMatchObject({ status: 403 });
    await expect(run([])).rejects.toThrow(/no rows/);
    await expect(run(Array.from({ length: 501 }, (_, i) => ({ name: `D${i}` })))).rejects.toThrow(/at most 500/);
  });

  it('a move by the parent alone keeps the head and people, and escalation follows the tree that was imported', async () => {
    await run([{ name: 'All', head: 'Omar Test' }, { name: 'Field', head: 'Dev Test', people: 'Dev Test' }]);
    const [all, field] = [await named('All'), await named('Field')];
    await k.departments.save(k.as('boss'), field.id, { parent_id: all.id });
    expect(await named('Field')).toMatchObject({ parent_id: all.id, head_id: k.id.dev, member_ids: [k.id.dev] });
    const late = await k.tasks.createTask(k.as('carol'), { title: 'Late', responsible_id: k.id.dev, deadline: inDays(-2) });
    await k.timer.sweep(new Date(), k.tenant);
    expect((await k.told('omar')).filter((n) => n.type === 'task_escalated' && n.link.endsWith(late.id))).toHaveLength(1);
    await k.departments.save(k.as('boss'), field.id, { parent_id: null });
    expect((await named('Field')).parent_id).toBeNull();
  });
});
