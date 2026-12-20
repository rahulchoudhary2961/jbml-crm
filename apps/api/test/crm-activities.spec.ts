import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { NotificationsService } from '../src/collab/notifications.service.js';
import { ActivitiesService } from '../src/activities/activities.service.js';
import { TeamService } from '../src/team/team.service.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * Activities on CRM records (CRM-31), on the real database with row-level security and CRM roles on.
 * Raj and Sue are Employees (own records only); Mia is a Sales manager; Ann owns the company.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';
const HOUR = 3600_000;
const DAY = 24 * HOUR;

describe('Activities on CRM records', () => {
  let admin: Pool;
  let db: DatabaseService;
  let act: ActivitiesService, leads: LeadsService, deals: DealsService, conversion: LeadConversionService, invoices: InvoicesService;
  let tenant: string, other: string, ann: string, mia: string, raj: string, sue: string;
  let pipeline: string, stageA: string, stageB: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
  const ctx = (userId: string) => ({ tenantId: tenant, userId });
  const lead = async (name: string, owner: string, status = 'new') =>
    (await admin.query(`INSERT INTO leads (tenant_id, name, status, owner_id) VALUES ($1, $2, $3, $4) RETURNING id`, [tenant, name, status, owner])).rows[0].id as string;
  const mkDeal = async (name: string, owner: string) =>
    (await admin.query(`INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id, status) VALUES ($1, $2, $3, $4, $5, 'open') RETURNING id`, [tenant, pipeline, stageA, name, owner])).rows[0].id as string;
  const create = (userId: string, type: string, id: string, extra: Record<string, unknown> = {}) => as(userId, () => act.create(ctx(userId), { type, id, kind: 'call', ...extra }));
  const row = async (id: string) => (await admin.query(`SELECT * FROM crm_activities WHERE id = $1`, [id])).rows[0];
  const notes = async (userId: string) => (await admin.query(`SELECT title, link FROM notifications WHERE tenant_id = $1 AND user_id = $2 AND type = 'activity_reminder' ORDER BY created_at`, [tenant, userId])).rows;
  /** Pretends time has passed: every unsent reminder of this activity becomes due. */
  const makeDue = (id: string) => admin.query(`UPDATE crm_activity_reminders SET remind_at = now() - interval '1 minute' WHERE activity_id = $1 AND sent_at IS NULL`, [id]);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Activities A'), ('Activities B') RETURNING id`)).rows.map((r) => r.id);
    [ann, mia, raj, sue] = (
      await admin.query(
        `INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x') RETURNING id`,
        ['ann', 'mia', 'raj', 'sue'].map((n) => `${n}.acts${stamp}@example.com`)
      )
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $5, 'member')`, [ann, mia, raj, sue, tenant]);
    const manager = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, manager, mia]);

    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    const notifications = new NotificationsService(db);
    act = new ActivitiesService(db, notifications);
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, { notify: vi.fn() } as any, new LeadStagesService(db), cf);
    deals = new DealsService(db, { notify: vi.fn() } as any, cf);
    conversion = new LeadConversionService(db, { notify: vi.fn() } as any, cf);
    invoices = new InvoicesService(db, cf);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    [stageA, stageB] = (
      await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Talking', 2, 30, '[]') RETURNING id`, [pipeline])
    ).rows.map((r) => r.id);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, mia, raj, sue]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('creates an activity with Bitrix24 defaults and lists it on the record', async () => {
    const id = await lead('Defaults lead', raj);
    const a = await create(raj, 'lead', id);
    expect(a).toMatchObject({ kind: 'call', subject: 'Contact customer', responsible_id: raj, completed_at: null, color: 'none', add_to_calendar: false, reminders: [] });
    // Three days ahead, to the minute.
    expect(Math.abs(new Date(a.deadline).getTime() - (Date.now() + 3 * DAY))).toBeLessThan(60_000);
    const listed = await as(raj, () => act.list(ctx(raj), 'lead', id));
    expect(listed.activities.map((x: { id: string }) => x.id)).toEqual([a.id]);
    // It is on the lead's timeline too, in IST.
    const line = (await admin.query(`SELECT body FROM lead_activities WHERE lead_id = $1 AND activity_type = 'activity'`, [id])).rows[0].body as string;
    expect(line).toMatch(/^Scheduled a call: Contact customer \(due \d{2} \w{3} \d{4}, \d{2}:\d{2}\)$/);
  });

  it('keeps activities within the role of the record and the company', async () => {
    const mine = await lead('Raj private', raj);
    const a = await create(raj, 'lead', mine, { subject: 'Secret call' });
    // Sue (an Employee) cannot see the lead, so she cannot list, add to, change, finish or delete its activities.
    await expect(as(sue, () => act.list(ctx(sue), 'lead', mine))).rejects.toThrow(/not found/i);
    await expect(create(sue, 'lead', mine)).rejects.toThrow(/not found/i);
    for (const call of [() => act.update(ctx(sue), a.id, { subject: 'x' }), () => act.complete(ctx(sue), a.id), () => act.postpone(ctx(sue), a.id, { minutes: 60 }), () => act.remove(ctx(sue), a.id)]) {
      await expect(as(sue, call)).rejects.toThrow(/not found/i);
    }
    expect((await row(a.id)).completed_at).toBeNull();
    // The manager sees it; another company sees nothing at all.
    expect((await as(mia, () => act.list(ctx(mia), 'lead', mine))).activities).toHaveLength(1);
    expect((await db.query(`SELECT id FROM crm_activities`, [], { tenantId: other })).rows).toEqual([]);
    // Only a person who can edit the record may add to it: Sue can see (and edit) her own, not Raj's.
    expect((await create(sue, 'lead', await lead('Sue own', sue))).responsible_id).toBe(sue);
  });

  it('completes, edits, postpones and deletes, writing each on the timeline', async () => {
    const id = await lead('Flow lead', raj);
    const a = await create(raj, 'lead', id, { subject: 'Send brochure', kind: 'todo', deadline: new Date(Date.now() + 2 * HOUR).toISOString(), reminders: [30] });
    const edited = await as(raj, () => act.update(ctx(raj), a.id, { subject: 'Send brochure and price list', color: 'orange', add_to_calendar: true, location: 'Pune office', video_link: 'https://meet.example.com/x' }));
    expect(edited).toMatchObject({ subject: 'Send brochure and price list', color: 'orange', add_to_calendar: true, location: 'Pune office', video_link: 'https://meet.example.com/x' });
    // Postpone by a day: from the deadline, because it is still ahead; reminders move with it and stay unsent.
    const before = new Date(edited.deadline).getTime();
    const moved = await as(raj, () => act.postpone(ctx(raj), a.id, { minutes: 1440 }));
    expect(new Date(moved.deadline).getTime() - before).toBe(DAY);
    expect(moved.postponed_count).toBe(1);
    const rem = (await admin.query(`SELECT remind_at, sent_at FROM crm_activity_reminders WHERE activity_id = $1`, [a.id])).rows[0];
    expect(new Date(rem.remind_at).getTime()).toBe(new Date(moved.deadline).getTime() - 30 * 60_000);
    expect(rem.sent_at).toBeNull();
    // An overdue one postpones from now, not from the past.
    await admin.query(`UPDATE crm_activities SET deadline = now() - interval '5 days' WHERE id = $1`, [a.id]);
    const late = await as(raj, () => act.postpone(ctx(raj), a.id, { minutes: 60 }));
    expect(Math.abs(new Date(late.deadline).getTime() - (Date.now() + HOUR))).toBeLessThan(60_000);
    const done = await as(raj, () => act.complete(ctx(raj), a.id));
    expect(done.completed_at).not.toBeNull();
    await expect(as(raj, () => act.postpone(ctx(raj), a.id, { minutes: 60 }))).rejects.toThrow(/already done/);
    await as(raj, () => act.remove(ctx(raj), a.id));
    expect(await row(a.id)).toBeUndefined();
    const lines = (await admin.query(`SELECT body FROM lead_activities WHERE lead_id = $1 AND activity_type = 'activity' ORDER BY created_at, id`, [id])).rows.map((r) => r.body as string);
    expect(lines.map((l) => l.split(':')[0].replace(/ \(.*/, ''))).toEqual(expect.arrayContaining(['Scheduled a to-do', 'Changed the to-do', 'Completed', 'Deleted to-do']));
    expect(lines.some((l) => l.startsWith('Postponed "Send brochure and price list" to '))).toBe(true);
  });

  it('logs something that already happened as done, with no reminders', async () => {
    const id = await lead('Logged lead', raj);
    const a = await create(raj, 'lead', id, { kind: 'email', subject: 'Sent quote by email', log: true, reminders: [10] });
    expect(a.completed_at).not.toBeNull();
    expect(a.reminders).toEqual([]);
    expect((await admin.query(`SELECT body FROM lead_activities WHERE lead_id = $1 AND activity_type = 'activity'`, [id])).rows[0].body).toBe('Logged a email: Sent quote by email');
  });

  it('sends each reminder once, to the person responsible now, and nothing for finished, binned or departed', async () => {
    const id = await lead('Reminder lead', raj);
    const deadline = new Date(Date.now() + 2 * HOUR).toISOString();
    const a = await create(raj, 'lead', id, { subject: 'Call about order', deadline, reminders: [15, 60] });
    expect(a.reminders).toEqual([15, 60]);
    // Nothing is due yet.
    expect(await act.sweep()).toBe(0);
    await makeDue(a.id);
    expect(await act.sweep()).toBe(2);
    expect(await act.sweep()).toBe(0);
    const told = await notes(raj);
    expect(told).toHaveLength(2);
    expect(told[0].title).toMatch(/^Reminder: Call about order \(due \d{2} \w{3} \d{4}, \d{2}:\d{2}\)$/);
    expect(told[0].link).toBe(`/leads?open=${id}`);

    // The reminder goes to whoever is responsible when it is sent.
    const b = await create(raj, 'lead', id, { subject: 'Handed over', deadline, reminders: [10] });
    await as(raj, () => act.update(ctx(raj), b.id, { responsible_id: mia }));
    await makeDue(b.id);
    await act.sweep();
    expect((await notes(mia)).map((n) => n.title.split(' (')[0])).toEqual(['Reminder: Handed over']);

    // Done, binned and deactivated: no reminder, and none left waiting to fire later.
    const finished = await create(raj, 'lead', id, { subject: 'Finished one', deadline, reminders: [5] });
    await as(raj, () => act.complete(ctx(raj), finished.id));
    const binnedLead = await lead('Binned lead', raj);
    const binned = await create(raj, 'lead', binnedLead, { subject: 'Binned one', deadline, reminders: [5] });
    await admin.query(`UPDATE leads SET deleted_at = now() WHERE id = $1`, [binnedLead]);
    const gone = await create(mia, 'lead', id, { subject: 'For a leaver', deadline, reminders: [5], responsible_id: sue });
    await admin.query(`UPDATE memberships SET status = 'deactivated' WHERE user_id = $1 AND tenant_id = $2`, [sue, tenant]);
    for (const x of [finished, binned, gone]) await makeDue(x.id);
    expect(await act.sweep()).toBe(0);
    expect((await admin.query(`SELECT count(*)::int AS n FROM crm_activity_reminders WHERE activity_id = ANY($1::uuid[]) AND sent_at IS NULL`, [[finished.id, binned.id, gone.id]])).rows[0].n).toBe(0);
    await admin.query(`UPDATE memberships SET status = 'active' WHERE user_id = $1 AND tenant_id = $2`, [sue, tenant]);
  });

  it('reminds at the new time after a postpone, and never late for a time already past', async () => {
    const id = await lead('Postpone reminder', raj);
    const a = await create(raj, 'lead', id, { subject: 'Postponed one', deadline: new Date(Date.now() + 2 * HOUR).toISOString(), reminders: [60] });
    const moved = await as(raj, () => act.postpone(ctx(raj), a.id, { minutes: 3 * 60 }));
    const rem = (await admin.query(`SELECT remind_at, sent_at FROM crm_activity_reminders WHERE activity_id = $1`, [a.id])).rows[0];
    expect(new Date(rem.remind_at).getTime()).toBe(new Date(moved.deadline).getTime() - HOUR);
    expect(rem.sent_at).toBeNull();
    expect(await act.sweep()).toBe(0);
    // A reminder set for a time that has already passed is stored as done, not sent late.
    const soon = await create(raj, 'lead', id, { subject: 'Due soon', deadline: new Date(Date.now() + 5 * 60_000).toISOString(), reminders: [60] });
    expect((await admin.query(`SELECT sent_at FROM crm_activity_reminders WHERE activity_id = $1`, [soon.id])).rows[0].sent_at).not.toBeNull();
  });

  it('completes automatically on a stage change, however the stage moves', async () => {
    const l1 = await lead('Auto lead', raj);
    const l2 = await lead('Manual lead', raj);
    const auto = await create(raj, 'lead', l1, { subject: 'Auto', auto_complete: true });
    const keep = await create(raj, 'lead', l1, { subject: 'Stays open' });
    await as(raj, () => leads.bulk(tenant, { ids: [l1, l2], action: 'status', status: 'contacted' }, raj));
    expect((await row(auto.id)).completed_at).not.toBeNull();
    expect((await row(keep.id)).completed_at).toBeNull();
    expect((await admin.query(`SELECT body FROM lead_activities WHERE lead_id = $1 AND body LIKE 'Completed automatically%'`, [l1])).rows[0].body).toBe('Completed automatically because the stage changed: Auto');

    const d = await mkDeal('Auto deal', raj);
    const dAuto = await create(raj, 'deal', d, { subject: 'Deal auto', auto_complete: true, kind: 'meeting' });
    await as(raj, () => deals.updateDeal(ctx(raj), d, { stage_id: stageB }));
    expect((await row(dAuto.id)).completed_at).not.toBeNull();
    expect((await admin.query(`SELECT body FROM deal_activities WHERE deal_id = $1 AND activity_type = 'activity' AND body LIKE 'Completed automatically%'`, [d])).rows).toHaveLength(1);
  });

  it('keeps a merged lead\'s activities, and moves open ones to the deal on convert', async () => {
    const keepId = await lead('Keeper', raj);
    const dupeId = await lead('Duplicate', raj);
    const a = await create(raj, 'lead', keepId, { subject: 'On keeper' });
    const b = await create(raj, 'lead', dupeId, { subject: 'On duplicate' });
    await as(mia, () => leads.merge(ctx(mia), { keep_id: keepId, merge_ids: [dupeId] }));
    expect((await row(b.id)).lead_id).toBe(keepId);
    expect((await as(raj, () => act.list(ctx(raj), 'lead', keepId))).activities.map((x: { id: string }) => x.id).sort()).toEqual([a.id, b.id].sort());

    const finished = await create(raj, 'lead', keepId, { subject: 'Already done', kind: 'email', log: true });
    const converted = await as(raj, () => conversion.convertLead(ctx(raj), keepId, { pipeline_id: pipeline }));
    const dealId = converted.deal!.id as string;
    expect((await row(a.id)).deal_id).toBe(dealId);
    expect((await row(a.id)).lead_id).toBeNull();
    expect((await row(b.id)).deal_id).toBe(dealId);
    expect((await row(finished.id)).lead_id).toBe(keepId);
    expect((await as(raj, () => act.list(ctx(raj), 'deal', dealId))).activities).toHaveLength(2);
    expect((await admin.query(`SELECT body FROM deal_activities WHERE deal_id = $1 AND body LIKE '%moved here from the lead'`, [dealId])).rows[0].body).toBe('2 open activities moved here from the lead');
  });

  it('counts activities as to-dos: a lead with one is not idle, and overdue ones show', async () => {
    const idle = await lead('Counter idle', mia);
    const planned = await lead('Counter planned', mia);
    const late = await lead('Counter overdue', mia);
    const incoming = await lead('Counter incoming', mia);
    await create(mia, 'lead', planned, { deadline: new Date(Date.now() + DAY).toISOString() });
    const o = await create(mia, 'lead', late);
    await admin.query(`UPDATE crm_activities SET deadline = now() - interval '2 hours' WHERE id = $1`, [o.id]);
    await admin.query(`INSERT INTO crm_activities (tenant_id, lead_id, kind, incoming_kind, subject, responsible_id) VALUES ($1, $2, 'incoming', 'enquiry', 'New enquiry', $3)`, [tenant, incoming, mia]);
    const names = async (counter: string) => (await as(mia, () => leads.list(ctx(mia), { counter, search: 'Counter' }, { take: 50 }))).leads.map((l: { name: string }) => l.name).sort();
    expect(await names('idle')).toEqual(['Counter idle']);
    expect(await names('planned')).toEqual(['Counter planned']);
    expect(await names('overdue')).toEqual(['Counter overdue']);
    const rows = (await as(mia, () => leads.list(ctx(mia), { search: 'Counter' }, { take: 50 }))).leads as { name: string; open_tasks: number; overdue_tasks: number }[];
    expect(rows.find((r) => r.name === 'Counter overdue')).toMatchObject({ open_tasks: 1, overdue_tasks: 1 });
    expect(rows.find((r) => r.name === 'Counter incoming')).toMatchObject({ open_tasks: 0 });
    void idle;
  });

  it('leaves an incoming item when a payment arrives', async () => {
    const q = await as(raj, () => invoices.createInvoice(tenant, { invoice_type: 'quote' } as any, raj));
    await admin.query(`INSERT INTO invoice_payments (invoice_id, amount_in_paise, payment_method) VALUES ($1, 12500000, 'upi')`, [q.id]);
    const items = (await as(raj, () => act.list(ctx(raj), 'invoice', q.id))).activities;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'incoming', incoming_kind: 'payment', completed_at: null, deadline: null, responsible_id: raj });
    expect(items[0].subject).toMatch(/^Payment received: ₹1,25,000\.00 on /);
    // An incoming item is finished or deleted, not edited or postponed.
    await expect(as(raj, () => act.update(ctx(raj), items[0].id, { subject: 'x' }))).rejects.toThrow(/not edited/);
    await expect(as(raj, () => act.postpone(ctx(raj), items[0].id, { minutes: 60 }))).rejects.toThrow(/no deadline/);
    expect((await as(raj, () => act.complete(ctx(raj), items[0].id))).completed_at).not.toBeNull();
  });

  it('moves open activities to the new owner when a record changes hands, singly or in bulk, and leaves ones given to others', async () => {
    const l1 = await lead('Handover one', raj);
    const l2 = await lead('Handover two', raj);
    const d = await mkDeal('Handover deal', raj);
    const mine1 = await create(raj, 'lead', l1, { subject: 'Mine on one' });
    const given = await create(raj, 'lead', l1, { subject: 'Given to Mia', responsible_id: mia });
    const finished = await create(raj, 'lead', l1, { subject: 'Done already', kind: 'email', log: true });
    const mine2 = await create(raj, 'lead', l2, { subject: 'Mine on two' });
    const dealOne = await create(raj, 'deal', d, { subject: 'On the deal' });
    await as(raj, () => leads.updateLead(tenant, l1, { owner_id: sue }, raj));
    await as(raj, () => leads.bulk(tenant, { ids: [l2], action: 'assign', owner_id: sue }, raj));
    await as(raj, () => deals.updateDeal(ctx(raj), d, { owner_id: sue }));
    expect((await row(mine1.id)).responsible_id).toBe(sue);
    expect((await row(mine2.id)).responsible_id).toBe(sue);
    expect((await row(dealOne.id)).responsible_id).toBe(sue);
    expect((await row(given.id)).responsible_id).toBe(mia);
    expect((await row(finished.id)).responsible_id).toBe(raj);
    // Raj can no longer open what he handed over; Sue, the new owner, can.
    await expect(as(raj, () => act.list(ctx(raj), 'lead', l1))).rejects.toThrow(/not found/i);
    // All three, the done one included.
    expect((await as(sue, () => act.list(ctx(sue), 'lead', l1))).activities).toHaveLength(3);
  });

  it('hands a leaver\'s open activities on to someone, even on records they do not own', async () => {
    const theirs = await lead('Owned by Raj', raj);
    const a = await create(mia, 'lead', theirs, { subject: 'Sue was given this', responsible_id: sue });
    const team = new TeamService(db, {} as any);
    await requestWho.run({ tenantId: tenant, userId: ann }, () => team.updateMember(ctx(ann), sue, { status: 'deactivated', reassign_to: mia }));
    expect((await row(a.id)).responsible_id).toBe(mia);
    await admin.query(`UPDATE memberships SET status = 'active' WHERE user_id = $1 AND tenant_id = $2`, [sue, tenant]);
  });

  it('leaves no incoming item for a payment a person records, and sends enquiries on to the company owner when the owner has left', async () => {
    const q = await as(raj, () => invoices.createInvoice(tenant, { invoice_type: 'quote' } as any, raj));
    await admin.query(`UPDATE invoices SET invoice_type = 'invoice', total_in_paise = 5000000 WHERE id = $1`, [q.id]);
    await as(raj, () => invoices.recordPayment(tenant, q.id, { amount_in_paise: 100000, payment_method: 'cash' }));
    expect((await admin.query(`SELECT count(*)::int AS n FROM crm_activities WHERE invoice_id = $1`, [q.id])).rows[0].n).toBe(0);

    // An enquiry on a deal whose owner has left goes to the company owner.
    await admin.query(`INSERT INTO crm_settings (tenant_id, repeat_sales) VALUES ($1, false) ON CONFLICT (tenant_id) DO UPDATE SET repeat_sales = false`, [tenant]);
    const key = `act${stamp}`;
    await admin.query(`INSERT INTO lead_forms (tenant_id, key, name, created_by) VALUES ($1, $2, 'Contact us', $3)`, [tenant, key, ann]);
    const client = (await admin.query(`INSERT INTO contacts (tenant_id, first_name, phones, owner_id) VALUES ($1, 'Leaver client', '[{"value":"9822200001","type":"mobile"}]', $2) RETURNING id`, [tenant, sue])).rows[0].id;
    const dealId = (await admin.query(`INSERT INTO deals (tenant_id, pipeline_id, name, contact_id, owner_id, status) VALUES ($1, $2, 'Leaver deal', $3, $4, 'open') RETURNING id`, [tenant, pipeline, client, sue])).rows[0].id;
    await admin.query(`UPDATE memberships SET status = 'deactivated' WHERE user_id = $1 AND tenant_id = $2`, [sue, tenant]);
    const r = await admin.query(`SELECT * FROM public_form_submit($1, 'Leaver client', '', '9822200001', '+919822200001', '', 'Hello')`, [key]);
    expect(r.rows[0]).toMatchObject({ out_kind: 'deal_enquiry', out_owner_id: ann });
    expect((await admin.query(`SELECT responsible_id FROM crm_activities WHERE deal_id = $1 AND kind = 'incoming'`, [dealId])).rows).toEqual([{ responsible_id: ann }]);
    await admin.query(`UPDATE memberships SET status = 'active' WHERE user_id = $1 AND tenant_id = $2`, [sue, tenant]);
    await admin.query(`UPDATE crm_settings SET repeat_sales = true WHERE tenant_id = $1`, [tenant]);
  });

  it('tells a person who can see a record but not change it why they cannot add to it', async () => {
    const employee = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Employee'`, [tenant])).rows[0].id;
    await admin.query(`UPDATE crm_role_permissions SET level = 'all' WHERE role_id = $1 AND entity = 'lead' AND action = 'read'`, [employee]);
    const rajs = await lead('Readable not editable', raj);
    const a = await create(raj, 'lead', rajs, { subject: 'Look but no touch' });
    // Sue now sees every lead but edits only her own.
    expect((await as(sue, () => act.list(ctx(sue), 'lead', rajs))).activities).toHaveLength(1);
    await expect(create(sue, 'lead', rajs)).rejects.toThrow(/can see this record but not change it/);
    await expect(as(sue, () => act.complete(ctx(sue), a.id))).rejects.toThrow(/can see this record but not change it/);
    await admin.query(`UPDATE crm_role_permissions SET level = 'own' WHERE role_id = $1 AND entity = 'lead' AND action = 'read'`, [employee]);
  });

  it('works on contacts, and refuses bad input and a full record', async () => {
    const contact = (await admin.query(`INSERT INTO contacts (tenant_id, first_name, owner_id) VALUES ($1, 'Cora', $2) RETURNING id`, [tenant, raj])).rows[0].id as string;
    expect((await create(raj, 'contact', contact, { kind: 'meeting', customer_ids: [contact], invitee_ids: [mia] })).invitee_ids).toEqual([mia]);
    const id = await lead('Validation lead', raj);
    const bad = (extra: Record<string, unknown>) => create(raj, 'lead', id, extra);
    await expect(bad({ kind: 'sms' })).rejects.toThrow(/kind must be/);
    await expect(bad({ reminders: [-5] })).rejects.toThrow(/Reminders are whole minutes/);
    await expect(bad({ reminders: [1, 2, 3, 4, 5, 6] })).rejects.toThrow(/at most 5 reminders/);
    await expect(bad({ video_link: 'javascript:alert(1)' })).rejects.toThrow(/http/);
    await expect(bad({ deadline: 'next tuesday' })).rejects.toThrow(/Deadline must be a date/);
    await expect(bad({ color: 'pink' })).rejects.toThrow(/color must be/);
    await expect(bad({ responsible_id: (await admin.query(`SELECT id FROM users WHERE email = $1`, [`nobody${stamp}@example.com`])).rows[0]?.id ?? '00000000-0000-0000-0000-000000000000' })).rejects.toThrow(/active people/);
    await expect(bad({ customer_ids: ['00000000-0000-0000-0000-000000000000'] })).rejects.toThrow(/customers does not exist/);
    // The open-activity limit per record is a plan-style limit (402), and logging still works at the limit.
    await admin.query(
      `INSERT INTO crm_activities (tenant_id, lead_id, kind, subject, deadline, responsible_id) SELECT $1, $2, 'todo', 'Filler ' || g, now() + interval '1 day', $3 FROM generate_series(1, 200) g`,
      [tenant, id, raj]
    );
    await expect(bad({ subject: 'One too many' })).rejects.toMatchObject({ status: 402 });
    expect((await bad({ subject: 'A logged one', log: true })).completed_at).not.toBeNull();
  });
});
