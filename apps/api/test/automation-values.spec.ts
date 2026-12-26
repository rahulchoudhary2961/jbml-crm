import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { AutomationEngine } from '../src/automation/engine.js';
import { AutomationService } from '../src/automation/automation.service.js';
import { AutomationValuesService } from '../src/automation/values.service.js';
import { WorkflowEngine } from '../src/workflows/engine.js';
import { WorkflowsService } from '../src/workflows/workflows.service.js';
import { PgJobQueue } from '../src/automation/queue.js';
import { requestWho } from '../src/common/request-context.js';

/** Variables and constants of the company, and the rules "Edit variable" and "Math operations" (CRM-44, CRM-46). */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Automation variables and constants', () => {
  let admin: Pool;
  let db: DatabaseService;
  let engine: AutomationEngine;
  let svc: AutomationService;
  let values: AutomationValuesService;
  let flows: WorkflowsService;
  let flowEngine: WorkflowEngine;
  let tenant: string, other: string, ann: string, mia: string, zed: string, p1: string, s1: string, s2: string;
  const stamp = Date.now();
  const ctx = (user: string, t = tenant) => ({ tenantId: t, userId: user });
  const as = <T>(user: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId: user }, fn);
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  const one = async (sql: string, params: unknown[] = []) => (await q(sql, params))[0];
  const make = (more: Record<string, unknown> = {}) =>
    values.create(ctx(ann), { kind: 'variable', name: `V${Math.random()}`, type: 'number', multiple: false, value: 0, visibility: 'crm', ...more });
  const held = async (id: string) => (await one(`SELECT value FROM automation_values WHERE id = $1`, [id])).value;
  const v = (id: string) => `{{variable.${id}}}`;
  const k = (id: string) => `{{constant.${id}}}`;
  const rule = (more: Record<string, unknown> = {}) => ({ stage: s1, kind: 'rule', type: 'comment', name: 'Say', settings: { text: 'Hello' }, timing: { kind: 'now' }, conditions: [], ...more });
  const math = (id: string, op: string, first: unknown, second: unknown, more: Record<string, unknown> = {}) => rule({ type: 'math', name: 'Sum', settings: { variable_id: id, op, first, second }, ...more });
  const board = (...items: Record<string, unknown>[]) => as(ann, () => svc.save(ctx(ann), { entity: 'deal', pipeline_id: p1, items }));
  const deal = async (more: { value?: number; owner?: string } = {}) =>
    (await one(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, status, visible_to_all, value) VALUES ($1, 'Sample', $2, $3, $4, 'open', false, $5) RETURNING id`, [tenant, p1, s1, more.owner ?? mia, more.value ?? 0])).id as string;
  const steps = (d: string) => q(`SELECT s.status, s.message, s.error FROM automation_steps s JOIN automation_runs r ON r.id = s.run_id WHERE r.record_id = $1 ORDER BY s.position`, [d]);
  const sweep = () => engine.sweep(new Date(), [tenant]);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 3 });
    tenant = (await one(`INSERT INTO tenants (name) VALUES ('Values Co') RETURNING id`)).id;
    other = (await one(`INSERT INTO tenants (name) VALUES ('Values Other') RETURNING id`)).id;
    [ann, mia, zed] = (await q(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Ann'), ($2, 'x', 'Mia'), ($3, 'x', 'Zed') RETURNING id`, ['ann', 'mia', 'zed'].map((x) => `${x}.val${stamp}@example.com`))).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, mia, zed, tenant, other]);
    p1 = (await one(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).id;
    [s1, s2] = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Next', 2, 30, '[]') RETURNING id`, [p1])).map((r) => r.id);
    db = new DatabaseService();
    await db.onModuleInit();
    engine = new AutomationEngine(db, new PgJobQueue(db));
    svc = new AutomationService(db, engine);
    values = new AutomationValuesService(db);
    flowEngine = new WorkflowEngine(db, engine, new PgJobQueue(db));
    flows = new WorkflowsService(db, flowEngine);
  });
  afterEach(async () => {
    await q('DELETE FROM automation_rules WHERE tenant_id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM workflow_definitions WHERE tenant_id = $1', [tenant]);
    await q('DELETE FROM automation_values WHERE tenant_id IN ($1, $2)', [tenant, other]);
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, mia, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('adds, shows in words, changes and deletes; type, multiple and visibility stay', async () => {
    const rate = await make({ kind: 'constant', name: 'Late fee', type: 'money', value: 250000 });
    expect(rate).toMatchObject({ value: 250000, value_text: '₹2,500', can_edit: true, used_in: [] });
    expect(await values.update(ctx(ann), rate.id, { name: 'Late fees', value: 300000 })).toMatchObject({ name: 'Late fees', value_text: '₹3,000' });
    await expect(values.update(ctx(ann), rate.id, { type: 'text' })).rejects.toThrow(/cannot be changed/);
    await expect(values.update(ctx(ann), rate.id, { visibility: 'deal' })).rejects.toThrow(/cannot be changed/);
    await expect(q(`UPDATE automation_values SET multiple = true WHERE id = $1`, [rate.id])).rejects.toThrow(/cannot be changed/);
    await expect(make({ kind: 'constant', name: 'late FEES' })).rejects.toMatchObject({ status: 409 });
    // Only the name sent: the value stays.
    expect((await values.update(ctx(ann), rate.id, { name: 'Fee' })).value).toBe(300000);
    await values.remove(ctx(ann), rate.id);
    expect((await values.list(ctx(ann))).items).toEqual([]);
  });

  it('checks a value against its type', async () => {
    await expect(make({ value: 'many' })).rejects.toThrow(/not a number/);
    await expect(make({ type: 'integer', value: 1.5 })).rejects.toThrow(/whole number/);
    await expect(make({ type: 'date', value: '2026-02-30' })).rejects.toThrow(/not a date/);
    await expect(make({ type: 'person', value: zed })).rejects.toThrow(/active in this company/);
    expect((await make({ type: 'person', multiple: true, value: [ann, mia] })).value_text).toBe('Ann, Mia');
    expect((await make({ type: 'date', value: '2026-12-24' })).value_text).toBe('24 Dec 2026');
  });

  it('is kept from people without the right and from other companies', async () => {
    const x = await make({ name: 'Ours' });
    await expect(values.list(ctx(mia))).rejects.toMatchObject({ status: 403 });
    await expect(values.create(ctx(mia), { kind: 'variable', name: 'A', type: 'text', visibility: 'deal' })).rejects.toMatchObject({ status: 403 });
    await expect(values.update(ctx(mia), x.id, { value: 9 })).rejects.toMatchObject({ status: 403 });
    await expect(values.remove(ctx(mia), x.id)).rejects.toMatchObject({ status: 403 });
    expect((await db.query(`UPDATE automation_values SET value = '9' WHERE id = $1`, [x.id], ctx(mia))).rowCount).toBe(0);
    expect((await values.list(ctx(zed, other))).items).toEqual([]);
    await expect(values.update(ctx(zed, other), x.id, { value: 9 })).rejects.toMatchObject({ status: 404 });
    // Another company's variable cannot be used in a rule either.
    const theirs = await values.create(ctx(zed, other), { kind: 'variable', name: 'Theirs', type: 'number', value: 5, visibility: 'crm' });
    await expect(board(math(theirs.id, 'add', 1, 1))).rejects.toThrow(/deleted or cannot be used here/);
    await expect(board(rule({ settings: { text: v(theirs.id) } }))).rejects.toThrow(/deleted or cannot be used here/);
    expect(await held(x.id)).toBe(0);
  });

  it('is offered only where it is visible, and not deleted while in use', async () => {
    const lead = await make({ visibility: 'lead' });
    await expect(board(rule({ settings: { text: v(lead.id) } }))).rejects.toThrow(/cannot be used here/);
    const x = await make({ name: 'Bonus' });
    await board(rule({ name: 'Uses it', settings: { text: v(x.id) } }));
    await expect(values.remove(ctx(ann), x.id)).rejects.toThrow(/“Bonus” is used in Uses it/);
  });

  it('fills texts, people and conditions, as a rule of an ordinary member', async () => {
    const fee = await make({ kind: 'constant', name: 'Fee', type: 'money', value: 150000 });
    const who = await make({ name: 'Team', type: 'person', multiple: true, value: [ann, mia] });
    const min = await make({ name: 'Minimum', type: 'money', value: 100000 });
    await board(
      rule({ name: 'Text', settings: { text: `Fee is ${k(fee.id)}` } }),
      rule({ name: 'People', type: 'notify', settings: { to: [v(who.id)], text: 'Hi' } }),
      rule({ name: 'Big', conditions: [[{ field: 'value', op: 'gte', value: v(min.id) }]] }),
      rule({ name: 'Mine', conditions: [[{ field: 'owner_id', op: 'in', value: v(who.id) }]] }),
    );
    const small = await deal({ value: 99999 });
    const big = await deal({ value: 100000, owner: mia });
    await sweep();
    expect((await steps(small)).map((s) => s.status)).toEqual(['done', 'done', 'skipped', 'done']);
    expect((await steps(big)).map((s) => s.status)).toEqual(['done', 'done', 'done', 'done']);
    expect((await q(`SELECT COALESCE(body, new_value) AS said FROM deal_activities WHERE deal_id = $1 AND COALESCE(body, new_value) LIKE 'Fee%'`, [big]))[0].said).toBe('Fee is ₹1,500');
    expect((await q(`SELECT DISTINCT user_id FROM notifications WHERE tenant_id = $1 AND link LIKE '%' || $2 || '%'`, [tenant, big])).map((r) => r.user_id).sort()).toEqual([ann, mia].sort());
  });

  it('a variable without a value never makes a condition true, and types must fit', async () => {
    const none = await make({ type: 'money', value: null });
    await board(rule({ conditions: [[{ field: 'value', op: 'gte', value: v(none.id) }]] }));
    const d = await deal({ value: 500 });
    await sweep();
    expect((await steps(d))[0].status).toBe('skipped');
    const text = await make({ name: 'Words', type: 'text', value: 'a' });
    await expect(board(rule({ conditions: [[{ field: 'value', op: 'gte', value: v(text.id) }]] }))).rejects.toThrow(/cannot be compared with/);
  });

  it('Edit variable sets it, also when the rule acts as someone without the right', async () => {
    const x = await make({ type: 'money', value: 1 });
    const list = await make({ type: 'text', multiple: true, value: ['old'] });
    await board(
      rule({ type: 'edit_variable', name: 'Copy', settings: { variable_id: x.id, value: '{{record.value}}' } }),
      rule({ type: 'edit_variable', name: 'List', settings: { variable_id: list.id, value: ['{{record.name}}', 'two'] } }),
    );
    const d = await deal({ value: 123456 });
    await sweep();
    expect((await steps(d)).map((s) => s.error ?? s.status)).toEqual(['done', 'done']);
    expect(await held(x.id)).toBe(123456);
    expect(await held(list.id)).toEqual(['Sample', 'two']);
  });

  it('Math operations: + − × ÷ with typed values, fields, variables and constants; amounts count in rupees', async () => {
    const total = await make({ name: 'Total', type: 'money', value: 10000 });
    const tax = await make({ kind: 'constant', name: 'Tax', type: 'number', value: 0.18 });
    const n = await make({ name: 'N', type: 'number', value: 7 });
    await board(
      math(total.id, 'add', v(total.id), '{{record.value}}'),
      math(total.id, 'multiply', v(total.id), k(tax.id)),
      math(n.id, 'subtract', v(n.id), 2),
      math(n.id, 'divide', v(n.id), 4),
    );
    const d = await deal({ value: 90000 });
    await sweep();
    expect((await steps(d)).map((s) => s.message ?? s.error)).toEqual([
      'Set “Total” to ₹1,000 (100 + 900)', 'Set “Total” to ₹180 (1,000 × 0.18)', 'Set “N” to 5 (7 − 2)', 'Set “N” to 1.25 (5 ÷ 4)',
    ]);
    expect([await held(total.id), await held(n.id)]).toEqual([18000, 1.25]);
  });

  it('division by zero fails with the reason and leaves the variable as it was', async () => {
    const n = await make({ name: 'N', value: 5 });
    const zero = await make({ name: 'Nobody', value: 0 });
    await expect(board(math(n.id, 'divide', 1, 0))).rejects.toThrow(/divided by zero/);
    await board(math(n.id, 'divide', v(n.id), v(zero.id)));
    const d = await deal();
    await sweep();
    expect((await steps(d))[0]).toMatchObject({ status: 'failed', error: 'Cannot divide by zero: “Nobody” is 0. “N” stays as it was.' });
    expect(await held(n.id)).toBe(5);
  });

  it('two at once both count', async () => {
    const n = await make({ value: 0 });
    const x = (at: string) => ({ tenantId: tenant, userId: mia, entity: 'deal' as const, recordId: at, record: { id: at }, s: {}, raw: { variable_id: n.id, op: 'add', first: v(n.id), second: 1 }, ruleId: null, runId: null, now: new Date(), test: false }) as any;
    const d = await deal();
    await Promise.all(Array.from({ length: 8 }, () => engine.exec.run('math', x(d))));
    expect(await held(n.id)).toBe(8);
  });

  it('a constant is changed only by hand', async () => {
    const c = await make({ kind: 'constant', name: 'Rate', value: 3 });
    await expect(board(math(c.id, 'add', 1, 1))).rejects.toThrow(/changed only by hand/);
    // Even past the screen: the rule refuses, and so does the database.
    await q(`INSERT INTO automation_rules (tenant_id, entity, pipeline_id, stage, kind, type, name, settings) VALUES ($1, 'deal', $2, $3, 'rule', 'math', 'x', $4)`, [tenant, p1, s1, { variable_id: c.id, op: 'add', first: 1, second: 1 }]);
    const d = await deal();
    await sweep();
    expect((await steps(d))[0]).toMatchObject({ status: 'failed', error: '“Rate” is a constant: it is changed only by hand' });
    const conn = await admin.connect();
    try {
      await conn.query(`BEGIN`);
      await conn.query(`SELECT set_config('app.chain', 'x', true)`);
      await expect(conn.query(`UPDATE automation_values SET value = '4' WHERE id = $1`, [c.id])).rejects.toThrow(/only by hand/);
    } finally {
      await conn.query('ROLLBACK');
      conn.release();
    }
    expect(await held(c.id)).toBe(3);
  });

  it('a test run works with the new values and leaves the variables as they were', async () => {
    const n = await make({ name: 'N', value: 1 });
    await board(
      math(n.id, 'add', v(n.id), 1),
      math(n.id, 'multiply', v(n.id), 10),
      rule({ settings: { text: `N is ${v(n.id)}` }, conditions: [[{ field: 'value', op: 'gte', value: 0 }]] }),
    );
    const d = await deal({ value: 100 });
    const out = await as(ann, () => svc.test(ctx(ann), { deal_id: d }));
    expect(out.steps.slice(1, 3).map((s: any) => s.text)).toEqual(['Would set “N” to 2 (1 + 1)', 'Would set “N” to 20 (2 × 10)']);
    expect(out.steps[3].text).toContain('N is 20');
    expect(await held(n.id)).toBe(1);
  });

  it('checks the time of day of a date field, up to midnight', async () => {
    await board(rule({ conditions: [[{ field: 'created_at@time', op: 'between', value: '18:00', value2: '00:00' }]] }));
    const [late, early] = [await deal(), await deal()];
    await q(`UPDATE deals SET created_at = CASE WHEN id = $1 THEN '2026-12-01T15:00:00Z'::timestamptz ELSE '2026-12-01T05:00:00Z'::timestamptz END WHERE id IN ($1, $2)`, [late, early]);
    await sweep();
    expect([(await steps(late))[0].status, (await steps(early))[0].status]).toEqual(['done', 'skipped']);
  });

  it('a deadline counts from a date of the record, at a clock time in India', async () => {
    const task = (due_in: unknown) => rule({ type: 'create_task', name: 'Task', settings: { title: 'Follow up', due_in } });
    await expect(board(task({ amount: 1, unit: 'days', from: 'name' }))).rejects.toThrow(/counts from a date that is not there/);
    await expect(board(task({ amount: 1, unit: 'days', at: '25:00' }))).rejects.toThrow(/looks like 09:30/);
    await board(task({ amount: 2, unit: 'days', from: 'expected_close_date', at: '10:30' }));
    const d = await deal();
    await q(`UPDATE deals SET expected_close_date = '2027-01-10' WHERE id = $1`, [d]);
    await sweep();
    expect((await steps(d))[0].status).toBe('done');
    expect((await one(`SELECT deadline FROM tasks WHERE tenant_id = $1 AND title = 'Follow up'`, [tenant])).deadline.toISOString()).toBe('2027-01-12T05:00:00.000Z');
  });

  it('a person constant decides who may press a state’s button', async () => {
    const who = await make({ kind: 'constant', name: 'Approver', type: 'person', value: mia });
    const w = await flows.create(ctx(ann), {
      entity: 'deal', name: 'Approve', kind: 'states', start_mode: 'manual', steps: [],
      states: [
        { id: 'one', name: 'Asked', final: false, steps: [], buttons: [{ id: 'ok', label: 'Approve', to: 'two', who: [k(who.id)] }], timeout: null },
        { id: 'two', name: 'Approved', final: true, steps: [], buttons: [], timeout: null },
      ],
    });
    const d = await deal();
    await as(ann, () => flows.start(ctx(ann), w.id, d));
    await flowEngine.sweep(new Date(), [tenant]);
    const run = (await one(`SELECT id FROM workflow_runs WHERE record_id = $1`, [d])).id;
    expect(await flowEngine.buttonsFor(tenant, run, ann, true)).toEqual([]);
    expect(await flowEngine.buttonsFor(tenant, run, mia, true)).toMatchObject([{ label: 'Approve' }]);
  });

  it('works in a workflow: blocks, conditions, and refused when it cannot be used there', async () => {
    const n = await make({ name: 'N', value: 1 });
    const only = await make({ name: 'Lead only', visibility: 'lead' });
    const body = (id: string) => ({
      entity: 'deal', name: 'Count', start_mode: 'manual', steps: [
        { id: 'a', type: 'rule', name: 'Add', settings: { rule_type: 'math', settings: { variable_id: id, op: 'add', first: v(id), second: 4 } } },
        { id: 'b', type: 'notification', name: 'Tell', settings: { to: [ann], text: `N is ${v(id)}` } },
      ],
    });
    await expect(flows.create(ctx(ann), body(only.id))).rejects.toThrow(/cannot be used here/);
    const w = await flows.create(ctx(ann), body(n.id));
    await expect(values.remove(ctx(ann), n.id)).rejects.toThrow(/Workflow: Count/);
    const d = await deal();
    await as(ann, () => flows.start(ctx(ann), w.id, d));
    await flowEngine.sweep(new Date(), [tenant]);
    expect(await held(n.id)).toBe(5);
    expect(await q(`SELECT 1 FROM notifications WHERE tenant_id = $1 AND title LIKE '%N is 5%'`, [tenant])).toHaveLength(1);
  });
});
