import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { RecurringDealsService, istToday } from '../src/recurring-deals/recurring-deals.service.js';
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
    await expect(as(ann, () => rec.update(ctx(ann), t.id, { unit: 'years' }))).rejects.toThrow(/days, weeks or months/);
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
  });
});
