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

/** Detail templates (CRM-08): the legal details of each kind of client, on the real database with row-level security and roles on. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Detail templates', () => {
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
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name, state) VALUES ('Details A', '27'), ('Details B', '27') RETURNING id`)).rows.map((r) => r.id);
    [ann, raj, zed] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, ['ann', 'raj', 'zed'].map((n) => `${n}.details${stamp}@example.com`))).rows.map((r) => r.id);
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

  it('gives a new company three templates, one to start a contact with and one a company', async () => {
    const all = (await as(raj, () => templates.list(ctx(raj)))).templates;
    expect(all.map((t) => t.name)).toEqual(['Individual', 'Sole proprietor', 'Company or LLP']);
    expect(all.filter((t) => t.contact_default).map((t) => t.name)).toEqual(['Individual']);
    expect(all.filter((t) => t.company_default).map((t) => t.name)).toEqual(['Company or LLP']);
  });

  it('lets only people with the settings right change them, and moves the default', async () => {
    const t = await named('Sole proprietor');
    await expect(as(raj, () => templates.save(ctx(raj), t.id, { name: 'Mine' }))).rejects.toThrow(/permission/);
    await as(ann, () => templates.save(ctx(ann), t.id, { contact_default: true }));
    expect((await named('Individual')).contact_default).toBe(false);
    // One that is switched off stops being the default.
    expect((await as(ann, () => templates.save(ctx(ann), t.id, { is_active: false }))).contact_default).toBe(false);
    await as(ann, () => templates.save(ctx(ann), t.id, { is_active: true }));
    await expect(as(ann, () => templates.save(ctx(ann), null, { name: 'individual', fields: [{ label: 'A' }] }))).rejects.toThrow(/already exists/);
    await expect(as(ann, () => templates.save(ctx(ann), null, { name: 'Empty', fields: [] }))).rejects.toThrow(/at least one/);
    await expect(as(ann, () => templates.save(ctx(ann), null, { name: 'Twice', fields: [{ code: 'pan', label: 'PAN' }, { code: 'pan', label: 'PAN 2' }] }))).rejects.toThrow(/twice/);
  });

  it('checks what is filled in, keeps only the template’s fields, and does not ask a company for its GSTIN twice', async () => {
    const t = await named('Sole proprietor');
    const add = (details: Record<string, unknown>) => as(raj, () => contacts.createContact(tenant, { first_name: 'Meera', detail_template_id: t.id, details: details as any }, raj));
    await expect(add({ udyam: '1234' })).rejects.toThrow(/Udyam number is not right/);
    await expect(add({ pan: 'nope' })).rejects.toThrow(/PAN/);
    const c = await add({ trade_name: ' Meera Sarees ', udyam: 'udyam-mh-01-0001234', nonsense: 'x' });
    expect(c.details).toEqual({ trade_name: 'Meera Sarees', udyam: 'UDYAM-MH-01-0001234' });
    // Saving something else leaves the details as they were.
    expect((await as(raj, () => contacts.updateContact(tenant, c.id, { title: 'Owner' }, raj)))!.details.trade_name).toBe('Meera Sarees');
    const firm = await as(raj, () => companies.createCompany(tenant, { name: 'Meera Exports', detail_template_id: t.id, details: { gstin: '27AAPFU0939F1ZV', trade_name: 'ME' } }, raj));
    expect(firm.details).toEqual({ trade_name: 'ME' });
    const line = (await admin.query(`SELECT new_value FROM crm_history WHERE contact_id = $1 AND field = 'Client details'`, [c.id])).rows;
    expect(line).toHaveLength(0);
    await as(raj, () => contacts.updateContact(tenant, c.id, { details: { trade_name: 'Meera Silks' } }, raj));
    expect((await admin.query(`SELECT old_value, new_value FROM crm_history WHERE contact_id = $1 AND field = 'Client details'`, [c.id])).rows).toEqual([
      { old_value: 'Trade name: Meera Sarees, Udyam number: UDYAM-MH-01-0001234', new_value: 'Trade name: Meera Silks' },
    ]);
  });

  it('bills a sole proprietor with their own GSTIN and state, and keeps the details as billed', async () => {
    const t = await named('Sole proprietor');
    const c = await as(raj, () => contacts.createContact(tenant, { first_name: 'Kiran', detail_template_id: t.id, details: { gstin: '29AAPFU0939F1ZR', trade_name: 'Kiran Traders' } }, raj)).catch((e) => e);
    // The GSTIN checksum is not checked, only its form and state, as on a company.
    expect(c.state_code).toBe('29');
    const inv = await as(ann, () => invoices.createInvoice(tenant, { invoice_type: 'invoice', contact_id: c.id } as any, ann));
    const row = async () => (await admin.query(`SELECT bill_to_gstin, bill_to_details, place_of_supply FROM invoices WHERE id = $1`, [inv!.id])).rows[0];
    expect(await row()).toEqual({ bill_to_gstin: '29AAPFU0939F1ZR', bill_to_details: 'Trade name: Kiran Traders', place_of_supply: '29' });
    await as(raj, () => contacts.updateContact(tenant, c.id, { details: { trade_name: 'Renamed' } }, raj));
    expect((await row()).bill_to_details).toBe('Trade name: Kiran Traders');
    // Billed with a company, it is the company's GSTIN that counts.
    const firm = await as(raj, () => companies.createCompany(tenant, { name: 'Kiran Pvt Ltd' }, raj));
    await as(raj, () => contacts.updateContact(tenant, c.id, { company_id: firm.id }, raj));
    const second = await as(ann, () => invoices.createInvoice(tenant, { invoice_type: 'invoice', contact_id: c.id } as any, ann));
    expect((await admin.query(`SELECT bill_to_gstin FROM invoices WHERE id = $1`, [second!.id])).rows[0].bill_to_gstin).toBeNull();
  });

  it('refuses another company’s template, and one that was switched off except where it is already used', async () => {
    const theirs = await named('Individual', other, zed);
    await expect(as(raj, () => contacts.createContact(tenant, { first_name: 'X', detail_template_id: theirs.id }, raj))).rejects.toThrow(/does not exist/);
    const own = await as(ann, () => templates.save(ctx(ann), null, { name: 'Trust', fields: [{ label: 'Trust deed no.' }] }));
    const c = await as(raj, () => contacts.createContact(tenant, { first_name: 'Trustee', detail_template_id: own.id, details: { [own.fields[0].code]: 'TD-9' } }, raj));
    await expect(as(ann, () => templates.remove(ctx(ann), own.id))).rejects.toThrow(/1 client uses/);
    // Renaming a field keeps what is filled in.
    await as(ann, () => templates.save(ctx(ann), own.id, { is_active: false, fields: [{ ...own.fields[0], label: 'Deed number' }] }));
    expect((await as(raj, () => contacts.updateContact(tenant, c.id, { details: { [own.fields[0].code]: 'TD-10' } }, raj)))!.details).toEqual({ [own.fields[0].code]: 'TD-10' });
    await expect(as(raj, () => contacts.createContact(tenant, { first_name: 'Y', detail_template_id: own.id }, raj))).rejects.toThrow(/switched off/);
  });

  it('a merge keeps the details of the one that has them', async () => {
    const t = await named('Sole proprietor');
    const plain = await as(ann, () => contacts.createContact(tenant, { first_name: 'Dup', detail_template_id: (undefined as any) }, ann));
    const full = await as(ann, () => contacts.createContact(tenant, { first_name: 'Dup', detail_template_id: t.id, details: { trade_name: 'Dup & Sons' } }, ann));
    const merge = new MergeService(db, new CustomFieldsService(db));
    await as(ann, () => merge.merge(ctx(ann), 'contact', { ids: [plain.id, full.id], keep_id: plain.id } as any));
    const kept = (await admin.query(`SELECT detail_template_id, details FROM contacts WHERE id = $1`, [plain.id])).rows[0];
    expect(kept).toEqual({ detail_template_id: t.id, details: { trade_name: 'Dup & Sons' } });
  });
});
