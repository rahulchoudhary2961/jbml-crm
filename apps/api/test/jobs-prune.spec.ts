import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { PgJobQueue } from '../src/automation/queue.js';

/** Old finished jobs are removed; recent, waiting and running ones, and other companies' jobs, stay. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Job queue clean-up', () => {
  let admin: Pool;
  let db: DatabaseService;
  let tenant: string, other: string;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Prune A'), ('Prune B') RETURNING id`)).rows.map((r) => r.id);
    db = new DatabaseService();
    await db.onModuleInit();
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('removes done jobs after 30 days and failed ones after 90', async () => {
    const add = (t: string, key: string, status: string, age: number | null) =>
      admin.query(
        `INSERT INTO crm_jobs (tenant_id, kind, idempotency_key, status, run_at, finished_at) VALUES ($1, 'test.prune', $2, $3, now() + interval '1 year', now() - make_interval(days => $4))`,
        [t, key, status, age],
      );
    await add(tenant, 'done-old', 'done', 31);
    await add(tenant, 'done-new', 'done', 29);
    await add(tenant, 'failed-old', 'failed', 91);
    await add(tenant, 'failed-new', 'failed', 31);
    await add(tenant, 'waiting', 'queued', null);
    await add(other, 'done-old', 'done', 31);
    expect(await new PgJobQueue(db).prune(new Date(), [tenant])).toBe(2);
    const left = async (t: string) => (await admin.query('SELECT idempotency_key AS k FROM crm_jobs WHERE tenant_id = $1 ORDER BY 1', [t])).rows.map((r) => r.k);
    expect(await left(tenant)).toEqual(['done-new', 'failed-new', 'waiting']);
    expect(await left(other)).toEqual(['done-old']);
  });
});
