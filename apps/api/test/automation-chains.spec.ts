import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { AutomationEngine } from '../src/automation/engine.js';
import { PgJobQueue } from '../src/automation/queue.js';
import { DealsService } from '../src/deals/deals.service.js';
import { WorkflowEngine } from '../src/workflows/engine.js';
import { WorkflowsService } from '../src/workflows/workflows.service.js';

/**
 * Rules and workflows that would set each other off for ever (CRM-44, CRM-46). In one go, none is started again by its own doing; after a
 * wait of a minute or more, or a person's decision, it may be, so "copy this deal every month" still works.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Rules and workflows that lead back to themselves', () => {
  let admin: Pool, db: DatabaseService, engine: AutomationEngine, svc: WorkflowsService, deals: DealsService;
  let tenant: string, ann: string, pipeline: string, s1: string, s2: string;
  const stamp = Date.now();
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  const ctx = () => ({ tenantId: tenant, userId: ann });
  /** Three sweeps: enough for anything that means to go on to show it. */
  const settle = async () => { for (let i = 0; i < 3; i++) await engine.sweep(new Date(), [tenant]); };
  /** Whatever waits for a later time is due now, as if that time had come. */
  const skipAhead = async () => { await q(`UPDATE crm_jobs SET run_at = '-infinity' WHERE tenant_id = $1 AND status = 'queued'`, [tenant]); await settle(); };
  const rule = async (type: string, settings: Record<string, unknown>, more: { stage?: string; kind?: string; position?: number; timing?: unknown; with_previous?: boolean } = {}) =>
    (await q(`INSERT INTO automation_rules (tenant_id, entity, pipeline_id, stage, kind, type, name, position, with_previous, settings, timing) VALUES ($1, 'deal', $2, $3, $4, $5, $5, $6, $7, $8, $9) RETURNING id`,
      [tenant, pipeline, more.stage ?? s1, more.kind ?? 'rule', type, more.position ?? 0, more.with_previous ?? false, JSON.stringify(settings), JSON.stringify(more.timing ?? { kind: 'now' })]))[0].id as string;
  /** A deal added by a person, the way the screen does it. */
  const deal = async (name = 'By hand') => (await deals.createDeal(ctx(), { name, pipeline_id: pipeline, stage_id: s1 })).id as string;
  /** Every deal there is, by name: a test database's clock can step back, so the order they were made in is not certain. */
  const names = async () => (await q('SELECT name FROM deals WHERE tenant_id = $1 ORDER BY name COLLATE "C"', [tenant])).map((d) => d.name);
  const workflow = (body: Record<string, unknown>) => svc.create(ctx(), { entity: 'deal', name: 'W', start_mode: 'change', ...body });
  const block = (type: string, settings: Record<string, unknown>) => ({ id: `s${Math.random()}`, type, name: type, settings });
  /** What the rules of a deal's stages did, oldest first. */
  const did = async (dealId: string) => (await q(`SELECT rule_type AS type, status, message FROM automation_steps WHERE record_id = $1 AND status IN ('done', 'skipped', 'failed') ORDER BY started_at, finished_at, id`, [dealId]));
  const field = async (dealId: string, name: string) => (await q(`SELECT ${name} AS v FROM deals WHERE id = $1`, [dealId]))[0].v;
  const runs = async (workflowId: string) => (await q('SELECT count(*)::int AS n FROM workflow_runs WHERE workflow_id = $1', [workflowId]))[0].n;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    tenant = (await q(`INSERT INTO tenants (name) VALUES ('Chains') RETURNING id`))[0].id;
    ann = (await q(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Ann') RETURNING id`, [`ann.chain${stamp}@example.com`]))[0].id;
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, 'owner')`, [ann, tenant]);
    pipeline = (await q(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant]))[0].id;
    [s1, s2] = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Next', 2, 30, '[]') RETURNING id`, [pipeline])).map((r) => r.id);
    db = new DatabaseService();
    await db.onModuleInit();
    engine = new AutomationEngine(db, new PgJobQueue(db));
    svc = new WorkflowsService(db, new WorkflowEngine(db, engine, new PgJobQueue(db)));
    deals = engine.exec.deals;
  });
  afterEach(async () => {
    for (const t of ['automation_rules', 'automation_runs', 'workflow_definitions', 'workflow_runs', 'crm_jobs', 'deals']) await q(`DELETE FROM ${t} WHERE tenant_id = $1`, [tenant]);
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id = $1', [tenant]);
    await q('DELETE FROM users WHERE id = $1', [ann]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('a rule that copies a deal into its own stage makes one copy, not copies of the copies', async () => {
    await rule('copy_deal', { name: 'The copy' });
    await deal();
    await settle();
    expect(await names()).toEqual(['By hand', 'The copy']);
  });

  it('two rules that both add deals to their own stage stop as well', async () => {
    await rule('create_item', { entity: 'deal', name: 'One' }, { position: 0 });
    await rule('create_item', { entity: 'deal', name: 'Two' }, { position: 1 });
    await deal();
    await settle();
    // By hand sets off One and Two; each of those sets off the other rule once, and there it ends.
    expect(await names()).toEqual(['By hand', 'One', 'One', 'Two', 'Two']);
  });

  it('two stages that send a deal back to each other stop after one round, and the history says why', async () => {
    await rule('change_stage', { stage: s2 });
    await rule('change_stage', { stage: s1 }, { stage: s2 });
    const d = await deal();
    await settle();
    expect(await field(d, 'stage_id')).toBe(s1);
    const steps = await did(d);
    expect(steps.map((s) => s.status).sort()).toEqual(['done', 'done', 'skipped']);
    expect(steps.find((s) => s.status === 'skipped').message).toBe('Not run again: this rule led here itself, and would have gone on for ever');
  });

  it('what a person does starts the rules again, however often', async () => {
    await rule('modify_item', { fields: { source: '{{record.source}}+' } });
    const d = await deal();
    await settle();
    for (const stage of [s2, s1, s2, s1]) { await deals.updateDeal(ctx(), d, { stage_id: stage }); await settle(); }
    expect((await did(d)).map((s) => s.status)).toEqual(['done', 'done', 'done']);
  });

  it('"copy this deal after a day" goes on, one copy a day', async () => {
    await rule('copy_deal', { name: 'Next' }, { timing: { kind: 'delay', amount: 1, unit: 'days' } });
    await deal();
    await settle();
    expect(await names()).toEqual(['By hand']);
    await skipAhead();
    expect(await names()).toEqual(['By hand', 'Next']);
    await skipAhead();
    expect(await names()).toEqual(['By hand', 'Next', 'Next']);
  });

  it('"copy on the close date" makes one copy, although the copy’s date has come too', async () => {
    await rule('copy_deal', { name: 'The copy' }, { timing: { kind: 'date', field: 'expected_close_date', amount: 0, unit: 'days', direction: 'after', at: '10:00' } });
    const d = await deal();
    await q(`UPDATE deals SET expected_close_date = current_date + 5 WHERE id = $1`, [d]);
    await settle();
    expect(await names()).toEqual(['By hand']);
    // The day comes.
    await q(`UPDATE deals SET expected_close_date = current_date - 1 WHERE id = $1`, [d]);
    await skipAhead();
    expect(await names()).toEqual(['By hand', 'The copy']);
  });

  it('a trigger and a rule that move a deal back and forth stop', async () => {
    // Entering New changes the source; that change moves it on to Next, whose rule sends it back to New.
    await rule('modify_item', { fields: { source: '{{record.source}}+' } });
    await rule('field_changed', { fields: ['source'] }, { kind: 'trigger', stage: s2 });
    await rule('change_stage', { stage: s1 }, { stage: s2 });
    const d = await deal();
    await settle();
    expect((await did(d)).filter((s) => s.type === 'modify_item').map((s) => s.status)).toEqual(['done', 'skipped']);
    expect(await field(d, 'stage_id')).toBe(s1);
  });

  it('a workflow is not started by its own changes to the record, not even after a wait', async () => {
    const at_once = await workflow({ steps: [block('set_field', { fields: { description: '{{record.description}}+' } })] });
    const waiting = await workflow({ start_fields: ['source'], steps: [block('wait', { amount: 1, unit: 'days' }), block('set_field', { fields: { source: '{{record.source}}+' } })] });
    const d = await deal();
    await deals.updateDeal(ctx(), d, { source: 'Website' });
    await settle();
    expect([await runs(at_once.id), await runs(waiting.id)]).toEqual([1, 1]);
    await skipAhead();
    await skipAhead();
    // The other one hears the change the waiting one made a day later: that is news to it. Its own it never hears.
    expect([await runs(at_once.id), await runs(waiting.id)]).toEqual([2, 1]);
    expect(await field(d, 'source')).toBe('Website+');
  });

  it('two workflows that answer each other’s changes stop after one round', async () => {
    const a = await workflow({ start_fields: ['source'], steps: [block('set_field', { fields: { description: '{{record.description}}a' } })] });
    const b = await workflow({ start_fields: ['description'], steps: [block('set_field', { fields: { source: '{{record.source}}b' } })] });
    const d = await deal();
    await deals.updateDeal(ctx(), d, { source: 'Website' });
    await settle();
    expect([await runs(a.id), await runs(b.id)]).toEqual([1, 1]);
    expect([await field(d, 'source'), await field(d, 'description')]).toEqual(['Websiteb', 'a']);
  });

  it('a workflow and a rule that move a deal back and forth stop', async () => {
    const w = await workflow({ start_fields: ['stage_id'], steps: [block('rule', { rule_type: 'change_stage', settings: { stage: s2 } })] });
    await rule('change_stage', { stage: s1 }, { stage: s2 });
    const d = await deal();
    await settle();
    await deals.updateDeal(ctx(), d, { stage_id: s2 });
    await settle();
    expect(await runs(w.id)).toBeLessThanOrEqual(2);
    const steps = await did(d);
    expect(steps.length).toBeLessThanOrEqual(3);
    // Nothing is left to do: the next sweeps change nothing.
    await skipAhead();
    expect(await did(d)).toHaveLength(steps.length);
  });

  it('a workflow on new deals that adds a deal runs once; after a wait or a person’s decision the new deal gets its own run', async () => {
    const add = block('rule', { rule_type: 'create_item', settings: { entity: 'deal', name: 'Added' } });
    const w = await workflow({ start_mode: 'create', steps: [add] });
    await deal();
    await settle();
    expect(await names()).toEqual(['Added', 'By hand']);
    expect(await runs(w.id)).toBe(1);

    await svc.update(ctx(), w.id, { entity: 'deal', name: 'W', start_mode: 'create', enabled: true, steps: [block('wait', { amount: 1, unit: 'days' }), add] });
    await deal('Again');
    await settle();
    await skipAhead();
    expect(await names()).toEqual(['Added', 'Added', 'Again', 'By hand']);
    // The first run, the one of "Again", and the one that now waits on the deal it added.
    expect(await runs(w.id)).toBe(3);

    await q('DELETE FROM workflow_runs WHERE tenant_id = $1', [tenant]);
    await svc.update(ctx(), w.id, { entity: 'deal', name: 'W', start_mode: 'create', enabled: true, steps: [block('approval', { approvers: [ann], mode: 'any' }), add] });
    await deal('Ask');
    await settle();
    const [ask] = await svc.myApprovals(ctx());
    await svc.decide(ctx(), ask.id, true);
    await settle();
    expect(await names()).toEqual(['Added', 'Added', 'Added', 'Again', 'Ask', 'By hand']);
    expect(await runs(w.id)).toBe(2);
  });
});
