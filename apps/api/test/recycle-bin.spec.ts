import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { CompaniesService } from '../src/contacts/companies.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { RecycleBinService } from '../src/recycle-bin/recycle-bin.service.js';

/** The recycle bin (CRM-29): records are kept 30 days with their links and history, hidden everywhere, and can be restored. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Recycle bin', () => {
  let admin: Pool;
  let db: DatabaseService;
  let leads: LeadsService, deals: DealsService, contacts: ContactsService, companies: CompaniesService, invoices: InvoicesService, bin: RecycleBinService, stages: LeadStagesService;
  let cf: CustomFieldsService;
  let tenantA: string, tenantB: string, ann: string, ajay: string, bea: string, pipeline: string, stage1: string;
  const stamp = Date.now();
  const A = (userId = ann) => ({ tenantId: tenantA, userId });
  const inBin = async (userId = ann, isAdmin = true, opts = {}) => (await bin.list(A(userId), isAdmin, opts)).items;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    [tenantA, tenantB] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Bin A'), ('Bin B') RETURNING id`)).rows.map((r) => r.id);
    [ann, ajay, bea] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, [`ann.b${stamp}@example.com`, `ajay.b${stamp}@example.com`, `bea.b${stamp}@example.com`])
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, ajay, bea, tenantA, tenantB]);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenantA])).rows[0].id;
    [stage1] = (
      await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Won it', 2, 90, '[]') RETURNING id`, [pipeline])
    ).rows.map((r) => r.id);
    db = new DatabaseService();
    await db.onModuleInit();
    const notifications = { notify: vi.fn() } as any;
    cf = new CustomFieldsService(db);
    stages = new LeadStagesService(db);
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, notifications, stages, cf);
    deals = new DealsService(db, notifications, cf);
    contacts = new ContactsService(db, cf);
    companies = new CompaniesService(db, cf);
    invoices = new InvoicesService(db, cf);
    bin = new RecycleBinService(db);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenantA, tenantB]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, ajay, bea]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('hides a deleted lead everywhere, keeps its history, and brings it all back on restore', async () => {
    const field = await cf.create(A(), { entity: 'lead', label: 'Budget', type: 'money' });
    const lead = await leads.createLead(tenantA, { name: 'Bin Lead', phones: [{ value: '9700000001', type: 'work' }, { value: '9700000002', type: 'mobile' }] as any, custom: { [field.code]: 500000 } }, ann);
    await leads.addNote(A(), lead.id, 'Remember the quote');
    const twin = await leads.createLead(tenantA, { name: 'Bin Twin', phone: '9700000002' }, ann);
    expect(twin.duplicates.map((d: { id: string }) => d.id)).toContain(lead.id);

    expect(await leads.deleteLead(tenantA, lead.id, ann)).toBe(true);
    // Gone from reads, counts, search, duplicates; and an edit finds nothing.
    expect(await leads.getLead(tenantA, lead.id)).toBeNull();
    expect((await leads.list(A(), { search: 'Bin Lead' }, {})).total).toBe(0);
    expect((await leads.getDuplicates(tenantA, '9700000002')).map((d: { id: string }) => d.id)).toEqual([twin.id]);
    expect((await leads.list(A(), { tab: 'duplicates', search: 'Bin ' }, {})).total).toBe(0);
    expect(await leads.deleteLead(tenantA, lead.id, ann)).toBe(false);
    await expect(leads.updateLead(tenantA, lead.id, { notes: 'x' }, ann)).rejects.toThrow(/not found/);
    // In the bin, with who and how long is left.
    const item = (await inBin()).find((i) => i.id === lead.id)!;
    expect(item).toMatchObject({ type: 'lead', name: 'Bin Lead', days_left: 30 });

    const r = await bin.restore(A(), true, [{ type: 'lead', id: lead.id }]);
    expect(r.restored).toBe(1);
    const back = await leads.getLead(tenantA, lead.id);
    expect(back).toMatchObject({ name: 'Bin Lead', custom: { [field.code]: 500000 } });
    expect(back.phones.map((p: any) => p.value)).toEqual(['9700000001', '9700000002']);
    expect((await leads.getTimeline(tenantA, lead.id)).activities.some((a: { body: string | null }) => a.body === 'Remember the quote')).toBe(true);
    // Duplicate checks see it again.
    expect((await leads.getDuplicates(tenantA, '9700000002')).map((d: { id: string }) => d.id).sort()).toEqual([lead.id, twin.id].sort());
    await cf.remove(A(), field.id);
  });

  it('keeps links to a deleted contact and company, and shows them again on restore', async () => {
    const co = await companies.createCompany(tenantA, { name: 'Bin Co' }, ann);
    const ct = await contacts.createContact(tenantA, { first_name: 'Bin', last_name: 'Person', company_id: co.id }, ann);
    const deal = await deals.createDeal(A(), { name: 'Bin Deal', pipeline_id: pipeline, stage_id: stage1, value: 1000, contact_id: ct.id, company_id: co.id });
    const lead = await leads.createLead(tenantA, { name: 'Linked Lead', contact_id: ct.id }, ann);
    const quote = await invoices.createInvoice(tenantA, { invoice_type: 'quote', contact_id: ct.id }, ann);

    expect(await contacts.deleteContact(tenantA, ct.id, ann)).toBe(true);
    expect(await companies.deleteCompany(tenantA, co.id, ann)).toBe(true);
    expect(await contacts.getContact(tenantA, ct.id)).toBeNull();
    // The links stay in the database; the deleted records just no longer show.
    const row = (await admin.query(`SELECT d.contact_id, d.company_id, (SELECT contact_id FROM leads WHERE id = $2) AS lead_contact, (SELECT contact_id FROM invoices WHERE id = $3) AS quote_contact FROM deals d WHERE d.id = $1`, [deal.id, lead.id, quote.id])).rows[0];
    expect(row).toEqual({ contact_id: ct.id, company_id: co.id, lead_contact: ct.id, quote_contact: ct.id });
    const shown = await deals.getDeal(tenantA, deal.id);
    expect(shown).toMatchObject({ contact_id: ct.id, contact_name: null, company_name: null });

    await bin.restore(A(), true, [{ type: 'contact', id: ct.id }, { type: 'company', id: co.id }]);
    expect(await deals.getDeal(tenantA, deal.id)).toMatchObject({ contact_name: 'Bin Person', company_name: 'Bin Co' });
    expect((await leads.getLead(tenantA, lead.id)).client_contact_name).toBe('Bin Person');
  });

  it('deletes deals and quotes into the bin, but cancels an invoice instead', async () => {
    const d1 = await deals.createDeal(A(), { name: 'Bulk One', pipeline_id: pipeline, stage_id: stage1, value: 1 });
    const d2 = await deals.createDeal(A(), { name: 'Bulk Two', pipeline_id: pipeline, stage_id: stage1, value: 1 });
    expect(await deals.deleteDeal(tenantA, d1.id, ann)).toBe(true);
    const bulk = await deals.bulk(A(), { ids: [d2.id], action: 'delete' });
    expect(bulk.updated).toBe(1);
    expect((await inBin(ann, true, { type: 'deal' })).map((i) => i.name).sort()).toEqual(['Bulk One', 'Bulk Two']);

    const quote = await invoices.createInvoice(tenantA, { invoice_type: 'quote' }, ann);
    await invoices.removeInvoice(tenantA, quote.id, ann);
    expect((await inBin(ann, true, { type: 'quote' })).map((i) => i.name)).toEqual([quote.invoice_number]);
    const inv = await invoices.createInvoice(tenantA, { invoice_type: 'invoice' }, ann);
    expect(await invoices.removeInvoice(tenantA, inv.id, ann)).toEqual({ cancelled: true });
    expect((await inBin(ann, true, { type: 'quote' })).length).toBe(1);

    const bulkLeads = await Promise.all(['Gone One', 'Gone Two'].map((n) => leads.createLead(tenantA, { name: n }, ann)));
    expect((await leads.bulk(tenantA, { ids: bulkLeads.map((l) => l.id), action: 'delete' }, ann)).updated).toBe(2);
    expect((await inBin(ann, true, { type: 'lead', q: 'Gone ' })).length).toBe(2);
  });

  it('never hands out the number of a quote that is in the bin, and keeps it until purged', async () => {
    const first = await invoices.createInvoice(tenantA, { invoice_type: 'quote' }, ann);
    const newest = await invoices.createInvoice(tenantA, { invoice_type: 'quote' }, ann);
    await invoices.removeInvoice(tenantA, newest.id, ann);
    // The next quote must not take the number the binned one still holds (it is unique).
    const next = await invoices.createInvoice(tenantA, { invoice_type: 'quote' }, ann);
    const num = (n: string) => Number(n.match(/\d+$/)![0]);
    expect(num(next.invoice_number)).toBe(num(newest.invoice_number) + 1);
    expect(num(newest.invoice_number)).toBe(num(first.invoice_number) + 1);
    // Restoring brings the original number back, with no clash.
    await bin.restore(A(), true, [{ type: 'quote', id: newest.id }]);
    expect((await invoices.getInvoice(tenantA, newest.id)).invoice_number).toBe(newest.invoice_number);
  });

  it('shows people what they deleted, shows admins everything, and lets only admins destroy records', async () => {
    const mine = await leads.createLead(tenantA, { name: 'Ajay Deleted' }, ajay);
    const theirs = await leads.createLead(tenantA, { name: 'Ann Deleted' }, ann);
    await leads.deleteLead(tenantA, mine.id, ajay);
    await leads.deleteLead(tenantA, theirs.id, ann);
    expect((await inBin(ajay, false, { q: 'Deleted' })).map((i) => i.name)).toEqual(['Ajay Deleted']);
    expect((await inBin(ann, true, { q: 'Deleted' })).map((i) => i.name).sort()).toEqual(['Ajay Deleted', 'Ann Deleted']);
    expect((await inBin(ann, true, { q: 'Deleted' })).find((i) => i.name === 'Ajay Deleted')!.deleted_by_name).toBeTruthy();
    // Ajay cannot restore Ann's deletion; Ann can restore either.
    expect((await bin.restore(A(ajay), false, [{ type: 'lead', id: theirs.id }])).restored).toBe(0);
    expect((await bin.restore(A(ajay), false, [{ type: 'lead', id: mine.id }])).restored).toBe(1);
    expect((await bin.restore(A(ann), true, [{ type: 'lead', id: theirs.id }])).restored).toBe(1);
    await expect(bin.restore(A(), true, [{ type: 'lead', id: 'nope' }])).rejects.toThrow(/Unknown record/);
    await expect(bin.restore(A(), true, [{ type: 'invoice' as any, id: mine.id }])).rejects.toThrow(/Unknown kind/);
    await expect(bin.restore(A(), true, [])).rejects.toThrow(/at least one/);
  });

  it('destroys records for good after 30 days, and refuses to restore them', async () => {
    const old = await leads.createLead(tenantA, { name: 'Old Lead', phone: '9711111111' }, ann);
    const fresh = await leads.createLead(tenantA, { name: 'Fresh Lead' }, ann);
    await leads.deleteLead(tenantA, old.id, ann);
    await leads.deleteLead(tenantA, fresh.id, ann);
    await admin.query(`UPDATE leads SET deleted_at = now() - interval '29 days' WHERE id = $1`, [fresh.id]);
    expect((await inBin(ann, true, { q: 'Fresh Lead' }))[0].days_left).toBe(1);
    await admin.query(`UPDATE leads SET deleted_at = now() - interval '31 days' WHERE id = $1`, [old.id]);
    // The 31-day-old lead cannot come back, even before it is purged...
    expect((await bin.restore(A(), true, [{ type: 'lead', id: old.id }])).restored).toBe(0);
    // ...and opening the bin destroys it.
    expect((await inBin(ann, true, { q: 'Old Lead' })).length).toBe(0);
    expect((await admin.query(`SELECT count(*)::int n FROM leads WHERE id = $1`, [old.id])).rows[0].n).toBe(0);
    expect((await admin.query(`SELECT count(*)::int n FROM lead_point_keys WHERE lead_id = $1`, [old.id])).rows[0].n).toBe(0);
    expect((await admin.query(`SELECT count(*)::int n FROM leads WHERE id = $1`, [fresh.id])).rows[0].n).toBe(1);
  });

  it('destroys chosen records or the whole bin on request', async () => {
    const a = await leads.createLead(tenantA, { name: 'Purge A' }, ann);
    const b = await leads.createLead(tenantA, { name: 'Purge B' }, ann);
    await leads.deleteLead(tenantA, a.id, ann);
    await leads.deleteLead(tenantA, b.id, ann);
    expect((await bin.purge(A(), { items: [{ type: 'lead', id: a.id }] })).removed).toBe(1);
    expect((await inBin(ann, true, { q: 'Purge ' })).map((i) => i.name)).toEqual(['Purge B']);
    await expect(bin.purge(A(), { items: [] })).rejects.toThrow(/at least one/);
    const all = await bin.purge(A(), { all: true });
    expect(all.removed).toBeGreaterThan(0);
    expect((await inBin()).length).toBe(0);
    // Another company's bin is never touched.
    expect((await admin.query(`SELECT count(*)::int n FROM leads WHERE tenant_id = $1`, [tenantB])).rows[0].n).toBe(0);
  });

  it('still moves a lead out of a removed stage or pipeline stage when it is in the bin', async () => {
    const lead = await leads.createLead(tenantA, { name: 'Stage Bin' }, ann);
    await leads.updateLead(tenantA, lead.id, { status: 'contacted' }, ann);
    await leads.deleteLead(tenantA, lead.id, ann);
    const cur = (await stages.list(tenantA)).stages as any[];
    // Removing "Contacted" works: the binned lead moves to "Qualified" with the others.
    const out = await stages.save(A(), {
      stages: cur.filter((s) => s.code !== 'contacted').map((s) => ({ code: s.code, name: s.name, semantic: s.semantic, required_fields: s.required_fields })),
      move_to: { contacted: 'qualified' },
    });
    expect(out.stages.some((s: any) => s.code === 'contacted')).toBe(false);
    expect((await admin.query(`SELECT status FROM leads WHERE id = $1`, [lead.id])).rows[0].status).toBe('qualified');

    // A pipeline that only has deals in the bin cannot be deleted, and says so; removing a deal stage moves binned deals too.
    const p2 = (await admin.query(`INSERT INTO pipelines (tenant_id, name) VALUES ($1, 'Second') RETURNING id`, [tenantA])).rows[0].id;
    const [s1, s2] = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'One', 1, 10, '[]'), ($1, 'Two', 2, 50, '[]') RETURNING id`, [p2])).rows.map((r) => r.id);
    const deal = await deals.createDeal(A(), { name: 'Binned in Second', pipeline_id: p2, stage_id: s2, value: 5 });
    await deals.deleteDeal(tenantA, deal.id, ann);
    await expect(deals.deletePipeline(A(), p2)).rejects.toThrow(/1 deal is in the recycle bin/);
    await deals.saveStages(A(), p2, { stages: [{ id: s1, name: 'One' }] });
    expect((await admin.query(`SELECT stage_id FROM deals WHERE id = $1`, [deal.id])).rows[0].stage_id).toBe(s1);
    await bin.restore(A(), true, [{ type: 'deal', id: deal.id }]);
    expect((await deals.getDeal(tenantA, deal.id)).stage_id).toBe(s1);
  });

  it('keeps one company’s bin from another', async () => {
    const lead = await leads.createLead(tenantA, { name: 'Private Bin' }, ann);
    await leads.deleteLead(tenantA, lead.id, ann);
    const other = { tenantId: tenantB, userId: bea };
    expect((await bin.list(other, true, { q: 'Private Bin' })).items).toEqual([]);
    expect((await bin.restore(other, true, [{ type: 'lead', id: lead.id }])).restored).toBe(0);
    expect((await bin.purge(other, { items: [{ type: 'lead', id: lead.id }] })).removed).toBe(0);
    expect((await inBin(ann, true, { q: 'Private Bin' })).length).toBe(1);
  });
});
