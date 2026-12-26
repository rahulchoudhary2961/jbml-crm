import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { ReportsService } from '../src/reports/reports.service.js';
import { SalesPlanService, planStart } from '../src/reports/sales-plan.service.js';
import { requestWho } from '../src/common/request-context.js';

/** Sales plan by month, quarter, half-year and year, per person, per pipeline and for the company (CRM-43). Ann owns the company, Raj sells. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Sales plan', () => {
  let admin: Pool, db: DatabaseService, plan: SalesPlanService;
  let tenant: string, other: string, ann: string, raj: string, zed: string, sales: string, renewals: string, foreign: string;
  const q = async (sql: string, p: unknown[] = []) => (await admin.query(sql, p)).rows as any[];
  const as = <T>(who: string, fn: (c: { tenantId: string; userId: string }) => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId: who }, () => fn({ tenantId: t, userId: who }));
  const get = (who: string, query: object) => as(who, (c) => plan.get(c, query as any));
  const set = (who: string, body: object) => as(who, (c) => plan.set(c, body as any));
  const short = (r: { rows: any[] }) => r.rows.map((x) => [x.name, x.target_in_paise, x.target_deals, x.actual_in_paise, x.actual_deals]);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await q(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await q(`INSERT INTO tenants (name, plan) VALUES ('Plan', 'standard'), ('Plan B', 'standard') RETURNING id`)).map((r) => r.id);
    [ann, raj, zed] = (await q(`INSERT INTO users (email, full_name, password_hash) SELECT n || '.sp${Date.now()}@example.com', n, 'x' FROM unnest(ARRAY['Ann', 'Raj', 'Zed']) WITH ORDINALITY x(n, o) ORDER BY o RETURNING id`)).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, raj, zed, tenant, other]);
    [sales, renewals] = (await q(`INSERT INTO pipelines (tenant_id, name, position) VALUES ($1, 'Sales', 1), ($1, 'Renewals', 2) RETURNING id`, [tenant])).map((r) => r.id);
    foreign = (await q(`INSERT INTO pipelines (tenant_id, name) VALUES ($1, 'Theirs') RETURNING id`, [other]))[0].id;
    const won = (pipe: string, who: string | null, rs: number, at: string) =>
      q(`WITH s AS (INSERT INTO pipeline_stages (pipeline_id, name, position) VALUES ($2, 'Won ' || gen_random_uuid(), 9) RETURNING id)
         INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, value, status, status_updated_at) SELECT $1, 'D', $2, s.id, $3, $4, 'won', $5 FROM s`, [tenant, pipe, who, rs * 100, at]);
    // The last and first minutes of the half-year in India, to see where the edges fall.
    await won(sales, ann, 100, '2030-04-01T00:00:30+05:30');
    await won(sales, raj, 200, '2030-06-30T23:59:30+05:30');
    await won(renewals, raj, 400, '2030-07-01T00:00:30+05:30');
    await won(sales, null, 800, '2030-08-10T12:00:00+05:30');
    await won(sales, raj, 1600, '2030-10-01T00:00:30+05:30');
    await won(sales, raj, 3200, '2030-03-31T23:59:30+05:30');
    await q(`UPDATE deals SET status_updated_at = status_updated_at WHERE tenant_id = $1`, [tenant]);
    db = new DatabaseService();
    await db.onModuleInit();
    plan = new SalesPlanService(db);
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ann, raj, zed]]);
    await admin.end();
    await db?.onModuleDestroy();
  });

  it('starts half-years and years in April', () => {
    expect(['month', 'quarter', 'half', 'year'].map((p) => planStart(p as any, '2031-02-14'))).toEqual(['2031-02-01', '2031-01-01', '2030-10-01', '2030-04-01']);
    expect(['quarter', 'half', 'year'].map((p) => planStart(p as any, '2030-04-01'))).toEqual(['2030-04-01', '2030-04-01', '2030-04-01']);
    expect(planStart('half', '2030-09-30')).toBe('2030-04-01');
  });

  it('keeps a separate target for each period and subject, and counts what was won in it', async () => {
    await set(ann, { period: 'quarter', start: '2030-04-01', by: 'person', targets: [{ id: raj, amount_in_paise: 50000, deals: 3 }, { id: ann, amount_in_paise: 0, deals: null }] });
    await set(ann, { period: 'month', start: '2030-04-01', by: 'person', targets: [{ id: raj, amount_in_paise: 7 }] });
    expect(short(await get(ann, { period: 'quarter', start: '2030-04-01' }))).toEqual([['Ann', 0, null, 10000, 1], ['Raj', 50000, 3, 20000, 1]]);
    expect(short(await set(ann, { period: 'half', start: '2030-04-01', by: 'pipeline', targets: [{ id: sales, amount_in_paise: 100000 }, { id: renewals, deals: 2 }] }))).toEqual([['Sales', 100000, null, 110000, 3], ['Renewals', 0, 2, 40000, 1]]);
    expect(short(await set(ann, { period: 'year', start: '2030-04-01', by: 'company', targets: [{ amount_in_paise: 900000, deals: 10 }] }))).toEqual([['Whole company', 900000, 10, 310000, 5]]);
    // Setting again changes the target; an empty one takes it away.
    expect(short(await set(ann, { period: 'year', start: '2030-04-01', by: 'company', targets: [{ amount_in_paise: 5 }] }))[0].slice(0, 3)).toEqual(['Whole company', 5, null]);
    await set(ann, { period: 'year', start: '2030-04-01', by: 'company', targets: [{}] });
    expect(await q(`SELECT period, target_in_paise::int AS t FROM sales_targets WHERE tenant_id = $1 ORDER BY period, t`, [tenant])).toEqual([{ period: 'half', t: 0 }, { period: 'half', t: 100000 }, { period: 'month', t: 7 }, { period: 'quarter', t: 50000 }]);
    // The older page and the emailed report still read the month's targets only.
    const month = await as(ann, (c) => new ReportsService(db).salesPlan(c, { month: '2030-04' }));
    expect(month.rows.find((r) => r.user_id === raj)).toMatchObject({ target_in_paise: 7, target_deals: null });
  });

  it('shows a person without the right only their own line, and lets them set nothing', async () => {
    expect(short(await get(raj, { period: 'quarter', start: '2030-04-01' }))).toEqual([['Raj', 50000, 3, 20000, 1]]);
    expect((await get(raj, { period: 'half', start: '2030-04-01', by: 'pipeline' })).rows).toEqual([]);
    expect(await get(raj, { period: 'year', start: '2030-04-01', by: 'company' })).toMatchObject({ rows: [], can_set: false });
    await expect(set(raj, { period: 'month', start: '2030-04-01', by: 'company', targets: [{ amount_in_paise: 1 }] })).rejects.toThrow(/permission/);
  });

  it('refuses a wrong period or subject, and stays inside the company', async () => {
    await expect(get(ann, { period: 'quarter', start: '2030-05-01' })).rejects.toThrow(/first day of a quarter/);
    await expect(get(ann, { period: 'year', start: '2030-01-01' })).rejects.toThrow(/first day of a year/);
    await expect(get(ann, { period: 'toString' })).rejects.toThrow(/month, quarter, half or year/);
    await expect(set(ann, { period: 'month', by: 'company', targets: [{}] })).rejects.toThrow(/which period/);
    const put = (by: string, targets: object[]) => set(ann, { period: 'month', start: '2030-04-01', by, targets });
    await expect(put('pipeline', [{ id: foreign, amount_in_paise: 1 }])).rejects.toThrow(/pipelines from the list/);
    await expect(put('person', [{ id: zed, amount_in_paise: 1 }])).rejects.toThrow(/active members/);
    await expect(put('person', [{ amount_in_paise: 1 }])).rejects.toThrow(/Choose a person/);
    await expect(put('person', [{ id: raj }, { id: raj }])).rejects.toThrow(/only appear once/);
    await expect(put('company', [{ amount_in_paise: -1 }])).rejects.toThrow(/rupee amount/);
    expect(short(await as(zed, (c) => plan.get(c, { period: 'half', start: '2030-04-01', by: 'company' }), other))).toEqual([['Whole company', 0, null, 0, 0]]);
  });
});
