import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../src/database/database.service.js';
import { requestWho } from '../src/common/request-context.js';
import { NotificationsService } from '../src/collab/notifications.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';
import { LeadTasksService } from '../src/leads/lead-tasks.service.js';
import { LeadsController } from '../src/leads/leads.controller.js';
import { LeadFormsController, PublicFormsController } from '../src/leads/lead-forms.controller.js';
import { SavedViewsService } from '../src/views/saved-views.service.js';

/**
 * Leads by web form, the last activity of a lead, and group actions sent in batches that can be stopped (CRM-01, CRM-03, CRM-25), and
 * leads imported with several numbers and emails (CRM-28). Runs as crm_app, so row-level security applies.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Leads: web forms, last activity, group actions in batches', () => {
  let admin: Pool;
  let db: DatabaseService;
  let leads: LeadsService;
  let conversion: LeadConversionService;
  let cf: CustomFieldsService;
  let controller: LeadsController;
  let forms: LeadFormsController;
  let pub: PublicFormsController;
  let views: SavedViewsService;
  let tenant: string, other: string, ann: string, mia: string, raj: string, bea: string;
  const createTask = vi.fn();
  const stamp = Date.now();
  let n = 0;
  const A = () => ({ tenantId: tenant, userId: ann });
  const reqOf = (userId: string, tenantId = tenant): any => ({ tenantId, userId, headers: {}, ip: `10.9.${stamp % 200}.${++n % 250}` });
  const as = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
  const q = async (sql: string, p: unknown[] = []) => (await admin.query(sql, p)).rows;
  const one = async (sql: string, p: unknown[] = []) => (await q(sql, p))[0];
  const lead = async (extra: Record<string, unknown> = {}) =>
    (
      await one(`INSERT INTO leads (tenant_id, name, status, owner_id, phone, visible_to_all, source) VALUES ($1, $2, $3, $4, $5, false, $6) RETURNING id`, [
        extra.tenant ?? tenant, extra.name ?? `Lead ${++n}`, extra.status ?? 'new', 'owner_id' in extra ? extra.owner_id : mia, extra.phone ?? null, extra.source ?? null,
      ])
    ).id as string;
  const submission = (formId: string | null, leadId: string, name = 'Form') =>
    q(`INSERT INTO form_submissions (tenant_id, form_id, form_name, record_type, record_id, outcome) VALUES ($1, $2, $3, 'lead', $4, 'lead')`, [tenant, formId, name, leadId]);
  const form = async (name: string, target = 'lead') => (await one(`INSERT INTO lead_forms (tenant_id, name, target, created_by, key) VALUES ($1, $2, $3, $4, $5) RETURNING id, key`, [tenant, name, target, ann, randomUUID()])) as { id: string; key: string };
  const names = (r: { leads: { name: string }[] }) => r.leads.map((l) => l.name).sort();

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 2 });
    [tenant, other] = (await q(`INSERT INTO tenants (name) VALUES ('Runs A'), ('Runs B') RETURNING id`)).map((r) => r.id);
    [ann, mia, raj, bea] = (await q(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Ann'), ($2, 'x', 'Mia'), ($3, 'x', 'Raj'), ($4, 'x', 'Bea') RETURNING id`, ['ann', 'mia', 'raj', 'bea'].map((x) => `${x}.run${stamp}@example.com`))).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $6, 'owner')`, [ann, mia, raj, bea, tenant, other]);
    const pipeline = (await one(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).id;
    await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]')`, [pipeline]);
    db = new DatabaseService();
    await db.onModuleInit();
    const notifications = new NotificationsService(db);
    cf = new CustomFieldsService(db);
    const rules = { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn(), assignDeal: vi.fn() } as any;
    leads = new LeadsService(db, rules, notifications, new LeadStagesService(db), cf);
    conversion = new LeadConversionService(db, notifications, cf);
    controller = Object.assign(Object.create(LeadsController.prototype), { leads, conversion, leadTasks: new LeadTasksService(leads, { createTask } as any) });
    forms = new LeadFormsController(db);
    pub = new PublicFormsController(db, rules, notifications);
    views = new SavedViewsService(db);
  });
  // A block body: an arrow that returns the mock would make Vitest call it again as a teardown.
  beforeEach(() => {
    createTask.mockReset();
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, mia, raj, bea]);
    await admin.end();
    await db.onModuleDestroy();
  });

  describe('Filter by web form (CRM-01, CRM-03)', () => {
    let f1: { id: string; key: string }, f2: { id: string; key: string };
    beforeAll(async () => {
      f1 = await form('Contact us');
      f2 = await form('Trade fair');
      const both = await lead({ name: 'WF both' });
      await submission(f1.id, both);
      await submission(f2.id, both);
      // Twice through one form is still one lead in the list.
      await submission(f1.id, both);
      await submission(f1.id, await lead({ name: 'WF one' }));
      await lead({ name: 'WF none' });
    });

    it('finds a lead by every form it came through, once', async () => {
      expect(names(await leads.list(A(), { search: 'WF', web_form: f1.id }))).toEqual(['WF both', 'WF one']);
      expect(names(await leads.list(A(), { search: 'WF', web_form: f2.id }))).toEqual(['WF both']);
      const any = await leads.list(A(), { search: 'WF', web_form: 'yes' });
      expect(names(any)).toEqual(['WF both', 'WF one']);
      expect(any.total).toBe(2);
      expect(names(await leads.list(A(), { search: 'WF' }))).toEqual(['WF both', 'WF none', 'WF one']);
    });

    it('the board columns, calendar, counters and "all matching" follow it', async () => {
      const filter = { search: 'WF', web_form: f2.id };
      const cols = await leads.columns(A(), filter);
      expect(Object.values(cols.columns as Record<string, { total: number }>).reduce((s, c) => s + c.total, 0)).toBe(1);
      const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
      const cal = await leads.calendar(A(), { ...filter, cal_field: 'created', cal_from: today, cal_to: today });
      expect(JSON.stringify(cal)).toContain('WF both');
      expect(JSON.stringify(cal)).not.toContain('WF none');
      const people = (await leads.countersByPerson(A(), filter)) as any;
      expect(JSON.stringify(people)).toContain(mia);
      expect((await leads.list(A(), { search: 'WF', web_form: f1.id, owner: mia })).counters.idle).toBe(2);
      expect(await leads.idsMatching(A(), filter)).toHaveLength(1);
      expect((await controller.bulkIds(reqOf(ann), { filter })).total).toBe(1);
    });

    it('is kept in a saved view, with the last activity column and sort', async () => {
      const v = await views.create(A(), { entity: 'leads', name: 'From forms', filters: { web_form: f1.id, sort: 'activity', dir: 'desc' }, columns: ['activity', 'phone'], layout: 'list' });
      expect(v).toMatchObject({ filters: { web_form: f1.id, sort: 'activity', dir: 'desc' }, columns: ['activity', 'phone'] });
    });

    it('refuses a value that is not a form, and never shows another company’s', async () => {
      await expect(leads.list(A(), { web_form: 'Contact us' })).rejects.toThrow(/web_form must be a form/);
      expect((await leads.list({ tenantId: other, userId: bea }, { web_form: f1.id })).total).toBe(0);
      expect((await leads.list(A(), { web_form: randomUUID() })).total).toBe(0);
    });

    it('a classic four-field form is counted from its own page, and again when it adds an enquiry', async () => {
      const f3 = await form('Old page');
      const before = (await one(`SELECT submissions FROM lead_forms WHERE id = $1`, [f3.id])).submissions;
      expect(await pub.submit(reqOf(ann), f3.key, { name: 'Old Page Person', phone: '9811100001', message: 'Hello', utm_source: 'google' })).toEqual({ received: true });
      const got = await leads.list(A(), { web_form: f3.id });
      expect(names(got)).toEqual(['Old Page Person']);
      expect((await one(`SELECT submissions FROM lead_forms WHERE id = $1`, [f3.id])).submissions).toBe(before + 1);
      const row = await one(`SELECT form_name, outcome, answers, hidden FROM form_submissions WHERE form_id = $1`, [f3.id]);
      expect(row).toMatchObject({ form_name: 'Old page', outcome: 'lead', hidden: { utm_source: 'google' } });
      expect(row.answers).toContainEqual({ key: 'lead.name', label: 'Name', value: 'Old Page Person' });
      const list = (await forms.list(reqOf(mia))) as { forms: { id: string; for_leads: boolean }[] };
      expect(list.forms.find((x) => x.id === f3.id)).toMatchObject({ for_leads: true });
    });

    it('a form that never made a lead is not a choice; a deleted form’s leads stay under "any form"', async () => {
      const quote = await form('Ask for a quote', 'quote');
      const gone = await form('Short campaign');
      await submission(gone.id, await lead({ name: 'WF gone' }), 'Short campaign');
      const list = (await forms.list(reqOf(ann))) as { forms: { id: string; for_leads: boolean }[] };
      expect(list.forms.find((x) => x.id === quote.id)).toMatchObject({ for_leads: false });
      await forms.remove(reqOf(ann), gone.id);
      expect(names(await leads.list(A(), { search: 'WF gone', web_form: 'yes' }))).toEqual(['WF gone']);
    });

    it('only someone with the CRM settings right changes forms; everyone may read their names', async () => {
      await expect(as(mia, () => forms.create(reqOf(mia), { name: 'Mine' }))).rejects.toThrow(/web forms/);
      await expect(as(mia, () => forms.remove(reqOf(mia), f1.id))).rejects.toThrow(/web forms/);
      await expect(as(mia, () => forms.update(reqOf(mia), f1.id, { is_active: false }))).rejects.toThrow(/web forms/);
      expect(((await as(mia, () => forms.list(reqOf(mia)))) as any).forms.length).toBeGreaterThan(0);
    });
  });

  describe('Last activity (CRM-03)', () => {
    const at = async (id: string) => new Date((await one(`SELECT last_activity_at FROM leads WHERE id = $1`, [id])).last_activity_at).getTime();
    /** Puts a lead's last activity in the past, as a month-old lead has. */
    const old = async (name: string) => {
      const id = await lead({ name });
      await q(`UPDATE leads SET last_activity_at = now() - interval '30 days' WHERE id = $1`, [id]);
      return id;
    };
    const DAY = 86_400_000;

    it('moves with a note, a to-do, a call and a linked task, and not with a deadline that is still ahead', async () => {
      const by: Record<string, (id: string) => Promise<unknown>> = {
        note: (id) => leads.addNote(A(), id, 'Called'),
        activity: (id) => q(`INSERT INTO crm_activities (tenant_id, lead_id, kind, subject, deadline, responsible_id) VALUES ($1, $2, 'todo', 'Later', now() + interval '20 days', $3)`, [tenant, id, mia]),
        call: (id) => q(`INSERT INTO calls (tenant_id, direction, status, from_number, to_number, lead_id) VALUES ($1, 'inbound', 'answered', '1', '2', $2)`, [tenant, id]),
        task: (id) => q(`INSERT INTO tasks (tenant_id, number, title, created_by, responsible_id, related_type, related_id) VALUES ($1, 7001, 'T', $3, $3, 'lead', $2)`, [tenant, id, mia]),
      };
      for (const [what, act] of Object.entries(by)) {
        const id = await old(`LA ${what}`);
        const was = await at(id);
        await act(id);
        const now = await at(id);
        expect(now - was, what).toBeGreaterThan(29 * DAY);
        expect(now, what).toBeLessThan(Date.now() + DAY);
      }
    });

    it('never goes back: a call from last year leaves it alone', async () => {
      const id = await lead({ name: 'LA back' });
      const was = await at(id);
      await q(`INSERT INTO calls (tenant_id, direction, status, from_number, to_number, lead_id, started_at) VALUES ($1, 'inbound', 'missed', '1', '2', $2, now() - interval '1 year')`, [tenant, id]);
      expect(await at(id)).toBe(was);
    });

    it('sorts the list, newest first unless asked the other way', async () => {
      const [a, b, c] = [await lead({ name: 'Sorted a' }), await lead({ name: 'Sorted b' }), await lead({ name: 'Sorted c' })];
      for (const [id, days] of [[a, 5], [b, 1], [c, 9]] as const) await q(`UPDATE leads SET last_activity_at = now() - $2 * interval '1 day' WHERE id = $1`, [id, days]);
      expect((await leads.list(A(), { search: 'Sorted', sort: 'activity' })).leads.map((l) => l.name)).toEqual(['Sorted b', 'Sorted a', 'Sorted c']);
      expect((await leads.list(A(), { search: 'Sorted', sort: 'activity', dir: 'asc' })).leads.map((l) => l.name)).toEqual(['Sorted c', 'Sorted a', 'Sorted b']);
      expect((await leads.list(A(), { search: 'Sorted' })).leads[0].last_activity_at).toBeTruthy();
    });

    it('is not a change of the lead: no "changed" workflow, and the last person who changed it stays', async () => {
      const id = await old('LA quiet');
      await q(`UPDATE leads SET updated_by = $2 WHERE id = $1`, [id, mia]);
      const changed = async () => (await one(`SELECT crm_changed_columns(to_jsonb(l), to_jsonb(l) || jsonb_build_object('last_activity_at', now(), 'todo_undated', 5, 'incoming_count', 9)) AS c FROM leads l WHERE id = $1`, [id])).c;
      expect(await changed()).toEqual([]);
      await as(ann, () => leads.addNote({ tenantId: tenant, userId: ann }, id, 'Just a note'));
      expect(Date.now() - (await at(id))).toBeLessThan(DAY);
      expect((await one(`SELECT updated_by FROM leads WHERE id = $1`, [id])).updated_by).toBe(mia);
    });

    it('the columns the list offers can be sorted by campaign tag too', async () => {
      for (const sort of ['utm_source', 'utm_medium', 'utm_campaign']) expect((await leads.list(A(), { sort })).leads.length).toBeGreaterThan(0);
    });
  });

  describe('Group actions in batches (CRM-25)', () => {
    it('with a run, every lead is either done or named with the reason', async () => {
      const run = randomUUID();
      const mine = await lead({ name: 'R mine', owner_id: raj });
      const free = await lead({ name: 'R free', owner_id: null });
      const foreign = await lead({ name: 'R foreign', tenant: other, owner_id: null });
      const r = (await leads.bulk(tenant, { ids: [mine, free, foreign], action: 'assign', owner_id: raj, run }, ann)) as any;
      expect(r.updated).toBe(1);
      expect(r.skipped).toEqual(
        expect.arrayContaining([
          { id: mine, name: 'R mine', reason: 'Already belongs to this person' },
          { id: foreign, name: 'A lead that is no longer in your list', reason: 'Deleted, or not yours to see any more' },
        ])
      );
      expect(r.skipped).toHaveLength(2);
      expect((await one(`SELECT owner_id FROM leads WHERE id = $1`, [foreign])).owner_id).toBeNull();
      // Without a run the reply is what it always was.
      expect(await leads.bulk(tenant, { ids: [mine], action: 'assign', owner_id: raj }, ann)).toEqual({ updated: 0 });
    });

    it('names what was already so, for each action', async () => {
      const run = randomUUID();
      const id = await lead({ name: 'R same' });
      const conv = await lead({ name: 'R converted', status: 'converted' });
      const go = (body: Record<string, unknown>, ids = [id]) => leads.bulk(tenant, { ids, run, ...body }, ann) as Promise<any>;
      expect((await go({ action: 'status', status: 'new' }, [id, conv])).skipped.map((s: any) => s.reason).sort()).toEqual(['Already at this stage', 'Already converted']);
      expect(await go({ action: 'include' })).toMatchObject({ updated: 0, skipped: [{ reason: 'Was not marked do not contact' }] });
      expect(await go({ action: 'exclude' })).toEqual({ updated: 1, skipped: [] });
      expect(await go({ action: 'exclude' })).toMatchObject({ updated: 0, skipped: [{ reason: 'Already marked do not contact' }] });
      expect(await go({ action: 'visibility', visible_to_all: true })).toEqual({ updated: 1, skipped: [] });
      expect(await go({ action: 'visibility', visible_to_all: true })).toMatchObject({ updated: 0, skipped: [{ reason: 'Already visible to everyone' }] });
      expect(await go({ action: 'delete' })).toEqual({ updated: 1, skipped: [] });
      expect(await go({ action: 'delete' })).toMatchObject({ updated: 0, skipped: [{ name: 'A lead that is no longer in your list' }] });
    });

    it('an employee changes only their own leads, and hears why the rest were left', async () => {
      const own = await lead({ name: 'R hers', owner_id: mia });
      const his = await lead({ name: 'R his', owner_id: raj });
      const r = (await as(mia, () => leads.bulk(tenant, { ids: [own, his], action: 'exclude', run: randomUUID() }, mia))) as any;
      expect(r.updated).toBe(1);
      expect(r.skipped).toHaveLength(1);
      expect(r.skipped[0].id).toBe(his);
      // She cannot see his lead, so its name is not given away either.
      expect(r.skipped[0].name).not.toContain('R his');
      expect((await one(`SELECT excluded_at FROM leads WHERE id = $1`, [his])).excluded_at).toBeNull();
    });

    it('one message for the whole action, whose number grows; another action makes another', async () => {
      const count = async () => q(`SELECT title, read_at, run_count FROM notifications WHERE tenant_id = $1 AND user_id = $2 AND type = 'lead_assigned' AND run_id IS NOT NULL ORDER BY created_at DESC, run_count DESC`, [tenant, raj]);
      await q(`DELETE FROM notifications WHERE tenant_id = $1`, [tenant]);
      const run = randomUUID();
      const ids = [await lead(), await lead(), await lead()];
      await leads.bulk(tenant, { ids: ids.slice(0, 1), action: 'assign', owner_id: raj, run }, ann);
      expect((await count()).map((r) => r.title)).toEqual(['1 lead given to you']);
      await q(`UPDATE notifications SET read_at = now() WHERE tenant_id = $1`, [tenant]);
      await leads.bulk(tenant, { ids: ids.slice(1), action: 'assign', owner_id: raj, run }, ann);
      expect(await count()).toEqual([{ title: '3 leads given to you', read_at: null, run_count: 3 }]);
      await leads.bulk(tenant, { ids: [await lead()], action: 'assign', owner_id: raj, run: randomUUID() }, ann);
      expect(await count()).toHaveLength(2);
      // The person who gives leads to themself is not told.
      await leads.bulk(tenant, { ids: [await lead()], action: 'assign', owner_id: ann, run: randomUUID() }, ann);
      expect(await q(`SELECT 1 FROM notifications WHERE tenant_id = $1 AND user_id = $2`, [tenant, ann])).toHaveLength(0);
    });

    it('a run message reaches colleagues of the same company only', async () => {
      await new NotificationsService(db).notifyRun(A(), [bea], randomUUID(), { type: 'lead_assigned', count: 2, one: '{n} lead', many: '{n} leads' });
      expect(await q(`SELECT 1 FROM notifications WHERE user_id = $1`, [bea])).toHaveLength(0);
    });

    it('refuses a run that is not an id, and an empty or foreign list', async () => {
      const id = await lead();
      await expect(leads.bulk(tenant, { ids: [id], action: 'exclude', run: 'x' }, ann)).rejects.toThrow(/run must be an id/);
      await expect(controller.bulkIds(reqOf(ann), {})).rejects.toThrow(/at least one/);
      await expect(controller.bulkIds(reqOf(ann), { filter: { search: 'nobody has this name' } })).rejects.toThrow(/at least one/);
      expect((await controller.bulkIds(reqOf(ann), { filter: { search: 'R foreign' } }).catch((e: Error) => e.message))).toMatch(/at least one/);
    });

    it('a stage change never touches a lead that was converted meanwhile', async () => {
      const id = await lead({ name: 'R late', status: 'converted' });
      await leads.bulk(tenant, { ids: [id], action: 'status', status: 'contacted', run: randomUUID() }, ann);
      expect((await one(`SELECT status FROM leads WHERE id = $1`, [id])).status).toBe('converted');
    });

    it('tasks: one that fails is named and the rest are made; without a run the error is shown as before', async () => {
      const [a, b] = [await lead({ name: 'T a' }), await lead({ name: 'T b' })];
      const body = { ids: [a, b, randomUUID()], title: 'Call' };
      createTask.mockImplementation(async (_: unknown, t: { related_id: string }) => {
        if (t.related_id === a) throw new Error('That person has left');
      });
      const r = (await controller.bulkTask(reqOf(ann), { ...body, run: randomUUID() })) as any;
      expect(r.created).toBe(1);
      expect(r.skipped).toEqual([
        { id: a, name: 'T a', reason: 'That person has left' },
        { id: body.ids[2], name: 'A lead that is no longer in your list', reason: 'Deleted, or not yours to see any more' },
      ]);
      await expect(controller.bulkTask(reqOf(ann), body)).rejects.toThrow(/has left/);
    });
  });

  it('merging keeps the calls, messages, form submissions and watchers of the leads that go (CRM-22)', async () => {
    const keep = await lead({ name: 'M keep' });
    const gone = await lead({ name: 'M gone' });
    const f = await form('Merge form');
    await submission(f.id, gone);
    await q(`INSERT INTO calls (tenant_id, direction, status, from_number, to_number, lead_id) VALUES ($1, 'inbound', 'missed', '1', '2', $2)`, [tenant, gone]);
    await q(`INSERT INTO lead_observers (tenant_id, lead_id, user_id) VALUES ($1, $2, $3), ($1, $2, $4), ($1, $5, $3)`, [tenant, gone, raj, mia, keep]);
    await leads.merge(A(), { keep_id: keep, merge_ids: [gone] });
    expect(await q(`SELECT lead_id FROM calls WHERE tenant_id = $1 AND lead_id = $2`, [tenant, keep])).toHaveLength(1);
    expect((await leads.list(A(), { web_form: f.id })).leads.map((l) => l.id)).toEqual([keep]);
    expect((await q(`SELECT user_id FROM lead_observers WHERE lead_id = $1`, [keep])).map((r) => r.user_id).sort()).toEqual([raj, mia].sort());
  });

  describe('Import with several numbers and emails (CRM-28)', () => {
    const load = (rows: unknown[], allow = false) => leads.importLeads(tenant, { rows: rows as any, allowDuplicates: allow }, ann) as Promise<any>;
    it('keeps them all; the first is the main one', async () => {
      const r = await load([{ name: 'Imp many', phone: '98222 00001', email: 'Imp@Example.in', phones: ['98222 00002', '9822200003'], emails: ['two@example.in'] }]);
      expect(r).toMatchObject({ created: 1, errors: [], duplicates: [] });
      const row = await one(`SELECT phone, email, phones, emails, phone_normalized, email_lower FROM leads WHERE tenant_id = $1 AND name = 'Imp many'`, [tenant]);
      expect(row.phones).toHaveLength(3);
      expect(row.emails).toHaveLength(2);
      expect(row).toMatchObject({ phone_normalized: '+919822200001', email_lower: 'imp@example.in' });
    });
    it('a further number is a duplicate as much as the first one is, in the CRM and in the file', async () => {
      const r = await load([
        { name: 'Imp again', phones: ['+91 98222 00003'] },
        { name: 'Imp new', phone: '9822200010', emails: ['same@example.in'] },
        { name: 'Imp twin', email: 'SAME@example.in' },
      ]);
      expect(r.created).toBe(1);
      expect(r.duplicates.map((d: any) => d.name)).toEqual(['Imp again', 'Imp twin']);
      expect((await load([{ name: 'Imp again', phones: ['9822200003'] }], true)).created).toBe(1);
    });
    it('takes the old rows with one phone and one email, and a row with none', async () => {
      const r = await load([{ name: 'Imp plain', phone: '9822200020', email: 'plain@example.in' }, { name: 'Imp bare' }]);
      expect(r).toMatchObject({ created: 2, errors: [] });
      expect(await one(`SELECT phone, email FROM leads WHERE tenant_id = $1 AND name = 'Imp bare'`, [tenant])).toEqual({ phone: null, email: null });
    });
  });
});
