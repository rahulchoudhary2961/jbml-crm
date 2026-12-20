import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { CompaniesService } from '../src/contacts/companies.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';

/** Custom fields on every kind of record (ADM-13): saved, required at stages, listed, merged, imported, converted. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Custom fields on records', () => {
  let admin: Pool;
  let db: DatabaseService;
  let cf: CustomFieldsService;
  let leads: LeadsService;
  let conversion: LeadConversionService;
  let deals: DealsService;
  let contacts: ContactsService;
  let companies: CompaniesService;
  let invoices: InvoicesService;
  let tenantA: string, ann: string, ajay: string, pipeline: string, stageNew: string, stageWon: string;
  const stamp = Date.now();
  const A = (userId = ann) => ({ tenantId: tenantA, userId });
  const field = (entity: string, label: string, type: string, extra: Record<string, unknown> = {}) => cf.create(A(), { entity, label, type, ...extra });

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    tenantA = (await admin.query(`INSERT INTO tenants (name) VALUES ('Records A') RETURNING id`)).rows[0].id;
    [ann, ajay] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x') RETURNING id`, [`ann.r${stamp}@example.com`, `ajay.r${stamp}@example.com`])
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $3, 'member')`, [ann, ajay, tenantA]);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenantA])).rows[0].id;
    [stageNew, stageWon] = (
      await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Negotiation', 2, 60, '[]') RETURNING id`, [pipeline])
    ).rows.map((r) => r.id);
    db = new DatabaseService();
    await db.onModuleInit();
    const notifications = { notify: vi.fn() } as any;
    cf = new CustomFieldsService(db);
    const stages = new LeadStagesService(db);
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, notifications, stages, cf);
    conversion = new LeadConversionService(db, notifications, cf);
    deals = new DealsService(db, notifications, cf);
    contacts = new ContactsService(db, cf);
    companies = new CompaniesService(db, cf);
    invoices = new InvoicesService(db, cf);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id = $1', [tenantA]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2)', [ann, ajay]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('saves custom values on a lead, edits them, logs the change and refuses bad values', async () => {
    const budget = await field('lead', 'Budget', 'money');
    const grade = await field('lead', 'Grade', 'list', { options: ['Hot', 'Cold'] });
    const lead = await leads.createLead(tenantA, { name: 'Custom One', custom: { [budget.code]: 250000, [grade.code]: grade.options[0].code } }, ann);
    expect(lead.custom).toEqual({ [budget.code]: 250000, [grade.code]: grade.options[0].code });
    const u = await leads.updateLead(tenantA, lead.id, { custom: { [budget.code]: 900000, [grade.code]: '' } }, ann);
    expect(u.custom).toEqual({ [budget.code]: 900000 });
    const tl = await leads.getTimeline(tenantA, lead.id);
    expect(tl.activities.some((a: { body: string | null }) => /Budget/.test(a.body ?? '') && /Grade/.test(a.body ?? ''))).toBe(true);
    await expect(leads.createLead(tenantA, { name: 'Bad', custom: { [budget.code]: 'lots' } }, ann)).rejects.toThrow(/Budget/);
    await expect(leads.updateLead(tenantA, lead.id, { custom: { cf_1111111111: 1 } }, ann)).rejects.toThrow(/Unknown custom field/);
  });

  it('requires a custom field on every save, or only at a stage, naming the lead that lacks it', async () => {
    const need = await field('lead', 'Site visited', 'boolean', { required_stages: ['qualified'] });
    const lead = await leads.createLead(tenantA, { name: 'Needs visit' }, ann);
    await expect(leads.updateLead(tenantA, lead.id, { status: 'qualified' }, ann)).rejects.toThrow(/Fill in the Site visited before moving the lead to “Qualified”/);
    const bulk = await leads.bulk(tenantA, { ids: [lead.id], action: 'status', status: 'qualified' }, ann);
    expect(bulk.updated).toBe(0);
    expect(bulk.skipped?.[0]).toMatchObject({ name: 'Needs visit', reason: expect.stringContaining('Site visited') });
    // One save can fill the field and move the lead.
    const ok = await leads.updateLead(tenantA, lead.id, { status: 'qualified', custom: { [need.code]: true } }, ann);
    expect(ok.status).toBe('qualified');
    // Required on every save: new leads cannot be added without it.
    const always = await field('lead', 'Region', 'text', { required_stages: ['*'] });
    await expect(leads.createLead(tenantA, { name: 'No region' }, ann)).rejects.toThrow(/Fill in the Region first/);
    await expect(leads.createLead(tenantA, { name: 'Region', custom: { [always.code]: 'South' } }, ann)).resolves.toBeTruthy();
    // Editing something else is allowed; sending custom values must keep the required one.
    await expect(leads.updateLead(tenantA, lead.id, { custom: { [need.code]: false } }, ann)).rejects.toThrow(/Region/);
    await cf.remove(A(), always.id);
    await cf.remove(A(), need.id);
  });

  it('filters and sorts the lead list by custom fields of each type, only by fields the person can see', async () => {
    const num = await field('lead', 'Score', 'number');
    const when = await field('lead', 'Demo date', 'date');
    const kind = await field('lead', 'Kind', 'list', { options: ['A', 'B'] });
    const tags = await field('lead', 'Tags', 'multilist', { options: ['x', 'y'] });
    const flag = await field('lead', 'VIP', 'boolean');
    const note = await field('lead', 'Remark', 'text');
    const secret = await field('lead', 'Secret', 'text', { visible_to: [ann] });
    const mk = (name: string, custom: Record<string, unknown>) => leads.createLead(tenantA, { name, custom }, ann);
    await mk('Filter A', { [num.code]: 10, [when.code]: '2026-12-01', [kind.code]: kind.options[0].code, [tags.code]: [tags.options[0].code], [flag.code]: true, [note.code]: 'Wants Pune office', [secret.code]: 'hush' });
    await mk('Filter B', { [num.code]: 30, [when.code]: '2027-01-15', [kind.code]: kind.options[1].code, [tags.code]: [tags.options[1].code], [flag.code]: false, [note.code]: 'Chennai' });
    await mk('Filter C', { [num.code]: 20 });
    const names = async (q: Record<string, unknown>, userId = ann) => (await leads.list(A(userId), { search: 'Filter ', ...q }, {})).leads.map((l: { name: string }) => l.name);
    expect((await names({ [num.code]: '15..' })).sort()).toEqual(['Filter B', 'Filter C']);
    expect(await names({ [num.code]: '..15' })).toEqual(['Filter A']);
    expect(await names({ [when.code]: '2026-11-01..2026-12-31' })).toEqual(['Filter A']);
    expect(await names({ [kind.code]: kind.options[1].code })).toEqual(['Filter B']);
    expect(await names({ [tags.code]: tags.options[0].code })).toEqual(['Filter A']);
    expect(await names({ [flag.code]: 'true' })).toEqual(['Filter A']);
    expect((await names({ [flag.code]: 'false' })).sort()).toEqual(['Filter B', 'Filter C']);
    expect(await names({ [note.code]: 'pune' })).toEqual(['Filter A']);
    expect(await names({ sort: num.code, dir: 'desc' })).toEqual(['Filter B', 'Filter C', 'Filter A']);
    expect((await names({ sort: when.code, dir: 'asc' }))[0]).toBe('Filter A');
    await expect(names({ [flag.code]: 'maybe' })).rejects.toThrow(/yes or no/);
    await expect(names({ [num.code]: 'abc' })).rejects.toThrow(/enter a number/);
    await expect(names({ sort: tags.code })).rejects.toThrow(/sort must be/);
    // A field this person cannot see cannot be used to probe records.
    expect((await names({ [secret.code]: 'hush' }, ajay)).sort()).toEqual(['Filter A', 'Filter B', 'Filter C']);
    expect(await names({ [secret.code]: 'hush' })).toEqual(['Filter A']);
    // "All matching" bulk actions use the same filters.
    const ids = await leads.idsMatching(A(), { [num.code]: '15..', search: 'Filter ' });
    expect(ids).toHaveLength(2);
    for (const f of [num, when, kind, tags, flag, note, secret]) await cf.remove(A(), f.id);
  });

  it('merges custom values, imports them by label, and carries them to the new records on convert', async () => {
    const budget = (await cf.defs(tenantA, 'lead')).find((d) => d.label === 'Budget')!;
    const grade = (await cf.defs(tenantA, 'lead')).find((d) => d.label === 'Grade')!;
    const region = await field('lead', 'Territory', 'text');
    // Merge: the kept lead gains values it lacks.
    const keep = await leads.createLead(tenantA, { name: 'Merge Keep' , custom: { [budget.code]: 100 } }, ann);
    const other = await leads.createLead(tenantA, { name: 'Merge Other', custom: { [budget.code]: 999, [region.code]: 'East' } }, ann);
    const out = await leads.merge(A(), { keep_id: keep.id, merge_ids: [other.id] });
    expect(out.filled).toContain('custom');
    expect((await leads.getLead(tenantA, keep.id)).custom).toEqual({ [budget.code]: 100, [region.code]: 'East' });

    // Import: sheet text is accepted, and a bad value fails only its row.
    const res = await leads.importLeads(
      tenantA,
      { rows: [{ name: 'Imp One', phone: '9777000001', custom: { [budget.code]: '₹1,50,000', [grade.code]: 'cold' } }, { name: 'Imp Two', phone: '9777000002', custom: { [budget.code]: 'many' } }] as any },
      ann
    );
    expect(res.created).toBe(1);
    expect(res.errors).toEqual([expect.objectContaining({ row: 3, message: expect.stringContaining('Budget') })]);
    const imp = (await leads.list(A(), { search: 'Imp One' }, {})).leads[0];
    expect(imp.custom).toEqual({ [budget.code]: 15000000, [grade.code]: grade.options[1].code });

    // Convert: values go to fields of the same name and type; the rest are named, and an admin can create them.
    const contactBudget = await field('contact', 'Budget', 'money');
    const lead = await leads.createLead(tenantA, { name: 'Conv Cust', company_name: 'Conv Co', phone: '9777000009', owner_id: ajay, custom: { [budget.code]: 500000, [region.code]: 'West', [grade.code]: grade.options[0].code } }, ann);
    const preview = await conversion.preview(tenantA, lead.id, ann);
    expect(preview.custom_unmatched.contact.sort()).toEqual(['Grade', 'Territory']);
    expect(preview.custom_unmatched.company.sort()).toEqual(['Budget', 'Grade', 'Territory']);
    await expect(conversion.convertLead(A(ajay), lead.id, { skip_duplicate_check: true, create_deal: false, create_custom_fields: true })).rejects.toThrow(/permission to create custom fields/);
    const r = await conversion.convertLead(A(), lead.id, { skip_duplicate_check: true, create_deal: false });
    const contact = await contacts.getContact(tenantA, r.contact!.id);
    expect(contact.custom).toEqual({ [contactBudget.code]: 500000 });
    expect((await companies.getCompany(tenantA, r.company_id!)).custom).toEqual({});

    const lead2 = await leads.createLead(tenantA, { name: 'Conv Two', company_name: 'Conv Two Co', phone: '9777000010', custom: { [region.code]: 'North', [grade.code]: grade.options[1].code } }, ann);
    const r2 = await conversion.convertLead(A(), lead2.id, { skip_duplicate_check: true, create_deal: false, create_custom_fields: true });
    const made = (await cf.defs(tenantA, 'contact')).find((d) => d.label === 'Territory')!;
    const madeGrade = (await cf.defs(tenantA, 'contact')).find((d) => d.label === 'Grade')!;
    expect(made.type).toBe('text');
    expect(madeGrade.options.map((o) => o.label)).toEqual(['Hot', 'Cold']);
    const c2 = await contacts.getContact(tenantA, r2.contact!.id);
    expect(c2.custom).toEqual({ [made.code]: 'North', [madeGrade.code]: madeGrade.options[1].code });
    expect((await cf.defs(tenantA, 'deal')).some((d) => d.label === 'Territory')).toBe(false);
  });

  it('never copies a private value into a field that more people can see', async () => {
    const margin = await field('lead', 'Margin note', 'text', { visible_to: [ann] });
    const openTwin = await field('contact', 'Margin note', 'text');
    const lead = await leads.createLead(tenantA, { name: 'Private Conv', phone: '9666000001', company_name: 'Private Co', custom: { [margin.code]: 'secret 40%' } }, ann);
    // A same-named field that everyone can see is not a place for the value: it is left on the lead and named.
    const preview = await conversion.preview(tenantA, lead.id, ann);
    expect(preview.custom_unmatched.contact).toEqual(['Margin note']);
    const r1 = await conversion.convertLead(A(), lead.id, { skip_duplicate_check: true, create_deal: false, create_company: false });
    expect((await contacts.getContact(tenantA, r1.contact!.id)).custom).toEqual({});
    // A field made for the new records is private to the same people.
    await cf.remove(A(), openTwin.id);
    const lead2 = await leads.createLead(tenantA, { name: 'Private Conv Two', phone: '9666000002', custom: { [margin.code]: 'secret 55%' } }, ann);
    const r2 = await conversion.convertLead(A(), lead2.id, { skip_duplicate_check: true, create_deal: false, create_company: false, create_custom_fields: true });
    const made = (await cf.defs(tenantA, 'contact')).find((d) => d.label === 'Margin note')!;
    expect(made.visible_to).toEqual([ann]);
    expect((await contacts.getContact(tenantA, r2.contact!.id)).custom).toEqual({ [made.code]: 'secret 55%' });
    // So the interceptor hides it from everyone else.
    expect((await cf.restricted(tenantA)).get(made.code)).toEqual(new Set([ann]));
    // A narrower target is fine: private to a subset of the source's people.
    const both = await field('lead', 'Pair note', 'text', { visible_to: [ann, ajay] });
    const narrow = await field('contact', 'Pair note', 'text', { visible_to: [ann] });
    const lead3 = await leads.createLead(tenantA, { name: 'Private Conv Three', phone: '9666000003', custom: { [both.code]: 'x' } }, ann);
    expect((await conversion.preview(tenantA, lead3.id, ann)).custom_unmatched.contact).toEqual([]);
    for (const f of [margin, made, both, narrow]) await cf.remove(A(), f.id);
  });

  it('keeps custom values on deals, requires them at a stage, and skips deals in a bulk move that lack them', async () => {
    const reason = await field('deal', 'Buying reason', 'text', { required_stages: [stageWon] });
    const deal = await deals.createDeal(A(), { name: 'Custom deal', pipeline_id: pipeline, stage_id: stageNew, value: 100000 });
    expect(deal.custom).toEqual({});
    await expect(deals.updateDeal(A(), deal.id, { stage_id: stageWon })).rejects.toThrow(/Fill in the Buying reason before moving the deal to “Negotiation”/);
    const bulk = await deals.bulk(A(), { ids: [deal.id], action: 'stage', stage_id: stageWon });
    expect(bulk.updated).toBe(0);
    expect(bulk.skipped[0].reason).toContain('Buying reason');
    const moved = await deals.updateDeal(A(), deal.id, { stage_id: stageWon, custom: { [reason.code]: 'Expansion' } });
    expect(moved).toMatchObject({ stage_id: stageWon, custom: { [reason.code]: 'Expansion' } });
    const tl = await deals.getTimeline(tenantA, deal.id);
    expect(JSON.stringify(tl)).toContain('Buying reason');
    const withValue = await deals.createDeal(A(), { name: 'Deal with value', pipeline_id: pipeline, stage_id: stageWon, value: 5, custom: { [reason.code]: 'Renewal' } });
    expect(withValue.custom[reason.code]).toBe('Renewal');
    await cf.remove(A(), reason.id);
  });

  it('keeps custom values on contacts, companies, quotes and invoices, and carries a quote’s to its invoice', async () => {
    const tier = await field('contact', 'Customer tier', 'text');
    const c = await contacts.createContact(tenantA, { first_name: 'Cu', custom: { [tier.code]: 'Gold' } }, ann);
    expect(c.custom).toEqual({ [tier.code]: 'Gold' });
    expect((await contacts.updateContact(tenantA, c.id, { custom: { [tier.code]: 'Silver' } }, ann))!.custom).toEqual({ [tier.code]: 'Silver' });
    expect(await contacts.updateContact(tenantA, '00000000-0000-0000-0000-000000000000', { custom: {} }, ann)).toBeNull();
    const rating = await field('company', 'Credit rating', 'number');
    const co = await companies.createCompany(tenantA, { name: 'Rated Co', custom: { [rating.code]: 7 } }, ann);
    expect(co.custom).toEqual({ [rating.code]: 7 });
    expect((await companies.updateCompany(tenantA, co.id, { custom: { [rating.code]: '' } }, ann))!.custom).toEqual({});

    const qf = await field('quote', 'Validity note', 'text');
    const inf = await field('invoice', 'Validity note', 'text');
    const q = await invoices.createInvoice(tenantA, { invoice_type: 'quote', custom: { [qf.code]: 'Valid 30 days' } }, ann);
    expect(q.custom).toEqual({ [qf.code]: 'Valid 30 days' });
    // A field belongs to one kind: a quote field is unknown to an invoice.
    await expect(invoices.createInvoice(tenantA, { invoice_type: 'invoice', custom: { [qf.code]: 'x' } }, ann)).rejects.toThrow(/Unknown custom field/);
    const edited = await invoices.updateInvoice(tenantA, q.id, { custom: { [qf.code]: 'Valid 45 days' } }, ann);
    expect(edited.custom).toEqual({ [qf.code]: 'Valid 45 days' });
    await admin.query(
      `INSERT INTO invoice_line_items (invoice_id, description, quantity, unit_price_in_paise, gst_rate, line_total_in_paise, position) VALUES ($1, 'Item', 1, 10000, 18, 10000, 1)`,
      [q.id]
    );
    const inv = await invoices.convertQuote(tenantA, q.id, ann);
    expect(inv.custom).toEqual({ [inf.code]: 'Valid 45 days' });
  });
});
