import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool, type PoolClient } from 'pg';

/** Tenant isolation for invites, seats and team changes (ADM-01, ADM-03, ADM-04). */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Team tenant isolation (RLS)', () => {
  let pool: Pool;
  let admin: Pool;
  let tenantA: string, tenantB: string, alice: string, amit: string, bob: string;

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
    pool = new Pool({ connectionString: appUrl, max: 2 });
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    const stamp = Date.now();
    [tenantA, tenantB] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Team A'), ('Team B') RETURNING id`)).rows.map((r) => r.id);
    [alice, amit, bob] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1,'x'), ($2,'x'), ($3,'x') RETURNING id`, [
        `alice.${stamp}@example.com`,
        `amit.${stamp}@example.com`,
        `bob.${stamp}@example.com`,
      ])
    ).rows.map((r) => r.id);
    await admin.query(
      `INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1,$3,'owner'), ($2,$3,'member'), ($4,$5,'owner')`,
      [alice, amit, tenantA, bob, tenantB]
    );
    await admin.query(
      `INSERT INTO invites (tenant_id, email, token_hash, invited_by, expires_at) VALUES ($1, 'x@example.com', $2, $3, now() + interval '1 day')`,
      [tenantA, `hash-${stamp}`, alice]
    );
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenantA, tenantB]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [alice, amit, bob]);
    await admin.end();
    await pool.end();
  });

  it("another company cannot see or create this company's invites", async () => {
    await as(tenantB, bob, async (c) => {
      expect((await c.query('SELECT id FROM invites')).rows).toHaveLength(0);
      await expect(
        c.query(`INSERT INTO invites (tenant_id, email, token_hash, invited_by, expires_at) VALUES ($1,'y@example.com','h',$2, now())`, [tenantA, bob])
      ).rejects.toMatchObject({ code: '42501' });
    });
  });

  it('seats are only reported for the current company', async () => {
    const a = await as(tenantA, alice, async (c) => (await c.query('SELECT * FROM tenant_seats()')).rows[0]);
    expect(a).toMatchObject({ used: 2, pending: 1, seat_limit: 5 });
    const b = await as(tenantB, bob, async (c) => (await c.query('SELECT * FROM tenant_seats()')).rows[0]);
    expect(b).toMatchObject({ used: 1, pending: 0 });
  });

  it('the internal seat function cannot be called with another company id', async () => {
    await as(tenantB, bob, async (c) => {
      await expect(c.query('SELECT * FROM tenant_seats_for($1)', [tenantA])).rejects.toMatchObject({ code: '42501' });
    });
  });

  it("an owner of another company cannot change this company's people", async () => {
    await as(tenantB, bob, async (c) => {
      await expect(c.query(`SELECT team_update_member($1, NULL, 'deactivated')`, [amit])).rejects.toMatchObject({ code: 'P0002' });
    });
  });

  it('a member cannot change the team; the owner can', async () => {
    await as(tenantA, amit, async (c) => {
      await expect(c.query(`SELECT team_update_member($1, NULL, 'deactivated')`, [alice])).rejects.toMatchObject({ code: '42501' });
    });
    await as(tenantA, alice, async (c) => {
      await c.query(`SELECT team_update_member($1, NULL, 'deactivated')`, [amit]);
      const seats = (await c.query('SELECT used FROM tenant_seats()')).rows[0];
      expect(seats.used).toBe(1);
    });
  });
});
