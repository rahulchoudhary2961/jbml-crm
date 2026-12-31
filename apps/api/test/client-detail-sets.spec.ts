import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { DetailTemplatesService, type DetailTemplate } from '../src/crm-lists/detail-templates.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { CompaniesService } from '../src/contacts/companies.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { MergeService } from '../src/merge/merge.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { requestWho } from '../src/common/request-context.js';

/** Several sets of legal details per client (CRM-08), chosen when billing, on the real database with row-level security and roles on. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Client detail sets', () => {
  let admin: Pool, db: DatabaseService;
  let templates: DetailTemplatesService, contacts: ContactsService, companies: CompaniesService, invoices: InvoicesService;
  let tenant: string, other: string, ann: string, raj: string, zed: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const named = async (name: string, t = tenant, who = ann) => (await as(who, () => templates.list(ctx(who, t)), t)).templates.find((x) => x.name === name) as DetailTemplate;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1, idleTimeoutMillis: 0 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name, state) VALUES ('Sets A', '27'), ('Sets B', '27') RETURNING id`)).rows.map((r) => r.id);
    [ann, raj, zed] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, ['ann', 'raj', 'zed'].map((n) => `${n}.sets${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, raj, zed, tenant, other]);
    db = new DatabaseService();
    await db.onModuleInit();
    templates = new DetailTemplatesService(db);
    contacts = new ContactsService(db);
    companies = new CompaniesService(db);
    invoices = new InvoicesService(db);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, raj, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  const KA = '29AAPFU0939F1ZR', MH = '27AAPFU0939F1ZV', DL = '07AAPFU0939F1ZX';
  const line = [{ description: 'Work', quantity: 1, unit_price_in_paise: 100000, gst_rate: 18 }];
  const firm = (name: string, sets: unknown[], extra = {}) => as(ann, () => companies.createCompany(tenant, { name, gstin: MH, billing_address: 'Pune', detail_sets: sets as any, ...extra }, ann));
  const bill = (body: Record<string, unknown>) => as(ann, () => invoices.createInvoice(tenant, { invoice_type: 'invoice', line_items: line, ...body } as any, ann)) as Promise<any>;
  const save = (id: string, body: Record<string, unknown>) => as(ann, () => invoices.updateInvoice(tenant, id, body, ann)) as Promise<any>;

  it('bills the chosen set with its GSTIN, address and tax, the default when nobody chooses, and the main one on request', async () => {
    const c = await firm('Two states', [{ name: 'Karnataka', gstin: KA.toLowerCase(), address: 'Bengaluru' }]);
    const ka = c.detail_sets[0];
    expect(ka).toMatchObject({ gstin: KA, pan: 'AAPFU0939F', state_code: '29', is_default: false });
    const main = await bill({ company_id: c.id });
    expect(main).toMatchObject({ bill_to_set: null, bill_to_gstin: MH, bill_to_address: 'Pune', place_of_supply: '27', cgst_amount_in_paise: 9000, igst_amount_in_paise: 0 });
    const other = await bill({ company_id: c.id, detail_set_id: ka.id });
    expect(other).toMatchObject({ bill_to_set: ka.id, bill_to_gstin: KA, bill_to_address: 'Bengaluru', place_of_supply: '29', cgst_amount_in_paise: 0, igst_amount_in_paise: 18000 });
    const upd = (await as(ann, () => companies.updateCompany(tenant, c.id, { detail_sets: [{ ...ka, is_default: true }] }, ann)));
    // Saving keeps the id, so documents still know their set.
    expect(upd.detail_sets[0].id).toBe(ka.id);
    expect((await bill({ company_id: c.id })).bill_to_gstin).toBe(KA);
    expect((await bill({ company_id: c.id, detail_set_id: null })).bill_to_gstin).toBe(MH);
    const choices = await as(ann, () => invoices.billChoices(tenant, { company_id: c.id }));
    expect(choices.sets.map((s) => [s.name, s.is_default])).toEqual([['Main details', false], ['Karnataka', true]]);
  });

  it('changes the set on a document, keeps what was billed when a set changes, and carries it to the invoice', async () => {
    const c = await firm('Switching', [{ name: 'Karnataka', gstin: KA }]);
    const p = await as(ann, () => contacts.createContact(tenant, { first_name: 'Asha', company_id: c.id }, ann));
    const q = await bill({ invoice_type: 'quote', contact_id: p.id });
    expect(q.bill_to_gstin).toBe(MH);
    const ka = c.detail_sets[0].id;
    const moved = await save(q.id, { detail_set_id: ka });
    expect(moved).toMatchObject({ contact_id: p.id, bill_to_gstin: KA, place_of_supply: '29', igst_amount_in_paise: 18000 });
    await as(ann, () => companies.updateCompany(tenant, c.id, { detail_sets: [] }, ann));
    const inv = (await as(ann, () => invoices.convertQuote(tenant, q.id, ann))) as any;
    expect(inv).toMatchObject({ bill_to_set: ka, bill_to_gstin: KA, igst_amount_in_paise: 18000 });
    // Another customer never keeps the set of the one before.
    const lone = await as(ann, () => contacts.createContact(tenant, { first_name: 'Lone' }, ann));
    expect(await save(inv.id, { contact_id: lone.id })).toMatchObject({ bill_to_set: null, bill_to_gstin: null });
    await expect(save(inv.id, { contact_id: null, detail_set_id: null })).rejects.toThrow(/Choose the customer/);
  });

  it('a quote on the main details stays on them when the default changed since', async () => {
    const c = await firm('Default later', [{ name: 'Karnataka', gstin: KA }]);
    const p = await as(ann, () => contacts.createContact(tenant, { first_name: 'Dev', company_id: c.id }, ann));
    const q = await bill({ invoice_type: 'quote', contact_id: p.id });
    await as(ann, () => companies.updateCompany(tenant, c.id, { detail_sets: [{ ...c.detail_sets[0], is_default: true }] }, ann));
    expect((await as(ann, () => invoices.convertQuote(tenant, q.id, ann)) as any).bill_to_gstin).toBe(MH);
  });

  it('refuses another client’s set, wrong values, two names alike and two defaults', async () => {
    const a = await firm('Mine', [{ name: 'Delhi', gstin: DL }]);
    const b = await firm('Theirs', [{ name: 'Delhi', gstin: DL }]);
    await expect(bill({ company_id: a.id, detail_set_id: b.detail_sets[0].id })).rejects.toThrow(/not this customer/);
    await expect(firm('X', [{ name: 'Bad', gstin: '29ABC' }])).rejects.toThrow(/^Bad: GSTIN/);
    await expect(firm('X', [{ name: '' }])).rejects.toThrow(/a name/);
    await expect(firm('X', [{ name: 'One' }, { name: 'one' }])).rejects.toThrow(/two sets/);
    await expect(firm('X', [{ name: 'One', is_default: true }, { name: 'Two', is_default: true }])).rejects.toThrow(/Only one/);
    await expect(firm('X', Array.from({ length: 21 }, (_, i) => ({ name: 'S' + i })))).rejects.toThrow(/up to 20/);
    // An id that is not this client's becomes a new set.
    const c = await firm('Copied', [{ ...a.detail_sets[0] }]);
    expect(c.detail_sets[0].id).not.toBe(a.detail_sets[0].id);
  });

  it('counts a template used only by a set, tells the timeline, and finds the client by that GSTIN', async () => {
    const t = await as(ann, () => templates.save(ctx(ann), null, { name: 'Branch', fields: [{ label: 'Branch code' }] }));
    const c = await firm('Seen', []);
    await as(ann, () => companies.updateCompany(tenant, c.id, { detail_sets: [{ name: 'Goa', gstin: '30AAPFU0939F1Z8', detail_template_id: t.id, details: { [t.fields[0].code]: 'G1' } }] }, ann));
    await expect(as(ann, () => templates.remove(ctx(ann), t.id))).rejects.toThrow(/1 client uses/);
    const h = (await admin.query(`SELECT new_value FROM crm_history WHERE company_id = $1 AND field = 'Other client details'`, [c.id])).rows;
    expect(h).toEqual([{ new_value: 'Goa: GSTIN 30AAPFU0939F1Z8, PAN AAPFU0939F, state 30, Branch code: G1' }]);
    expect((await as(ann, () => companies.getDuplicates(tenant, { gstin: '30AAPFU0939F1Z8' }))).map((x) => x.id)).toEqual([c.id]);
    expect((await as(ann, () => companies.list(ctx(ann), { search: '30AAPFU0939F1Z8' }))).companies.map((x: any) => x.id)).toEqual([c.id]);
    expect((await as(ann, () => contacts.searchClients(tenant, '30AAPFU'))).companies.map((x) => x.id)).toEqual([c.id]);
    expect((await bill({ company_id: c.id, detail_set_id: (await as(ann, () => companies.getCompany(tenant, c.id))).detail_sets[0].id })).bill_to_details).toBe('Branch code: G1');
  });

  it('a merge keeps the sets and the main details of the merged companies', async () => {
    const t = await named('Company or LLP');
    const a = await firm('Dup Co', [{ name: 'Delhi', gstin: DL }]);
    const b = await firm('Dup Co', [{ name: 'delhi', gstin: DL, is_default: true }], { detail_template_id: t.id, details: { tan: 'MUMA12345B' } });
    const merge = new MergeService(db, new CustomFieldsService(db));
    await as(ann, () => merge.merge(ctx(ann), 'company', { ids: [a.id, b.id], keep_id: a.id } as any));
    const kept = (await admin.query('SELECT details, detail_sets FROM companies WHERE id = $1', [a.id])).rows[0];
    expect(kept.details).toEqual({ tan: 'MUMA12345B' });
    expect(kept.detail_sets.map((s: any) => [s.id, s.name, s.is_default])).toEqual([[a.detail_sets[0].id, 'Delhi', false], [b.detail_sets[0].id, 'delhi 2', false]]);
  });

  it('another company can neither see nor change the sets', async () => {
    const c = await firm('Guarded', [{ name: 'Delhi', gstin: DL }]);
    expect(await as(zed, () => companies.updateCompany(other, c.id, { detail_sets: [] }, zed), other)).toBeNull();
    expect(await as(zed, () => invoices.billChoices(other, { company_id: c.id }), other)).toEqual({ sets: [] });
    expect((await admin.query('SELECT jsonb_array_length(detail_sets) AS n FROM companies WHERE id = $1', [c.id])).rows[0].n).toBe(1);
  });
});
