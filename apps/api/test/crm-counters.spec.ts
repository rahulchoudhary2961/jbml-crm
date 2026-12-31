import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { BadRequestException } from '@nestjs/common';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { NotificationsService } from '../src/collab/notifications.service.js';
import { ActivitiesService } from '../src/activities/activities.service.js';
import { CrmSettingsController } from '../src/crm-lists/crm-settings.controller.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * Counters and focus (CRM-32), on the real database with row-level security and CRM roles on.
 * Raj and Sue are Employees (own records only); Mia is a Sales manager; Ann owns the company.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const COUNTERS = ['incoming', 'current', 'overdue', 'today', 'pending', 'idle'] as const;

describe('Counters and focus', () => {
  let admin: Pool;
  let db: DatabaseService;
  let act: ActivitiesService, leads: LeadsService, deals: DealsService, conversion: LeadConversionService, settings: CrmSettingsController;
  let tenant: string, other: string, ann: string, mia: string, raj: string, sue: string;
  let pipeline: string, stageA: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
  const ctx = (userId: string) => ({ tenantId: tenant, userId });
  const lead = async (name: string, owner: string, status = 'new') =>
    (await admin.query(`INSERT INTO leads (tenant_id, name, status, owner_id) VALUES ($1, $2, $3, $4) RETURNING id`, [tenant, name, status, owner])).rows[0].id as string;
  const mkDeal = async (name: string, owner: string, status = 'open') =>
    (await admin.query(`INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id, status) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [tenant, pipeline, stageA, name, owner, status])).rows[0].id as string;
  /** An open activity straight into the table, with the deadline the test wants. */
  const todo = (parent: { lead?: string; deal?: string }, deadlineMs: number | null, who: string, extra: { kind?: string; incoming?: string } = {}) =>
    admin.query(
      `INSERT INTO crm_activities (tenant_id, lead_id, deal_id, kind, incoming_kind, subject, deadline, responsible_id, created_by)
       VALUES ($1, $2, $3, $4, $5, 'Item', $6, $7, $8) RETURNING id`,
      [tenant, parent.lead ?? null, parent.deal ?? null, extra.kind ?? 'todo', extra.incoming ?? null, deadlineMs === null ? null : new Date(Date.now() + deadlineMs).toISOString(), who, extra.kind === 'incoming' ? null : who]
    );
  const names = async (userId: string, raw: Record<string, unknown>) =>
    (await as(userId, () => leads.list(ctx(userId), raw, { take: 200 }))).leads.map((l: { name: string }) => l.name).sort();
  const page = (userId: string, raw: Record<string, unknown>) => as(userId, () => leads.list(ctx(userId), raw, { take: 200 }));
  const attention = async (table: 'leads' | 'deals', id: string) => (await admin.query(`SELECT attention_at FROM ${table} WHERE id = $1`, [id])).rows[0].attention_at as Date | null;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Counters A'), ('Counters B') RETURNING id`)).rows.map((r) => r.id);
    [ann, mia, raj, sue] = (
      await admin.query(
        `INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x') RETURNING id`,
        ['ann', 'mia', 'raj', 'sue'].map((n) => `${n}.cnt${stamp}@example.com`)
      )
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $5, 'member')`, [ann, mia, raj, sue, tenant]);
    const manager = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, manager, mia]);

    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    act = new ActivitiesService(db, new NotificationsService(db));
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, { notify: vi.fn() } as any, new LeadStagesService(db), cf);
    deals = new DealsService(db, { notify: vi.fn() } as any, cf);
    conversion = new LeadConversionService(db, { notify: vi.fn() } as any, cf);
    settings = new CrmSettingsController(db);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    stageA = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [pipeline])).rows[0].id;
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, mia, raj, sue]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('counts one person\'s records, and each chip\'s number is the list it opens', async () => {
    // Raj's leads, each in exactly one situation. Deadlines sit well away from the 15-minute window.
    const inc = await lead('Raj incoming', raj);
    await todo({ lead: inc }, null, raj, { kind: 'incoming', incoming: 'enquiry' });
    const soon = await lead('Raj due soon', raj);
    await todo({ lead: soon }, 3 * MIN, raj);
    const late = await lead('Raj overdue', raj);
    await todo({ lead: late }, -2 * HOUR, raj);
    const later = await lead('Raj later', raj);
    await todo({ lead: later }, 2 * DAY, raj);
    await lead('Raj idle', raj);
    const closed = await lead('Raj closed', raj, 'converted');
    await todo({ lead: closed }, -2 * HOUR, raj);
    // Sue has one of her own, and an unowned lead is nobody's.
    const hers = await lead('Sue overdue', sue);
    await todo({ lead: hers }, -1 * HOUR, sue);
    await lead('Nobody idle', mia);

    const rajPage = await page(raj, {});
    expect(rajPage.counters_for).toBe(raj);
    expect(rajPage.counters).toMatchObject({ incoming: 1, current: 2, overdue: 1, idle: 1 });
    expect(await names(raj, { counter: 'incoming' })).toEqual(['Raj incoming']);
    expect(await names(raj, { counter: 'current' })).toEqual(['Raj due soon', 'Raj overdue']);
    expect(await names(raj, { counter: 'overdue' })).toEqual(['Raj overdue']);
    expect(await names(raj, { counter: 'idle' })).toEqual(['Raj idle']);
    // The closed lead's overdue to-do counts nowhere.
    for (const c of COUNTERS) expect((await names(raj, { counter: c })).includes('Raj closed')).toBe(false);

    // For every chip and every person the number equals what its filter lists. (A chip sets the owner as well as the counter.)
    for (const [who, owner] of [[raj, raj], [sue, sue], [mia, raj], [mia, sue], [ann, raj]] as const) {
      const base = await page(who, { owner });
      expect(base.counters_for).toBe(owner);
      for (const c of COUNTERS) {
        const filtered = await page(who, { owner, counter: c });
        expect(filtered.total, `${c} for ${owner} seen by ${who}`).toBe(base.counters[c]);
      }
    }
    // Without an Owner filter the chips are "my" counts: a manager with no leads of their own sees their own, not the company's.
    const miaPage = await page(mia, {});
    expect(miaPage.counters_for).toBe(mia);
    expect(miaPage.counters).toMatchObject({ incoming: 0, current: 0, overdue: 0, idle: 1 });
    // An Employee asking for someone else's counters gets nothing of theirs: the role hides the records.
    expect((await page(sue, { owner: raj })).counters).toMatchObject({ incoming: 0, current: 0, overdue: 0, idle: 0 });
    // Sue's own.
    expect((await page(sue, {})).counters).toMatchObject({ overdue: 1, current: 1 });
  });

  it('still reads the old "planned" id as "pending", and refuses an unknown one', async () => {
    expect(await names(raj, { counter: 'planned' })).toEqual(await names(raj, { counter: 'pending' }));
    expect(await names(raj, { counter: 'pending' })).toEqual(['Raj due soon', 'Raj later']);
    await expect(page(raj, { counter: 'bogus' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('moves an item into "planned" when the company widens the window', async () => {
    const half = await lead('Half hour', raj);
    await todo({ lead: half }, 30 * MIN, raj);
    expect(await names(raj, { counter: 'current' })).not.toContain('Half hour');
    await expect(settings.save(ctx(ann), { planned_window_minutes: 0 })).rejects.toThrow(/from 1 to 1440/);
    await expect(settings.save(ctx(ann), { planned_window_minutes: 1441 })).rejects.toThrow(/from 1 to 1440/);
    await expect(settings.save(ctx(ann), { planned_window_minutes: 1.5 })).rejects.toThrow(/from 1 to 1440/);
    await expect(settings.save(ctx(ann), {})).rejects.toThrow(/Nothing to change/);
    await expect(settings.save(ctx(raj), { planned_window_minutes: 60 })).rejects.toThrow(/permission/);
    expect(await settings.save(ctx(ann), { planned_window_minutes: 60 })).toEqual({ repeat_scenario: 'open', repeat_sales: true, planned_window_minutes: 60, crm_mode: 'classic', allow_free_product_lines: true, quote_valid_days: null, auto_merge_duplicates: false, deal_cycle_days: null, close_date_on_finish: false, default_lead_view: 'list', default_deal_view: 'board', default_invoice_view: 'list', close_on_convert: [], relative_times: false, hide_status_days: null, name_format: 'first_last' });
    expect(await names(raj, { counter: 'current' })).toContain('Half hour');
    // The other setting is untouched by saving one.
    expect(await settings.save(ctx(ann), { repeat_sales: false })).toEqual({ repeat_scenario: 'open', repeat_sales: false, planned_window_minutes: 60, crm_mode: 'classic', allow_free_product_lines: true, quote_valid_days: null, auto_merge_duplicates: false, deal_cycle_days: null, close_date_on_finish: false, default_lead_view: 'list', default_deal_view: 'board', default_invoice_view: 'list', close_on_convert: [], relative_times: false, hide_status_days: null, name_format: 'first_last' });
    await settings.save(ctx(ann), { planned_window_minutes: 15, repeat_sales: true });
    expect(await names(raj, { counter: 'current' })).not.toContain('Half hour');
  });

  it('shows each person\'s counters side by side, within the asker\'s role', async () => {
    const all = (await as(mia, () => leads.countersByPerson(ctx(mia), {}))).people as { owner_id: string; incoming: number; current: number; overdue: number; idle: number }[];
    expect(all.find((p) => p.owner_id === raj)).toMatchObject({ incoming: 1, current: 2, overdue: 1 });
    expect(all.find((p) => p.owner_id === sue)).toMatchObject({ overdue: 1, current: 1 });
    // An Employee gets only themselves.
    const mine = (await as(sue, () => leads.countersByPerson(ctx(sue), {}))).people as { owner_id: string }[];
    expect(mine.map((p) => p.owner_id)).toEqual([sue]);
  });

  it('flags open deals for the board, the same for everyone who can see them', async () => {
    const dInc = await mkDeal('Deal incoming', raj);
    await todo({ deal: dInc }, null, raj, { kind: 'incoming', incoming: 'enquiry' });
    const dLate = await mkDeal('Deal overdue', raj);
    await todo({ deal: dLate }, -3 * HOUR, raj);
    const dSoon = await mkDeal('Deal due soon', raj);
    await todo({ deal: dSoon }, 4 * MIN, raj);
    await mkDeal('Deal idle', raj);
    const won = await mkDeal('Deal won', raj, 'won');
    await todo({ deal: won }, -3 * HOUR, raj);
    const flags = async (userId: string) =>
      Object.fromEntries(
        (await as(userId, () => deals.getDealsByPipeline(tenant, pipeline, 'all'))).map((d: any) => [d.name, [d.has_incoming, d.is_current, d.is_overdue, d.is_idle].map((x) => (x ? 1 : 0)).join('')])
      );
    const m = await flags(mia);
    expect(m).toMatchObject({ 'Deal incoming': '1000', 'Deal overdue': '0110', 'Deal due soon': '0100', 'Deal idle': '0001', 'Deal won': '0000' });
    // Raj sees the same labels on his own; Sue sees none of his deals.
    expect(await flags(raj)).toMatchObject(m);
    expect(await flags(sue)).toEqual({});
  });

  it('puts a record in focus for a new incoming item or a note from someone else, and takes it out when the owner responds', async () => {
    const l = await lead('Focus lead', raj);
    expect(await attention('leads', l)).toBeNull();
    // A note by the owner never sets it; one by someone else does; the owner's own note clears it.
    await as(raj, () => leads.addNote(ctx(raj), l, 'My own note'));
    expect(await attention('leads', l)).toBeNull();
    await as(mia, () => leads.addNote(ctx(mia), l, 'Manager comment'));
    expect(await attention('leads', l)).not.toBeNull();
    await as(raj, () => leads.addNote(ctx(raj), l, 'Replying'));
    expect(await attention('leads', l)).toBeNull();

    // An incoming item sets it; two open ones keep it until the last is finished.
    const i1 = (await todo({ lead: l }, null, raj, { kind: 'incoming', incoming: 'enquiry' })).rows[0].id;
    const i2 = (await todo({ lead: l }, null, raj, { kind: 'incoming', incoming: 'payment' })).rows[0].id;
    expect(await attention('leads', l)).not.toBeNull();
    await as(raj, () => act.complete(ctx(raj), i1));
    expect(await attention('leads', l)).not.toBeNull();
    await as(raj, () => act.remove(ctx(raj), i2));
    expect(await attention('leads', l)).toBeNull();

    // The owner scheduling something of their own is a response too; a manager doing so is not.
    await todo({ lead: l }, null, raj, { kind: 'incoming', incoming: 'chat' });
    await as(mia, () => act.create(ctx(mia), { type: 'lead', id: l, kind: 'call' }));
    expect(await attention('leads', l)).not.toBeNull();
    await as(raj, () => act.create(ctx(raj), { type: 'lead', id: l, kind: 'call' }));
    expect(await attention('leads', l)).toBeNull();

    // Deals work the same way.
    const d = await mkDeal('Focus deal', raj);
    await admin.query(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, user_id, body) VALUES ($1, $2, 'note', $3, 'From the manager')`, [tenant, d, mia]);
    expect(await attention('deals', d)).not.toBeNull();
    await admin.query(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, user_id, body) VALUES ($1, $2, 'note', $3, 'Owner reply')`, [tenant, d, raj]);
    expect(await attention('deals', d)).toBeNull();
  });

  it('lists records in focus first under the default sort, and keeps an explicit sort', async () => {
    const owner = await tenantOwnerFor();
    const a = await lead('Zz focus first', owner);
    await lead('Aa newer plain', owner);
    await new Promise((r) => setTimeout(r, 15));
    await lead('Bb newest plain', owner);
    await as(mia, () => leads.addNote(ctx(mia), a, 'Look at this'));
    const order = async (raw: Record<string, unknown>) => (await as(mia, () => leads.list(ctx(mia), { owner, search: ' ', ...raw }, { take: 50 }))).leads.map((x: { name: string }) => x.name).filter((n: string) => /focus first|newer plain|newest plain/.test(n));
    // The default order is newest first, but the one in focus leads.
    expect((await order({}))[0]).toBe('Zz focus first');
    // The person chose a sort: it is followed, not overridden.
    expect(await order({ sort: 'name', dir: 'asc' })).toEqual(['Aa newer plain', 'Bb newest plain', 'Zz focus first']);
    const board = (await as(mia, () => deals.getDealsByPipeline(tenant, pipeline, 'all'))).map((d: { name: string }) => d.name);
    // "Deal incoming" has an open incoming item, so it is the one in focus; the board puts it first though it is not the newest.
    expect(board[0]).toBe('Deal incoming');
    expect(board.indexOf('Focus deal')).toBeGreaterThan(0);
  });

  it('does not put a converted deal in focus for the history copied onto it', async () => {
    const l = await lead('Convert me', raj);
    await as(mia, () => leads.addNote(ctx(mia), l, 'Manager note on the lead'));
    const r = await as(raj, () => conversion.convertLead(ctx(raj), l, { pipeline_id: pipeline }));
    expect(await attention('deals', r.deal!.id as string)).toBeNull();
  });

  it('keeps each record\'s stored open-item summary equal to its source rows through every kind of change', async () => {
    /** Records whose stored summary differs from what their tasks and activities say. Must always be none. */
    const stale = async () =>
      (
        await admin.query(
          `SELECT 'lead' AS kind, l.name FROM leads l, LATERAL crm_item_summary('lead', l.id) s
            WHERE l.tenant_id = $1 AND (l.todo_deadlines, l.todo_undated, l.incoming_count) IS DISTINCT FROM (s.deadlines, s.undated, s.incoming)
           UNION ALL
           SELECT 'deal', d.name FROM deals d, LATERAL crm_item_summary('deal', d.id) s
            WHERE d.tenant_id = $1 AND (d.todo_deadlines, d.todo_undated, d.incoming_count) IS DISTINCT FROM (s.deadlines, s.undated, s.incoming)`,
          [tenant]
        )
      ).rows;
    expect(await stale()).toEqual([]);

    const a = await lead('Sum A', raj);
    const b = await lead('Sum B', raj);
    const d = await mkDeal('Sum deal', raj);
    // Activities: add (dated, undated incoming), edit, postpone, complete, delete.
    const x = await as(raj, () => act.create(ctx(raj), { type: 'lead', id: a, kind: 'call', deadline: new Date(Date.now() + 5 * DAY).toISOString() }));
    const y = await as(raj, () => act.create(ctx(raj), { type: 'lead', id: a, kind: 'todo', deadline: new Date(Date.now() + 2 * DAY).toISOString() }));
    await todo({ lead: a }, null, raj, { kind: 'incoming', incoming: 'enquiry' });
    await as(raj, () => act.create(ctx(raj), { type: 'deal', id: d, kind: 'meeting' }));
    expect(await stale()).toEqual([]);
    expect((await admin.query(`SELECT todo_deadlines, incoming_count FROM leads WHERE id = $1`, [a])).rows[0].todo_deadlines).toHaveLength(2);
    await as(raj, () => act.update(ctx(raj), x.id, { deadline: new Date(Date.now() + DAY).toISOString() }));
    await as(raj, () => act.postpone(ctx(raj), y.id, { minutes: 90 }));
    expect(await stale()).toEqual([]);
    await as(raj, () => act.complete(ctx(raj), x.id));
    expect(await stale()).toEqual([]);
    await as(raj, () => act.remove(ctx(raj), y.id));
    expect(await stale()).toEqual([]);
    // Tasks linked to a record: create, move to another record, finish, delete.
    const t = (await admin.query(`INSERT INTO tasks (tenant_id, number, title, responsible_id, created_by, deadline, related_type, related_id) VALUES ($1, (SELECT COALESCE(max(number), 0) + 1 FROM tasks WHERE tenant_id = $1), 'Linked', $2, $2, now() + interval '3 days', 'lead', $3) RETURNING id`, [tenant, raj, a])).rows[0].id;
    expect(await stale()).toEqual([]);
    await admin.query(`UPDATE tasks SET related_id = $2 WHERE id = $1`, [t, b]);
    expect(await stale()).toEqual([]);
    await admin.query(`UPDATE tasks SET related_type = 'deal', related_id = $2 WHERE id = $1`, [t, d]);
    expect(await stale()).toEqual([]);
    await admin.query(`UPDATE tasks SET status = 'done' WHERE id = $1`, [t]);
    expect(await stale()).toEqual([]);
    await admin.query(`UPDATE tasks SET status = 'new', deadline = NULL WHERE id = $1`, [t]);
    expect(await stale()).toEqual([]);
    await admin.query(`DELETE FROM tasks WHERE id = $1`, [t]);
    expect(await stale()).toEqual([]);
    // A merge moves the other lead's activities to the kept one; a convert moves open ones to the deal.
    const dupe = await lead('Sum dupe', raj);
    await as(raj, () => act.create(ctx(raj), { type: 'lead', id: dupe, kind: 'call' }));
    await as(mia, () => leads.merge(ctx(mia), { keep_id: a, merge_ids: [dupe] }));
    expect(await stale()).toEqual([]);
    const conv = await as(raj, () => conversion.convertLead(ctx(raj), a, { pipeline_id: pipeline }));
    expect(await stale()).toEqual([]);
    expect((await admin.query(`SELECT cardinality(todo_deadlines) AS n, incoming_count FROM deals WHERE id = $1`, [conv.deal!.id])).rows[0]).toMatchObject({ n: 1, incoming_count: 1 });
    // Deleting a record for good takes its activities with it without error.
    await admin.query(`DELETE FROM leads WHERE id = $1`, [b]);
    await admin.query(`DELETE FROM deals WHERE id = $1`, [d]);
    expect(await stale()).toEqual([]);
  });

  it('runs every query with JIT off', async () => {
    expect((await db.query('SHOW jit', [], ctx(mia))).rows[0].jit).toBe('off');
    expect(await db.transaction(async (c) => (await c.query('SHOW jit')).rows[0].jit, ctx(mia))).toBe('off');
    expect((await db.queryNoContext('SHOW jit')).rows[0].jit).toBe('off');
  });

  it('shows everyone\'s counters for the same filters as the list, so a cell is the list it opens', async () => {
    // Status "new" leaves out Raj's closed lead; the table and the filtered list must agree for each person and chip.
    const table = (await as(mia, () => leads.countersByPerson(ctx(mia), { status: 'new' }))).people as Record<string, number | string>[];
    expect(table.length).toBeGreaterThan(0);
    for (const row of table) {
      for (const c of ['incoming', 'current', 'overdue', 'idle']) {
        const list = await page(mia, { owner: row.owner_id as string, status: 'new', counter: c });
        expect(list.total, `${c} for ${row.name}`).toBe(row[c]);
      }
    }
    // Without the filter the table counts at least as much.
    const all = (await as(mia, () => leads.countersByPerson(ctx(mia), {}))).people as Record<string, number | string>[];
    for (const row of table) expect(Number(all.find((a) => a.owner_id === row.owner_id)!.overdue)).toBeGreaterThanOrEqual(Number(row.overdue));
  });

  it('answers every counter from the record\'s own columns, never by reading activities or tasks per record', async () => {
    // Measured at 10,000 leads and 20,000 activities: reading them per record took 0.6 to 1.7 s; the stored summary takes 60 ms.
    // Timing depends on the machine, so this checks the plan instead: no counter touches the source tables.
    const { counterSql } = await import('../src/common/counters.js');
    const preds = counterSql('lead', 'l');
    for (const [name, sql] of Object.entries(preds)) {
      const plan = await db.transaction(
        async (client) => (await client.query(`EXPLAIN SELECT count(*) FROM leads l WHERE ${sql}`)).rows.map((r) => r['QUERY PLAN']).join('\n'),
        ctx(mia)
      );
      expect(plan, `${name} plan`).not.toMatch(/crm_activities|on tasks/);
    }
    // And deals' flags, the same way.
    const dealPlan = await db.transaction(async (client) => {
      const p = counterSql('deal', 'd');
      return (await client.query(`EXPLAIN SELECT ${p.incoming}, ${p.current}, ${p.overdue}, ${p.idle} FROM deals d`)).rows.map((r) => r['QUERY PLAN']).join('\n');
    }, ctx(mia));
    expect(dealPlan).not.toMatch(/crm_activities|on tasks/);
  });

  async function tenantOwnerFor() {
    // A person the list's owner filter can name so the test sees only its own rows.
    return raj;
  }
});
