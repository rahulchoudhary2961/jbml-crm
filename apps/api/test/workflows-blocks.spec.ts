import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { AutomationEngine } from '../src/automation/engine.js';
import { PgJobQueue } from '../src/automation/queue.js';
import { WorkflowEngine } from '../src/workflows/engine.js';

/** The rest of CRM-46's blocks: condition, set_variable feeding a later block, wait, approval (all and any), a 'rule'
 * block reusing the phase 7 catalogue, and that a workflow's writes stay inside its own tenant. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Workflow engine blocks (CRM-46)', () => {
  let admin: Pool;
  let db: DatabaseService;
  let automation: AutomationEngine;
  let engine: WorkflowEngine;
  let tenant: string, other: string, owner: string, approverA: string, approverB: string;
  let pipeline: string, sNew: string, otherPipeline: string, otherStage: string;
  const stamp = Date.now();
  const sweep = (at: Date | string = new Date(), t = tenant) => engine.sweep(typeof at === 'string' ? new Date(at) : at, [t]);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 3 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    tenant = (await admin.query(`INSERT INTO tenants (name) VALUES ('Workflow Blocks A') RETURNING id`)).rows[0].id;
    other = (await admin.query(`INSERT INTO tenants (name) VALUES ('Workflow Blocks B') RETURNING id`)).rows[0].id;
    [owner, approverA, approverB] = (await admin.query(
      `INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Owner'), ($2, 'x', 'A'), ($3, 'x', 'B') RETURNING id`,
      ['owner', 'a', 'b'].map((x) => `${x}.wfb${stamp}@example.com`)
    )).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'admin'), ($2, $4, 'admin'), ($3, $4, 'admin')`, [owner, approverA, approverB, tenant]);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    sNew = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [pipeline])).rows[0].id;
    otherPipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [other])).rows[0].id;
    otherStage = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [otherPipeline])).rows[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    automation = new AutomationEngine(db, new PgJobQueue(db));
    engine = new WorkflowEngine(db, automation, new PgJobQueue(db));
  });
  afterEach(async () => {
    await admin.query('DELETE FROM workflow_definitions WHERE tenant_id IN ($1, $2)', [tenant, other]);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [owner, approverA, approverB]);
    await admin.end();
    await db.onModuleDestroy();
  });

  const deal = async (extra: Record<string, unknown> = {}, t = tenant) =>
    (await admin.query(
      `INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, status, value) VALUES ($1, $2, $3, $4, $5, 'open', $6) RETURNING id`,
      [t, extra.name ?? 'Deal', t === tenant ? pipeline : otherPipeline, t === tenant ? sNew : otherStage, owner, extra.value ?? 1000]
    )).rows[0].id as string;

  const def = async (steps: unknown[], t = tenant, startMode = 'manual') =>
    (await admin.query(
      `INSERT INTO workflow_definitions (tenant_id, entity, name, start_mode, steps, enabled) VALUES ($1, 'deal', 'W', $2, $3, true) RETURNING id`,
      [t, startMode, JSON.stringify(steps)]
    )).rows[0].id as string;

  it('a condition block stops the run when it is not met', async () => {
    const d = await deal({ value: 100 });
    const w = await def([
      { id: 's0', type: 'condition', name: 'Big deal?', settings: { conditions: [[{ field: 'value', op: 'gt', value: 100000 }]] } },
      { id: 's1', type: 'notification', name: 'Tell owner', settings: { to: ['owner'], text: 'Hello' } },
    ]);
    const id = await engine.start(tenant, w, 'deal', d, owner);
    await sweep();
    const run = (await admin.query(`SELECT status, cursor FROM workflow_runs WHERE id = $1`, [id])).rows[0];
    expect(run).toMatchObject({ status: 'done', cursor: 0 });
    const notes = (await admin.query(`SELECT 1 FROM notifications WHERE user_id = $1`, [owner])).rows;
    expect(notes).toHaveLength(0);
  });

  it('a set_variable block feeds a later task block', async () => {
    const d = await deal({ name: 'Acme Ltd' });
    const w = await def([
      { id: 's0', type: 'set_variable', name: 'Save name', settings: { key: 'who', value: '{{record.name}}' } },
      { id: 's1', type: 'task', name: 'Follow up', settings: { title: 'Call {{var.who}}', responsible: ['owner'], due_in: { amount: 1, unit: 'days' } } },
    ]);
    const id = await engine.start(tenant, w, 'deal', d, owner);
    await sweep();
    const task = (await admin.query(`SELECT title FROM tasks WHERE related_id = $1`, [d])).rows[0];
    expect(task.title).toBe('Call Acme Ltd');
    expect((await admin.query(`SELECT variables FROM workflow_runs WHERE id = $1`, [id])).rows[0].variables).toEqual({ who: 'Acme Ltd' });
  });

  it('a wait block delays the next step by the clock, not by calling it', async () => {
    const d = await deal();
    const w = await def([
      { id: 's0', type: 'wait', name: 'Wait a day', settings: { amount: 1, unit: 'days' } },
      { id: 's1', type: 'notification', name: 'Tell owner', settings: { to: ['owner'], text: 'A day has passed' } },
    ]);
    const t0 = new Date('2031-02-01T00:00:00Z');
    const id = await engine.start(tenant, w, 'deal', d, owner, t0);
    await sweep(t0);
    expect((await admin.query(`SELECT status FROM workflow_runs WHERE id = $1`, [id])).rows[0].status).toBe('active');
    await sweep(new Date('2031-02-01T12:00:00Z'));
    expect((await admin.query(`SELECT 1 FROM notifications WHERE user_id = $1`, [owner])).rows).toHaveLength(0);
    await sweep(new Date('2031-02-02T00:00:01Z'));
    expect((await admin.query(`SELECT 1 FROM notifications WHERE user_id = $1`, [owner])).rows).toHaveLength(1);
  });

  const runRow = async (id: string) => (await admin.query('SELECT status, stop_reason FROM workflow_runs WHERE id = $1', [id])).rows[0];

  it('a loop only matches on a real field of the record, never on SQL written into the setting', async () => {
    const d = await deal();
    const w = await def([{ id: 's0', type: 'loop', name: 'Each', settings: { source_entity: 'deal', field: 'name = name OR name', value: 'x', steps: [] } }]);
    const id = await engine.start(tenant, w, 'deal', d, owner);
    await sweep();
    expect(await runRow(id)).toMatchObject({ status: 'failed', stop_reason: 'Choose a field to match' });
  });

  it('a loop says how many records it did, which could not be done and why, and when there were too many', async () => {
    const d = await deal();
    const many = (source: string, n: number, who: string | null) =>
      admin.query(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, status, source) SELECT $1, 'Looped ' || i, $2, $3, $4, 'open', $5 FROM generate_series(1, $6::int) i`, [tenant, pipeline, sNew, who, source, n]);
    const loop = async (source: string) => {
      const w = await def([{ id: 's0', type: 'loop', name: 'Each', settings: { source_entity: 'deal', field: 'source', value: source, steps: [{ id: 'i0', type: 'notification', name: 'Tell', settings: { to: ['owner'], text: 'About {{record.name}}' } }] } }]);
      const id = await engine.start(tenant, w, 'deal', d, owner);
      await sweep();
      const step = (await admin.query('SELECT status, message, error FROM workflow_run_steps WHERE run_id = $1', [id])).rows[0];
      return { ...step, run: (await runRow(id)).status };
    };
    await many('few', 2, owner);
    await many('few', 1, null);
    expect(await loop('few')).toMatchObject({ status: 'done', message: 'Ran it on 2 records; 1 could not be done (Choose who to tell)', run: 'done' });
    await many('none', 2, null);
    expect(await loop('none')).toMatchObject({ status: 'failed', error: 'None of the 2 records could be done: Choose who to tell', run: 'failed' });
    await many('lots', 101, owner);
    expect(await loop('lots')).toMatchObject({ status: 'done', message: 'Ran it on 100 records; more than 100 matched, so the rest were left out' });
    expect(await loop('nobody has this')).toMatchObject({ status: 'done', message: 'Ran it on 0 records' });
    await admin.query('DELETE FROM notifications WHERE tenant_id = $1', [tenant]);
  });

  it('{{today}} is the date in India, not in London', async () => {
    const w = await def([{ id: 's0', type: 'set_variable', name: 'Day', settings: { key: 'day', value: '{{today}}' } }]);
    // 01:30 at night on 2 February in India.
    const id = await engine.start(tenant, w, 'deal', await deal(), owner, new Date('2031-02-01T20:00:00Z'));
    expect((await admin.query('SELECT variables FROM workflow_runs WHERE id = $1', [id])).rows[0].variables).toEqual({ day: '2031-02-02' });
  });

  it('a block that was running when the server stopped ends the run instead of leaving it waiting for ever', async () => {
    const d = await deal();
    const w = await def([{ id: 's0', type: 'notification', name: 'Tell', settings: { to: ['owner'], text: 'Hi' } }]);
    const id = await engine.start(tenant, w, 'deal', d, owner);
    await admin.query(`UPDATE workflow_run_steps SET status = 'running' WHERE run_id = $1`, [id]);
    await sweep();
    expect(await runRow(id)).toMatchObject({ status: 'failed' });
  });

  it('an approval with nobody to approve ends the run', async () => {
    const d = await deal();
    const w = await def([{ id: 's0', type: 'approval', name: 'Sign off', settings: { approvers: [] } }]);
    const id = await engine.start(tenant, w, 'deal', d, owner);
    expect(await runRow(id)).toMatchObject({ status: 'failed', stop_reason: 'Nobody was chosen to approve' });
  });

  it('an "all" approval needs every approver, and a rejection stops the run', async () => {
    const d = await deal();
    const w = await def([{ id: 's0', type: 'approval', name: 'Sign off', settings: { approvers: [approverA, approverB], mode: 'all' } }]);
    const id = await engine.start(tenant, w, 'deal', d, owner);
    await sweep();
    const approvals = (await admin.query(`SELECT a.id, a.approver_id FROM workflow_approvals a JOIN workflow_run_steps s ON s.id = a.run_step_id WHERE s.run_id = $1`, [id])).rows;
    expect(approvals).toHaveLength(2);
    const mine = (a: string) => approvals.find((x) => x.approver_id === a)!.id as string;
    await engine.decide(tenant, mine(approverA), approverA, true, null);
    expect((await admin.query(`SELECT status FROM workflow_runs WHERE id = $1`, [id])).rows[0].status).toBe('active');
    await engine.decide(tenant, mine(approverB), approverB, false, 'No');
    expect((await admin.query(`SELECT status, stop_reason FROM workflow_runs WHERE id = $1`, [id])).rows[0]).toMatchObject({ status: 'stopped', stop_reason: 'Rejected' });
  });

  const approvalsOf = async (run: string) =>
    (await admin.query(`SELECT a.id, a.approver_id, a.status, t.status AS task FROM workflow_approvals a JOIN workflow_run_steps s ON s.id = a.run_step_id LEFT JOIN tasks t ON t.id = a.task_id WHERE s.run_id = $1 ORDER BY a.sequence`, [run])).rows;
  const signOff = (mode: string, approvers = [approverA, approverB]) => def([{ id: 's0', type: 'approval', name: 'Sign off', settings: { approvers, mode } }]);

  it('an approval "in turn" asks the next person only after the one before says yes', async () => {
    const run = await engine.start(tenant, await signOff('turn'), 'deal', await deal(), owner);
    let [a, b] = await approvalsOf(run);
    expect([a.approver_id, b.approver_id]).toEqual([approverA, approverB]);
    expect([a.task, b.task]).toEqual(['new', null]);
    await expect(engine.decide(tenant, b.id, approverB, true, null)).rejects.toThrow(/not your turn/);
    await engine.decide(tenant, a.id, approverA, true, null);
    [a, b] = await approvalsOf(run);
    expect([a.task, b.task]).toEqual(['done', 'new']);
    expect(await runRow(run)).toMatchObject({ status: 'active' });
    await engine.decide(tenant, b.id, approverB, true, null);
    expect(await runRow(run)).toMatchObject({ status: 'done' });
  });

  it('a rejection "in turn" stops the run without asking the next person', async () => {
    const run = await engine.start(tenant, await signOff('turn'), 'deal', await deal(), owner);
    const [a, b] = await approvalsOf(run);
    await engine.decide(tenant, a.id, approverA, false, 'No');
    expect(await runRow(run)).toMatchObject({ status: 'stopped', stop_reason: 'Rejected' });
    expect((await approvalsOf(run))[1].task).toBeNull();
    await expect(engine.decide(tenant, b.id, approverB, true, null)).rejects.toThrow(/nothing of yours/);
  });

  it('"in turn" ends with a reason when the next approver has left the company', async () => {
    const run = await engine.start(tenant, await signOff('turn'), 'deal', await deal(), owner);
    const [a] = await approvalsOf(run);
    await admin.query(`UPDATE memberships SET status = 'deactivated' WHERE user_id = $1 AND tenant_id = $2`, [approverB, tenant]);
    try {
      await engine.decide(tenant, a.id, approverA, true, null);
      expect(await runRow(run)).toMatchObject({ status: 'failed', stop_reason: expect.stringMatching(/no longer an active member/) });
      // "Any one" goes on without them.
      const any = await engine.start(tenant, await signOff('any'), 'deal', await deal(), owner);
      expect((await approvalsOf(any)).map((x) => x.approver_id)).toEqual([approverA]);
    } finally {
      await admin.query(`UPDATE memberships SET status = 'active' WHERE user_id = $1 AND tenant_id = $2`, [approverB, tenant]);
    }
  });

  it('closes everyone else’s task once one "any" approver decides', async () => {
    const run = await engine.start(tenant, await signOff('any'), 'deal', await deal(), owner);
    const [a] = await approvalsOf(run);
    await engine.decide(tenant, a.id, approverA, true, null);
    expect((await approvalsOf(run)).map((x) => x.task)).toEqual(['done', 'done']);
  });

  it('an "any" approval finishes as soon as one approver says yes', async () => {
    const d = await deal();
    const w = await def([
      { id: 's0', type: 'approval', name: 'Sign off', settings: { approvers: [approverA, approverB], mode: 'any' } },
      { id: 's1', type: 'notification', name: 'Tell owner', settings: { to: ['owner'], text: 'Approved' } },
    ]);
    const id = await engine.start(tenant, w, 'deal', d, owner);
    await sweep();
    const approvals = (await admin.query(`SELECT a.id, a.approver_id FROM workflow_approvals a JOIN workflow_run_steps s ON s.id = a.run_step_id WHERE s.run_id = $1`, [id])).rows;
    await engine.decide(tenant, approvals.find((x) => x.approver_id === approverA)!.id, approverA, true, null);
    await sweep();
    expect((await admin.query(`SELECT status FROM workflow_runs WHERE id = $1`, [id])).rows[0].status).toBe('done');
  });

  it("a 'rule' block runs a phase 7 automation rule (notify) by type", async () => {
    const d = await deal();
    const w = await def([{ id: 's0', type: 'rule', name: 'Notify', settings: { rule_type: 'notify', settings: { to: ['owner'], text: 'From the catalogue' } } }]);
    const id = await engine.start(tenant, w, 'deal', d, owner);
    await sweep();
    expect((await admin.query(`SELECT status FROM workflow_run_steps WHERE run_id = $1`, [id])).rows[0].status).toBe('done');
    expect((await admin.query(`SELECT title FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, [owner])).rows[0].title).toBe('From the catalogue');
  });

  it('stays inside its own tenant: a definition and a run in one company are invisible from another, under RLS', async () => {
    const d = await deal({}, other);
    const w = await def([{ id: 's0', type: 'notification', name: 'x', settings: { to: ['owner'], text: 'hi' } }], other);
    const runId = await engine.start(other, w, 'deal', d, owner);
    // owner is a member of `tenant` only (not `other`): a plain session scoped to `tenant` must see neither row.
    const defSeen = await db.query(`SELECT 1 FROM workflow_definitions WHERE id = $1`, [w], { tenantId: tenant, userId: owner });
    const runSeen = await db.query(`SELECT 1 FROM workflow_runs WHERE id = $1`, [runId], { tenantId: tenant, userId: owner });
    expect(defSeen.rows).toHaveLength(0);
    expect(runSeen.rows).toHaveLength(0);
    // The same queries, scoped to `other`, do see them.
    expect((await db.query(`SELECT 1 FROM workflow_definitions WHERE id = $1`, [w], { tenantId: other, userId: owner })).rows).toHaveLength(1);
  });
});
