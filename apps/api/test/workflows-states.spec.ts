import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { AutomationEngine } from '../src/automation/engine.js';
import { PgJobQueue } from '../src/automation/queue.js';
import { WorkflowEngine } from '../src/workflows/engine.js';
import { WorkflowsService } from '../src/workflows/workflows.service.js';

/** State-based workflows (CRM-46): a record sits in one state at a time, and leaves it by a button, a block, an answer or a time limit. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';
const HOUR = 3_600_000;

describe('Workflows with states (CRM-46)', () => {
  let admin: Pool, db: DatabaseService, svc: WorkflowsService, engine: WorkflowEngine;
  let tenant: string, boss: string, raj: string, mia: string, pipeline: string, stage: string;
  const stamp = Date.now();
  const ctx = (userId: string) => ({ tenantId: tenant, userId });
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;

  const tell = (text: string) => ({ id: `t${text}`, type: 'notification', name: `Tell ${text}`, settings: { to: ['owner'], text } });
  const end = (id: string, name: string, steps: unknown[] = []) => ({ id, name, final: true, steps, buttons: [], timeout: null });
  const button = (label: string, to: string, who: string[] = []) => ({ id: `b_${label}`, label, to, who });
  const state = (id: string, name: string, more: Record<string, unknown> = {}) => ({ id, name, final: false, steps: [], buttons: [], timeout: null, ...more });
  const body = (states: unknown[], more = {}) => ({ entity: 'deal', name: 'Review', kind: 'states', start_mode: 'manual', states, ...more });
  const deal = async (owner = boss, visible = true) =>
    (await q(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, status, visible_to_all, value) VALUES ($1, 'D', $2, $3, $4, 'open', $5, 100) RETURNING id`, [tenant, pipeline, stage, owner, visible]))[0].id as string;
  /** Builds the workflow, starts it on a new deal, and returns both ids. */
  const begin = async (states: unknown[], on?: string) => {
    const w = await svc.create(ctx(boss), body(states));
    const d = on ?? (await deal());
    const { run_id } = await svc.start(ctx(boss), w.id, d);
    return { run: run_id, deal: d, id: w.id as string };
  };
  const look = async (id: string, as = boss) => (await svc.runsFor(ctx(as), 'deal', id))[0];
  const steps = async (id: string) => (await look(id)).steps.map((s: any) => `${s.state_name}/${s.step_name}: ${s.status}`);
  const sweep = (later = 0) => engine.sweep(new Date(Date.now() + later), [tenant]);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 2 });
    tenant = (await q(`INSERT INTO tenants (name) VALUES ('State workflows') RETURNING id`))[0].id;
    [boss, raj, mia] = (await q(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Boss'), ($2, 'x', 'Raj'), ($3, 'x', 'Mia') RETURNING id`, ['boss', 'raj', 'mia'].map((x) => `${x}.wst${stamp}@example.com`))).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'admin'), ($3, $4, 'admin')`, [boss, raj, mia, tenant]);
    pipeline = (await q(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant]))[0].id;
    stage = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [pipeline]))[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    const automation = new AutomationEngine(db, new PgJobQueue(db));
    engine = new WorkflowEngine(db, automation, new PgJobQueue(db));
    svc = new WorkflowsService(db, engine);
  });
  afterEach(async () => {
    await q('DELETE FROM workflow_definitions WHERE tenant_id = $1', [tenant]);
    await q('DELETE FROM workflow_runs WHERE tenant_id = $1', [tenant]);
    await q('DELETE FROM crm_jobs WHERE tenant_id = $1', [tenant]);
    await q('DELETE FROM tasks WHERE tenant_id = $1', [tenant]);
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id = $1', [tenant]);
    await q('DELETE FROM users WHERE id = ANY($1::uuid[])', [[boss, raj, mia]]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('runs a state’s blocks on entering it, waits there, moves on by a button, and ends in a final state', async () => {
    const w = await begin([state('a', 'Review', { steps: [tell('one')], buttons: [button('Approve', 'z'), button('Hold', 'h')] }), state('h', 'On hold', { buttons: [button('Back', 'a')] }), end('z', 'Approved', [tell('two')])]);
    await sweep();
    expect(await look(w.deal)).toMatchObject({ status: 'active', state_name: 'Review', buttons: [{ id: 'b_Approve', label: 'Approve', to: 'Approved' }, { id: 'b_Hold', label: 'Hold', to: 'On hold' }] });

    // Away and back: the first state's blocks run again.
    await svc.press(ctx(boss), w.run, { button: 'b_Hold', state: 'a' });
    expect((await look(w.deal)).state_name).toBe('On hold');
    await svc.press(ctx(boss), w.run, { button: 'b_Back', state: 'h' });
    await sweep();
    await svc.press(ctx(boss), w.run, { button: 'b_Approve', state: 'a' });
    await sweep();
    expect(await look(w.deal)).toMatchObject({ status: 'done', state_name: 'Approved', buttons: [] });
    expect(await steps(w.deal)).toEqual(['Review/Tell one: done', 'Review/Hold: done', 'On hold/Back: done', 'Review/Tell one: done', 'Review/Approve: done', 'Approved/Tell two: done']);
    expect((await look(w.deal)).steps[1].message).toBe('Pressed by Boss');
    await expect(svc.press(ctx(boss), w.run, { button: 'b_Approve' })).rejects.toThrow(/no longer running/);
  });

  it('a button is only for the people it names, and an old screen cannot press for the wrong state', async () => {
    const w = await begin([state('a', 'Review', { buttons: [button('Approve', 'b', [raj]), button('Mine', 'b', ['owner'])] }), state('b', 'Next', { buttons: [button('Finish', 'z')] }), end('z', 'End')], await deal(mia));
    expect((await look(w.deal, raj)).buttons.map((b: any) => b.label)).toEqual(['Approve']);
    expect((await look(w.deal, mia)).buttons.map((b: any) => b.label)).toEqual(['Mine']);
    expect((await look(w.deal, boss)).buttons).toEqual([]);
    await expect(svc.press(ctx(boss), w.run, { button: 'b_Approve', state: 'a' })).rejects.toThrow(/other people/);
    // Two people at once: one moves it, the other is told to look again.
    const r = await Promise.allSettled([svc.press(ctx(raj), w.run, { button: 'b_Approve', state: 'a' }), svc.press(ctx(mia), w.run, { button: 'b_Mine', state: 'a' })]);
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await look(w.deal)).state_name).toBe('Next');
  });

  it('leaving a state drops what it was waiting for: its approval, the task that asked, its wait and its time limit', async () => {
    const approval = { id: 'ap', type: 'approval', name: 'Sign', settings: { approvers: [raj, mia], mode: 'all' } };
    const w = await begin([state('a', 'Review', { steps: [approval, tell('after')], buttons: [button('Skip', 'b')], timeout: { amount: 2, unit: 'hours', to: 'z' } }), state('b', 'Next', { steps: [{ id: 'w', type: 'wait', name: 'Pause', settings: { amount: 1, unit: 'days' } }], buttons: [button('Finish', 'z')] }), end('z', 'End')]);
    expect(await svc.myApprovals(ctx(raj))).toHaveLength(1);
    const mine = (await svc.myApprovals(ctx(raj)))[0].id;
    await svc.press(ctx(boss), w.run, { button: 'b_Skip', state: 'a' });
    expect(await svc.myApprovals(ctx(raj))).toHaveLength(0);
    await expect(svc.decide(ctx(raj), mine, true)).rejects.toThrow(/nothing of yours/);
    expect((await q(`SELECT DISTINCT status FROM tasks WHERE tenant_id = $1`, [tenant])).map((t) => t.status)).toEqual(['done']);
    // The first state's limit passes: the run has moved on, so nothing happens.
    await sweep(3 * HOUR);
    expect((await look(w.deal)).state_name).toBe('Next');
    await svc.press(ctx(boss), w.run, { button: 'b_Finish' });
    await sweep(48 * HOUR);
    expect((await look(w.deal)).status).toBe('done');
    expect(await steps(w.deal)).toEqual(['Review/Sign: stopped', 'Review/Tell after: stopped', 'Review/Skip: done', 'Next/Pause: stopped', 'Next/Finish: done']);
  });

  it('a time limit moves it on by itself, and starts again on every visit', async () => {
    const w = await begin([state('a', 'Review', { buttons: [button('Again', 'b')], timeout: { amount: 1, unit: 'days', to: 'z' } }), state('b', 'Next', { buttons: [button('Back', 'a')] }), end('z', 'Too late')]);
    await sweep(23 * HOUR);
    expect((await look(w.deal)).state_name).toBe('Review');
    await svc.press(ctx(boss), w.run, { button: 'b_Again' });
    await svc.press(ctx(boss), w.run, { button: 'b_Back' });
    await sweep(25 * HOUR);
    expect(await look(w.deal)).toMatchObject({ status: 'done', state_name: 'Too late' });
    expect((await steps(w.deal)).at(-1)).toBe('Review/Time limit: done');
  });

  it('approvals and conditions choose the state: yes goes on, no goes where it was told', async () => {
    const sign = { id: 'ap', type: 'approval', name: 'Sign', settings: { approvers: [raj], reject_to: 'no' } };
    const big = { id: 'c', type: 'condition', name: 'Big?', settings: { conditions: [[{ field: 'value', op: 'gte', value: 1000 }]], else_to: 'yes' } };
    const states = [state('a', 'Review', { steps: [big, sign, { id: 'g', type: 'goto', name: 'On', settings: { state: 'yes' } }] }), end('yes', 'Approved'), end('no', 'Rejected')];
    const small = await begin(states);
    expect(await look(small.deal)).toMatchObject({ status: 'done', state_name: 'Approved' });
    for (const [yes, name] of [[true, 'Approved'], [false, 'Rejected']] as const) {
      const d = await deal();
      await q('UPDATE deals SET value = 5000 WHERE id = $1', [d]);
      await svc.start(ctx(boss), small.id, d);
      const [a] = await svc.myApprovals(ctx(raj));
      await svc.decide(ctx(raj), a.id, yes);
      expect(await look(d)).toMatchObject({ status: 'done', state_name: name });
    }
  });

  it('an unmet condition with nowhere to go ends the state’s blocks, not the workflow', async () => {
    const big = { id: 'c', type: 'condition', name: 'Big?', settings: { conditions: [[{ field: 'value', op: 'gte', value: 1000 }]] } };
    const w = await begin([state('a', 'Review', { steps: [big, tell('big')], buttons: [button('Finish', 'z')] }), end('z', 'End', [big, tell('big end')])]);
    expect(await look(w.deal)).toMatchObject({ status: 'active', state_name: 'Review' });
    expect(await steps(w.deal)).toEqual(['Review/Big?: done', 'Review/Tell big: skipped']);
    await svc.press(ctx(boss), w.run, { button: 'b_Finish' });
    expect((await look(w.deal)).status).toBe('done');
  });

  it('states that lead round in a circle are stopped with the reason, not left to run for ever', async () => {
    const go = (to: string) => ({ id: 'g', type: 'goto', name: 'On', settings: { state: to } });
    const w = await begin([state('a', 'A', { steps: [go('b')] }), state('b', 'B', { steps: [go('a')], buttons: [button('Out', 'z')] }), end('z', 'End')]);
    expect(await look(w.deal)).toMatchObject({ status: 'failed' });
    expect((await look(w.deal)).stop_reason).toMatch(/round in a circle/);
  });

  it('a run keeps the states it started with, and can be stopped by hand', async () => {
    const states = [state('a', 'Review', { buttons: [button('Approve', 'z')] }), end('z', 'Approved')];
    const w = await begin(states);
    await svc.update(ctx(boss), w.id, body([state('x', 'Other', { buttons: [button('Go', 'y')] }), end('y', 'New end')]));
    expect((await look(w.deal)).buttons[0].label).toBe('Approve');
    await svc.press(ctx(boss), w.run, { button: 'b_Approve' });
    expect((await look(w.deal)).state_name).toBe('Approved');
    const again = await svc.start(ctx(boss), w.id, await deal());
    await svc.stopRun(ctx(boss), again.run_id);
    expect((await q('SELECT status FROM workflow_runs WHERE id = $1', [again.run_id]))[0].status).toBe('stopped');
  });

  it('refuses states that could never work, saying which', async () => {
    const ok = state('a', 'Review', { buttons: [button('Go', 'z')] });
    const no = (states: unknown[]) => expect(svc.create(ctx(boss), body(states))).rejects;
    await no([]).toThrow(/at least one state/);
    await no([ok]).toThrow(/must go to one of the states/);
    await no([end('z', 'End')]).toThrow(/first state/);
    await no([ok, state('z', 'Stuck')]).toThrow(/“Stuck” has no way out/);
    await no([ok, state('z', 'Loop', { buttons: [button('Back', 'a')] })]).toThrow(/at least one state as final/);
    await no([ok, end('z', 'review')]).toThrow(/two states called/);
    await no([{ ...ok, buttons: [button('Self', 'a')] }, end('z', 'End')]).toThrow(/another state/);
    await no([{ ...ok, timeout: { amount: 0, unit: 'days', to: 'z' } }, end('z', 'End')]).toThrow(/time limit/);
    await no([ok, { ...end('z', 'End'), buttons: [button('Go', 'a')] }]).toThrow(/final state/);
    await no([{ ...ok, steps: [{ id: 'n', type: 'notification', name: 'Tell', settings: {} }] }, end('z', 'End')]).toThrow(/“Review”, “Tell”: choose who to tell/);
    // The same unfinished workflow can be kept turned off; and a step-by-step one has no states to go to.
    expect(await svc.create(ctx(boss), body([{ ...ok, steps: [{ id: 'n', type: 'notification', name: 'Tell', settings: {} }] }, end('z', 'End')], { enabled: false }))).toMatchObject({ enabled: false, kind: 'states' });
    await expect(svc.create(ctx(boss), { entity: 'deal', name: 'X', start_mode: 'manual', steps: [{ id: 'g', type: 'goto', name: 'On', settings: { state: 'z' } }] })).rejects.toThrow(/only works in a workflow with states/);
  });

  it('a loop works inside a state, and its own blocks are checked and cleaned like any other', async () => {
    const loop = (steps: unknown[]) => ({ id: 'l', type: 'loop', name: 'Each', settings: { source_entity: 'deal', field: 'source', value: 'fair', steps } });
    const note = { id: 'n', type: 'set_field', name: 'Note', settings: { fields: { description: 'Seen in {{record.name}}' } } };
    const ask = { id: 'k', type: 'task', name: 'Ask', settings: { title: 'Ask about {{record.name}}', responsible: [raj] } };
    const states = (steps: unknown[]) => [state('a', 'Review', { steps: [loop(steps)], buttons: [button('Go', 'z')] }), end('z', 'End', [loop([note])])];
    await expect(svc.create(ctx(boss), body(states([{ ...note, settings: { fields: { stage_id: 'x' } } }])))).rejects.toThrow('“Review”, “Each”: “Note”: “Stage” cannot be changed by this block');
    const fair = await deal();
    await q(`UPDATE deals SET source = 'fair', name = 'Fair' WHERE id = $1`, [fair]);
    const w = await begin(states([note, ask]));
    await sweep();
    const [step] = (await look(w.deal)).steps;
    expect(step).toMatchObject({ state_name: 'Review', status: 'done', message: 'Ran it on 1 record', rounds: 1 });
    expect((await svc.rounds(ctx(boss), w.run, step.id)).rounds).toMatchObject([{ id: fair, name: 'Fair', blocks: [{ said: 'Changed Description' }, { said: 'Created the task “Ask about Fair”' }] }]);
    expect((await q('SELECT description FROM deals WHERE id = $1', [fair]))[0].description).toBe('Seen in Fair');
    const copy = await svc.import(ctx(boss), JSON.parse(JSON.stringify(await svc.export(ctx(boss), w.id))));
    expect(copy.states[0].steps[0].settings.steps).toEqual([note, { ...ask, settings: { ...ask.settings, responsible: [] } }]);
  });

  it('exports and imports with its states, and a button for unknown people does not open to everyone', async () => {
    const w = await begin([state('a', 'Review', { steps: [{ id: 'ap', type: 'approval', name: 'Sign', settings: { approvers: [raj] } }], buttons: [button('Go', 'z', [raj]), button('Any', 'z')] }), end('z', 'End')]);
    const copy = await svc.import(ctx(boss), JSON.parse(JSON.stringify(await svc.export(ctx(boss), w.id))));
    expect(copy).toMatchObject({ kind: 'states', enabled: false });
    expect(copy.states[0].buttons.map((b: any) => b.who)).toEqual([['owner'], []]);
    expect(copy.states[0].steps[0].settings.approvers).toEqual([]);
  });
});
