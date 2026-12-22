import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';

/**
 * Tenant isolation test suite.
 * Verifies that RLS policies prevent cross-tenant data leakage.
 *
 * This test must be run as the crm_app role, never as postgres superuser.
 * RLS policies are enforced at the database level, not in the app.
 */

describe('Tenant Isolation (RLS)', () => {
  let pool: Pool;
  let tenantA: string;
  let tenantB: string;
  let userA: string;
  let userB: string;

  beforeAll(async () => {
    // Connect as crm_app role
    pool = new Pool({
      connectionString: process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm',
      max: 2,
    });

    // Create two test tenants and users as postgres (superuser setup)
    const dbUrl = new URL(process.env.TEST_ADMIN_URL || process.env.DATABASE_URL || 'postgresql://crm_app@localhost:5433/jbml_crm');
    dbUrl.username = 'postgres';
    dbUrl.password = 'postgres';
    const adminPool = new Pool({
      connectionString: dbUrl.toString(),
    });

    const adminClient = await adminPool.connect();
    try {
      // Clean up any stale test data first
      await adminClient.query('DELETE FROM users WHERE email IN ($1, $2)', [
        'alice@example.com',
        'bob@example.com',
      ]);

      // Create tenants
      const tenantsResult = await adminClient.query(
        `INSERT INTO tenants (name) VALUES ('Tenant A'), ('Tenant B')
         RETURNING id`
      );
      [tenantA, tenantB] = tenantsResult.rows.map((r) => r.id);

      // Create users
      const usersResult = await adminClient.query(
        `INSERT INTO users (email, password_hash) VALUES
         ('alice@example.com', 'dummy_hash_1'),
         ('bob@example.com', 'dummy_hash_2')
         RETURNING id`
      );
      [userA, userB] = usersResult.rows.map((r) => r.id);

      // Create memberships
      await adminClient.query(
        `INSERT INTO memberships (user_id, tenant_id, role) VALUES
         ($1, $2, 'owner'),
         ($3, $4, 'owner')`,
        [userA, tenantA, userB, tenantB]
      );

      // Create test leads in each tenant
      await adminClient.query("SELECT set_config('app.tenant_id', $1, true)", [tenantA]);
      await adminClient.query("SELECT set_config('app.system', 'on', true)");
      await adminClient.query(
        'INSERT INTO leads (tenant_id, name) VALUES ($1, $2)',
        [tenantA, 'Lead in A']
      );

      await adminClient.query("SELECT set_config('app.tenant_id', $1, true)", [tenantB]);
      await adminClient.query("SELECT set_config('app.system', 'on', true)");
      await adminClient.query(
        'INSERT INTO leads (tenant_id, name) VALUES ($1, $2)',
        [tenantB, 'Lead in B']
      );
    } finally {
      adminClient.release();
      await adminPool.end();
    }
  });

  afterAll(async () => {
    // Clean up test data as postgres
    const dbUrl = new URL(process.env.TEST_ADMIN_URL || process.env.DATABASE_URL || 'postgresql://crm_app@localhost:5433/jbml_crm');
    dbUrl.username = 'postgres';
    dbUrl.password = 'postgres';
    const cleanupPool = new Pool({
      connectionString: dbUrl.toString(),
    });

    const cleanupClient = await cleanupPool.connect();
    try {
      await cleanupClient.query('DELETE FROM leads WHERE tenant_id IN ($1, $2)', [tenantA, tenantB]);
      await cleanupClient.query('DELETE FROM memberships WHERE user_id IN ($1, $2)', [userA, userB]);
      await cleanupClient.query('DELETE FROM users WHERE email IN ($1, $2)', [
        'alice@example.com',
        'bob@example.com',
      ]);
      await cleanupClient.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenantA, tenantB]);
    } finally {
      cleanupClient.release();
      await cleanupPool.end();
    }

    await pool.end();
  });

  it('should NOT return rows without tenant context set', async () => {
    const client = await pool.connect();
    try {
      const result = await client.query('SELECT COUNT(*) FROM leads');
      const count = parseInt(result.rows[0].count);

      // With no tenant context, RLS should return 0 rows
      expect(count).toBe(0);
    } finally {
      client.release();
    }
  });

  it('Tenant A should ONLY see their own leads', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantA]);
      await client.query("SELECT set_config('app.system', 'on', true)");

      const result = await client.query('SELECT name FROM leads');
      const names = result.rows.map((r) => r.name);

      expect(names).toEqual(['Lead in A']);
      expect(names).not.toContain('Lead in B');

      await client.query('COMMIT');
    } finally {
      client.release();
    }
  });

  it('Tenant B should ONLY see their own leads', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantB]);
      await client.query("SELECT set_config('app.system', 'on', true)");

      const result = await client.query('SELECT name FROM leads');
      const names = result.rows.map((r) => r.name);

      expect(names).toEqual(['Lead in B']);
      expect(names).not.toContain('Lead in A');

      await client.query('COMMIT');
    } finally {
      client.release();
    }
  });

  it('should enforce RLS on INSERT - cannot insert with wrong tenant_id', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantA]);
      await client.query("SELECT set_config('app.system', 'on', true)");

      // Try to insert with tenantB (should fail due to RLS)
      try {
        await client.query(
          'INSERT INTO leads (tenant_id, name) VALUES ($1, $2)',
          [tenantB, 'Hacked Lead']
        );
        await client.query('COMMIT');
        // If we get here, RLS failed
        expect.fail('RLS did not prevent cross-tenant INSERT');
      } catch (err) {
        // Expected: RLS should reject this
        expect((err as any).code).toBe('42501'); // permission denied
        await client.query('ROLLBACK');
      }
    } finally {
      client.release();
    }
  });

  it('app role should NOT have BYPASSRLS privilege', async () => {
    const dbUrl = new URL(process.env.TEST_ADMIN_URL || process.env.DATABASE_URL || 'postgresql://crm_app@localhost:5433/jbml_crm');
    dbUrl.username = 'postgres';
    dbUrl.password = 'postgres';
    const adminPool = new Pool({
      connectionString: dbUrl.toString(),
    });

    const adminClient = await adminPool.connect();
    try {
      const result = await adminClient.query(
        'SELECT rolbypassrls FROM pg_roles WHERE rolname = $1',
        ['crm_app']
      );

      const bypassRls = result.rows[0]?.rolbypassrls;
      expect(bypassRls).toBe(false);
    } finally {
      adminClient.release();
      await adminPool.end();
    }
  });

  it('app role should NOT be a superuser', async () => {
    const dbUrl = new URL(process.env.TEST_ADMIN_URL || process.env.DATABASE_URL || 'postgresql://crm_app@localhost:5433/jbml_crm');
    dbUrl.username = 'postgres';
    dbUrl.password = 'postgres';
    const adminPool = new Pool({
      connectionString: dbUrl.toString(),
    });

    const adminClient = await adminPool.connect();
    try {
      const result = await adminClient.query(
        'SELECT rolsuper FROM pg_roles WHERE rolname = $1',
        ['crm_app']
      );

      const isSuper = result.rows[0]?.rolsuper;
      expect(isSuper).toBe(false);
    } finally {
      adminClient.release();
      await adminPool.end();
    }
  });
});
