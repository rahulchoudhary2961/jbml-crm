import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { RecurringDealsService, istToday } from '../src/recurring-deals/recurring-deals.service.js';
import { RecordProductsService } from '../src/record-products/record-products.service.js';
import { CurrenciesService } from '../src/currencies/currencies.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * Recurring deals (CRM-37): a template makes a deal on its dates (India time), a missed date is made once, and a date is never made twice.
 * The sweep takes "now" so the tests move the clock instead of waiting. Schedules start in 2030 so a running API's own sweep leaves them alone.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Recurring deals', () => {
  let admin: Pool;
  let db: DatabaseService;
  let rec: RecurringDealsService;
  let tenant: string, other: string, ann: string, raj: string, sue: string, zed: string, viewer: string;
  let pipeline: string, stageB: string, otherPipeline: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const at = (iso: string) => new Date(iso);
  const mine = () => [tenant, other];
  let n = 0;
  const deal = async (owner: string, extra: Record<string, unknown> = {}) =>
    (await admin.query(
      `INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, value, owner_id, source, deal_type, custom, description) VALUES ($1, $2, $3, $4, 1500000, $5, 'Web', 'New business', $6, 'Monthly retainer') RETURNING id`,
      [tenant, `Retainer ${++n}`, pipeline, stageB, owner, JSON.stringify(extra)]
    )).rows[0].id as string;
  /** Makes a deal recurring and returns the template. */
  const make = async (schedule: Record<string, unknown>, owner = ann) => as(owner, async () => rec.create(ctx(owner), { deal_id: await deal(owner), ...schedule }));
  const made = async (templateId: string) =>
    (await admin.query(`SELECT r.run_date::text AS run_date, d.* FROM deal_recurring_runs r JOIN deals d ON d.id = r.deal_id WHERE r.template_id = $1 ORDER BY r.run_date`, [templateId])).rows;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 2 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    tenant = (await admin.query(`INSERT INTO tenants (name) VALUES ('Recurring A') RETURNING id`)).rows[0].id;
    other = (await admin.query(`INSERT INTO tenants (name) VALUES ('Recurring B') RETURNING id`)).rows[0].id;
    [ann, raj, sue, zed, viewer] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x'), ($5, 'x') RETURNING id`, ['ann', 'raj', 'sue', 'zed', 'vic'].map((x) => `${x}.rec${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $6, 'owner'), ($2, $6, 'member'), ($3, $6, 'member'), ($4, $7, 'owner'), ($5, $6, 'member')`, [ann, raj, sue, zed, viewer, tenant, other]);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    [, stageB] = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Talking', 2, 30, '[]') RETURNING id`, [pipeline])).rows.map((r) => r.id);
    otherPipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Other', true) RETURNING id`, [other])).rows[0].id;
    // Vic reads deals but may not add or change them.
    const role = (await admin.query(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Viewer') RETURNING id`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES ($1, $2, 'deal', 'read', 'all'), ($1, $2, 'deal', 'add', 'none'), ($1, $2, 'deal', 'edit', 'none')`, [role, tenant]);
    await admin.query(`DELETE FROM crm_role_members WHERE tenant_id = $1 AND user_id = $2`, [tenant, viewer]);
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, role, viewer]);
    db = new DatabaseService();
    await db.onModuleInit();
    rec = new RecurringDealsService(db);
  });
  // A sweep is for every template in the database, so each test starts with none left over from the one before.
  afterEach(async () => {
    await admin.query('DELETE FROM deal_recurring WHERE tenant_id IN ($1, $2)', [tenant, other]);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4, $5)', [ann, raj, sue, zed, viewer]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('makes the monthly deal on its date, copies the template, and says where it came from', async () => {
    const src = await deal(ann, { colour: 'red' });
    const t = await as(ann, () => rec.create(ctx(ann), { deal_id: src, every: 1, unit: 'months', start_date: '2030-03-15' }));
    expect(t).toMatchObject({ every: 1, unit: 'months', status: 'active', next_run: '2030-03-15', runs_done: 0, name: expect.stringMatching(/^Retainer/) });
    // The evening before (IST 14 March 23:59) nothing is made; at 00:00 IST on the 15th the deal appears.
    expect(await rec.sweep(at('2030-03-14T18:29:59Z'), mine())).toBe(0);
    expect(await rec.sweep(at('2030-03-14T18:30:00Z'), mine())).toBe(1);
    const [d] = await made(t.id);
    expect(d).toMatchObject({ run_date: '2030-03-15', tenant_id: tenant, owner_id: ann, pipeline_id: pipeline, stage_id: stageB, value: 1500000, source: 'Web', deal_type: 'New business', status: 'open', description: 'Monthly retainer' });
    expect(d.custom).toEqual({ colour: 'red' });
    expect(d.id).not.toBe(src);
    const line = (await admin.query(`SELECT body FROM deal_activities WHERE deal_id = $1 AND body LIKE 'Created by the recurring deal%'`, [d.id])).rows;
    expect(line).toHaveLength(1);
    expect(line[0].body).toContain('15 Mar 2030');
    const info = await as(ann, () => rec.forDeal(ctx(ann), d.id));
    expect(info.made_by).toMatchObject({ id: t.id, run_date: '2030-03-15' });
    expect((await as(ann, () => rec.forDeal(ctx(ann), src))).template?.id).toBe(t.id);
    expect((await as(ann, () => rec.get(ctx(ann), t.id)))).toMatchObject({ runs_done: 1, last_run: '2030-03-15', next_run: '2030-04-15' });
  });

  it('copies custom field values of the deal', async () => {
    const t = await make({ every: 1, unit: 'days', start_date: '2030-05-01' });
    await admin.query(`UPDATE deal_recurring SET custom = '{"region":"South"}' WHERE id = $1`, [t.id]);
    await rec.sweep(at('2030-05-01T00:00:00Z'), mine());
    expect((await made(t.id))[0].custom).toEqual({ region: 'South' });
  });

  it('never makes a date twice: two sweeps, and two sweeps at the same moment', async () => {
    const t = await make({ every: 1, unit: 'days', start_date: '2030-06-01' });
    expect(await rec.sweep(at('2030-06-01T05:00:00Z'), mine())).toBeGreaterThanOrEqual(1);
    expect(await rec.sweep(at('2030-06-01T05:00:00Z'), mine())).toBe(0);
    expect(await rec.sweep(at('2030-06-01T17:00:00Z'), mine())).toBe(0);
    expect(await made(t.id)).toHaveLength(1);
    await Promise.all([rec.sweep(at('2030-06-03T05:00:00Z'), mine()), rec.sweep(at('2030-06-03T05:00:00Z'), mine()), rec.sweep(at('2030-06-03T05:00:00Z'), mine())]);
    expect((await made(t.id)).map((d) => d.run_date)).toEqual(['2030-06-01', '2030-06-02', '2030-06-03']);
    // The run table itself refuses a second row for the same date, even if the sweep were bypassed.
    await expect(admin.query(`INSERT INTO deal_recurring_runs (tenant_id, template_id, run_date) VALUES ($1, $2, '2030-06-02')`, [tenant, t.id])).rejects.toThrow(/duplicate key/);
  });

  it('makes each missed date once, oldest first, after the server was down', async () => {
    const t = await make({ every: 1, unit: 'weeks', start_date: '2030-07-01' });
    expect(await rec.sweep(at('2030-07-30T06:00:00Z'), mine())).toBe(5); // 1, 8, 15, 22, 29 July
    const rows = await made(t.id);
    expect(rows.map((d) => d.run_date)).toEqual(['2030-07-01', '2030-07-08', '2030-07-15', '2030-07-22', '2030-07-29']);
    const runs = (await admin.query(`SELECT run_date::text FROM deal_recurring_runs WHERE template_id = $1 ORDER BY created_at, run_date`, [t.id])).rows.map((r) => r.run_date);
    expect(runs).toEqual(rows.map((d) => d.run_date));
    expect(await rec.sweep(at('2030-07-30T06:00:00Z'), mine())).toBe(0);
  });

  it('catches up at most 31 dates per sweep and finishes on the next', async () => {
    const t = await make({ every: 1, unit: 'days', start_date: '2031-01-01' });
    await rec.sweep(at('2031-03-01T06:00:00Z'), mine()); // 60 days due
    expect(await made(t.id)).toHaveLength(31);
    await rec.sweep(at('2031-03-01T06:00:00Z'), mine());
    expect(await made(t.id)).toHaveLength(60);
    await rec.sweep(at('2031-03-01T06:00:00Z'), mine());
    expect(await made(t.id)).toHaveLength(60);
  });

  it('stops after N runs', async () => {
    const t = await make({ every: 1, unit: 'days', start_date: '2030-08-01', end_kind: 'after', max_runs: 3 });
    await rec.sweep(at('2030-08-20T06:00:00Z'), mine());
    expect(await made(t.id)).toHaveLength(3);
    expect(await as(ann, () => rec.get(ctx(ann), t.id))).toMatchObject({ status: 'ended', next_run: null, runs_done: 3 });
    await rec.sweep(at('2030-09-20T06:00:00Z'), mine());
    expect(await made(t.id)).toHaveLength(3);
  });

  it('stops on the end date, keeping that day', async () => {
    const t = await make({ every: 2, unit: 'days', start_date: '2030-09-01', end_kind: 'on', end_date: '2030-09-07' });
    await rec.sweep(at('2030-10-20T06:00:00Z'), mine());
    expect((await made(t.id)).map((d) => d.run_date)).toEqual(['2030-09-01', '2030-09-03', '2030-09-05', '2030-09-07']);
    expect((await as(ann, () => rec.get(ctx(ann), t.id))).status).toBe('ended');
    await expect(make({ every: 1, unit: 'days', start_date: '2030-09-05', end_kind: 'on', end_date: '2030-09-01' })).rejects.toThrow(/before the start date/);
  });

  it('keeps the day of the month and clamps at month end, from the start date', async () => {
    const t = await make({ every: 1, unit: 'months', start_date: '2030-01-31' });
    await rec.sweep(at('2030-04-01T06:00:00Z'), mine());
    expect((await made(t.id)).map((d) => d.run_date)).toEqual(['2030-01-31', '2030-02-28', '2030-03-31']);
    const leap = await make({ every: 1, unit: 'months', start_date: '2032-01-31' });
    await rec.sweep(at('2032-03-05T06:00:00Z'), mine());
    expect((await made(leap.id)).map((d) => d.run_date)).toEqual(['2032-01-31', '2032-02-29']);
    const q = await make({ every: 3, unit: 'months', start_date: '2030-11-30' });
    await rec.sweep(at('2031-06-01T06:00:00Z'), mine());
    expect((await made(q.id)).map((d) => d.run_date)).toEqual(['2030-11-30', '2031-02-28', '2031-05-30']);
  });

  it('works on the India date: 18:30 UTC is midnight in India', async () => {
    const t = await make({ every: 1, unit: 'days', start_date: '2030-10-02' });
    expect(await rec.sweep(at('2030-10-01T18:29:59Z'), mine())).toBe(0);
    expect(await rec.sweep(at('2030-10-01T18:30:00Z'), mine())).toBe(1);
    expect((await made(t.id)).map((d) => d.run_date)).toEqual(['2030-10-02']);
    expect(await rec.sweep(at('2030-10-02T18:29:59Z'), mine())).toBe(0);
    expect(await rec.sweep(at('2030-10-02T18:31:00Z'), mine())).toBe(1);
  });

  it('starts today when the first date is already past, and never makes the past', async () => {
    const [y, m, d] = istToday().split('-').map(Number);
    const past = new Date(Date.UTC(y, m - 1, d - 3)).toISOString().slice(0, 10);
    const t = await make({ every: 1, unit: 'days', start_date: past });
    expect(t.next_run).toBe(istToday());
    await rec.sweep(undefined, mine());
    expect((await made(t.id)).map((x) => x.run_date)).toEqual([istToday()]);
  });

  it('makes nothing while paused, skips the paused dates on resume, and nothing once deleted', async () => {
    const t = await make({ every: 1, unit: 'days', start_date: '2030-11-01' });
    await as(ann, () => rec.setPaused(ctx(ann), t.id, true));
    expect(await rec.sweep(at('2030-11-05T06:00:00Z'), mine())).toBe(0);
    expect((await as(ann, () => rec.get(ctx(ann), t.id))).next_run).toBeNull();
    // Paused for days: on resume the dates in between are skipped, not made late.
    const [y, m, d] = istToday().split('-').map(Number);
    const startPast = new Date(Date.UTC(y, m - 1, d - 10)).toISOString().slice(0, 10);
    await admin.query(`UPDATE deal_recurring SET start_date = $2, next_index = 0 WHERE id = $1`, [t.id, startPast]);
    const back = await as(ann, () => rec.setPaused(ctx(ann), t.id, false));
    expect(back).toMatchObject({ status: 'active', next_run: istToday() });
    await as(ann, () => rec.remove(ctx(ann), t.id));
    expect(await rec.sweep(at('2031-12-05T06:00:00Z'), mine())).toBe(0);
    expect(await made(t.id)).toHaveLength(0);
    await expect(as(ann, () => rec.get(ctx(ann), t.id))).rejects.toThrow(/not found/i);
    // Deleting frees the deal to be made recurring again.
    const src = (await admin.query(`SELECT source_deal_id FROM deal_recurring WHERE id = $1`, [t.id])).rows[0].source_deal_id;
    await expect(as(ann, () => rec.create(ctx(ann), { deal_id: src, every: 1, unit: 'days', start_date: '2035-01-01' }))).resolves.toBeTruthy();
  });

  it('changes the schedule and the details for later runs', async () => {
    const t = await make({ every: 1, unit: 'days', start_date: '2030-12-01' });
    await rec.sweep(at('2030-12-01T06:00:00Z'), mine());
    const u = await as(ann, () => rec.update(ctx(ann), t.id, { name: 'Renamed retainer', value: 2000000, every: 1, unit: 'weeks', start_date: '2030-12-01', owner_id: raj }));
    expect(u).toMatchObject({ name: 'Renamed retainer', value: 2000000, unit: 'weeks', owner_id: raj, runs_done: 1, next_run: '2030-12-08' });
    await rec.sweep(at('2030-12-09T06:00:00Z'), mine());
    const rows = await made(t.id);
    expect(rows.map((r) => r.run_date)).toEqual(['2030-12-01', '2030-12-08']);
    expect(rows[1]).toMatchObject({ name: 'Renamed retainer', value: 2000000, owner_id: raj });
    await expect(as(ann, () => rec.update(ctx(ann), t.id, { every: 0 }))).rejects.toThrow(/1 to 365/);
    await expect(as(ann, () => rec.update(ctx(ann), t.id, { unit: 'decades' }))).rejects.toThrow(/days, weeks, months or years/);
    await expect(as(ann, () => rec.update(ctx(ann), t.id, {}))).rejects.toThrow(/Nothing to change/);
  });

  it('does not make a deal for an owner who has left, and says why', async () => {
    const t = await make({ every: 1, unit: 'days', start_date: '2031-06-01' }, raj);
    await admin.query(`UPDATE memberships SET status = 'deactivated' WHERE user_id = $1 AND tenant_id = $2`, [raj, tenant]);
    expect(await rec.sweep(at('2031-06-02T06:00:00Z'), mine())).toBe(0);
    expect((await admin.query(`SELECT last_error FROM deal_recurring WHERE id = $1`, [t.id])).rows[0].last_error).toMatch(/no longer active/);
    await admin.query(`UPDATE memberships SET status = 'active' WHERE user_id = $1 AND tenant_id = $2`, [raj, tenant]);
    await rec.sweep(at('2031-06-02T06:00:00Z'), mine());
    expect((await made(t.id)).map((x) => x.run_date)).toEqual(['2031-06-01', '2031-06-02']);
  });

  it('keeps companies apart: each deal belongs to its template company, and nobody sees another company\'s templates', async () => {
    const t = await make({ every: 1, unit: 'days', start_date: '2032-06-01' });
    const srcB = (await admin.query(`INSERT INTO deals (tenant_id, name, pipeline_id, owner_id) VALUES ($1, 'B deal', $2, $3) RETURNING id`, [other, otherPipeline, zed])).rows[0].id;
    const tb = await as(zed, () => rec.create(ctx(zed, other), { deal_id: srcB, every: 1, unit: 'days', start_date: '2032-06-01' }), other);
    await rec.sweep(at('2032-06-01T06:00:00Z'), mine());
    expect((await made(t.id))[0].tenant_id).toBe(tenant);
    expect((await made(tb.id))[0].tenant_id).toBe(other);
    expect((await as(zed, () => rec.list(ctx(zed, other)), other)).templates.map((x: { id: string }) => x.id)).toEqual([tb.id]);
    await expect(as(zed, () => rec.get(ctx(zed, other), t.id), other)).rejects.toThrow(/not found/i);
    await expect(as(zed, () => rec.update(ctx(zed, other), t.id, { name: 'Mine now' }), other)).rejects.toThrow(/not found/i);
    const aDeal = await deal(ann);
    await expect(as(zed, () => rec.create(ctx(zed, other), { deal_id: aDeal, every: 1, unit: 'days', start_date: '2032-06-01' }), other)).rejects.toThrow(/not found/i);
    await expect(as(zed, () => rec.remove(ctx(zed, other), t.id), other)).rejects.toThrow(/not found/i);
  });

  it('applies roles: no add or edit right means no schedule; own-level people see only their own', async () => {
    await expect(as(viewer, async () => rec.create(ctx(viewer), { deal_id: await deal(ann), every: 1, unit: 'days', start_date: '2033-01-01' }))).rejects.toThrow(/permission/);
    const mine = await make({ every: 1, unit: 'days', start_date: '2033-01-01' }, raj);
    const hers = await make({ every: 1, unit: 'days', start_date: '2033-01-01' }, sue);
    // Raj and Sue are Employees (their own records): each sees only their own schedules.
    const seenByRaj = (await as(raj, () => rec.list(ctx(raj)))).templates.map((x: { id: string }) => x.id);
    expect(seenByRaj).toContain(mine.id);
    expect(seenByRaj).not.toContain(hers.id);
    await expect(as(raj, () => rec.get(ctx(raj), hers.id))).rejects.toThrow(/not found/i);
    await expect(as(raj, () => rec.update(ctx(raj), hers.id, { name: 'Hijack' }))).rejects.toThrow(/not found/i);
    await expect(as(raj, () => rec.setPaused(ctx(raj), hers.id, true))).rejects.toThrow(/not found/i);
    // The owner of the company sees everything; Vic can read but not change.
    expect((await as(ann, () => rec.list(ctx(ann)))).templates.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining([mine.id, hers.id]));
    expect((await as(viewer, () => rec.list(ctx(viewer)))).templates.length).toBeGreaterThan(0);
    await expect(as(viewer, () => rec.update(ctx(viewer), mine.id, { name: 'Nope' }))).rejects.toThrow(/permission/);
    await expect(as(viewer, () => rec.remove(ctx(viewer), mine.id))).rejects.toThrow(/permission/);
  });

  it('makes nothing while the source deal is in the recycle bin, and goes on when it is restored', async () => {
    const src = await deal(ann);
    const t = await as(ann, () => rec.create(ctx(ann), { deal_id: src, every: 1, unit: 'days', start_date: '2036-01-01' }));
    // Binning is the owner's act (the database checks the delete right of whoever does it).
    const bin = async (sql: string) => {
      const c = await admin.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.system', 'on', true), set_config('app.user_id', $1, true), set_config('app.tenant_id', $2, true)`, [ann, tenant]);
        await c.query(sql, [src]);
        await c.query('COMMIT');
      } finally {
        c.release();
      }
    };
    await bin(`UPDATE deals SET deleted_at = now() WHERE id = $1`);
    expect(await rec.sweep(at('2036-01-05T06:00:00Z'), mine())).toBe(0);
    expect(await made(t.id)).toHaveLength(0);
    await bin(`UPDATE deals SET deleted_at = NULL WHERE id = $1`);
    await rec.sweep(at('2036-01-05T06:00:00Z'), mine());
    // The dates missed while it was binned are made once it is back.
    expect((await made(t.id)).map((d) => d.run_date)).toEqual(['2036-01-01', '2036-01-02', '2036-01-03', '2036-01-04', '2036-01-05']);
  });

  it('allows one schedule per deal', async () => {
    const src = await deal(ann);
    await as(ann, () => rec.create(ctx(ann), { deal_id: src, every: 1, unit: 'days', start_date: '2034-01-01' }));
    await expect(as(ann, () => rec.create(ctx(ann), { deal_id: src, every: 2, unit: 'days', start_date: '2034-01-01' }))).rejects.toThrow(/already recurring/);
    await expect(as(ann, () => rec.create(ctx(ann), { deal_id: src, every: 1, unit: 'days' }))).rejects.toThrow(/start date/);
    // Two people starting it at the same moment: one schedule, and a clear answer for the other.
    const both = await deal(ann);
    const r = await Promise.allSettled([1, 2].map(() => as(ann, () => rec.create(ctx(ann), { deal_id: both, every: 1, unit: 'days', start_date: '2034-01-01' }))));
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(String((r.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason)).toMatch(/already recurring/);
  });

  /** Products, currency and the amount (CRM-37 with CRM-09 and CRM-42). */
  describe('what every new deal gets', () => {
    let rp: RecordProductsService, deals: DealsService, currencies: CurrenciesService;
    let saree: string, stitching: string;
    const LINE = 'product_id, name, description, unit, hsn_sac_code, quantity, unit_price_in_paise, discount_percent, tax_rate, discount_in_paise, line_total_in_paise, tax_in_paise, purchase_price_in_paise';
    const linesOf = async (dealId: string) => (await admin.query(`SELECT ${LINE} FROM record_products WHERE deal_id = $1 ORDER BY position, created_at, id`, [dealId])).rows;
    /** A deal with no amount of its own yet, so it follows its products. */
    const empty = async (owner: string, o: { currency?: string; visible?: boolean } = {}) =>
      (await admin.query(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, currency, visible_to_all) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [tenant, `Supply ${++n}`, pipeline, stageB, owner, o.currency ?? 'INR', o.visible ?? true])).rows[0].id as string;
    const add = (owner: string, dealId: string, body: Record<string, unknown>) => as(owner, () => rp.addLine(ctx(owner), 'deals', dealId, body));
    const start = (owner: string, dealId: string, more: Record<string, unknown> = {}) => as(owner, () => rec.create(ctx(owner), { deal_id: dealId, every: 1, unit: 'days', start_date: '2040-01-01', ...more }));
    const row = async (dealId: string) => (await admin.query(`SELECT value, currency, value_manual, products_count, products_total_in_paise, visible_to_all, win_probability FROM deals WHERE id = $1`, [dealId])).rows[0];
    const role = async (name: string, levels: [string, string][], who: string) => {
      const id = (await admin.query(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, $2) RETURNING id`, [tenant, name])).rows[0].id;
      for (const [action, level] of levels) await admin.query(`INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES ($1, $2, 'deal', $3, $4)`, [id, tenant, action, level]);
      await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, id, who]);
      return () => admin.query('DELETE FROM crm_roles WHERE id = $1', [id]);
    };

    beforeAll(async () => {
      rp = new RecordProductsService(db);
      deals = new DealsService(db, { notify: vi.fn() } as any);
      currencies = new CurrenciesService(db);
      await as(ann, () => currencies.create(ctx(ann), { code: 'USD', rate: '90', rate_date: '2026-01-01' }));
      [saree, stitching] = (await admin.query(`INSERT INTO products (tenant_id, name, sku, hsn_sac_code, gst_rate, price_in_paise, unit, purchase_price_in_paise) VALUES ($1, 'Silk saree', 'SS', '5007', 5, 450000, 'pc', 300000), ($1, 'Stitching', 'ST', '9988', 18, 90000, 'visit', NULL) RETURNING id`, [tenant])).rows.map((r) => r.id);
    });

    it('carries the products, their total, the currency and the flag, and tells automation "created" and nothing else', async () => {
      const src = await empty(ann, { currency: 'USD' });
      await add(ann, src, { product_id: saree, quantity: 3, discount_percent: 10, description: 'Red border' });
      const full = await add(ann, src, { name: 'Courier', unit_price_in_paise: 1999, tax_rate: 18, unit: 'box' });
      await as(ann, () => rp.reorder(ctx(ann), 'deals', src, full.lines.map((l: { id: string }) => l.id).reverse()));
      expect(full.amount).toBe(full.totals.total);
      // Everything that could start by itself is listening: a rule, a "field changed" trigger, and workflows on "created" and "changed".
      await admin.query(`INSERT INTO automation_rules (tenant_id, entity, pipeline_id, stage, kind, type, name) VALUES ($1, 'deal', $2, $3, 'rule', 'comment', 'R'), ($1, 'deal', $2, $3, 'trigger', 'field_changed', 'T')`, [tenant, pipeline, stageB]);
      await admin.query(`INSERT INTO workflow_definitions (tenant_id, entity, name, start_mode) VALUES ($1, 'deal', 'On create', 'create'), ($1, 'deal', 'On change', 'change')`, [tenant]);
      try {
        const t = await start(ann, src);
        expect(t).toMatchObject({ currency: 'USD', value: full.totals.total, value_manual: false, products_count: 2, products_total: full.totals.total, same_as_deal: true });
        expect(await rec.sweep(at('2040-01-02T06:00:00Z'), mine())).toBe(2);
        const made2 = await made(t.id);
        expect(made2).toHaveLength(2);
        for (const d of made2) {
          expect(await row(d.id)).toEqual({ value: full.totals.total, currency: 'USD', value_manual: false, products_count: 2, products_total_in_paise: full.totals.total, visible_to_all: true, win_probability: 30 });
          expect(await linesOf(d.id)).toEqual(await linesOf(src));
          expect((await linesOf(d.id)).map((l) => [l.name, l.quantity, l.purchase_price_in_paise === null])).toEqual([['Courier', '1.00', true], ['Silk saree', '3.00', false]]);
          const events = (await admin.query(`SELECT kind, payload->>'event' AS event FROM crm_jobs WHERE payload->>'record_id' = $1 ORDER BY kind`, [d.id])).rows;
          expect(events).toEqual([{ kind: 'automation.event', event: 'entered' }, { kind: 'workflow.event', event: 'create' }]);
        }
        // The new deal is an ordinary one: its totals are the first deal's, in rupees at the rate of the day, and its amount follows its own lines.
        const seen = await as(ann, () => rp.get(ctx(ann), 'deals', made2[0].id));
        expect(seen.totals).toEqual((await as(ann, () => rp.get(ctx(ann), 'deals', src))).totals);
        expect((await as(ann, () => deals.list(ctx(ann), { pipeline_id: pipeline, search: made2[0].name }))).deals.find((x: { id: string }) => x.id === made2[0].id)).toMatchObject({ currency: 'USD', value_inr: full.totals.total * 90 });
        const more = await add(ann, made2[0].id, { product_id: stitching });
        expect(more).toMatchObject({ amount: more.totals.total, amount_manual: false });
        expect(more.totals.total).toBeGreaterThan(full.totals.total);
        expect((await row(made2[1].id)).value).toBe(full.totals.total);
      } finally {
        await admin.query('DELETE FROM automation_rules WHERE tenant_id = $1', [tenant]);
        await admin.query('DELETE FROM workflow_definitions WHERE tenant_id = $1', [tenant]);
      }
    });

    it('keeps an amount that was typed by hand, with the products beside it', async () => {
      const src = await deal(ann);
      const r = await add(ann, src, { product_id: saree });
      expect(r).toMatchObject({ amount: 1500000, amount_manual: true });
      const t = await start(ann, src);
      expect(t).toMatchObject({ value: 1500000, value_manual: true, products_count: 1, products_total: r.totals.total, same_as_deal: true });
      await rec.sweep(at('2040-01-01T06:00:00Z'), mine());
      expect(await row((await made(t.id))[0].id)).toMatchObject({ value: 1500000, value_manual: true, products_count: 1, products_total_in_paise: r.totals.total });
    });

    it('goes on when a product is removed from the catalogue, and for schedules from before products were kept', async () => {
      const gone = (await admin.query(`INSERT INTO products (tenant_id, name, sku, price_in_paise, gst_rate) VALUES ($1, 'Old stock', 'OLD', 10000, 0) RETURNING id`, [tenant])).rows[0].id;
      const src = await empty(ann);
      await add(ann, src, { product_id: gone, quantity: 2 });
      const t = await start(ann, src);
      await admin.query('DELETE FROM products WHERE id = $1', [gone]);
      const old = (await admin.query(
        `INSERT INTO deal_recurring (tenant_id, source_deal_id, name, pipeline_id, stage_id, value, owner_id, unit, every, start_date) VALUES ($1, $2, 'Old schedule', $3, $4, 70000, $5, 'days', 1, '2040-01-01') RETURNING id`,
        [tenant, await deal(ann), pipeline, stageB, ann]
      )).rows[0].id;
      await rec.sweep(at('2040-01-01T06:00:00Z'), mine());
      const [d] = await made(t.id);
      expect(await linesOf(d.id)).toEqual([expect.objectContaining({ product_id: null, name: 'Old stock', quantity: '2.00', unit_price_in_paise: 10000 })]);
      expect(await row(d.id)).toMatchObject({ value: 20000, value_manual: false, products_count: 1 });
      expect(await row((await made(old))[0].id)).toMatchObject({ value: 70000, value_manual: true, products_count: 0, products_total_in_paise: 0 });
      expect((await admin.query('SELECT last_error FROM deal_recurring WHERE id = ANY($1::uuid[])', [[t.id, old]])).rows.map((x) => x.last_error)).toEqual([null, null]);
    });

    it('takes the products and amount from the deal again when asked, for the deals made from then on', async () => {
      const src = await empty(ann);
      const one = await add(ann, src, { product_id: saree });
      const t = await start(ann, src);
      await rec.sweep(at('2040-01-01T06:00:00Z'), mine());
      const two = await add(ann, src, { product_id: stitching, quantity: 2 });
      // The deal changed; the schedule says so and goes on with what it had.
      const box = await as(ann, () => rec.forDeal(ctx(ann), src));
      expect(box.template).toMatchObject({ products_count: 1, value: one.totals.total, same_as_deal: false });
      expect(box.deal).toEqual({ value: two.totals.total, currency: 'INR', products_count: 2 });
      await rec.sweep(at('2040-01-02T06:00:00Z'), mine());
      expect(await as(ann, () => rec.refresh(ctx(ann), t.id))).toMatchObject({ products_count: 2, value: two.totals.total, products_total: two.totals.total, value_manual: false, same_as_deal: true, runs_done: 2, next_run: '2040-01-03' });
      await rec.sweep(at('2040-01-03T06:00:00Z'), mine());
      const all = await made(t.id);
      expect(all.map((d) => d.products_count)).toEqual([1, 1, 2]);
      expect(all.map((d) => d.value)).toEqual([one.totals.total, one.totals.total, two.totals.total]);
      expect(await linesOf(all[2].id)).toEqual(await linesOf(src));
      // Its products taken away and an amount typed: that comes along as well.
      for (const l of two.lines) await as(ann, () => rp.removeLine(ctx(ann), 'deals', src, l.id));
      await as(ann, () => deals.updateDeal(ctx(ann), src, { value: 123400, currency: 'USD' }));
      expect(await as(ann, () => rec.refresh(ctx(ann), t.id))).toMatchObject({ products_count: 0, products_total: 0, value: 123400, currency: 'USD', value_manual: true, same_as_deal: true });
      expect((await admin.query(`SELECT count(*)::int AS n FROM deal_activities WHERE deal_id = $1 AND body LIKE '%took the products and amount%'`, [src])).rows[0].n).toBe(2);
    });

    it('refuses to take from a deal that is gone, and from anyone who may not change the schedule', async () => {
      const src = await empty(sue);
      await add(sue, src, { product_id: saree });
      const t = await start(sue, src);
      await expect(as(raj, () => rec.refresh(ctx(raj), t.id))).rejects.toThrow(/not found/i);
      await expect(as(zed, () => rec.refresh(ctx(zed, other), t.id), other)).rejects.toThrow(/not found/i);
      await expect(as(viewer, () => rec.refresh(ctx(viewer), t.id))).rejects.toThrow(/permission/);
      // Someone who sees every deal but changes only their own is told so, for every change of the schedule.
      const drop = await role('Reader of all', [['read', 'all'], ['add', 'all'], ['edit', 'own']], raj);
      try {
        for (const act of [() => rec.refresh(ctx(raj), t.id), () => rec.update(ctx(raj), t.id, { name: 'Mine' }), () => rec.setPaused(ctx(raj), t.id, true), () => rec.remove(ctx(raj), t.id)]) {
          await expect(as(raj, act as () => Promise<unknown>)).rejects.toThrow(/does not let you change it/);
        }
        // The database itself refuses their hand on the lines, and lets them read.
        expect((await as(raj, () => db.query('SELECT name FROM deal_recurring_products WHERE template_id = $1', [t.id], ctx(raj)))).rows).toEqual([{ name: 'Silk saree' }]);
        expect((await as(raj, () => db.query('DELETE FROM deal_recurring_products WHERE template_id = $1 RETURNING id', [t.id], ctx(raj)))).rows).toEqual([]);
        await expect(as(raj, () => db.query(`INSERT INTO deal_recurring_products (tenant_id, template_id, name, quantity, unit_price_in_paise, line_total_in_paise) VALUES ($1, $2, 'x', 1, 1, 1)`, [tenant, t.id], ctx(raj)))).rejects.toThrow(/row-level security/);
      } finally {
        await drop();
      }
      // With their own records only, or in another company, the lines are not there at all.
      expect((await as(raj, () => db.query('SELECT id FROM deal_recurring_products', [], ctx(raj)))).rows).toEqual([]);
      expect((await as(zed, () => db.query('SELECT id FROM deal_recurring_products', [], ctx(zed, other)), other)).rows).toEqual([]);
      const before = await as(sue, () => rec.get(ctx(sue), t.id));
      await admin.query('DELETE FROM deals WHERE id = $1', [src]);
      await expect(as(sue, () => rec.refresh(ctx(sue), t.id))).rejects.toThrow(/nothing to take/);
      expect(await as(sue, () => rec.get(ctx(sue), t.id))).toMatchObject({ value: before.value, products_count: 1, same_as_deal: null });
    });

    it('lets the amount be typed on the schedule, and follow the products again', async () => {
      const src = await empty(ann);
      const r = await add(ann, src, { product_id: saree });
      const t = await start(ann, src);
      const change = (body: Record<string, unknown>) => as(ann, () => rec.update(ctx(ann), t.id, body));
      // The same amount sent back with another change is not "typed".
      expect(await change({ name: 'Every month', value: r.totals.total })).toMatchObject({ value: r.totals.total, value_manual: false, same_as_deal: true });
      expect(await change({ value: 999900 })).toMatchObject({ value: 999900, value_manual: true, products_count: 1, same_as_deal: false });
      await rec.sweep(at('2040-01-01T06:00:00Z'), mine());
      expect(await row((await made(t.id))[0].id)).toMatchObject({ value: 999900, value_manual: true, products_total_in_paise: r.totals.total });
      expect(await change({ value: null })).toMatchObject({ value: r.totals.total, value_manual: false, same_as_deal: true });
      // Zero is an amount like any other.
      expect(await change({ value: 0 })).toMatchObject({ value: 0, value_manual: true });
      // Without products, no amount is no amount.
      const bare = await start(ann, await deal(ann));
      expect(await as(ann, () => rec.update(ctx(ann), bare.id, { value: null }))).toMatchObject({ value: null, value_manual: false, products_count: 0 });
      await expect(change({ value: -5 })).rejects.toThrow(/0 or more/);
    });

    it('is as visible as its deal: a hidden deal does not repeat as deals everyone can see', async () => {
      const src = await empty(sue, { visible: false });
      await add(sue, src, { product_id: saree });
      const t = await start(sue, src);
      const open = await start(sue, await deal(sue));
      const drop = await role('Shared', [['read', 'shared'], ['add', 'all'], ['edit', 'shared']], raj);
      try {
        const seen = async () => (await as(raj, () => rec.list(ctx(raj)))).templates.map((x: { id: string }) => x.id);
        expect(await seen()).toEqual([open.id]);
        await expect(as(raj, () => rec.update(ctx(raj), t.id, { name: 'Peek' }))).rejects.toThrow(/not found/i);
        expect((await as(raj, () => db.query('SELECT id FROM deal_recurring_products', [], ctx(raj)))).rows).toEqual([]);
        await rec.sweep(at('2040-01-01T06:00:00Z'), mine());
        expect(await row((await made(t.id))[0].id)).toMatchObject({ visible_to_all: false });
        expect(await row((await made(open.id))[0].id)).toMatchObject({ visible_to_all: true });
        // Shown to everyone, or hidden, later on: the schedule follows its deal.
        const show = (yes: boolean) => as(ann, () => deals.bulk(ctx(ann), { ids: [src], action: 'visibility', visible_to_all: yes }));
        await show(true);
        expect((await seen()).sort()).toEqual([open.id, t.id].sort());
        await as(raj, () => rec.update(ctx(raj), t.id, { name: 'Now I may' }));
        await show(false);
        expect(await seen()).toEqual([open.id]);
        await rec.sweep(at('2040-01-02T06:00:00Z'), mine());
        expect((await made(t.id)).map((d) => d.visible_to_all)).toEqual([false, false]);
      } finally {
        await drop();
      }
    });
  });
});
