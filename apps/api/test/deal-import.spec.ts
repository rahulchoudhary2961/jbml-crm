import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { requestWho } from '../src/common/request-context.js';
import { CompanyImportService } from '../src/contacts/company-import.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { DealImportService } from '../src/deals/deal-import.service.js';

/** Deals and companies from a sheet (CRM-01, CRM-34) on the real database. Raj's one role is what the tests change; Zed owns another company. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Import of deals and companies (CRM-01, CRM-34)', () => {
  let admin: Pool, db: DatabaseService, importer: DealImportService, companies: CompanyImportService;
  let tenant: string, other: string, ann: string, raj: string, zed: string, role: string;
  let sales: string, partner: string, sNew: string, sProposal: string, pNew: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  const run = (rows: Record<string, unknown>[], extra: Record<string, unknown> = {}, user = ann) => as(user, () => importer.importRows(ctx(user), { rows, ...extra }));
  const deal = async (name: string) => (await q(
    `SELECT d.*, d.expected_close_date::text AS close, (d.created_at AT TIME ZONE 'Asia/Kolkata')::date::text AS made, (d.status_updated_at AT TIME ZONE 'Asia/Kolkata')::date::text AS closed,
            c.first_name || COALESCE(' ' || c.last_name, '') AS contact, co.name AS company
       FROM deals d LEFT JOIN contacts c ON c.id = d.contact_id LEFT JOIN companies co ON co.id = d.company_id WHERE d.tenant_id = $1 AND d.name = $2`, [tenant, name]))[0];
  const level = (entity: string, action: string, l: string) => q(
    `INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (role_id, entity, action) DO UPDATE SET level = EXCLUDED.level`, [role, tenant, entity, action, l]);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await q(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await q(`INSERT INTO tenants (name, plan) VALUES ('Import A', 'standard'), ('Import B', 'free') RETURNING id`)).map((r) => r.id);
    [ann, raj, zed] = (await q(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Ann Rao'), ($2, 'x', 'Raj Nair'), ($3, 'x', 'Zed') RETURNING id`, ['ann', 'raj', 'zed'].map((n) => `${n}.imp${stamp}@example.com`))).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, raj, zed, tenant, other]);
    role = (await q(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Seller') RETURNING id`, [tenant]))[0].id;
    await q(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, role, raj]);
    [sales, partner] = (await q(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true), ($1, 'Partner', false) RETURNING id`, [tenant])).map((r) => r.id);
    [sNew, sProposal, pNew] = (await q(
      `INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Proposal sent', 2, 50, '["value"]'), ($2, 'Fresh', 1, 5, '[]') RETURNING id`, [sales, partner])).map((r) => r.id);
    await q(`INSERT INTO crm_currencies (tenant_id, code, name, symbol, decimals) VALUES ($1, 'USD', 'US dollar', '$', 2)`, [tenant]);
    db = new DatabaseService();
    await db.onModuleInit();
    importer = new DealImportService(db);
    companies = new CompanyImportService(db);
  });
  beforeEach(async () => {
    for (const e of ['deal', 'contact', 'company']) for (const [a, l] of [['read', 'all'], ['add', 'all'], ['edit', 'all'], ['import', 'all']]) await level(e, a, l);
    await q('DELETE FROM crm_role_pipeline_permissions WHERE tenant_id = $1', [tenant]);
    await q('DELETE FROM crm_role_stage_permissions WHERE tenant_id = $1', [tenant]);
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, raj, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('puts each deal in its pipeline and stage, with its amount, dates, owner and status', async () => {
    const r = await run([
      { name: 'Plain' },
      { name: 'Full', pipeline: 'sales', stage: 'proposal SENT', value: '₹1,25,000.50', expected_close: '31-12-2027', owner: 'raj nair', source: 'Trade fair', win: '40%', description: 'Three looms' },
      { name: 'Partner deal', pipeline: 'Partner', owner: `raj.imp${stamp}@example.com` },
      { name: 'Won one', stage: 'Won', value: '500', created: '01-02-2026', closed: '15/03/2026' },
      { name: 'Lost one', status: 'Lost', lost_reason: 'Price' },
      { name: 'In dollars', currency: 'usd', value: '8500', value_in_currency: '100.25' },
    ]);
    expect(r).toMatchObject({ created: 6, errors: [], skipped: [] });
    expect(await deal('Plain')).toMatchObject({ pipeline_id: sales, stage_id: sNew, owner_id: ann, win_probability: 10, status: 'open', value: null, currency: 'INR' });
    expect(await deal('Full')).toMatchObject({ stage_id: sProposal, value: 12500050, close: '2027-12-31', owner_id: raj, win_probability: 40, source: 'Trade fair', description: 'Three looms', value_manual: true });
    expect(await deal('Partner deal')).toMatchObject({ pipeline_id: partner, stage_id: pNew, owner_id: raj });
    expect(await deal('Won one')).toMatchObject({ status: 'won', win_probability: 100, made: '2026-02-01', closed: '2026-03-15' });
    expect(await deal('Lost one')).toMatchObject({ status: 'lost', win_probability: 0, lost_reason: 'Price' });
    expect(await deal('In dollars')).toMatchObject({ currency: 'USD', value: 10025 });
    expect(await q(`SELECT activity_type, user_id FROM deal_activities WHERE deal_id = $1`, [(await deal('Full')).id])).toEqual([{ activity_type: 'created', user_id: ann }]);
  });

  it('names each row that cannot go in, with the reason, and adds the others', async () => {
    const r = await run([
      { name: '' }, { name: 'E1', stage: 'Nope' }, { name: 'E2', pipeline: 'Nope' }, { name: 'E3', owner: 'Nobody' }, { name: 'E4', value: 'lots' }, { name: 'E5', expected_close: '31-02-2027' },
      { name: 'E6', currency: 'XYZ' }, { name: 'E7', stage: 'Proposal sent' }, { name: 'E8', status: 'Maybe' }, { name: 'E9', phone: '12', contact: 'X' }, { name: 'E10', gstin: 'ABC' }, { name: 'Good row' },
    ]);
    expect(r.created).toBe(1);
    expect(r.errors.map((e) => e.row)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(r.errors[1].message).toContain('no stage called “Nope” in “Sales”');
    expect(r.errors[7].message).toContain('deal value');
    await expect(run([])).rejects.toThrow('no rows');
    await expect(run(Array.from({ length: 5001 }, () => ({ name: 'x' })))).rejects.toThrow('at most 5,000');
  });

  it('finds the client by phone, email or GSTIN before the name, and adds one new contact for all its rows', async () => {
    const firm = (await q(`INSERT INTO companies (tenant_id, name, gstin, state_code) VALUES ($1, 'Gupta Traders', '27AAPFU0939F1ZV', '27') RETURNING id`, [tenant]))[0].id;
    const ravi = (await q(`INSERT INTO contacts (tenant_id, first_name, last_name, phone, email, company_id) VALUES ($1, 'Ravi', 'Gupta', '9876501234', 'ravi@gupta.in', $2) RETURNING id`, [tenant, firm]))[0].id;
    const r = await run([
      { name: 'By phone', contact: 'R. Gupta', phone: '+91 98765 01234' }, { name: 'By email', email: 'RAVI@gupta.in' }, { name: 'By GSTIN', company: 'Some other spelling', gstin: '27aapfu0939f1zv' },
      { name: 'By name', contact: 'ravi  gupta' }, { name: 'New 1', contact: 'Asha Rao', phone: '9811100001', company: 'Rao Silks' }, { name: 'New 2', contact: 'Asha R', phone: '098111 00001', company: 'rao silks' },
      { name: 'Unknown phone', phone: '9811199999' },
    ]);
    expect(r).toMatchObject({ created: 6, contacts_created: 1, companies_created: 1, note: 'Added 1 new contact and 1 new company for them.' });
    expect(r.errors).toEqual([{ row: 8, message: 'No contact or company has this phone or email. Add a Contact column to add one' }]);
    for (const n of ['By phone', 'By email', 'By name']) expect(await deal(n)).toMatchObject({ contact_id: ravi, company_id: firm });
    expect(await deal('By GSTIN')).toMatchObject({ contact_id: null, company_id: firm });
    const [a, b] = [await deal('New 1'), await deal('New 2')];
    expect(a).toMatchObject({ contact: 'Asha Rao', company: 'Rao Silks' });
    expect(b).toMatchObject({ contact_id: a.contact_id, company_id: a.company_id });
    // Not wanted: the row says so and nothing is added.
    const off = await run([{ name: 'No adding', contact: 'Stranger', phone: '9811100002' }], { create_clients: false });
    expect(off).toMatchObject({ created: 0, contacts_created: 0 });
    expect(off.errors[0].message).toContain('no contact called “Stranger”');
  });

  it('leaves out a deal that is here already for the same client, unless asked not to', async () => {
    const rows = [{ name: 'Twice', contact: 'Meena Iyer', phone: '9811100003' }];
    expect((await run(rows)).created).toBe(1);
    expect(await run(rows)).toMatchObject({ created: 0, skipped: [{ row: 2, name: 'Twice' }] });
    expect((await run([{ name: 'Twice' }])).created).toBe(1);
    expect((await run(rows, { skip_existing: false })).created).toBe(1);
  });

  it('checks the company’s own fields, those a new contact needs, and reads choices by their names', async () => {
    await q(`INSERT INTO custom_fields (tenant_id, entity, code, label, type, required_stages) VALUES ($1, 'deal', 'cf_aaaaaaaaaa', 'Loom count', 'number', '{*}')`, [tenant]);
    try {
      const r = await run([{ name: 'No count' }, { name: 'Counted', custom: { cf_aaaaaaaaaa: '12' } }, { name: 'Bad count', custom: { cf_aaaaaaaaaa: 'many' } }]);
      expect(r.created).toBe(1);
      expect(r.errors.map((e) => e.row)).toEqual([2, 4]);
      expect((await deal('Counted')).custom).toEqual({ cf_aaaaaaaaaa: 12 });
    } finally {
      await q(`DELETE FROM custom_fields WHERE tenant_id = $1`, [tenant]);
    }
  });

  it('follows the import and add rights of each pipeline, and where a role may put a new deal', async () => {
    await level('deal', 'import', 'none');
    await expect(run([{ name: 'R0' }], {}, raj)).rejects.toThrow('permission to import deals');
    await q(`INSERT INTO crm_role_pipeline_permissions (role_id, tenant_id, pipeline_id, action, level) VALUES ($1, $2, $3, 'import', 'all')`, [role, tenant, partner]);
    const r = await run([{ name: 'R1' }, { name: 'R2', pipeline: 'Partner' }], {}, raj);
    expect(r.created).toBe(1);
    expect(r.errors).toEqual([{ row: 2, message: 'You do not have permission to import deals into “Sales”' }]);
    await level('deal', 'import', 'all');
    await q(`INSERT INTO crm_role_pipeline_permissions (role_id, tenant_id, pipeline_id, action, level) VALUES ($1, $2, $3, 'add', 'none')`, [role, tenant, partner]);
    expect((await run([{ name: 'R3' }], { pipeline_id: partner }, raj)).errors[0].message).toBe('You do not have permission to add deals to “Partner”');
    await q(`INSERT INTO crm_role_stage_permissions (role_id, tenant_id, entity, pipeline_id, stage, action, level) VALUES ($1, $2, 'deal', $3, $4, 'enter', 'none')`, [role, tenant, sales, sProposal]);
    const s = await run([{ name: 'R4', stage: 'Proposal sent', value: '1' }, { name: 'R5' }], {}, raj);
    expect(s.created).toBe(1);
    expect(s.errors[0]).toMatchObject({ row: 2, message: expect.stringContaining('straight into “Proposal sent”') });
    expect(await deal('R4')).toBeUndefined();
  });

  it('says only who has a client the person may not see, and adds no copy of it', async () => {
    await q(`INSERT INTO contacts (tenant_id, first_name, last_name, phone, owner_id, visible_to_all) VALUES ($1, 'Secret', 'Person', '9811100009', $2, false)`, [tenant, ann]);
    await level('contact', 'read', 'own');
    const r = await run([{ name: 'Peek', contact: 'Somebody', phone: '9811100009' }], {}, raj);
    expect(r.created).toBe(0);
    expect(r.errors[0].message).toBe('This contact is already here, but your role does not let you see it. It is with Ann Rao');
    await level('contact', 'read', 'all');
    await level('contact', 'add', 'none');
    expect((await run([{ name: 'No add', contact: 'Fresh Face' }], {}, raj)).errors[0].message).toContain('your role does not let you add one');
  });

  it('adds companies, leaving out those that are here, and names bad rows', async () => {
    const go = (rows: Record<string, unknown>[], user = ann) => as(user, () => companies.importRows(ctx(user), { rows }));
    const r = await go([
      { name: 'Loom House', gstin: '29ABCDE1234F1Z5', phone: '080 2345 6789; 98111 00055', email: 'hi@loom.in', state: 'Karnataka', owner: 'Raj Nair', industry: 'Textiles' },
      { name: 'loom house' }, { name: 'Loom House', gstin: '27ABCDE1234F1Z5' }, { name: 'Another name', gstin: '29ABCDE1234F1Z5' }, { name: 'Bad', gstin: 'XX' }, { name: '' }, { name: 'Delhi firm', state: 'Delhi' },
    ]);
    expect(r.created).toBe(3);
    expect(r.skipped).toEqual([{ row: 3, name: 'loom house' }, { row: 5, name: 'Another name' }]);
    expect(r.errors.map((e) => e.row)).toEqual([6, 7]);
    expect((await q(`SELECT state_code, pan, owner_id, jsonb_array_length(phones) AS phones, email, industry FROM companies WHERE tenant_id = $1 AND gstin = '29ABCDE1234F1Z5'`, [tenant]))[0])
      .toEqual({ state_code: '29', pan: 'ABCDE1234F', owner_id: raj, phones: 2, email: 'hi@loom.in', industry: 'Textiles' });
    expect((await q(`SELECT state_code FROM companies WHERE tenant_id = $1 AND name = 'Delhi firm'`, [tenant]))[0].state_code).toBe('07');
    await level('company', 'import', 'none');
    await expect(go([{ name: 'X' }], raj)).rejects.toThrow('permission to import companies');
  });

  it('stays inside its company', async () => {
    await q(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Theirs', true)`, [other]);
    await expect(as(zed, () => importer.importRows(ctx(zed, other), { rows: [{ name: 'X' }], pipeline_id: sales }), other)).rejects.toThrow('does not exist');
    const r = await as(zed, () => importer.importRows(ctx(zed, other), { rows: [{ name: 'Z1', contact: 'Ravi Gupta', phone: '9876501234' }, { name: 'Z2', owner: 'Ann Rao' }, { name: 'Z3', pipeline: 'Sales' }] }), other);
    expect(r).toMatchObject({ created: 1, contacts_created: 1 });
    expect(r.errors.map((e) => e.row)).toEqual([3, 4]);
    expect((await q(`SELECT c.tenant_id FROM deals d JOIN contacts c ON c.id = d.contact_id WHERE d.name = 'Z1'`))[0].tenant_id).toBe(other);
  });

  it('takes a big sheet, with one new contact for every two rows', async () => {
    const t = Date.now();
    const r = await run(Array.from({ length: 1200 }, (_, i) => ({ name: `Bulk ${i}`, contact: `Person ${i % 600}`, phone: `98${String(10000000 + (i % 600))}`, value: '100' })));
    expect(r).toMatchObject({ created: 1200, contacts_created: 600, errors: [] });
    expect(Date.now() - t).toBeLessThan(60_000);
  }, 90_000);
});
