import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { ForbiddenException } from '@nestjs/common';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';
import { PublicFormsController } from '../src/leads/lead-forms.controller.js';
import { DealsService } from '../src/deals/deals.service.js';
import { CrmSettingsController } from '../src/crm-lists/crm-settings.controller.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * Repeat leads and deals (CRM-30), on the real database with row-level security and CRM roles on.
 * Raj and Sue are Employees (own records only); Mia is a Sales manager; Ann owns the company.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Repeat leads and deals', () => {
  let admin: Pool;
  let db: DatabaseService;
  let leads: LeadsService, deals: DealsService, conversion: LeadConversionService, form: PublicFormsController, settings: CrmSettingsController;
  let notify: ReturnType<typeof vi.fn>;
  let tenant: string, other: string, ann: string, mia: string, raj: string, sue: string;
  let pipeline: string, key: string, otherKey: string;
  const stamp = Date.now();
  let ip = 0;
  const as = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
  const ctx = (userId: string) => ({ tenantId: tenant, userId });
  /** A web-form submission from a new address each time, so the rate limit never trips. */
  const submit = (k: string, body: Record<string, string>) => form.submit({ headers: { 'x-forwarded-for': `10.0.${stamp % 200}.${++ip}` } }, k, body);
  const contact = async (first: string, phone: string | null, email: string | null, owner: string, company?: string) =>
    (
      await admin.query(
        `INSERT INTO contacts (tenant_id, first_name, phones, emails, owner_id, company_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [tenant, first, JSON.stringify(phone ? [{ value: phone, type: 'mobile' }] : []), JSON.stringify(email ? [{ value: email, type: 'work' }] : []), owner, company ?? null]
      )
    ).rows[0].id as string;
  const leadRow = async (id: string) => (await admin.query(`SELECT name, contact_id, company_id, owner_id FROM leads WHERE id = $1`, [id])).rows[0];
  const newestLead = async (t = tenant) => (await admin.query(`SELECT id, name, contact_id, company_id FROM leads WHERE tenant_id = $1 ORDER BY created_at DESC, id LIMIT 1`, [t])).rows[0];
  const leadCount = async () => (await admin.query(`SELECT count(*)::int AS n FROM leads WHERE tenant_id = $1`, [tenant])).rows[0].n as number;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    // Set-up writes are the system's, not a person's (the delete guard asks).
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Repeat A'), ('Repeat B') RETURNING id`)).rows.map((r) => r.id);
    [ann, mia, raj, sue] = (
      await admin.query(
        `INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x') RETURNING id`,
        ['ann', 'mia', 'raj', 'sue'].map((n) => `${n}.repeat${stamp}@example.com`)
      )
    ).rows.map((r) => r.id);
    await admin.query(
      `INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $5, 'member'), ($1, $6, 'owner')`,
      [ann, mia, raj, sue, tenant, other]
    );
    const manager = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, manager, mia]);

    db = new DatabaseService();
    await db.onModuleInit();
    notify = vi.fn().mockResolvedValue(undefined);
    const cf = new CustomFieldsService(db);
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, { notify } as any, new LeadStagesService(db), cf);
    deals = new DealsService(db, { notify } as any, cf);
    conversion = new LeadConversionService(db, { notify } as any, cf);
    // New web leads go to Raj, as an assignment rule would.
    const rules = { assignLead: vi.fn(async (t: string, id: string) => admin.query(`UPDATE leads SET owner_id = $2 WHERE id = $1 AND tenant_id = $3`, [id, raj, t])) };
    form = new PublicFormsController(db, rules as any, { notify } as any);
    settings = new CrmSettingsController(db);

    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]')`, [pipeline]);
    key = `rep${stamp}a`;
    otherKey = `rep${stamp}b`;
    await admin.query(`INSERT INTO lead_forms (tenant_id, key, name, created_by) VALUES ($1, $2, 'Contact us', $3), ($4, $5, 'Contact us', $3)`, [tenant, key, ann, other, otherKey]);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, mia, raj, sue]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('makes a second enquiry from a known phone number a repeat lead linked to that contact', async () => {
    const acme = (await admin.query(`INSERT INTO companies (tenant_id, name, owner_id) VALUES ($1, 'Acme Traders', $2) RETURNING id`, [tenant, sue])).rows[0].id;
    // Sue's client: Raj (who gets the new lead) cannot see this contact, and that must not matter.
    const priya = await contact('Priya', '+91 98111 00001', 'priya@acme.in', sue, acme);
    expect(await submit(key, { name: 'Priya again', phone: '98111 00001' })).toEqual({ received: true });
    const lead = await newestLead();
    expect(lead).toMatchObject({ name: 'Priya again', contact_id: priya, company_id: acme });
    const timeline = (await admin.query(`SELECT new_value FROM lead_activities WHERE lead_id = $1 AND activity_type = 'created'`, [lead.id])).rows;
    expect(timeline).toEqual([{ new_value: 'Web form (repeat lead: known client)' }]);
    // The email alone matches too, in any case.
    await submit(key, { name: 'Priya by mail', email: 'PRIYA@acme.in' });
    expect((await newestLead()).contact_id).toBe(priya);
  });

  it('does not link unknown people, lead-only matches, binned contacts or another company\'s contacts', async () => {
    await submit(key, { name: 'Stranger', phone: '98111 00009' });
    expect((await newestLead()).contact_id).toBeNull();
    // A phone number that only an earlier lead has is a duplicate lead, not a repeat lead.
    await submit(key, { name: 'Stranger twice', phone: '98111 00009' });
    expect((await newestLead()).contact_id).toBeNull();
    // A contact in the recycle bin is not a known client.
    const gone = await contact('Gone', '98111 00002', null, sue);
    await admin.query(`UPDATE contacts SET deleted_at = now() WHERE id = $1`, [gone]);
    await submit(key, { name: 'Gone again', phone: '98111 00002' });
    expect((await newestLead()).contact_id).toBeNull();
    // The same number in another company is nobody here, and nobody there either.
    await submit(otherKey, { name: 'Priya elsewhere', phone: '98111 00001' });
    expect((await newestLead(other)).contact_id).toBeNull();
  });

  it('picks the most recently changed contact when several match', async () => {
    const older = await contact('Twin old', '98111 00003', null, raj);
    const newer = await contact('Twin new', '98111 00003', null, raj);
    await admin.query(`UPDATE contacts SET updated_at = now() - interval '1 day' WHERE id = $1`, [older]);
    await submit(key, { name: 'Twin enquiry', phone: '98111 00003' });
    expect((await newestLead()).contact_id).toBe(newer);
  });

  it('filters the lead list by repeat leads, within the person\'s role', async () => {
    const names = async (userId: string, repeat: string) =>
      (await as(userId, () => leads.list(ctx(userId), { repeat }, { take: 100 }))).leads.map((l: { name: string }) => l.name).sort();
    expect(await names(mia, 'yes')).toEqual(['Priya again', 'Priya by mail', 'Twin enquiry']);
    expect(await names(mia, 'no')).toEqual(['Gone again', 'Stranger', 'Stranger twice']);
    // Raj owns all six (the rule gave them to him); Sue owns none.
    expect(await names(raj, 'yes')).toEqual(['Priya again', 'Priya by mail', 'Twin enquiry']);
    expect(await names(sue, 'yes')).toEqual([]);
    await expect(as(mia, () => leads.list(ctx(mia), { repeat: 'maybe' }))).rejects.toThrow(/repeat must be yes or no/);
  });

  it('converts a repeat lead only into a deal for its client, and labels deals by purchase history', async () => {
    const lead = (await admin.query(`SELECT id, contact_id, company_id FROM leads WHERE tenant_id = $1 AND name = 'Priya again'`, [tenant])).rows[0];
    const contactsBefore = (await admin.query(`SELECT count(*)::int AS n FROM contacts WHERE tenant_id = $1`, [tenant])).rows[0].n;
    await expect(as(raj, () => conversion.convertLead(ctx(raj), lead.id, { create_deal: false }))).rejects.toThrow(/converts only into a deal/);
    // Asking for a new contact is ignored: the client already exists, even though Raj cannot see it.
    const r = await as(raj, () => conversion.convertLead(ctx(raj), lead.id, { create_contact: true, pipeline_id: pipeline }));
    expect((await admin.query(`SELECT count(*)::int AS n FROM contacts WHERE tenant_id = $1`, [tenant])).rows[0].n).toBe(contactsBefore);
    const first = (await admin.query(`SELECT contact_id, company_id, repeat_kind FROM deals WHERE id = $1`, [r.deal!.id])).rows[0];
    // No won deal yet, and it came from a repeat lead: a repeat enquiry.
    expect(first).toEqual({ contact_id: lead.contact_id, company_id: lead.company_id, repeat_kind: 'enquiry' });

    // Once the client has a won deal, every new deal for them is a repeat deal; the first one keeps its label.
    await admin.query(`UPDATE deals SET status = 'won' WHERE id = $1`, [r.deal!.id]);
    const second = await as(mia, () => deals.createDeal(ctx(mia), { name: 'Acme reorder', pipeline_id: pipeline, company_id: lead.company_id }));
    expect((await admin.query(`SELECT repeat_kind FROM deals WHERE id = $1`, [second.id])).rows[0].repeat_kind).toBe('deal');
    expect((await admin.query(`SELECT repeat_kind FROM deals WHERE id = $1`, [r.deal!.id])).rows[0].repeat_kind).toBe('enquiry');

    // A client with no deals, created by hand: neither.
    const fresh = await as(raj, () => deals.createDeal(ctx(raj), { name: 'Fresh deal', pipeline_id: pipeline }));
    expect((await admin.query(`SELECT repeat_kind FROM deals WHERE id = $1`, [fresh.id])).rows[0].repeat_kind).toBeNull();
    // Giving a deal a client with a won deal relabels it; the label never depends on who changes it.
    await as(mia, () => deals.updateDeal(ctx(mia), fresh.id, { company_id: lead.company_id }));
    expect((await admin.query(`SELECT repeat_kind FROM deals WHERE id = $1`, [fresh.id])).rows[0].repeat_kind).toBe('deal');
  });

  it('shows everyone the same label and filters deals by it', async () => {
    const byKind = async (userId: string, repeat?: string) =>
      (await as(userId, () => deals.getDealsByPipeline(tenant, pipeline, 'all', repeat))).map((d: { name: string; repeat_kind: string | null }) => `${d.name}:${d.repeat_kind}`).sort();
    const mine = await byKind(raj);
    // Raj sees his own deals, labelled exactly as the manager sees them.
    const all = await byKind(mia);
    for (const d of mine) expect(all).toContain(d);
    expect(await byKind(mia, 'deal')).toEqual(['Acme reorder:deal', 'Fresh deal:deal']);
    expect((await byKind(mia, 'enquiry')).length).toBe(1);
    expect(await byKind(mia, 'new')).toEqual([]);
    await expect(deals.getDealsByPipeline(tenant, pipeline, 'all', 'odd')).rejects.toThrow(/repeat must be/);
  });

  it('adds the enquiry to the client\'s open deal or lead when repeat sales are off', async () => {
    // Only people with the CRM settings right change it.
    await expect(settings.save({ tenantId: tenant, userId: raj }, { repeat_sales: false })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(settings.save({ tenantId: tenant, userId: ann }, { repeat_sales: 'no' })).rejects.toThrow(/true or false/);
    expect(await settings.save({ tenantId: tenant, userId: ann }, { repeat_sales: false })).toEqual({ repeat_scenario: 'open', repeat_sales: false, planned_window_minutes: 15, crm_mode: 'classic', allow_free_product_lines: true, quote_valid_days: null, auto_merge_duplicates: false, deal_cycle_days: null, close_date_on_finish: false, default_lead_view: 'list', default_deal_view: 'board', default_invoice_view: 'list', close_on_convert: [], relative_times: false, hide_status_days: null, name_format: 'first_last' });
    expect(await settings.get({ tenantId: tenant, userId: raj })).toEqual({ repeat_scenario: 'open', repeat_sales: false, planned_window_minutes: 15, crm_mode: 'classic', allow_free_product_lines: true, quote_valid_days: null, auto_merge_duplicates: false, deal_cycle_days: null, close_date_on_finish: false, default_lead_view: 'list', default_deal_view: 'board', default_invoice_view: 'list', close_on_convert: [], relative_times: false, hide_status_days: null, name_format: 'first_last' });

    // A client with an open deal: the enquiry goes on that deal, no lead is made, and its owner hears.
    const ravi = await contact('Ravi', '98111 00004', null, mia);
    const open = (await admin.query(`INSERT INTO deals (tenant_id, pipeline_id, name, contact_id, owner_id, status) VALUES ($1, $2, 'Ravi deal', $3, $4, 'open') RETURNING id`, [tenant, pipeline, ravi, mia])).rows[0].id;
    const before = await leadCount();
    notify.mockClear();
    await submit(key, { name: 'Ravi', phone: '98111 00004', message: 'Need 20 more units' });
    expect(await leadCount()).toBe(before);
    const entry = (await admin.query(`SELECT activity_type, new_value, body FROM deal_activities WHERE deal_id = $1`, [open])).rows;
    expect(entry).toEqual([{ activity_type: 'enquiry', new_value: 'Web form: Contact us', body: 'Need 20 more units' }]);
    expect(notify).toHaveBeenCalledWith({ tenantId: tenant }, [mia], expect.objectContaining({ type: 'deal_enquiry', link: `/deals/${open}` }));
    // It is also an incoming item on the deal (CRM-31): no deadline, open until someone deals with it, for the deal's owner.
    expect((await admin.query(`SELECT kind, incoming_kind, subject, description, deadline, completed_at, responsible_id FROM crm_activities WHERE deal_id = $1`, [open])).rows).toEqual([
      { kind: 'incoming', incoming_kind: 'enquiry', subject: 'New enquiry from Ravi', description: 'Need 20 more units', deadline: null, completed_at: null, responsible_id: mia },
    ]);

    // No open deal but an open lead: the enquiry goes on the lead.
    const tara = await contact('Tara', '98111 00005', null, raj);
    const lead = (await admin.query(`INSERT INTO leads (tenant_id, name, status, contact_id, owner_id) VALUES ($1, 'Tara lead', 'new', $2, $3) RETURNING id`, [tenant, tara, raj])).rows[0].id;
    await submit(key, { name: 'Tara', phone: '98111 00005' });
    expect(await leadCount()).toBe(before + 1);
    expect((await admin.query(`SELECT activity_type FROM lead_activities WHERE lead_id = $1`, [lead])).rows).toEqual([{ activity_type: 'enquiry' }]);
    expect((await admin.query(`SELECT incoming_kind, responsible_id FROM crm_activities WHERE lead_id = $1`, [lead])).rows).toEqual([{ incoming_kind: 'enquiry', responsible_id: raj }]);

    // Nothing open (the deal is won): an ordinary new lead, not linked.
    await admin.query(`UPDATE deals SET status = 'won' WHERE id = $1`, [open]);
    await submit(key, { name: 'Ravi later', phone: '98111 00004' });
    expect(await leadRow((await newestLead()).id)).toMatchObject({ name: 'Ravi later', contact_id: null, company_id: null });

    await settings.save({ tenantId: tenant, userId: ann }, { repeat_sales: true });
  });

  it('links an enquiry to a known client even if the old lead was closed as lost', async () => {
    const lena = await contact('Lena', '98111 00006', null, sue);
    await admin.query(`INSERT INTO leads (tenant_id, name, status, contact_id, owner_id) VALUES ($1, 'Lena old lead', 'unqualified', $2, $3)`, [tenant, lena, sue]);
    await submit(key, { name: 'Lena back', phone: '98111 00006' });
    expect(await newestLead()).toMatchObject({ name: 'Lena back', contact_id: lena });
  });

  it('labels a deal by what the client had won on the day it was created', async () => {
    const zed = await contact('Zed', null, null, mia);
    const deal = async (name: string, created: string, status = 'open', won: string | null = null) =>
      (
        await admin.query(
          `INSERT INTO deals (tenant_id, pipeline_id, name, contact_id, status, created_at, status_updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, repeat_kind`,
          [tenant, pipeline, name, zed, status, created, won]
        )
      ).rows[0] as { id: string; repeat_kind: string | null };
    // A is created in January and won in March; B is created in February, before any win.
    await deal('Zed A', '2026-01-01T10:00:00Z', 'won', '2026-03-01T10:00:00Z');
    const b = await deal('Zed B', '2026-02-01T10:00:00Z');
    const c = await deal('Zed C', '2026-04-01T10:00:00Z');
    expect(b.repeat_kind).toBeNull();
    expect(c.repeat_kind).toBe('deal');
  });

  it('follows the repeat rule in bulk convert, and writes honest history', async () => {
    const nina = await contact('Nina', '98111 00007', null, raj);
    const lead = (await admin.query(`INSERT INTO leads (tenant_id, name, status, contact_id, owner_id) VALUES ($1, 'Nina lead', 'new', $2, $3) RETURNING id`, [tenant, nina, raj])).rows[0].id;
    const contactsBefore = (await admin.query(`SELECT count(*)::int AS n FROM contacts WHERE tenant_id = $1`, [tenant])).rows[0].n;
    // Asking for no deal is refused for a repeat lead, and named.
    const refused = await as(raj, () => conversion.convertMany(ctx(raj), [lead], { create_deal: false }));
    expect(refused.skipped[0].reason).toMatch(/only into a deal/);
    const done = await as(raj, () => conversion.convertMany(ctx(raj), [lead], { create_contact: true, create_company: true, pipeline_id: pipeline }));
    expect(done.converted).toBe(1);
    expect((await admin.query(`SELECT count(*)::int AS n FROM contacts WHERE tenant_id = $1`, [tenant])).rows[0].n).toBe(contactsBefore);
    expect((await admin.query(`SELECT contact_id FROM deals WHERE lead_id = $1`, [lead])).rows[0].contact_id).toBe(nina);
    const line = (await admin.query(`SELECT body FROM lead_activities WHERE lead_id = $1 AND activity_type = 'converted'`, [lead])).rows[0].body as string;
    expect(line).toMatch(/^Became the deal /);
    expect(line).not.toMatch(/contact|company/);
  });

  it('keeps the CRM setting private to its company', async () => {
    expect((await db.query(`SELECT tenant_id FROM crm_settings`, [], { tenantId: tenant })).rows).toEqual([{ tenant_id: tenant }]);
    expect((await db.query(`SELECT tenant_id FROM crm_settings`, [], { tenantId: other })).rows).toEqual([]);
  });
});
