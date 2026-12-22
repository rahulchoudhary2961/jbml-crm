import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool, type PoolClient } from 'pg';

/**
 * Tenant isolation for tasks and projects (TSK-01..05, ARCHITECTURE rule 5).
 * Runs as crm_app (no BYPASSRLS) against the dev database, like isolation.spec.ts.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = (() => {
  const u = new URL(process.env.TEST_ADMIN_URL || process.env.DATABASE_URL || 'postgresql://crm_app@localhost:5433/jbml_crm');
  u.username = 'postgres';
  u.password = 'postgres';
  return u.toString();
})();

describe('Tasks tenant isolation (RLS)', () => {
  let pool: Pool;
  let admin: Pool;
  let tenantA: string, tenantB: string;
  let alice: string, amit: string, bob: string;
  let projectA: string, privateA: string, taskA: string, privateTask: string;

  /** Run fn in a transaction scoped to a tenant and user, then roll back. */
  async function as<T>(tenant: string, user: string, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [tenant, user]);
      return await fn(c);
    } finally {
      await c.query('ROLLBACK').catch(() => {});
      c.release();
    }
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: appUrl, max: 3 });
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    const stamp = Date.now();
    const t = await admin.query(`INSERT INTO tenants (name) VALUES ('Tasks A'), ('Tasks B') RETURNING id`);
    [tenantA, tenantB] = t.rows.map((r) => r.id);
    const u = await admin.query(
      `INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`,
      [`alice.${stamp}@example.com`, `amit.${stamp}@example.com`, `bob.${stamp}@example.com`]
    );
    [alice, amit, bob] = u.rows.map((r) => r.id);
    await admin.query(
      `INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $3, 'member'), ($4, $5, 'owner')`,
      [alice, amit, tenantA, bob, tenantB]
    );

    // Alice creates a public project, a private one and a task in each.
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [tenantA, alice]);
      projectA = (await c.query(`SELECT gen_random_uuid() AS id`)).rows[0].id;
      privateA = (await c.query(`SELECT gen_random_uuid() AS id`)).rows[0].id;
      await c.query(
        `INSERT INTO projects (id, tenant_id, name, is_private, created_by) VALUES ($1, $3, 'Public', false, $4), ($2, $3, 'Private', true, $4)`,
        [projectA, privateA, tenantA, alice]
      );
      await c.query(`INSERT INTO project_members (tenant_id, project_id, user_id) VALUES ($1, $2, $3)`, [tenantA, privateA, alice]);
      taskA = (await c.query(
        `INSERT INTO tasks (tenant_id, number, project_id, title, responsible_id, created_by) VALUES ($1, 1, $2, 'A task', $3, $3) RETURNING id`,
        [tenantA, projectA, alice]
      )).rows[0].id;
      privateTask = (await c.query(
        `INSERT INTO tasks (tenant_id, number, project_id, title, responsible_id, created_by) VALUES ($1, 2, $2, 'Secret', $3, $3) RETURNING id`,
        [tenantA, privateA, alice]
      )).rows[0].id;
      await c.query(`INSERT INTO task_comments (tenant_id, task_id, author_id, body) VALUES ($1, $2, $3, 'hello')`, [tenantA, taskA, alice]);
      await c.query('COMMIT');
    } finally {
      c.release();
    }
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenantA, tenantB]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [alice, amit, bob]);
    await admin.end();
    await pool.end();
  });

  it('another company sees no projects, tasks or comments', async () => {
    await as(tenantB, bob, async (c) => {
      expect((await c.query('SELECT id FROM projects')).rows).toHaveLength(0);
      expect((await c.query('SELECT id FROM tasks')).rows).toHaveLength(0);
      expect((await c.query('SELECT id FROM task_comments')).rows).toHaveLength(0);
    });
  });

  it('another company cannot attach a task to a foreign project, column or parent', async () => {
    await as(tenantB, bob, async (c) => {
      await expect(
        c.query(
          `INSERT INTO tasks (tenant_id, number, project_id, title, responsible_id, created_by) VALUES ($1, 1, $2, 'steal', $3, $3)`,
          [tenantB, projectA, bob]
        )
      ).rejects.toMatchObject({ code: expect.stringMatching(/^(23503|42501)$/) });
    });
    await as(tenantB, bob, async (c) => {
      await expect(
        c.query(
          `INSERT INTO tasks (tenant_id, number, parent_task_id, title, responsible_id, created_by) VALUES ($1, 1, $2, 'steal', $3, $3)`,
          [tenantB, taskA, bob]
        )
      ).rejects.toMatchObject({ code: '23503' });
    });
  });

  it('another company cannot comment on or change a foreign task', async () => {
    await as(tenantB, bob, async (c) => {
      await expect(
        c.query(`INSERT INTO task_comments (tenant_id, task_id, author_id, body) VALUES ($1, $2, $3, 'x')`, [tenantB, taskA, bob])
      ).rejects.toMatchObject({ code: expect.stringMatching(/^(23503|42501)$/) });
    });
    await as(tenantB, bob, async (c) => {
      const updated = await c.query(`UPDATE tasks SET title = 'pwned' WHERE id = $1`, [taskA]);
      expect(updated.rowCount).toBe(0);
    });
  });

  it('tenant_members() lists only the current company', async () => {
    const ids = await as(tenantA, alice, async (c) => (await c.query('SELECT id FROM tenant_members()')).rows.map((r) => r.id));
    expect([...ids].sort((x, y) => x.localeCompare(y))).toEqual([alice, amit].sort((x, y) => x.localeCompare(y)));
    expect(ids).not.toContain(bob);
  });

  it('a private project and its tasks are hidden from colleagues who are not members (TSK-03)', async () => {
    await as(tenantA, amit, async (c) => {
      const projects = (await c.query('SELECT id FROM projects')).rows.map((r) => r.id);
      expect(projects).toContain(projectA);
      expect(projects).not.toContain(privateA);
      const tasks = (await c.query('SELECT id FROM tasks')).rows.map((r) => r.id);
      expect(tasks).toContain(taskA);
      expect(tasks).not.toContain(privateTask);
      const search = await c.query(`SELECT id FROM tasks WHERE title ILIKE '%secret%'`);
      expect(search.rows).toHaveLength(0);
    });
    await as(tenantA, alice, async (c) => {
      const tasks = (await c.query('SELECT id FROM tasks')).rows.map((r) => r.id);
      expect(tasks).toContain(privateTask);
    });
  });
});
