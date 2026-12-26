import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { AutomationEngine } from '../src/automation/engine.js';
import { AutomationService, STAGE_LIMIT } from '../src/automation/automation.service.js';
import { PgJobQueue } from '../src/automation/queue.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * Managing automation (CRM-44): saving a board, rights, limits, moving and copying with undo, a record's Automation tab with failures
 * and their reasons, stopping a record's rules, working hours, and test mode that changes nothing.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Automation management', () => {
  let admin: Pool;
  let db: DatabaseService;
  let engine: AutomationEngine;
  let svc: AutomationService;
  let tenant: string, other: string, ann: string, mia: string, zed: string;
  let p1: string, s1: string, s2: string, p2: string, t1: string;
  const stamp = Date.now();
  const as = <T>(user: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId: user }, fn);
  const ctx = (user: string, t = tenant) => ({ tenantId: t, userId: user });
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  const one = async (sql: string, params: unknown[] = []) => (await q(sql, params))[0];
  const sweep = (at = new Date()) => engine.sweep(at, [tenant]);
  const item = (more: Record<string, unknown> = {}) => ({ stage: s1, kind: 'rule', type: 'comment', name: 'Say hello', settings: { text: 'Hello' }, timing: { kind: 'now' }, conditions: [], ...more });
  const deal = async (owner = mia, stage = s1) =>
    (await one(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, status, visible_to_all) VALUES ($1, 'Sample', $2, $3, $4, 'open', false) RETURNING id`, [tenant, p1, stage, owner])).id as string;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 3 });
    tenant = (await one(`INSERT INTO tenants (name) VALUES ('Manage Co') RETURNING id`)).id;
    other = (await one(`INSERT INTO tenants (name) VALUES ('Other Co') RETURNING id`)).id;
    [ann, mia, zed] = (await q(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Ann'), ($2, 'x', 'Mia'), ($3, 'x', 'Zed') RETURNING id`, ['ann', 'mia', 'zed'].map((x) => `${x}.mng${stamp}@example.com`))).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, mia, zed, tenant, other]);
    p1 = (await one(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).id;
    [s1, s2] = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Next', 2, 30, '[]') RETURNING id`, [p1])).map((r) => r.id);
    p2 = (await one(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Service', false) RETURNING id`, [tenant])).id;
    t1 = (await one(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'Intake', 1, 10, '[]') RETURNING id`, [p2])).id;
    db = new DatabaseService();
    await db.onModuleInit();
    engine = new AutomationEngine(db, new PgJobQueue(db));
    svc = new AutomationService(db, engine);
  });
  afterEach(async () => {
    await q('DELETE FROM automation_rules WHERE tenant_id IN ($1, $2)', [tenant, other]);
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, mia, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('saves a board: stages in order with won and lost, the rules, timing and conditions described', async () => {
    const b = await as(ann, () => svc.save(ctx(ann), { entity: 'deal', pipeline_id: p1, items: [
      item({ name: 'Close reminder', timing: { kind: 'date', field: 'expected_close_date', amount: 1, unit: 'days', direction: 'before', at: '10:00' }, conditions: [[{ field: 'value', op: 'gte', value: 100000 }]] }),
      item({ name: 'Then', with_previous: true }),
      { stage: s2, kind: 'trigger', type: 'owner_changed', name: 'New owner', settings: {} },
    ] }));
    expect(b.stages.map((s: any) => s.name)).toEqual(['New', 'Next', 'Deal won', 'Deal lost']);
    expect(b.items.map((i: any) => [i.name, i.position, i.with_previous])).toEqual([['New owner', 0, false], ['Close reminder', 0, false], ['Then', 1, true]]);
    expect(b.items[1]).toMatchObject({ timing_text: '1 day before the close date at 10:00', conditions_text: 'deal value is at least ₹1,000' });
    expect(b).toMatchObject({ can_edit: true, can_test: true });
    // Saving again without one deletes it, and keeps the other's id.
    const keep = b.items[1].id;
    const again = await as(ann, () => svc.save(ctx(ann), { entity: 'deal', pipeline_id: p1, items: [{ ...b.items[1] }] }));
    expect(again.items.map((i: any) => i.id)).toEqual([keep]);
  });

  it('refuses rules that need a provider, are coming later, or do not fit', async () => {
    const save = (it: Record<string, unknown>, entity = 'deal') => as(ann, () => svc.save(ctx(ann), { entity, pipeline_id: p1, items: [item(it)] }));
    await expect(save({ type: 'send_email' })).rejects.toThrow(/needs a provider/);
    // Custom record types (CRM-47) are wired in now: "coming" rules are ready, but still need their own settings filled.
    await expect(save({ type: 'spa_create', settings: {} })).rejects.toThrow(/fill in “Record type”/);
    await expect(save({ type: 'feed_post' })).rejects.toThrow(/no feed yet/);
    await expect(save({ type: 'change_pipeline', settings: { pipeline_id: p2 } }, 'lead')).rejects.toThrow();
    await expect(save({ type: 'create_contact_for_lead' })).rejects.toThrow(/not available for deals/);
    await expect(save({ timing: { kind: 'delay', amount: 5, unit: 'minutes' } })).rejects.toThrow(/at least 10 minutes/);
    await expect(save({ conditions: [[{ field: '$time', op: 'between', value: '22:00', value2: '02:00' }]] })).rejects.toThrow(/within one day/);
    await expect(save({ type: 'notify', settings: { text: 'x' } })).rejects.toThrow(/fill in “To”/);
    await expect(save({ stage: t1 })).rejects.toThrow(/stage no longer exists/);
    await expect(save({ type: 'pause', settings: {} })).rejects.toThrow(/how long to pause/);
  });

  it('a stage holds a limited number of rules (limit reached)', async () => {
    const items = Array.from({ length: STAGE_LIMIT + 1 }, (_, i) => item({ name: `R${i}` }));
    await expect(as(ann, () => svc.save(ctx(ann), { entity: 'deal', pipeline_id: p1, items }))).rejects.toMatchObject({ status: 402 });
  });

  it('only people with the automation right change rules; others can still look', async () => {
    await expect(as(mia, () => svc.save(ctx(mia), { entity: 'deal', pipeline_id: p1, items: [item()] }))).rejects.toThrow(/permission to manage automation rules/);
    const b = await as(mia, () => svc.board(ctx(mia), 'deal', p1));
    expect(b.can_edit).toBe(false);
    // The database refuses too.
    await expect(db.query(`INSERT INTO automation_rules (tenant_id, entity, pipeline_id, stage, kind, type, name) VALUES ($1, 'deal', $2, $3, 'rule', 'comment', 'x')`, [tenant, p1, s1], ctx(mia))).rejects.toThrow(/row-level security/);
  });

  it('moves and copies rules to a stage of another pipeline, with undo', async () => {
    const b = await as(ann, () => svc.save(ctx(ann), { entity: 'deal', pipeline_id: p1, items: [item({ name: 'One' }), item({ name: 'Two' })] }));
    const ids = b.items.map((i: any) => i.id);
    const moved = await as(ann, () => svc.transfer(ctx(ann), { entity: 'deal', ids, mode: 'move', to_pipeline_id: p2, to_stage: t1 }));
    expect((await as(ann, () => svc.board(ctx(ann), 'deal', p2))).items.map((i: any) => i.name)).toEqual(['One', 'Two']);
    await as(ann, () => svc.undoTransfer(ctx(ann), { undo: moved.undo }));
    expect((await as(ann, () => svc.board(ctx(ann), 'deal', p1))).items.map((i: any) => i.name)).toEqual(['One', 'Two']);
    const copied = await as(ann, () => svc.transfer(ctx(ann), { entity: 'deal', ids: [ids[0]], mode: 'copy', to_pipeline_id: p1, to_stage: s2 }));
    expect((await as(ann, () => svc.board(ctx(ann), 'deal', p1))).items).toHaveLength(3);
    await as(ann, () => svc.undoTransfer(ctx(ann), { undo: copied.undo }));
    expect((await as(ann, () => svc.board(ctx(ann), 'deal', p1))).items).toHaveLength(2);
    await expect(as(mia, () => svc.transfer(ctx(mia), { entity: 'deal', ids, mode: 'move', to_pipeline_id: p2, to_stage: t1 }))).rejects.toThrow(/permission/);
  });

  it("a record's Automation tab: done, failed with the reason, waiting with when, not run; and stop", async () => {
    await as(ann, () => svc.save(ctx(ann), { entity: 'deal', pipeline_id: p1, items: [
      item({ name: 'Works' }),
      item({ name: 'Breaks', type: 'change_stage', settings: { stage: t1 } }),
      item({ name: 'Later', timing: { kind: 'delay', amount: 2, unit: 'hours' } }),
      item({ name: 'Last' }),
    ] }));
    const d = await deal();
    await sweep();
    const tab = await as(mia, () => svc.forRecord(ctx(mia), 'deal', d));
    const steps = tab.runs[0].steps;
    expect(steps.map((s: any) => [s.rule_name, s.status])).toEqual([['Works', 'done'], ['Breaks', 'failed'], ['Later', 'waiting'], ['Last', 'pending']]);
    expect(steps[1].error).toBe('That stage no longer exists');
    expect(steps[2].run_at).toBeTruthy();
    expect(tab).toMatchObject({ stage_name: 'New', can_stop: true });
    // Someone who cannot see the deal sees nothing of it.
    await expect(as(zed, () => svc.forRecord(ctx(zed, other), 'deal', d), other)).rejects.toThrow('Record not found');
    const stopped = await as(mia, () => svc.stop(ctx(mia), 'deal', d));
    expect(stopped.runs[0]).toMatchObject({ status: 'stopped', stop_reason: 'Stopped by Mia' });
    expect(stopped.runs[0].steps.map((s: any) => s.status)).toEqual(['done', 'failed', 'stopped', 'stopped']);
    await sweep(new Date(Date.now() + 3 * 3600_000));
    expect(await q(`SELECT 1 FROM deal_activities WHERE deal_id = $1 AND activity_type = 'note'`, [d])).toHaveLength(1);
  });

  it('working hours and days off need the CRM settings right', async () => {
    const saved = await as(ann, () => svc.saveWorkSchedule(ctx(ann), { days: [1, 2, 3, 4, 5], start: '09:30', end: '18:30', days_off: [{ day: '2027-01-26', name: 'Republic Day' }] }));
    expect(saved).toMatchObject({ days: [1, 2, 3, 4, 5], start: '09:30', end: '18:30', days_off: [{ day: '2027-01-26', name: 'Republic Day' }], can_edit: true });
    await expect(as(mia, () => svc.saveWorkSchedule(ctx(mia), { days: [1], start: '09:00', end: '10:00' }))).rejects.toThrow(/permission/);
    await expect(as(ann, () => svc.saveWorkSchedule(ctx(ann), { days: [1], start: '18:00', end: '09:00' }))).rejects.toThrow(/end after it starts/);
    expect((await as(mia, () => svc.workSchedule(ctx(mia)))).can_edit).toBe(false);
  });

  it('test mode runs the rules on a sample deal, logs each step, and changes nothing', async () => {
    await as(ann, () => svc.save(ctx(ann), { entity: 'deal', pipeline_id: p1, items: [
      item({ name: 'Plan a call', type: 'plan_activity', settings: { kind: 'call', subject: 'Call' } }),
      item({ name: 'Move on', type: 'change_stage', settings: { stage: s2 }, timing: { kind: 'delay', amount: 1, unit: 'days' } }),
      item({ stage: s2, name: 'Tell Ann', type: 'notify', settings: { to: [ann], text: 'Moved' } }),
    ] }));
    const d = await deal();
    const before = await one(`SELECT stage_id, updated_at FROM deals WHERE id = $1`, [d]);
    const out = await as(ann, () => svc.test(ctx(ann), { deal_id: d }));
    expect(out.steps.map((s: any) => [s.status, s.text])).toEqual([
      ['stage', 'The deal enters “New”'],
      ['would_run', 'Would plan a call “Call”'],
      ['would_run', 'Would move it to “Next”'],
      ['stage', 'The deal enters “Next”'],
      ['would_run', 'Would tell 1 person: “Moved”'],
    ]);
    expect(out.steps[2].when).toMatch(/IST$/);
    expect(await one(`SELECT stage_id, updated_at FROM deals WHERE id = $1`, [d])).toEqual(before);
    expect(await q(`SELECT 1 FROM crm_activities WHERE deal_id = $1`, [d])).toHaveLength(0);
    await expect(as(mia, () => svc.test(ctx(mia), { deal_id: d }))).rejects.toThrow(/permission to use test mode/);
  });
});
