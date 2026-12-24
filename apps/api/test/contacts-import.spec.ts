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

  describe('more columns (CRM-08, CRM-28, ADM-13)', () => {
    const send = (userId: string, rows: Record<string, unknown>[], more: Record<string, unknown> = {}) => requestWho.run({ tenantId: tenant, userId }, () => contacts.importContacts(tenant, { rows, ...more } as any)) as Promise<any>;
    const one = async (first: string) => (await admin.query('SELECT * FROM contacts WHERE tenant_id = $1 AND first_name = $2', [tenant, first])).rows[0];
    const field = async (code: string, label: string, type: string, extra: { options?: unknown; required?: string[]; visible?: string[] | null } = {}) =>
      admin.query('INSERT INTO custom_fields (tenant_id, entity, code, label, type, options, required_stages, visible_to) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [tenant, 'contact', code, label, type, JSON.stringify(extra.options ?? []), extra.required ?? [], extra.visible ?? null]);

    it('keeps further phones and emails, the department and the source, and takes the state of the company', async () => {
      await admin.query("INSERT INTO companies (tenant_id, name, state_code) VALUES ($1, 'Stateful Ltd', '27')", [tenant]);
      const r = await send(mia, [{ name: 'Multi Point', company: 'stateful ltd', department: 'Purchase', source: 'Expo', phone: '98100 00001', phones: ['98100 00002', '+91 9810000001'], email: 'a@multi.in', emails: ['b@multi.in', 'n/a'] }]);
      expect(r).toEqual({ created: 1, companies_created: 0, errors: [] });
      const c = await one('Multi');
      expect(c.phones.map((p: any) => p.value)).toHaveLength(2);
      expect([c.phone_normalized, c.email_lower, c.emails.length, c.department, c.source, c.state_code]).toEqual(['+919810000001', 'a@multi.in', 2, 'Purchase', 'Expo', '27']);
    });

    it('names the row and the value of a wrong further phone or email', async () => {
      const r = await send(mia, [{ name: 'Wrong Second', phone: '9810000011', phones: ['123'] }, { name: 'Wrong Mail', email: 'a@b.in', emails: ['nope'] }]);
      expect(r).toEqual({ created: 0, companies_created: 0, errors: [{ row: 2, message: '“123” is not a 10-digit phone number' }, { row: 3, message: '“nope” is not a valid email address' }] });
    });

    it('skips someone already here when asked: same name with a shared phone, email or company, and never someone who only shares the number', async () => {
      const rows = [{ name: 'Twice Told', phone: '9810000021' }, { name: 'twice  told', phone: '98100 00021' }, { name: 'Office Mate', phone: '9810000021' }, { name: 'Neha', company: 'New Mills' }, { name: 'Neha', company: 'Other Mills' }];
      const r = await send(mia, rows, { skipDuplicates: true });
      expect(r.created).toBe(3);
      expect(r.duplicates.map((d: any) => d.row)).toEqual([3, 5]);
      const again = await send(mia, rows, { skipDuplicates: true });
      expect([again.created, again.duplicates.length]).toEqual([0, 5]);
      // Not asked: every row is added, as before.
      expect((await send(mia, [{ name: 'Twice Told', phone: '9810000021' }])).created).toBe(1);
    });

    it('fills custom fields as people write them, asks for the required ones, and refuses a private one', async () => {
      await field('cf_00000000a1', 'Tier', 'list', { options: [{ code: 'gold', label: 'Gold' }, { code: 'silver', label: 'Silver' }] });
      await field('cf_00000000a2', 'Birthday', 'date');
      await field('cf_00000000a3', 'Private note', 'text', { visible: [raj] });
      const r = await send(mia, [
        { name: 'Custom Good', custom: { cf_00000000a1: 'gold', cf_00000000a2: '05/03/1990' } },
        { name: 'Custom Bad', custom: { cf_00000000a1: 'Bronze' } },
        { name: 'Custom Private', custom: { cf_00000000a3: 'peek' } },
      ]);
      expect(r.created).toBe(1);
      expect(r.errors.map((e: any) => e.row)).toEqual([3, 4]);
      expect(r.errors[0].message).toContain('Tier');
      expect(r.errors[1].message).not.toContain('Private note');
      expect((await one('Custom')).custom).toEqual({ cf_00000000a1: 'gold', cf_00000000a2: '1990-03-05' });
      await field('cf_00000000a4', 'Badge number', 'text', { required: ['*'] });
      const need = await send(mia, [{ name: 'No Badge' }, { name: 'Has Badge', custom: { cf_00000000a4: '77' } }]);
      expect(need).toMatchObject({ created: 1, errors: [{ row: 2, message: expect.stringContaining('Badge number') }] });
      await admin.query("DELETE FROM custom_fields WHERE tenant_id = $1", [tenant]);
    });

    it('does not add a company for a person whose role may not, and names the row', async () => {
      const role = (await admin.query("SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'", [tenant])).rows[0].id;
      await admin.query("UPDATE crm_role_permissions SET level = 'none' WHERE role_id = $1 AND entity = 'company' AND action = 'add'", [role]);
      const r = await send(mia, [{ name: 'Blocked Firm', company: 'Unheard Of' }, { name: 'Known Firm', company: 'New Mills' }]);
      await admin.query("UPDATE crm_role_permissions SET level = 'all' WHERE role_id = $1 AND entity = 'company' AND action = 'add'", [role]);
      expect(r).toEqual({ created: 1, companies_created: 0, errors: [{ row: 2, message: 'There is no company called “Unheard Of”, and your role does not let you add one' }] });
    });
  });
});
