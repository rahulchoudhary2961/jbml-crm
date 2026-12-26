import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';
import { LeadTasksService } from '../src/leads/lead-tasks.service.js';
import { TasksService } from '../src/tasks/tasks.service.js';
import { PeopleService } from '../src/tasks/people.service.js';

/** Row menu and group actions (CRM-05 convert choices, CRM-25 observers, CRM-26 do not contact, bulk convert and tasks). */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Lead group actions', () => {
  let admin: Pool;
  let db: DatabaseService;
  let leads: LeadsService;
  let conversion: LeadConversionService;
  let leadTasks: LeadTasksService;
  let tenantA: string, tenantB: string, ann: string, ajay: string, bea: string;
  const notify = vi.fn();
  const stamp = Date.now();
  const A = () => ({ tenantId: tenantA, userId: ann });

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    [tenantA, tenantB] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Act A'), ('Act B') RETURNING id`)).rows.map((r) => r.id);
    [ann, ajay, bea] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, [`ann.a${stamp}@example.com`, `ajay.a${stamp}@example.com`, `bea.a${stamp}@example.com`])
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, ajay, bea, tenantA, tenantB]);
    const pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenantA])).rows[0].id;
    await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]')`, [pipeline]);
    db = new DatabaseService();
    await db.onModuleInit();
    const notifications = { notify } as any;
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, notifications, new LeadStagesService(db));
    conversion = new LeadConversionService(db, notifications);
    leadTasks = new LeadTasksService(leads, new TasksService(db, new PeopleService(db), notifications));
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenantA, tenantB]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, ajay, bea]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('converts to only a contact, only a company, or only a deal, and needs at least one', async () => {
    const a = await leads.createLead(tenantA, { name: 'Only Contact', company_name: 'Skip Co', phone: '9800000011' }, ann);
    const rA = await conversion.convertLead(A(), a.id, { create_company: false, create_deal: false, skip_duplicate_check: true });
    expect(rA.contact).toBeTruthy();
    expect(rA.company_id).toBeNull();
    expect(rA.deal).toBeNull();
    expect((await admin.query(`SELECT count(*)::int n FROM companies WHERE tenant_id = $1 AND name = 'Skip Co'`, [tenantA])).rows[0].n).toBe(0);

    const b = await leads.createLead(tenantA, { name: 'Only Company', company_name: 'Solo Traders', phone: '9800000012' }, ann);
    const rB = await conversion.convertLead(A(), b.id, { create_contact: false, create_deal: false, skip_duplicate_check: true });
    expect(rB.contact).toBeNull();
    expect(rB.company_id).toBeTruthy();
    expect((await leads.getLead(tenantA, b.id))).toMatchObject({ status: 'converted', converted_contact_id: null, converted_company_id: rB.company_id });

    const c = await leads.createLead(tenantA, { name: 'Only Deal', phone: '9800000013' }, ann);
    const rC = await conversion.convertLead(A(), c.id, { create_contact: false, create_company: false, skip_duplicate_check: true });
    expect(rC.contact).toBeNull();
    expect(rC.deal).toBeTruthy();

    const d = await leads.createLead(tenantA, { name: 'Nothing', phone: '9800000014' }, ann);
    await expect(conversion.convertLead(A(), d.id, { create_contact: false, create_company: false, create_deal: false })).rejects.toThrow(/at least one/);
    expect((await leads.getLead(tenantA, d.id))?.status).toBe('new');
  });

  it('converts many leads and names those it skips', async () => {
    const [x, y, z] = [
      await leads.createLead(tenantA, { name: 'Batch One', phone: '9811000001' }, ann),
      await leads.createLead(tenantA, { name: 'Batch Two', phone: '9811000002' }, ann),
      await leads.createLead(tenantA, { name: 'Batch Three', phone: '9811000003' }, ann),
    ];
    await conversion.convertLead(A(), z.id, { skip_duplicate_check: true });
    const r = await conversion.convertMany(A(), [x.id, y.id, z.id], { create_company: false });
    expect(r.converted).toBe(2);
    expect(r.skipped).toEqual([expect.objectContaining({ id: z.id, name: 'Batch Three', reason: expect.stringMatching(/already converted/) })]);
    expect((await leads.getLead(tenantA, x.id))?.status).toBe('converted');
    await expect(conversion.convertMany(A(), [], {})).rejects.toThrow(/at least one/);
  });

  it('marks leads do not contact and filters on it', async () => {
    const [p, q] = (await admin.query(`INSERT INTO leads (tenant_id, name) VALUES ($1, 'Opt out'), ($1, 'Fine') RETURNING id`, [tenantA])).rows.map((r) => r.id);
    expect(await leads.bulk(tenantA, { ids: [p], action: 'exclude' }, ann)).toEqual({ updated: 1 });
    // A second time changes nothing.
    expect(await leads.bulk(tenantA, { ids: [p], action: 'exclude' }, ann)).toEqual({ updated: 0 });
    const only = await leads.list(A(), { excluded: 'only' }, {});
    expect(only.leads.map((l) => l.id)).toEqual([p]);
    const hide = await leads.list(A(), { excluded: 'hide', search: 'Opt out' }, {});
    expect(hide.total).toBe(0);
    expect((await leads.getTimeline(tenantA, p)).activities[0].body).toBe('Marked do not contact');
    expect(await leads.bulk(tenantA, { ids: [p, q], action: 'include' }, ann)).toEqual({ updated: 1 });
    await expect(leads.list(A(), { excluded: 'maybe' }, {})).rejects.toThrow(/only or hide/);
  });

  it('keeps observers, tells them when the stage changes, and adds many at once', async () => {
    const lead = await leads.createLead(tenantA, { name: 'Watched', phone: '9822000001' }, ann);
    expect(await leads.getObservers(tenantA, lead.id)).toEqual([]);
    const set = await leads.setObservers(A(), lead.id, [ajay]);
    expect(set.map((o: any) => o.user_id)).toEqual([ajay]);
    expect(notify).toHaveBeenCalledWith(expect.anything(), [ajay], expect.objectContaining({ type: 'lead_watch' }));
    notify.mockClear();
    await leads.updateLead(tenantA, lead.id, { status: 'contacted' }, ann);
    expect(notify).toHaveBeenCalledWith(expect.anything(), [ajay], expect.objectContaining({ title: expect.stringContaining('Watched moved to Contacted') }));
    // Someone who is not in the company cannot be added.
    await expect(leads.setObservers(A(), lead.id, [bea])).rejects.toThrow(/active in your team/);
    const other = await leads.createLead(tenantA, { name: 'Also watched', phone: '9822000002' }, ann);
    expect(await leads.bulk(tenantA, { ids: [lead.id, other.id], action: 'observers', user_ids: [ajay] }, ann)).toEqual({ updated: 2 });
    expect((await leads.getObservers(tenantA, other.id)).map((o: any) => o.user_id)).toEqual([ajay]);
    expect((await leads.setObservers(A(), lead.id, [])).length).toBe(0);
    await expect(leads.bulk(tenantA, { ids: [lead.id], action: 'observers', user_ids: [] }, ann)).rejects.toThrow(/at least one person/);
  });

  it('creates a task for each selected lead, linked to it', async () => {
    const [m, n] = [await leads.createLead(tenantA, { name: 'Task One', phone: '9833000001' }, ann), await leads.createLead(tenantA, { name: 'Task Two', phone: '9833000002' }, ann)];
    await expect(leadTasks.createForLeads(A(), { ids: [m.id], title: '  ' })).rejects.toThrow(/title/);
    const r = await leadTasks.createForLeads(A(), { ids: [m.id, n.id], title: 'Send brochure', deadline: '2027-01-20T10:00:00+05:30' });
    expect(r.created).toBe(2);
    const tl = await leads.getTimeline(tenantA, m.id);
    expect(tl.tasks).toEqual([expect.objectContaining({ title: 'Send brochure: Task One' })]);
    const filtered = await leadTasks.createForLeads(A(), { filter: { search: 'Task Two' }, title: 'Follow up' });
    expect(filtered.created).toBe(1);
  });

  it('keeps observers and group actions inside one company', async () => {
    const mine = await leads.createLead(tenantA, { name: 'Mine only', phone: '9844000001' }, ann);
    const theirs = { tenantId: tenantB, userId: bea };
    await expect(leads.getObservers(tenantB, mine.id)).rejects.toThrow(/not found/i);
    await expect(leads.setObservers(theirs, mine.id, [bea])).rejects.toThrow(/not found|active member/i);
    expect(await leads.bulk(tenantB, { ids: [mine.id], action: 'exclude' }, bea)).toEqual({ updated: 0 });
    expect((await conversion.convertMany(theirs, [mine.id], {})).skipped).toHaveLength(1);
    await expect(
      db.query(`INSERT INTO lead_observers (tenant_id, lead_id, user_id) VALUES ($1, $2, $3)`, [tenantA, mine.id, ann], { tenantId: tenantB })
    ).rejects.toThrow(/row-level security/);
  });
});
