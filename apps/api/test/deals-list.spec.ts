import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { BadRequestException } from '@nestjs/common';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { ExportsService } from '../src/exports/exports.service.js';
import { SavedViewsService } from '../src/views/saved-views.service.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * The server-side deal list, board, columns and calendar (CRM-34), on the real database with row-level security and CRM roles on.
 * Mia is a Sales manager (reads everything, sees stage totals); Raj and Sue are Employees (their own deals, no totals).
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';
const BUCKETS = ['overdue', 'today', 'this_week', 'next_week', 'later', 'none'] as const;

describe('Deal list, board, columns and calendar', () => {
  let admin: Pool;
  let db: DatabaseService;
  let deals: DealsService, cf: CustomFieldsService;
  let tenant: string, other: string, ann: string, mia: string, raj: string, sue: string;
  let pipeline: string, otherPipeline: string, s1: string, s2: string, s3: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
  const ctx = (userId: string) => ({ tenantId: tenant, userId });
  const deal = async (name: string, owner: string, o: { stage?: string; value?: number; close?: string; status?: string; source?: string; company?: string; contact?: string; pipeline?: string; created?: string } = {}) =>
    (
      await admin.query(
        `INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id, value, win_probability, expected_close_date, status, source, company_id, contact_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 50, $7, $8, $9, $10, $11, COALESCE($12::timestamptz, now())) RETURNING id`,
        [tenant, o.pipeline ?? pipeline, o.stage ?? s1, name, owner, o.value ?? 0, o.close ?? null, o.status ?? 'open', o.source ?? null, o.company ?? null, o.contact ?? null, o.created ?? null]
      )
    ).rows[0].id as string;
  const list = (userId: string, raw: Record<string, unknown>, paging: { skip?: number; take?: number } = { take: 200 }) => as(userId, () => deals.list(ctx(userId), { pipeline_id: pipeline, ...raw }, paging));
  const names = async (userId: string, raw: Record<string, unknown>) => (await list(userId, raw)).deals.map((d: { name: string }) => d.name);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Deals List A'), ('Deals List B') RETURNING id`)).rows.map((r) => r.id);
    [ann, mia, raj, sue] = (
      await admin.query(
        `INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x') RETURNING id`,
        ['ann', 'mia', 'raj', 'sue'].map((n) => `${n}.dlist${stamp}@example.com`)
      )
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $5, 'member')`, [ann, mia, raj, sue, tenant]);
    const manager = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, manager, mia]);
    db = new DatabaseService();
    await db.onModuleInit();
    cf = new CustomFieldsService(db);
    deals = new DealsService(db, { notify: vi.fn() } as any, cf);
    [pipeline, otherPipeline] = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true), ($1, 'Renewals', false) RETURNING id`, [tenant])).rows.map((r) => r.id);
    [s1, s2, s3] = (
      await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Talking', 2, 30, '[]'), ($1, 'Proposal', 3, 60, '[]') RETURNING id`, [pipeline])
    ).rows.map((r) => r.id);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, mia, raj, sue]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('filters, searches, sorts and pages on the server', async () => {
    const acme = (await admin.query(`INSERT INTO companies (tenant_id, name, owner_id) VALUES ($1, 'Acme Traders', $2) RETURNING id`, [tenant, raj])).rows[0].id;
    const priya = (await admin.query(`INSERT INTO contacts (tenant_id, first_name, last_name, owner_id) VALUES ($1, 'Priya', 'Shah', $2) RETURNING id`, [tenant, raj])).rows[0].id;
    await deal('Alpha', raj, { stage: s1, value: 300000, close: '2031-01-10', source: 'Referral', company: acme });
    await deal('Bravo', raj, { stage: s2, value: 100000, close: '2031-02-10', source: 'Web', contact: priya });
    await deal('Charlie', sue, { stage: s2, value: 200000, close: '2031-03-10' });
    await deal('Delta won', raj, { stage: s3, value: 500000, status: 'won' });
    await deal('Echo lost', sue, { stage: s3, value: 50000, status: 'lost' });
    await deal('Elsewhere', raj, { pipeline: otherPipeline, stage: undefined });
    // Open by default, in this pipeline only.
    expect(await names(mia, { sort: 'name' })).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(await names(mia, { status: 'won' })).toEqual(['Delta won']);
    expect((await names(mia, { status: 'any' })).sort()).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta won', 'Echo lost']);
    // Search finds a deal by its name, its company, its contact or its source.
    expect(await names(mia, { search: 'acme' })).toEqual(['Alpha']);
    expect(await names(mia, { search: 'priya' })).toEqual(['Bravo']);
    expect(await names(mia, { search: 'referral' })).toEqual(['Alpha']);
    // Owner, stage and the close-date range.
    expect(await names(mia, { owner: sue })).toEqual(['Charlie']);
    expect((await names(mia, { stage: s2, sort: 'name' }))).toEqual(['Bravo', 'Charlie']);
    expect(await names(mia, { close_from: '2031-02-01', close_to: '2031-02-28' })).toEqual(['Bravo']);
    // Sorts, with the id as the tiebreak so pages never repeat.
    expect(await names(mia, { sort: 'value', dir: 'desc' })).toEqual(['Alpha', 'Charlie', 'Bravo']);
    // Deals with no company sort last, in a steady order after the one that has a company.
    const byCompany = await names(mia, { sort: 'company' });
    expect(byCompany[0]).toBe('Alpha');
    expect([...byCompany].sort()).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(await names(mia, { sort: 'company' })).toEqual(byCompany);
    // Stage order is the pipeline's own: Alpha is in the first stage, Bravo and Charlie share the second.
    const byStage = await names(mia, { sort: 'stage', dir: 'desc' });
    expect(byStage[2]).toBe('Alpha');
    expect(byStage.slice(0, 2).sort()).toEqual(['Bravo', 'Charlie']);
    // Employees see only their own deals; another company none.
    expect(await names(raj, { sort: 'name' })).toEqual(['Alpha', 'Bravo']);
    expect(await names(sue, {})).toEqual(['Charlie']);
    expect((await db.query('SELECT id FROM deals', [], { tenantId: other })).rows).toEqual([]);
    // Bad input is refused.
    await expect(list(mia, { sort: 'colour' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(list(mia, { status: 'maybe' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(list(mia, { close_from: 'soon' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('pages a long list in a stable order with the true total', async () => {
    for (let i = 0; i < 60; i++) await deal(`Page ${String(i).padStart(2, '0')}`, mia, { value: (i % 5) * 1000 });
    const seen: string[] = [];
    let total = 0;
    for (let skip = 0; skip < 60; skip += 25) {
      const page = await as(mia, () => deals.list(ctx(mia), { pipeline_id: pipeline, search: 'Page ', sort: 'value', dir: 'desc' }, { skip, take: 25 }));
      total = page.total;
      seen.push(...page.deals.map((d: { id: string }) => d.id));
    }
    expect(total).toBe(60);
    expect(new Set(seen).size).toBe(60);
    // A page past the end still reports the total.
    expect((await as(mia, () => deals.list(ctx(mia), { pipeline_id: pipeline, search: 'Page ' }, { skip: 500, take: 25 }))).total).toBe(60);
  });

  it('shows totals only to roles that may see them', async () => {
    const m = await list(mia, { search: 'Page ' });
    const sum = m.deals.reduce((n: number, d: { value: number }) => n + d.value, 0);
    expect(m.sums).toEqual({ value: sum, weighted: Math.round(sum / 2) });
    expect((await list(raj, {})).sums).toBeNull();
  });

  it('chips count one person, and each number is the list it opens', async () => {
    const soon = await deal('Chip soon', raj, { value: 1 });
    const late = await deal('Chip late', raj, { value: 1 });
    await deal('Chip idle', raj, { value: 1 });
    await admin.query(`INSERT INTO crm_activities (tenant_id, deal_id, kind, subject, deadline, responsible_id, created_by) VALUES ($1, $2, 'todo', 'x', now() + interval '3 minutes', $4, $4), ($1, $3, 'todo', 'x', now() - interval '2 hours', $4, $4)`, [tenant, soon, late, raj]);
    for (const [who, owner] of [[raj, raj], [mia, raj], [mia, sue]] as const) {
      const base = await list(who, { owner, search: 'Chip ' });
      expect(base.counters_for).toBe(owner);
      for (const c of ['incoming', 'current', 'overdue', 'today', 'pending', 'idle']) {
        expect((await list(who, { owner, search: 'Chip ', counter: c })).total, `${c} for ${owner} by ${who}`).toBe(base.counters[c]);
      }
    }
    const r = await list(raj, { search: 'Chip ' });
    expect(r.counters).toMatchObject({ current: 2, overdue: 1, idle: 1 });
    // Without an owner filter the chips are the asker's own.
    expect((await list(mia, { search: 'Chip ' })).counters_for).toBe(mia);
    expect((await list(mia, { search: 'Chip ' })).counters).toMatchObject({ current: 0, overdue: 0 });
  });

  it('gives the board a stage at a time, with each stage\'s true total and value', async () => {
    const board = await as(mia, () => deals.board(ctx(mia), { pipeline_id: pipeline, search: 'Page ' }, 10));
    const st = board.stages[s1];
    expect(st.total).toBe(60);
    expect(st.deals).toHaveLength(10);
    expect(st.value).toBe(Array.from({ length: 60 }, (_, i) => (i % 5) * 1000).reduce((a, b) => a + b, 0));
    // "Show more" continues in the same order: the list for that stage, from where the board stopped.
    const more = await as(mia, () => deals.list(ctx(mia), { pipeline_id: pipeline, search: 'Page ', stage: s1 }, { skip: 10, take: 10 }));
    expect(more.deals.map((d: { id: string }) => d.id)).not.toEqual(expect.arrayContaining(st.deals.map((d) => d.id as string)));
    const firstTwenty = (await as(mia, () => deals.list(ctx(mia), { pipeline_id: pipeline, search: 'Page ', stage: s1 }, { skip: 0, take: 20 }))).deals.map((d: { id: string }) => d.id);
    expect([...st.deals.map((d) => d.id as string), ...more.deals.map((d: { id: string }) => d.id)]).toEqual(firstTwenty);
    // Employees get no stage values and only their own deals.
    const emp = await as(raj, () => deals.board(ctx(raj), { pipeline_id: pipeline }, 10));
    expect(Object.values(emp.stages).every((s) => s.value === null)).toBe(true);
    expect(Object.values(emp.stages).flatMap((s) => s.deals).every((d) => d.owner_id === raj)).toBe(true);
    // Only open deals are on the board, and a pipeline is required.
    expect(Object.values(board.stages).flatMap((s) => s.deals).some((d) => d.status !== 'open')).toBe(false);
    await expect(as(mia, () => deals.board(ctx(mia), {}, 10))).rejects.toThrow(/pipeline_id is required/);
  });

  it('gives the Activities columns and the calendar from the server, equal to the list with the same filter', async () => {
    const cols = (await as(mia, () => deals.columns(ctx(mia), { pipeline_id: pipeline, search: 'Chip ', owner: raj }, 25))).columns;
    for (const b of BUCKETS) {
      const li = await list(mia, { search: 'Chip ', owner: raj, bucket: b });
      expect(cols[b].total, b).toBe(li.total);
      expect(cols[b].deals.map((d) => d.id as string).sort(), b).toEqual(li.deals.map((d) => d.id as string).sort());
    }
    // The calendar, by close date: each day's number is the list for that day.
    const cal = await as(mia, () => deals.calendar(ctx(mia), { pipeline_id: pipeline, cal_field: 'close', cal_from: '2031-01-01', cal_to: '2031-02-28' }));
    expect(Object.fromEntries(cal.days.map((d: { day: string; total: number }) => [d.day, d.total]))).toEqual({ '2031-01-10': 1, '2031-02-10': 1 });
    for (const d of cal.days) expect((await list(mia, { cal_field: 'close', cal_from: d.day, cal_to: d.day })).total).toBe(d.total);
    await expect(as(mia, () => deals.calendar(ctx(mia), { pipeline_id: pipeline, cal_field: 'value', cal_from: '2031-01-01', cal_to: '2031-01-31' }))).rejects.toThrow(/cal_field must be/);
    await expect(as(mia, () => deals.calendar(ctx(mia), { pipeline_id: pipeline, cal_field: 'close', cal_from: '2030-01-01', cal_to: '2031-12-31' }))).rejects.toThrow(/two months/);
    // Employees: their own only (Sue's Charlie closes in March).
    expect((await as(sue, () => deals.calendar(ctx(sue), { pipeline_id: pipeline, cal_field: 'close', cal_from: '2031-03-01', cal_to: '2031-03-31' }))).total).toBe(1);
  });

  it('sorts and filters by a custom field, and applies a bulk action to everything that matches', async () => {
    const field = await cf.create({ tenantId: tenant, userId: ann }, { entity: 'deal', label: 'Region', type: 'text' });
    const a = await deal('Bulk A', raj);
    const b = await deal('Bulk B', raj);
    const c = await deal('Bulk C', raj);
    await admin.query(`UPDATE deals SET custom = jsonb_build_object($2::text, 'south') WHERE id = $1`, [b, field.code]);
    await admin.query(`UPDATE deals SET custom = jsonb_build_object($2::text, 'north') WHERE id = $1`, [a, field.code]);
    // The filter matches text containing "o" (both values); the sort puts north before south, and descending reverses it.
    expect(await names(raj, { [field.code]: 'o', sort: field.code })).toEqual(['Bulk A', 'Bulk B']);
    expect(await names(raj, { [field.code]: 'o', sort: field.code, dir: 'desc' })).toEqual(['Bulk B', 'Bulk A']);
    expect(await names(raj, { [field.code]: 'south' })).toEqual(['Bulk B']);
    // "All matching" by filter hands the matching deals to Sue; the deal that does not match stays.
    await as(raj, () => deals.bulk(ctx(raj), { filter: { pipeline_id: pipeline, search: 'Bulk ', [field.code]: 'o' }, action: 'assign', owner_id: sue }));
    expect((await admin.query(`SELECT owner_id FROM deals WHERE id = ANY($1::uuid[]) ORDER BY name`, [[a, b, c]])).rows.map((x) => x.owner_id)).toEqual([sue, sue, raj]);
    await expect(as(raj, () => deals.bulk(ctx(raj), { filter: { pipeline_id: pipeline, search: 'zzz-no-match' }, action: 'assign', owner_id: sue }))).rejects.toThrow(/at least one/);
  });

  it('takes the same custom field filters in the list, chips, totals, board, Activities, calendar, saved views, export and bulk actions', async () => {
    const field = async (label: string, type: string, extra: Record<string, unknown> = {}) => (await cf.create({ tenantId: tenant, userId: ann }, { entity: 'deal', label, type, ...extra })).code as string;
    const tier = await field('Tier', 'list', { options: [{ label: 'Gold' }, { label: 'Tin' }] });
    const budget = await field('Budget', 'money');
    const visit = await field('Visit on', 'date');
    const secret = await field('Margin', 'number', { visible_to: [ann] });
    const [gold, tin] = (await admin.query(`SELECT options FROM custom_fields WHERE tenant_id = $1 AND code = $2`, [tenant, tier])).rows[0].options.map((o: { code: string }) => o.code);
    const make = async (name: string, stage: string, value: number, close: string, custom: Record<string, unknown>) => {
      const id = await deal(name, raj, { stage, value, close });
      await admin.query(`UPDATE deals SET custom = $2 WHERE id = $1`, [id, JSON.stringify(custom)]);
      return id;
    };
    const a = await make('Cf A', s1, 1000, '2031-05-10', { [tier]: gold, [budget]: 900000, [visit]: '2031-05-10', [secret]: 5 });
    const b = await make('Cf B', s2, 2000, '2031-05-20', { [tier]: gold, [budget]: 100000, [visit]: '2031-05-20', [secret]: 9 });
    const c = await make('Cf C', s1, 4000, '2031-05-10', { [tier]: tin, [budget]: 500000, [visit]: '2031-05-12' });
    const filter = { pipeline_id: pipeline, [tier]: gold };

    // The list, with its totals and chips. Money is typed in rupees; ranges are written 5..10.
    expect(await names(mia, { ...filter, sort: 'name' })).toEqual(['Cf A', 'Cf B']);
    expect((await list(mia, filter)).sums?.value).toBe(3000);
    expect(await names(mia, { [budget]: '4000..6000' })).toEqual(['Cf C']);
    expect(await names(mia, { [visit]: '2031-05-01..2031-05-15', sort: 'name' })).toEqual(['Cf A', 'Cf C']);
    expect(await names(mia, { ...filter, [visit]: '2031-05-01..2031-05-15', search: 'cf' })).toEqual(['Cf A']);
    const mine = await list(raj, filter);
    expect(mine.counters).toMatchObject({ idle: 2, overdue: 0 });
    expect((await list(raj, { ...filter, counter: 'idle' })).total).toBe(2);
    // The board, stage by stage, and the Activities columns.
    const board = await as(mia, () => deals.board(ctx(mia), filter));
    expect([board.stages[s1]?.total, board.stages[s2]?.total, board.stages[s3]?.total ?? 0]).toEqual([1, 1, 0]);
    expect(board.stages[s1].value).toBe(1000);
    const cols = (await as(mia, () => deals.columns(ctx(mia), filter))).columns;
    expect(BUCKETS.map((k) => cols[k].total)).toEqual([0, 0, 0, 0, 0, 2]);
    expect(cols.none.deals.map((d) => d.name as string).sort()).toEqual(['Cf A', 'Cf B']);
    // The calendar.
    const cal = await as(mia, () => deals.calendar(ctx(mia), { ...filter, cal_field: 'close', cal_from: '2031-05-01', cal_to: '2031-05-31' }));
    expect(cal.days.map((d: { day: string; total: number }) => [d.day, d.total])).toEqual([['2031-05-10', 1], ['2031-05-20', 1]]);
    // A saved view keeps the filter and the person's own column order, and opens the same deals.
    const views = new SavedViewsService(db);
    const saved = await as(mia, () => views.create(ctx(mia), { entity: 'deals', name: 'Gold', filters: { ...filter, status: 'open' }, columns: ['close', tier, 'value', 'company'], layout: 'list' }));
    expect(saved).toMatchObject({ filters: { ...filter, status: 'open' }, columns: ['close', tier, 'value', 'company'] });
    expect(await names(mia, { ...saved.filters, sort: 'name' })).toEqual(['Cf A', 'Cf B']);
    // The file.
    const file = await as(mia, () => new ExportsService(db, cf, null as never, deals, null as never, null as never, null as never).file(ctx(mia), 'deals', filter));
    expect(file.rows).toBe(2);
    expect(file.csv).toContain('Cf A');
    expect(file.csv).not.toContain('Cf C');
    // "All that match", for a change or a task on each.
    expect((await as(mia, () => deals.idsMatching(ctx(mia), filter))).sort()).toEqual([a, b].sort());
    expect((await as(mia, () => deals.bulk(ctx(mia), { filter, action: 'assign', owner_id: sue }))).updated).toBe(2);
    expect((await admin.query(`SELECT owner_id FROM deals WHERE id = ANY($1::uuid[]) ORDER BY name`, [[a, b, c]])).rows.map((x) => x.owner_id)).toEqual([sue, sue, raj]);

    // A field Mia may not see does not filter her list, so an old view still opens; a bulk action must not reach more than was asked for.
    expect((await list(mia, { ...filter, [secret]: '9..' })).total).toBe(2);
    expect(await names(ann, { ...filter, [secret]: '9..' })).toEqual(['Cf B']);
    for (const code of [secret, 'cf_00000000ff']) {
      await expect(as(mia, () => deals.bulk(ctx(mia), { filter: { ...filter, [code]: '9..' }, action: 'assign', owner_id: raj }))).rejects.toThrow(/no longer exists/);
      await expect(list(mia, { ...filter, sort: code })).rejects.toThrow(/sort must be one of/);
    }
    // A value the field cannot hold is refused, not ignored.
    await expect(list(mia, { [tier]: 'platinum' })).rejects.toThrow(/listed choices/);
    await expect(list(mia, { [budget]: 'a lot' })).rejects.toThrow(/enter a number/);
  });
});
