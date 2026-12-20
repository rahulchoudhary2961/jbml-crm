import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { BadRequestException } from '@nestjs/common';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { NotificationsService } from '../src/collab/notifications.service.js';
import { ActivitiesService } from '../src/activities/activities.service.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * The Activities and Calendar views (CRM-33), on the real database with row-level security and CRM roles on.
 * Today and the week boundaries come from the database's clock, in India time, never from JavaScript, so a run near midnight cannot
 * disagree with the server about which column a to-do belongs to.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';
const BUCKETS = ['overdue', 'today', 'this_week', 'next_week', 'later', 'none'] as const;

describe('Activities and Calendar views', () => {
  let admin: Pool;
  let db: DatabaseService;
  let act: ActivitiesService, leads: LeadsService, deals: DealsService, cf: CustomFieldsService;
  let tenant: string, other: string, ann: string, mia: string, raj: string, sue: string;
  let pipeline: string, stageA: string;
  /** Days of this week, from the database: Monday-based weeks in India time. */
  let sunday = false;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
  const ctx = (userId: string) => ({ tenantId: tenant, userId });
  const lead = async (name: string, owner: string, status = 'new', createdAt?: string) =>
    (await admin.query(`INSERT INTO leads (tenant_id, name, status, owner_id, created_at) VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, now())) RETURNING id`, [tenant, name, status, owner, createdAt ?? null])).rows[0].id as string;
  const mkDeal = async (name: string, owner: string, status = 'open') =>
    (await admin.query(`INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id, status) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [tenant, pipeline, stageA, name, owner, status])).rows[0].id as string;
  /** An open to-do whose deadline is a SQL expression, so it is placed by the database's own clock. */
  const todoAt = async (parent: { lead?: string; deal?: string }, deadlineSql: string, who: string, extra = '') =>
    (
      await admin.query(
        `INSERT INTO crm_activities (tenant_id, lead_id, deal_id, kind, subject, deadline, responsible_id, created_by ${extra ? ', ' + extra.split('=')[0] : ''})
         VALUES ($1, $2, $3, 'todo', 'Item', ${deadlineSql}, $4, $4 ${extra ? ', ' + extra.split('=')[1] : ''}) RETURNING id`,
        [tenant, parent.lead ?? null, parent.deal ?? null, who]
      )
    ).rows[0].id as string;
  // Deadlines for each column, as SQL expressions over India time.
  const DAY = `date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata')`;
  const NEXT_MONDAY = `(date_trunc('week', now() AT TIME ZONE 'Asia/Kolkata') + interval '7 days')`;
  const at = (dayExpr: string, time = '12:00') => `((${dayExpr} + time '${time}') AT TIME ZONE 'Asia/Kolkata')`;
  const WHEN: Record<string, string> = {
    overdue: `now() - interval '3 hours'`,
    // Later today, but never past midnight: the nearer of an hour from now and the last minute of today.
    today: `LEAST(now() + interval '1 hour', ${at(`${DAY} + interval '1 day'`, '00:00')} - interval '1 minute')`,
    this_week: at(`${DAY} + interval '1 day'`),
    next_week: at(`${NEXT_MONDAY} + interval '1 day'`),
    later: at(`${NEXT_MONDAY} + interval '8 days'`),
  };
  const names = async (userId: string, raw: Record<string, unknown>) =>
    (await as(userId, () => leads.list(ctx(userId), raw, { take: 200 }))).leads.map((l: { name: string }) => l.name).sort();
  const bucketOf = async (leadId: string) => (await as(mia, () => leads.list(ctx(mia), { search: '', owner: 'any' }, { take: 200 }))).leads.find((l: { id: string }) => l.id === leadId)?.activity_bucket as string | null;
  const row = async (id: string) => (await admin.query(`SELECT * FROM crm_activities WHERE id = $1`, [id])).rows[0];

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Views A'), ('Views B') RETURNING id`)).rows.map((r) => r.id);
    [ann, mia, raj, sue] = (
      await admin.query(
        `INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x') RETURNING id`,
        ['ann', 'mia', 'raj', 'sue'].map((n) => `${n}.views${stamp}@example.com`)
      )
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $5, 'member')`, [ann, mia, raj, sue, tenant]);
    const manager = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, manager, mia]);
    sunday = (await admin.query(`SELECT extract(isodow FROM now() AT TIME ZONE 'Asia/Kolkata') = 7 AS s`)).rows[0].s;

    db = new DatabaseService();
    await db.onModuleInit();
    cf = new CustomFieldsService(db);
    act = new ActivitiesService(db, new NotificationsService(db));
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, { notify: vi.fn() } as any, new LeadStagesService(db), cf);
    deals = new DealsService(db, { notify: vi.fn() } as any, cf);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    stageA = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [pipeline])).rows[0].id;
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, mia, raj, sue]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('puts each lead in the column of its earliest dated to-do, and every column count is its cards', async () => {
    const placed: Record<string, string> = {};
    for (const b of ['overdue', 'today', 'this_week', 'next_week', 'later']) {
      // On a Sunday nothing is "this week": tomorrow is already next week.
      if (b === 'this_week' && sunday) continue;
      const id = await lead(`Col ${b}`, raj);
      await todoAt({ lead: id }, WHEN[b], raj);
      placed[b] = `Col ${b}`;
    }
    // The earliest to-do places it, even with later ones too.
    const two = await lead('Col two', raj);
    await todoAt({ lead: two }, WHEN.later, raj);
    // Monday 08:00 of next week: clearly earlier than the other next-week card's Tuesday, so the order within the column is not a tie.
    await todoAt({ lead: two }, at(NEXT_MONDAY, '08:00'), raj);
    placed.next_week_two = 'Col two';
    // No dated to-do: none. An open incoming item alone is none too (it shows as a badge). A closed lead is in no column.
    const idle = await lead('Col idle', raj);
    const incoming = await lead('Col incoming', raj);
    await admin.query(`INSERT INTO crm_activities (tenant_id, lead_id, kind, incoming_kind, subject, responsible_id) VALUES ($1, $2, 'incoming', 'enquiry', 'Hi', $3)`, [tenant, incoming, raj]);
    const closed = await lead('Col closed', raj, 'converted');
    await todoAt({ lead: closed }, WHEN.overdue, raj);
    void idle;

    const got: Record<string, string[]> = {};
    let total = 0;
    for (const b of BUCKETS) {
      const page = await as(mia, () => leads.list(ctx(mia), { bucket: b, search: 'Col ' }, { take: 200 }));
      got[b] = page.leads.map((l: { name: string }) => l.name).sort();
      // The count is the cards, by the same predicate.
      expect(page.total, b).toBe(page.leads.length);
      for (const l of page.leads) expect(l.activity_bucket, `${l.name} in ${b}`).toBe(b);
      total += page.total;
    }
    expect(got.overdue).toEqual(['Col overdue']);
    expect(got.today).toEqual(['Col today']);
    expect(got.this_week).toEqual(sunday ? [] : ['Col this_week']);
    expect(got.next_week).toEqual(['Col next_week', 'Col two']);
    expect(got.later).toEqual(['Col later']);
    expect(got.none).toEqual(['Col idle', 'Col incoming']);
    // Every working lead is in exactly one column; the closed one is in none.
    expect(total).toBe((await names(mia, { search: 'Col ', tab: 'in_work' })).length);
    for (const b of BUCKETS) expect(got[b]).not.toContain('Col closed');
    // The one-request columns give the same cards and totals as asking for each column on its own, and only as many cards as asked.
    const one = (await as(mia, () => leads.columns(ctx(mia), { search: 'Col ' }, 25))).columns;
    for (const b of BUCKETS) {
      expect(one[b].leads.map((l) => l.name as string).sort(), b).toEqual(got[b]);
      expect(one[b].total, b).toBe(got[b].length);
    }
    const one1 = (await as(mia, () => leads.columns(ctx(mia), { search: 'Col ' }, 1))).columns;
    expect(one1.none.leads).toHaveLength(1);
    expect(one1.none.total).toBe(2);
    expect(Object.values((await as(sue, () => leads.columns(ctx(sue), { search: 'Col ' }, 25))).columns).map((c) => c.total)).toEqual([0, 0, 0, 0, 0, 0]);
    // A column lists its earliest deadlines first, and an unknown column is refused.
    expect((await as(mia, () => leads.list(ctx(mia), { bucket: 'next_week', search: 'Col ' }, { take: 50 }))).leads.map((l: { name: string }) => l.name)).toEqual(['Col two', 'Col next_week']);
    await expect(as(mia, () => leads.list(ctx(mia), { bucket: 'someday' }, {}))).rejects.toBeInstanceOf(BadRequestException);
    // An Employee sees only their own cards; another company sees none.
    expect(await names(sue, { bucket: 'overdue' })).toEqual([]);
    expect(await names(raj, { bucket: 'overdue', search: 'Col ' })).toEqual(['Col overdue']);
    expect((await db.query(`SELECT id FROM crm_activities`, [], { tenantId: other })).rows).toEqual([]);
  });

  it('moves the earliest to-do to the column it is dropped on, keeping its time and shifting its reminders', async () => {
    const l = await lead('Move me', raj);
    const a = await todoAt({ lead: l }, WHEN.later, raj);
    await admin.query(`INSERT INTO crm_activity_reminders (tenant_id, activity_id, offset_minutes, remind_at) SELECT $1, id, 30, deadline - interval '30 minutes' FROM crm_activities WHERE id = $2`, [tenant, a]);
    expect(await bucketOf(l)).toBe('later');
    // Earlier: next week. Not a postponement.
    const r1 = await as(raj, () => act.moveToBucket(ctx(raj), { type: 'lead', id: l, bucket: 'next_week' }));
    expect(r1.how).toBe('moved');
    expect(await bucketOf(l)).toBe('next_week');
    let rowNow = await row(a);
    expect(rowNow.postponed_count).toBe(0);
    // It keeps its time of day (12:00 India time) and the reminder moved with it, unsent.
    const tod = (await admin.query(`SELECT ((deadline AT TIME ZONE 'Asia/Kolkata')::time)::text AS t FROM crm_activities WHERE id = $1`, [a])).rows[0].t;
    expect(tod).toBe('12:00:00');
    const rem = (await admin.query(`SELECT remind_at = (SELECT deadline - interval '30 minutes' FROM crm_activities WHERE id = $1) AS ok, sent_at FROM crm_activity_reminders WHERE activity_id = $1`, [a])).rows[0];
    expect(rem).toEqual({ ok: true, sent_at: null });
    // Today, and the timeline says it was rescheduled.
    await as(raj, () => act.moveToBucket(ctx(raj), { type: 'lead', id: l, bucket: 'today' }));
    expect(await bucketOf(l)).toBe('today');
    expect((await admin.query(`SELECT count(*)::int AS n FROM lead_activities WHERE lead_id = $1 AND body LIKE 'Rescheduled "Item" to %'`, [l])).rows[0].n).toBe(2);
    // Later again counts as a postponement.
    await as(raj, () => act.moveToBucket(ctx(raj), { type: 'lead', id: l, bucket: 'later' }));
    expect(await bucketOf(l)).toBe('later');
    rowNow = await row(a);
    expect(rowNow.postponed_count).toBe(1);
    expect((await admin.query(`SELECT count(*)::int AS n FROM lead_activities WHERE lead_id = $1 AND body LIKE 'Postponed "Item" to %'`, [l])).rows[0].n).toBe(1);
    // The same for a deal.
    const d = await mkDeal('Move deal', raj);
    await todoAt({ deal: d }, WHEN.next_week, raj);
    await as(raj, () => act.moveToBucket(ctx(raj), { type: 'deal', id: d, bucket: 'today' }));
    const board = await as(raj, () => deals.getDealsByPipeline(tenant, pipeline, 'open'));
    expect(board.find((x: { id: string }) => x.id === d)).toMatchObject({ deadline_bucket: 'today' });
  });

  it('refuses a drop into the past, into "none", with no days left this week, or by someone who may not edit', async () => {
    const l = await lead('Refuse me', raj);
    await todoAt({ lead: l }, WHEN.next_week, raj);
    await expect(as(raj, () => act.moveToBucket(ctx(raj), { type: 'lead', id: l, bucket: 'overdue' }))).rejects.toThrow(/past/);
    await expect(as(raj, () => act.moveToBucket(ctx(raj), { type: 'lead', id: l, bucket: 'none' }))).rejects.toThrow(/finish or delete/);
    await expect(as(raj, () => act.moveToBucket(ctx(raj), { type: 'lead', id: l, bucket: 'whenever' }))).rejects.toThrow(/bucket must be/);
    await expect(as(raj, () => act.moveToBucket(ctx(raj), { type: 'contact', id: l, bucket: 'today' }))).rejects.toThrow(/leads and deals/);
    if (sunday) await expect(as(raj, () => act.moveToBucket(ctx(raj), { type: 'lead', id: l, bucket: 'this_week' }))).rejects.toThrow(/no days left/);
    // Sue cannot see Raj's lead: it is not found. The to-do did not move.
    await expect(as(sue, () => act.moveToBucket(ctx(sue), { type: 'lead', id: l, bucket: 'today' }))).rejects.toThrow(/not found/i);
    // With a role that reads everything but edits only its own, she is told why.
    const employee = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Employee'`, [tenant])).rows[0].id;
    await admin.query(`UPDATE crm_role_permissions SET level = 'all' WHERE role_id = $1 AND entity = 'lead' AND action = 'read'`, [employee]);
    await expect(as(sue, () => act.moveToBucket(ctx(sue), { type: 'lead', id: l, bucket: 'today' }))).rejects.toThrow(/can see this record but not change it/);
    await admin.query(`UPDATE crm_role_permissions SET level = 'own' WHERE role_id = $1 AND entity = 'lead' AND action = 'read'`, [employee]);
    expect(await bucketOf(l)).toBe('next_week');
  });

  it('gives a card with no dated to-do a "Contact customer" to-do for its owner, and leaves what it already had', async () => {
    const idle = await lead('Plan me', raj);
    const r = await as(mia, () => act.moveToBucket(ctx(mia), { type: 'lead', id: idle, bucket: 'next_week' }));
    expect(r).toMatchObject({ how: 'created', activity: { subject: 'Contact customer', responsible_id: raj, kind: 'todo' } });
    expect(await bucketOf(idle)).toBe('next_week');
    // An open incoming item stays; the new to-do sits beside it.
    const inc = await lead('Plan incoming', raj);
    await admin.query(`INSERT INTO crm_activities (tenant_id, lead_id, kind, incoming_kind, subject, responsible_id) VALUES ($1, $2, 'incoming', 'enquiry', 'Hi', $3)`, [tenant, inc, raj]);
    await as(raj, () => act.moveToBucket(ctx(raj), { type: 'lead', id: inc, bucket: 'later' }));
    expect(await bucketOf(inc)).toBe('later');
    expect((await admin.query(`SELECT count(*)::int AS n FROM crm_activities WHERE lead_id = $1 AND kind = 'incoming' AND completed_at IS NULL`, [inc])).rows[0].n).toBe(1);
    // A to-do for today whose time has passed is clamped to a later time today, never the past.
    const l = await lead('Clamp me', raj);
    await todoAt({ lead: l }, `${at(DAY, '00:01')} + interval '1 day'`, raj);
    await as(raj, () => act.moveToBucket(ctx(raj), { type: 'lead', id: l, bucket: 'today' }));
    expect(await bucketOf(l)).toBe('today');
  });

  it('says so when the next to-do is a task, which has its own page', async () => {
    const l = await lead('Task first', raj);
    await todoAt({ lead: l }, WHEN.later, raj);
    await admin.query(`INSERT INTO tasks (tenant_id, number, title, responsible_id, created_by, deadline, related_type, related_id) VALUES ($1, (SELECT COALESCE(max(number), 0) + 1 FROM tasks WHERE tenant_id = $1), 'Send contract', $2, $2, ${WHEN.next_week}, 'lead', $3)`, [tenant, raj, l]);
    await expect(as(raj, () => act.moveToBucket(ctx(raj), { type: 'lead', id: l, bucket: 'today' }))).rejects.toThrow(/is task #\d+, so change its date on the task/);
  });

  it('shows deals with their column and next deadline, the same for everyone who can see them', async () => {
    const d1 = await mkDeal('Bucket deal', raj);
    await todoAt({ deal: d1 }, WHEN.overdue, raj);
    await mkDeal('Bucket idle', raj);
    const won = await mkDeal('Bucket won', raj, 'won');
    await todoAt({ deal: won }, WHEN.overdue, raj);
    const board = async (userId: string) =>
      Object.fromEntries((await as(userId, () => deals.getDealsByPipeline(tenant, pipeline, 'all'))).map((x: any) => [x.name, x.deadline_bucket as string | null]));
    const m = await board(mia);
    expect(m).toMatchObject({ 'Bucket deal': 'overdue', 'Bucket idle': 'none', 'Bucket won': null });
    expect((await as(mia, () => deals.getDealsByPipeline(tenant, pipeline, 'open'))).find((x: any) => x.name === 'Bucket deal').next_deadline).not.toBeNull();
    expect(await board(raj)).toMatchObject(m);
    expect(await board(sue)).toEqual({});
  });

  it('places leads on a date field by day in India time, and a day\'s count is the list it opens', async () => {
    // Fixed days well away from "now": the database turns the instants into India days.
    const a = await lead('Cal early', raj, 'new', '2031-03-05T00:30:00+05:30'); // 5 March in India, though 4 March in UTC
    await lead('Cal late', raj, 'new', '2031-03-05T23:30:00+05:30');
    await lead('Cal other day', raj, 'new', '2031-03-09T10:00:00+05:30');
    await lead('Cal elsewhere', raj, 'new', '2031-05-20T10:00:00+05:30');
    await lead('Cal sue', sue, 'new', '2031-03-05T12:00:00+05:30');
    const cal = await as(mia, () => leads.calendar(ctx(mia), { cal_field: 'created', cal_from: '2031-03-01', cal_to: '2031-03-31', search: 'Cal ' }));
    const byDay = Object.fromEntries(cal.days.map((d: { day: string; total: number }) => [d.day, d.total]));
    expect(byDay).toEqual({ '2031-03-05': 3, '2031-03-09': 1 });
    expect(cal.total).toBe(4);
    expect(cal.days[0].items.length).toBeLessThanOrEqual(4);
    // Each day's number is the list for that day.
    for (const d of cal.days) {
      const list = await as(mia, () => leads.list(ctx(mia), { cal_field: 'created', cal_from: d.day, cal_to: d.day, search: 'Cal ' }, { take: 50 }));
      expect(list.total, d.day).toBe(d.total);
    }
    // More than four on a day: four names and the real total.
    for (let i = 0; i < 5; i++) await lead(`Cal busy ${i}`, raj, 'new', '2031-03-20T10:00:00+05:30');
    const busy = (await as(mia, () => leads.calendar(ctx(mia), { cal_field: 'created', cal_from: '2031-03-20', cal_to: '2031-03-20' }))).days[0];
    expect(busy.total).toBe(5);
    expect(busy.items).toHaveLength(4);
    // An Employee gets only their own; bad input is refused.
    expect((await as(sue, () => leads.calendar(ctx(sue), { cal_field: 'created', cal_from: '2031-03-01', cal_to: '2031-03-31' }))).total).toBe(1);
    await expect(as(mia, () => leads.calendar(ctx(mia), { cal_field: 'created', cal_from: '2031-01-01', cal_to: '2031-12-31' }))).rejects.toThrow(/two months/);
    await expect(as(mia, () => leads.calendar(ctx(mia), { cal_field: 'phone', cal_from: '2031-03-01', cal_to: '2031-03-31' }))).rejects.toThrow(/cal_field must be/);
    await expect(as(mia, () => leads.calendar(ctx(mia), { cal_field: 'created' }))).rejects.toThrow(/required/);
    void a;
  });

  it('can place leads on their next to-do or on a custom date field', async () => {
    const l = await lead('Cal next', raj);
    await todoAt({ lead: l }, `${at(`${DAY} + interval '40 days'`, '09:00')}`, raj);
    const day = (await admin.query(`SELECT ((now() AT TIME ZONE 'Asia/Kolkata')::date + 40)::text AS d`)).rows[0].d;
    const next = await as(mia, () => leads.calendar(ctx(mia), { cal_field: 'next', cal_from: day, cal_to: day }));
    expect(next.days.map((d: { day: string; total: number }) => [d.day, d.total])).toEqual([[day, 1]]);
    // A date field the company defined, filled on two leads.
    const field = await cf.create({ tenantId: tenant, userId: ann }, { entity: 'lead', label: 'Site visit', type: 'date' });
    const l2 = await lead('Cal visit one', raj);
    const l3 = await lead('Cal visit two', raj);
    await admin.query(`UPDATE leads SET custom = jsonb_build_object($2::text, '2031-07-14') WHERE id = ANY($1::uuid[])`, [[l2, l3], field.code]);
    const visits = await as(mia, () => leads.calendar(ctx(mia), { cal_field: field.code, cal_from: '2031-07-01', cal_to: '2031-07-31' }));
    expect(visits.days.map((d: { day: string; total: number }) => [d.day, d.total])).toEqual([['2031-07-14', 2]]);
    // A field the person cannot see is not a calendar they can ask for.
    await expect(as(mia, () => leads.calendar(ctx(mia), { cal_field: 'cf_0000000000', cal_from: '2031-07-01', cal_to: '2031-07-31' }))).rejects.toThrow(/cal_field must be/);
  });
});
