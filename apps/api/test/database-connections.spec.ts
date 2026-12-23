import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';

/** A database connection that is lost (a restart, a network drop) costs at most the request that was using it, never the whole API. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Lost database connections', () => {
  let admin: Pool, db: DatabaseService;
  type Q = (sql: string) => Promise<{ rows: any[] }>;
  const pidOf = async (q: Q) => (await q('SELECT pg_backend_pid() AS p')).rows[0].p as number;
  /** Closes one connection of our own from the database's side, and gives the news time to arrive. */
  const cut = async (pid: number) => {
    await admin.query('SELECT pg_terminate_backend($1)', [pid]);
    await new Promise((r) => setTimeout(r, 400));
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    db = new DatabaseService();
    await db.onModuleInit();
  });
  afterAll(async () => {
    await admin.end();
    await db.onModuleDestroy();
  });

  it('replaces a connection that was closed while nobody was using it', async () => {
    const first = await pidOf((sql) => db.query(sql));
    await cut(first);
    expect(await pidOf((sql) => db.query(sql))).not.toBe(first);
  });

  it('fails only the transaction that was using a closed connection', async () => {
    await expect(db.transaction(async (c) => {
      await cut(await pidOf((sql) => c.query(sql)));
      await c.query('SELECT 1');
    })).rejects.toThrow(/connection/i);
    expect((await db.query('SELECT 1 AS ok')).rows[0].ok).toBe(1);
  });

  it('reports what went wrong first, not the rollback that could not run', async () => {
    await expect(db.transaction(async (c) => {
      await cut(await pidOf((sql) => c.query(sql)));
      throw new Error('The real reason');
    })).rejects.toThrow('The real reason');
  });
});
