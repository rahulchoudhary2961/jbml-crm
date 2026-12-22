import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { AutomationEngine } from '../src/automation/engine.js';
import { PgJobQueue } from '../src/automation/queue.js';
import { WorkflowEngine } from '../src/workflows/engine.js';

/**
 * The workflow run engine (CRM-46): starting a run on "change", acting blocks, and the izaaptech/CRM-PLAN example —
 * when a deal is won, the closer (who marked it won, not necessarily its owner) gets "Prepare documents" due in 2 days,
 * with Accounts as an observer who can see the task without any access to the deal itself.
 *
 * Sweeps take "now" and the tenant, exactly as the automation engine's tests do, so a running API's own 15s timer
 * never touches these rows; tests stay off it by filtering to their own tenant.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Workflow engine (CRM-46)', () => {
  let admin: Pool;
  let db: DatabaseService;
  let automation: AutomationEngine;
  let engine: WorkflowEngine;
  let tenant: string, owner: string, closer: string, accounts: string;
  let pipeline: string, sNew: string;
  const stamp = Date.now();
  const sweep = (at: Date | string = new Date()) => engine.sweep(typeof at === 'string' ? new Date(at) : at, [tenant]);

  const wonBy = async (dealId: string, actorId: string) => {
    const c = await admin.connect();
    try {
      await c.query(`SELECT set_config('app.user_id', $1, false)`, [actorId]);
      await c.query(`UPDATE deals SET status = 'won' WHERE id = $1`, [dealId]);
    } finally {
      await c.query(`SELECT set_config('app.user_id', '', false)`);
      c.release();
    }
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 3 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    tenant = (await admin.query(`INSERT INTO tenants (name) VALUES ('Workflow Co') RETURNING id`)).rows[0].id;
    [owner, closer, accounts] = (await admin.query(
      `INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Owner'), ($2, 'x', 'Closer'), ($3, 'x', 'Accounts') RETURNING id`,
      ['owner', 'closer', 'accounts'].map((x) => `${x}.wf${stamp}@example.com`)
    )).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'admin'), ($2, $4, 'admin'), ($3, $4, 'admin')`, [owner, closer, accounts, tenant]);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    sNew = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [pipeline])).rows[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    automation = new AutomationEngine(db, new PgJobQueue(db));
    engine = new WorkflowEngine(db, automation, new PgJobQueue(db));
  });
  afterEach(async () => {
    await admin.query('DELETE FROM workflow_definitions WHERE tenant_id = $1', [tenant]);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id = $1', [tenant]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [owner, closer, accounts]);
    await admin.end();
    await db.onModuleDestroy();
  });

  const deal = async () =>
    (await admin.query(
      `INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, status) VALUES ($1, 'Acme renewal', $2, $3, $4, 'open') RETURNING id`,
      [tenant, pipeline, sNew, owner]
    )).rows[0].id as string;

  const wonWorkflow = async () =>
    (await admin.query(
      `INSERT INTO workflow_definitions (tenant_id, entity, name, start_mode, start_fields, start_conditions, steps, enabled)
       VALUES ($1, 'deal', 'Deal won', 'change', '{status}', $2, $3, true) RETURNING id`,
      [
        tenant,
        JSON.stringify([[{ field: 'status', op: 'eq', value: 'won' }]]),
        JSON.stringify([
          {
            id: 's0', type: 'task', name: 'Prepare documents',
            settings: { title: 'Prepare documents', responsible: ['actor'], observers: [accounts], due_in: { amount: 2, unit: 'days' } },
          },
        ]),
      ]
    )).rows[0].id as string;

  const tasksFor = async (dealId: string) =>
    (await admin.query(`SELECT * FROM tasks WHERE related_type = 'deal' AND related_id = $1`, [dealId])).rows;

  it('gives the closer a "Prepare documents" task due in 2 days, with Accounts as observer', async () => {
    await wonWorkflow();
    const d = await deal();
    const t0 = new Date('2031-01-01T00:00:00Z');

    await wonBy(d, closer);
    await sweep(t0);

    const tasks = await tasksFor(d);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ title: 'Prepare documents', responsible_id: closer, deadline: new Date('2031-01-03T00:00:00Z') });

    const watchers = (await admin.query(`SELECT user_id, role FROM task_participants WHERE task_id = $1`, [tasks[0].id])).rows;
    expect(watchers).toEqual([{ user_id: accounts, role: 'watcher' }]);

    // Accounts sees the task under their own session, with no access to the deal at all.
    const seen = await db.query(`SELECT id FROM tasks WHERE id = $1`, [tasks[0].id], { tenantId: tenant, userId: accounts });
    expect(seen.rows).toHaveLength(1);

    const run = (await admin.query(`SELECT status, cursor FROM workflow_runs WHERE record_id = $1`, [d])).rows[0];
    expect(run).toMatchObject({ status: 'done', cursor: 1 });
  });

  it('does not start a second run, or a second task, when the won deal is edited again', async () => {
    await wonWorkflow();
    const d = await deal();
    await wonBy(d, closer);
    await sweep(new Date());
    expect(await tasksFor(d)).toHaveLength(1);

    await wonBy(d, closer); // "won" again: not a change of the field this workflow starts on.
    await admin.query(`UPDATE deals SET description = 'renewed' WHERE id = $1`, [d]);
    await sweep(new Date());
    expect(await tasksFor(d)).toHaveLength(1);
  });

  it('has no rows in automation_rules at all: the workflow runs purely on its own event path', async () => {
    const rules = (await admin.query(`SELECT 1 FROM automation_rules WHERE tenant_id = $1`, [tenant])).rows;
    expect(rules).toHaveLength(0);
  });
});
