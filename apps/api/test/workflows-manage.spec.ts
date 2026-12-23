import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { AutomationEngine } from '../src/automation/engine.js';
import { PgJobQueue } from '../src/automation/queue.js';
import { WorkflowEngine } from '../src/workflows/engine.js';
import { WorkflowsService } from '../src/workflows/workflows.service.js';

/** Managing workflows (CRM-46): building, listing, importing/exporting and running them, under the same "Manage
 * automation rules" right as the phase 7 boards, and staying inside their own tenant. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Managing workflows (CRM-46)', () => {
  let admin: Pool;
  let db: DatabaseService;
  let svc: WorkflowsService;
  let tenant: string, other: string, boss: string, member: string, otherBoss: string;
  let pipeline: string, sNew: string;
  const stamp = Date.now();
  const ctx = (userId: string, tenantId = tenant) => ({ tenantId, userId });
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  const one = async (sql: string, params: unknown[] = []) => (await q(sql, params))[0];

  const baseBody = (overrides: Record<string, unknown> = {}) => ({
    entity: 'deal',
    name: 'Deal won',
    start_mode: 'change',
    start_fields: ['status'],
    start_conditions: [[{ field: 'status', op: 'eq', value: 'won' }]],
    steps: [{ id: 's0', type: 'notification', name: 'Tell owner', settings: { to: ['owner'], text: 'Won!' } }],
    ...overrides,
  });

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 3 });
    tenant = (await one(`INSERT INTO tenants (name) VALUES ('Manage Workflows A') RETURNING id`)).id;
    other = (await one(`INSERT INTO tenants (name) VALUES ('Manage Workflows B') RETURNING id`)).id;
    [boss, member, otherBoss] = (await q(
      `INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Boss'), ($2, 'x', 'Member'), ($3, 'x', 'OtherBoss') RETURNING id`,
      ['boss', 'member', 'otherboss'].map((x) => `${x}.mwf${stamp}@example.com`)
    )).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [boss, member, otherBoss, tenant, other]);
    pipeline = (await one(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).id;
    sNew = (await one(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [pipeline])).id;
    db = new DatabaseService();
    await db.onModuleInit();
    const automation = new AutomationEngine(db, new PgJobQueue(db));
    const engine = new WorkflowEngine(db, automation, new PgJobQueue(db));
    svc = new WorkflowsService(db, engine);
  });
  afterEach(async () => {
    await q('DELETE FROM workflow_definitions WHERE tenant_id IN ($1, $2)', [tenant, other]);
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM users WHERE id IN ($1, $2, $3)', [boss, member, otherBoss]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('a plain member cannot build a workflow ("no access"), but an owner can', async () => {
    await expect(svc.create(ctx(member), baseBody())).rejects.toThrow();
    const d = await svc.create(ctx(boss), baseBody());
    expect(d).toMatchObject({ name: 'Deal won', start_mode: 'change', enabled: true });
  });

  it('updates a workflow and lists it back, scoped to its entity', async () => {
    const d = await svc.create(ctx(boss), baseBody());
    const updated = await svc.update(ctx(boss), d.id, baseBody({ name: 'Deal won (v2)', enabled: false }));
    expect(updated).toMatchObject({ name: 'Deal won (v2)', enabled: false });
    expect((await svc.list(ctx(boss), 'deal')).map((w: any) => w.id)).toContain(d.id);
    expect((await svc.list(ctx(boss), 'lead')).map((w: any) => w.id)).not.toContain(d.id);
  });

  it('rejects a condition on a field the entity does not have', async () => {
    await expect(svc.create(ctx(boss), baseBody({ start_conditions: [[{ field: 'no_such_field', op: 'eq', value: 'x' }]] }))).rejects.toThrow();
  });

  it('exports a workflow as a file, and imports it disabled with people cleared', async () => {
    const d = await svc.create(ctx(boss), baseBody({ steps: [{ id: 's0', type: 'task', name: 'Follow up', settings: { title: 'Call', responsible: [member], observers: [boss] } }] }));
    const file = await svc.export(ctx(boss), d.id);
    expect(file).toMatchObject({ format: 'crm-workflow', entity: 'deal' });

    const imported = await svc.import(ctx(otherBoss, other), file);
    expect(imported).toMatchObject({ name: 'Deal won (imported)', enabled: false, tenant_id: other });
    const step = (imported.steps as any[])[0];
    expect(step.settings.responsible).toEqual([]); // the other company's member id meant nothing here, so it was cleared
    expect(step.settings.title).toBe('Call'); // plain text survives
  });

  it('stays inside its own tenant: one company never lists or imports into another', async () => {
    const d = await svc.create(ctx(boss), baseBody());
    expect(await svc.list(ctx(otherBoss, other))).toHaveLength(0);
    await expect(svc.get(ctx(otherBoss, other), d.id)).rejects.toThrow();
  });

  it('runs a manual workflow on a record and lists the run', async () => {
    const manual = await svc.create(ctx(boss), baseBody({ start_mode: 'manual', start_fields: [], start_conditions: [] }));
    const deal = (await one(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, status) VALUES ($1, 'D', $2, $3, $4, 'open') RETURNING id`, [tenant, pipeline, sNew, boss])).id;
    const { run_id } = await svc.start(ctx(boss), manual.id, deal);
    expect(run_id).toBeTruthy();
    const runsForRecord = await svc.runsFor(ctx(boss), 'deal', deal);
    expect(runsForRecord[0]).toMatchObject({ id: run_id, workflow_name: 'Deal won' });
    const allRuns = await svc.runs(ctx(boss));
    expect(allRuns.map((r: any) => r.id)).toContain(run_id);
  });

  it('an approver decides their own approval through the service', async () => {
    const d = await svc.create(ctx(boss), baseBody({ start_mode: 'manual', start_fields: [], start_conditions: [], steps: [{ id: 's0', type: 'approval', name: 'Sign off', settings: { approvers: [member], mode: 'all' } }] }));
    const deal = (await one(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, status) VALUES ($1, 'D', $2, $3, $4, 'open') RETURNING id`, [tenant, pipeline, sNew, boss])).id;
    const { run_id } = await svc.start(ctx(boss), d.id, deal);
    const mine = await svc.myApprovals(ctx(member));
    const approval = mine.find((a: any) => a.record_id === deal);
    expect(approval).toBeTruthy();
    await svc.decide(ctx(member), approval.id, true, 'Looks fine');
    expect((await one(`SELECT status FROM workflow_runs WHERE id = $1`, [run_id])).status).toBe('done');
  });
});
