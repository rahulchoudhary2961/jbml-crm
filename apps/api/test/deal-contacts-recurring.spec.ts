import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { RecurringDealsService } from '../src/recurring-deals/recurring-deals.service.js';
import { requestWho } from '../src/common/request-context.js';

/** Several contacts on a deal (CRM-06) and the rest of the recurring deals page (CRM-37). Ann owns the company, Vic may only look. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Deal contacts and recurring extras', () => {
  let admin: Pool, db: DatabaseService, deals: DealsService, contacts: ContactsService, recurring: RecurringDealsService;
  let tenant: string, other: string, ann: string, vic: string, pipe: string, c: string[], foreign: string;
  const as = <T>(fn: () => Promise<T>, who = ann) => requestWho.run({ tenantId: tenant, userId: who }, fn);
  const ctx = (who = ann) => ({ tenantId: tenant, userId: who });
  const make = (body: object) => as(() => deals.createDeal(ctx(), { name: 'Deal', pipeline_id: pipe, ...body })) as Promise<any>;
  const put = (id: string, body: object) => as(() => deals.updateDeal(ctx(), id, body as any)) as Promise<any>;
  const names = (d: any) => d.extra_contacts.map((x: any) => x.name);
  const repeat = (deal: string, body: object) => as(() => recurring.create(ctx(), { deal_id: deal, every: 1, unit: 'months', start_date: '2030-01-31', ...body })) as Promise<any>;
  const sweep = (day: string) => recurring.sweep(new Date(`${day}T06:00:00Z`), [tenant]);
  const made = async (t: string) => (await admin.query(`SELECT d.*, d.start_date::text AS start_date, d.expected_close_date::text AS expected_close_date, r.run_date::text AS run_date, r.manual FROM deal_recurring_runs r JOIN deals d ON d.id = r.deal_id WHERE r.template_id = $1 ORDER BY r.run_date`, [t])).rows;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name, plan) VALUES ('Deal Contacts', 'standard'), ('Deal Contacts B', 'standard') RETURNING id`)).rows.map((r) => r.id);
    [ann, vic] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x') RETURNING id`, [`ann.dc${Date.now()}@example.com`, `vic.dc${Date.now()}@example.com`])).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $3, 'member')`, [ann, vic, tenant]);
    const role = (await admin.query(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Looks only') RETURNING id`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES ($1, $2, 'deal', 'read', 'all'), ($1, $2, 'deal', 'add', 'none')`, [role, tenant]);
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, role, vic]);
    c = (await admin.query(`INSERT INTO contacts (tenant_id, first_name, last_name, owner_id) SELECT $1, n, 'Test', $2 FROM unnest(ARRAY['Asha', 'Bala', 'Chitra']) n RETURNING id`, [tenant, ann])).rows.map((r) => r.id);
    foreign = (await admin.query(`INSERT INTO contacts (tenant_id, first_name) VALUES ($1, 'Zed') RETURNING id`, [other])).rows[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    deals = new DealsService(db, { notify: vi.fn() } as any, cf);
    contacts = new ContactsService(db, cf as any);
    recurring = new RecurringDealsService(db);
    pipe = ((await as(() => deals.createPipeline(ctx(), { name: 'Sales' }))) as any).id;
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2)', [ann, vic]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('a deal has contacts in order, the first one being its contact', async () => {
    const d = await make({ contact_ids: [c[0], c[1], c[2], c[1]] });
    expect(d.contact_id).toBe(c[0]);
    expect(names(d)).toEqual(['Bala Test', 'Chitra Test']);
    const turned = await put(d.id, { contact_ids: [c[2], c[0]] });
    expect(turned.contact_id).toBe(c[2]);
    expect(names(turned)).toEqual(['Asha Test']);
    // Changing only the first contact takes that person off the others.
    const first = await put(d.id, { contact_id: c[0] });
    expect([first.contact_id, names(first)]).toEqual([c[0], []]);
    expect(names(await put(d.id, { contact_ids: [c[0], c[1]] }))).toEqual(['Bala Test']);
    expect(await put(d.id, { contact_ids: [] })).toMatchObject({ contact_id: null, extra_contacts: [] });
    const log = (await admin.query(`SELECT count(*)::int AS n FROM deal_activities WHERE deal_id = $1 AND activity_type = 'contacts_change'`, [d.id])).rows[0].n;
    expect(log).toBe(3);
  });

  it('refuses a contact of another company, and keeps one the person cannot see', async () => {
    await expect(make({ contact_ids: [c[0], foreign] })).rejects.toThrow('That contact does not exist');
    await expect(make({ contact_ids: 'x' })).rejects.toThrow('must be a list');
    const d = await make({ contact_ids: [c[0], c[1]] });
    await admin.query('UPDATE contacts SET deleted_at = now() WHERE id = $1', [c[1]]);
    expect(names(await put(d.id, { contact_ids: [c[0], c[2]] }))).toEqual(['Chitra Test']);
    await admin.query('UPDATE contacts SET deleted_at = NULL WHERE id = $1', [c[1]]);
    expect(names(await as(() => deals.getDeal(tenant, d.id))).sort()).toEqual(['Bala Test', 'Chitra Test']);
  });

  it('a further contact finds the deal, sees it on their page, and goes with a copy', async () => {
    const d = await make({ name: 'Saree order', contact_ids: [c[0], c[1]], start_date: '2030-02-01' });
    expect(d.start_date).toBe('2030-02-01');
    expect((await as(() => deals.list(ctx(), { pipeline_id: pipe, search: 'bala' }))).deals.map((x: any) => x.id)).toContain(d.id);
    expect(((await as(() => contacts.getRelated(tenant, c[1]))) as any).deals.map((x: any) => x.id)).toContain(d.id);
    const copy = (await as(() => deals.createDeal(ctx(), { name: 'Copy', pipeline_id: pipe, contact_id: c[0] }, d.id))) as any;
    expect(names(copy)).toEqual(['Bala Test']);
  });

  it('a schedule hands on the contacts, waits before the deal starts and closes it after its length', async () => {
    const d = await make({ contact_ids: [c[0], c[1]] });
    const t = await repeat(d.id, { every: 1, unit: 'years', start_date: '2030-11-03', wait_days: 2, duration_days: 7 });
    expect(t).toMatchObject({ wait_days: 2, duration_days: 7, next_run: '2030-11-03', extra_contacts: [{ id: c[1], name: 'Bala Test' }] });
    expect(await sweep('2031-11-04')).toBe(2);
    const rows = await made(t.id);
    expect(rows.map((r) => [r.run_date, r.start_date, r.expected_close_date])).toEqual([['2030-11-03', '2030-11-05', '2030-11-12'], ['2031-11-03', '2031-11-05', '2031-11-12']]);
    expect(names(await as(() => deals.getDeal(tenant, rows[0].id)))).toEqual(['Bala Test']);
    expect((await as(() => recurring.get(ctx(), t.id))).next_run).toBe('2032-11-03');
    await expect(as(() => recurring.update(ctx(), t.id, { wait_days: -1 }))).rejects.toThrow('from 0 to 365');
    expect(await as(() => recurring.update(ctx(), t.id, { duration_days: null }))).toMatchObject({ duration_days: null, wait_days: 2 });
    await as(() => recurring.remove(ctx(), t.id));
  });

  it('a schedule from before sets no dates, and one that runs once ends', async () => {
    const d = await make({});
    const t = await repeat(d.id, { unit: 'days', end_kind: 'after', max_runs: 1 });
    expect(await sweep('2030-02-15')).toBe(1);
    expect((await made(t.id))[0]).toMatchObject({ start_date: null, expected_close_date: null });
    expect(await as(() => recurring.get(ctx(), t.id))).toMatchObject({ status: 'ended', runs_done: 1, next_run: null });
  });

  it('“Create deal” makes one now and leaves the schedule as it is', async () => {
    const d = await make({ value: 500000 });
    const t = await repeat(d.id, { end_kind: 'after', max_runs: 1 });
    const { deal_id } = await as(() => recurring.createNow(ctx(), t.id));
    await as(() => recurring.createNow(ctx(), t.id));
    expect(await as(() => deals.getDeal(tenant, deal_id))).toMatchObject({ value: 500000, status: 'open' });
    expect(await as(() => recurring.get(ctx(), t.id))).toMatchObject({ runs_done: 2, made_by_hand: 2, next_run: '2030-01-31', status: 'active' });
    // The repetition is still there on its date.
    expect(await sweep('2030-02-01')).toBe(1);
    await expect(as(() => recurring.createNow(ctx(vic), t.id), vic)).rejects.toThrow(/permission|role/);
    await expect(recurring.createNow({ tenantId: other, userId: ann }, t.id)).rejects.toThrow();
  });
});
