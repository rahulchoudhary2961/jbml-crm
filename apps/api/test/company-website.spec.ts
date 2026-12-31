import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { TeamService } from '../src/team/team.service.js';
import { requestWho } from '../src/common/request-context.js';

/** The company's own website on its profile (SET-01), on the real database. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Company website', () => {
  let admin: Pool;
  let db: DatabaseService;
  let team: TeamService;
  let tenant: string, owner: string, member: string;
  const stamp = Date.now();
  const save = (userId: string, body: Record<string, unknown>) =>
    requestWho.run({ tenantId: tenant, userId }, () => team.updateCompanyProfile({ tenantId: tenant, userId } as never, { name: 'Web Co', ...body }));

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    tenant = (await admin.query(`INSERT INTO tenants (name) VALUES ('Web Co') RETURNING id`)).rows[0].id;
    [owner, member] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x') RETURNING id`, [`webo${stamp}@example.com`, `webm${stamp}@example.com`])).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $3, 'member')`, [owner, member, tenant]);
    db = new DatabaseService();
    await db.onModuleInit();
    team = new TeamService(db, {} as never);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id = $1', [tenant]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2)', [owner, member]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('keeps the website, leaves it when not sent, and clears it when sent empty', async () => {
    expect(await save(owner, { website: ' www.web.example.in ' })).toMatchObject({ website: 'www.web.example.in' });
    expect(await save(owner, {})).toMatchObject({ website: 'www.web.example.in' });
    expect(await save(owner, { website: '' })).toMatchObject({ website: null });
  });

  it('refuses something that is not a web address, and people who may not change the profile', async () => {
    await expect(save(owner, { website: 'not a site' })).rejects.toThrow('Enter a website');
    await expect(save(member, { website: 'example.in' })).rejects.toThrow();
  });
});
