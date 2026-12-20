import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool, type PoolClient } from 'pg';

/**
 * Chats and notifications (COL-03, COL-12, ADM-04): only chat members read a chat,
 * the company owner included; another company sees nothing; notifications are private.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Chat and notification isolation (RLS)', () => {
  let pool: Pool;
  let admin: Pool;
  let tenantA: string, tenantB: string, owner: string, neha: string, rohit: string, bob: string, chat: string;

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
    [tenantA, tenantB] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Chat A'), ('Chat B') RETURNING id`)).rows.map((r) => r.id);
    [owner, neha, rohit, bob] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1,'x'),($2,'x'),($3,'x'),($4,'x') RETURNING id`, [
        `o.${stamp}@example.com`, `n.${stamp}@example.com`, `r.${stamp}@example.com`, `b.${stamp}@example.com`,
      ])
    ).rows.map((r) => r.id);
    await admin.query(
      `INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1,$5,'owner'),($2,$5,'member'),($3,$5,'member'),($4,$6,'owner')`,
      [owner, neha, rohit, bob, tenantA, tenantB]
    );
    // Neha and Rohit's private chat, created through RLS as Neha.
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [tenantA, neha]);
      chat = (await c.query(`INSERT INTO chats (tenant_id, kind, direct_key, created_by) VALUES ($1, 'direct', $2, $3) RETURNING id`, [tenantA, `${neha}:${rohit}`, neha])).rows[0].id;
      await c.query(`INSERT INTO chat_members (tenant_id, chat_id, user_id) VALUES ($1,$2,$3),($1,$2,$4)`, [tenantA, chat, neha, rohit]);
      await c.query(`INSERT INTO messages (tenant_id, chat_id, author_id, body) VALUES ($1, $2, $3, 'private note')`, [tenantA, chat, neha]);
      await c.query(`INSERT INTO notifications (tenant_id, user_id, type, title) VALUES ($1, $2, 'mention', 'for rohit')`, [tenantA, rohit]);
      await c.query('COMMIT');
    } finally {
      c.release();
    }
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenantA, tenantB]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [owner, neha, rohit, bob]);
    await admin.end();
    await pool.end();
  });

  it('members read the chat', async () => {
    const rows = await as(tenantA, rohit, async (c) => (await c.query('SELECT body FROM messages')).rows);
    expect(rows.map((r) => r.body)).toContain('private note');
  });

  it('the company owner cannot read a chat they are not in (ADM-04)', async () => {
    await as(tenantA, owner, async (c) => {
      expect((await c.query('SELECT id FROM chats')).rows).toHaveLength(0);
      expect((await c.query('SELECT id FROM messages')).rows).toHaveLength(0);
      await expect(
        c.query(`INSERT INTO messages (tenant_id, chat_id, author_id, body) VALUES ($1, $2, $3, 'x')`, [tenantA, chat, owner])
      ).rejects.toMatchObject({ code: '42501' });
    });
    await as(tenantA, owner, async (c) => {
      await expect(
        c.query(`INSERT INTO chat_members (tenant_id, chat_id, user_id) VALUES ($1, $2, $3)`, [tenantA, chat, owner])
      ).rejects.toMatchObject({ code: '42501' });
    });
  });

  it('another company sees nothing and cannot write into the chat', async () => {
    await as(tenantB, bob, async (c) => {
      expect((await c.query('SELECT id FROM messages')).rows).toHaveLength(0);
      await expect(
        c.query(`INSERT INTO messages (tenant_id, chat_id, author_id, body) VALUES ($1, $2, $3, 'x')`, [tenantB, chat, bob])
      ).rejects.toMatchObject({ code: expect.stringMatching(/^(23503|42501)$/) });
    });
  });

  it('nobody can post as someone else', async () => {
    await as(tenantA, rohit, async (c) => {
      await expect(
        c.query(`INSERT INTO messages (tenant_id, chat_id, author_id, body) VALUES ($1, $2, $3, 'spoof')`, [tenantA, chat, neha])
      ).rejects.toMatchObject({ code: '42501' });
    });
  });

  it('notifications are visible only to their person', async () => {
    expect(await as(tenantA, rohit, async (c) => (await c.query('SELECT title FROM notifications')).rows)).toHaveLength(1);
    expect(await as(tenantA, neha, async (c) => (await c.query('SELECT title FROM notifications')).rows)).toHaveLength(0);
    expect(await as(tenantA, owner, async (c) => (await c.query('SELECT title FROM notifications')).rows)).toHaveLength(0);
  });
});
