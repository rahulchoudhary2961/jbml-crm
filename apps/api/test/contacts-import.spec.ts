import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { requestWho } from '../src/common/request-context.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { DatabaseService } from '../src/database/database.service.js';

/** Importing contacts from a sheet (CRM-08): who may, what each row becomes, and which rows are named as problems. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Contact import (CRM-08)', () => {
  let admin: Pool, db: DatabaseService, contacts: ContactsService;
  let tenant: string, mia: string, raj: string;
  const stamp = Date.now();
  /** The way a request runs: the signed-in person is remembered, and the service is given only the company. */
  const importAs = (userId: string, rows: Record<string, string>[]) => requestWho.run({ tenantId: tenant, userId }, () => contacts.importContacts(tenant, { rows }));
  const q = async (sql: string) => (await admin.query(sql, [tenant])).rows;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    tenant = (await admin.query(`INSERT INTO tenants (name) VALUES ('Contact import') RETURNING id`)).rows[0].id;
    [mia, raj] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x') RETURNING id`, ['mia', 'raj'].map((n) => `${n}.cimp${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'member'), ($2, $3, 'member')`, [mia, raj, tenant]);
    // Mia is a sales manager. Raj has no role, so he is an Employee, who may not import.
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) SELECT $1, id, $2 FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'`, [tenant, mia]);
    db = new DatabaseService();
    await db.onModuleInit();
    contacts = new ContactsService(db);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id = $1', [tenant]);
    await admin.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[mia, raj]]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('adds the good rows for the person importing, uses a company that is already here, and names each problem row', async () => {
    await admin.query(`INSERT INTO companies (tenant_id, name) VALUES ($1, 'Rao Traders')`, [tenant]);
    const r = await importAs(mia, [
      { name: 'Asha Devi Rao', company: 'rao traders', email: 'Asha@Example.in', phone: '98765 43210' },
      { first_name: 'Vikram', last_name: 'Shah', company: 'New Mills', title: 'Owner' },
      { first_name: 'Neha', company: 'NEW MILLS' },
      { name: '', company: 'Nobody Ltd' },
      { name: 'Bad Phone', phone: '12' },
    ]);
    expect(r).toEqual({ created: 3, companies_created: 1, errors: [{ row: 5, message: 'Name is empty' }, { row: 6, message: 'Phone is not a 10-digit number' }] });
    expect(await q(`SELECT c.first_name, c.last_name, c.email_lower, o.name AS company, c.owner_id = '${mia}' AS mine FROM contacts c JOIN companies o ON o.id = c.company_id WHERE c.tenant_id = $1 ORDER BY c.first_name`)).toEqual([
      { first_name: 'Asha', last_name: 'Devi Rao', email_lower: 'asha@example.in', company: 'Rao Traders', mine: true },
      { first_name: 'Neha', last_name: null, email_lower: null, company: 'New Mills', mine: true },
      { first_name: 'Vikram', last_name: 'Shah', email_lower: null, company: 'New Mills', mine: true },
    ]);
    // The company of a row that was left out is not created.
    expect((await q(`SELECT name FROM companies WHERE tenant_id = $1 ORDER BY name`)).map((c) => c.name)).toEqual(['New Mills', 'Rao Traders']);
  });

  it('refuses a person whose role may not import, although only the company is passed on', async () => {
    const before = await q('SELECT count(*)::int AS n FROM contacts WHERE tenant_id = $1');
    await expect(importAs(raj, [{ name: 'Sneaky Row' }])).rejects.toThrow(/permission to import contacts/);
    expect(await q('SELECT count(*)::int AS n FROM contacts WHERE tenant_id = $1')).toEqual(before);
  });

  it('refuses an empty file and one with more than 5,000 rows', async () => {
    await expect(importAs(mia, [])).rejects.toThrow(/no rows/);
    await expect(importAs(mia, Array.from({ length: 5001 }, (_, i) => ({ name: `Row ${i}` })))).rejects.toThrow(/5,000/);
  });
});
