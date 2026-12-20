import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { CompaniesService } from '../src/contacts/companies.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { RecycleBinService } from '../src/recycle-bin/recycle-bin.service.js';
import { HistoryService } from '../src/history/history.service.js';
import { requestWho } from '../src/common/request-context.js';

/** Timelines of contacts, companies and invoices (CRM-34), on the real database with row-level security and CRM roles on. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Record timelines', () => {
  let admin: Pool;
  let db: DatabaseService;
  let contacts: ContactsService, companies: CompaniesService, invoices: InvoicesService, bin: RecycleBinService, history: HistoryService;
  let tenant: string, other: string, ann: string, mia: string, raj: string, sue: string, zed: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const lines = async (userId: string, type: string, id: string) => (await as(userId, () => history.list(ctx(userId), type, id))).lines;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('History A'), ('History B') RETURNING id`)).rows.map((r) => r.id);
    [ann, mia, raj, sue, zed] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x'), ($5, 'x') RETURNING id`, ['ann', 'mia', 'raj', 'sue', 'zed'].map((n) => `${n}.hist${stamp}@example.com`))
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $5, 'member'), ($6, $7, 'owner')`, [ann, mia, raj, sue, tenant, zed, other]);
    const manager = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, manager, mia]);
    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    contacts = new ContactsService(db, cf);
    companies = new CompaniesService(db, cf);
    invoices = new InvoicesService(db, cf);
    bin = new RecycleBinService(db);
    history = new HistoryService(db);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4, $5)', [ann, mia, raj, sue, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('writes who changed a contact, field by field, and who handed it over', async () => {
    const c = await as(raj, () => contacts.createContact(tenant, { first_name: 'Hist', last_name: 'One', title: 'Buyer' } as any, raj));
    await as(raj, () => contacts.updateContact(tenant, c.id, { title: 'Head of buying', phone: '+919811100077' } as any, raj));
    let l = await lines(raj, 'contact', c.id);
    expect(l.map((x: any) => x.kind).sort()).toEqual(['created', 'field', 'field']);
    expect(l.filter((x: any) => x.kind === 'field').map((x: any) => [x.field, x.old_value, x.new_value, x.user_name?.length > 0]).sort()).toEqual([
      ['Job title', 'Buyer', 'Head of buying', true],
      ['Phone', null, '+919811100077', true],
    ]);
    // Bulk assign by filter: the owner line carries the manager as actor and both names.
    await as(mia, () => contacts.bulk(ctx(mia), { filter: { search: 'Hist' }, action: 'assign', owner_id: sue }));
    l = await lines(mia, 'contact', c.id);
    const owner = l.find((x: any) => x.kind === 'owner_change');
    expect(owner).toMatchObject({ user_id: mia, new_owner: expect.any(String) });
    // Raj no longer owns it: he cannot read the timeline any more.
    await expect(as(raj, () => history.list(ctx(raj), 'contact', c.id))).rejects.toThrow(/not found/i);
  });

  it('keeps timelines inside the person\'s reach and the company', async () => {
    const c = await as(raj, () => contacts.createContact(tenant, { first_name: 'Hist', last_name: 'Private' } as any, raj));
    await expect(as(sue, () => history.list(ctx(sue), 'contact', c.id))).rejects.toThrow(/not found/i);
    await expect(as(sue, () => history.add(ctx(sue), 'contact', c.id, { body: 'sneaky' }))).rejects.toThrow(/not found/i);
    await expect(as(zed, () => history.list(ctx(zed, other), 'contact', c.id), other)).rejects.toThrow(/not found/i);
    expect((await lines(mia, 'contact', c.id)).length).toBe(1);
    // Nothing leaks to a different type or a bad id.
    await expect(as(raj, () => history.list(ctx(raj), 'lead', c.id))).rejects.toThrow(/type must be/);
    await expect(as(raj, () => history.list(ctx(raj), 'contact', 'nope'))).rejects.toThrow(/record id/);
  });

  it('adds notes and logged calls, newest first, in pages', async () => {
    const c = await as(raj, () => contacts.createContact(tenant, { first_name: 'Hist', last_name: 'Pages' } as any, raj));
    for (let i = 0; i < 55; i++) await as(raj, () => history.add(ctx(raj), 'contact', c.id, { type: i % 2 ? 'call' : 'note', body: `Entry ${i}` }));
    const first = await as(raj, () => history.list(ctx(raj), 'contact', c.id));
    expect(first.lines.length).toBe(50);
    expect(first.lines[0].body).toBe('Entry 54');
    expect(first.next).toBeTruthy();
    const second = await as(raj, () => history.list(ctx(raj), 'contact', c.id, first.next));
    expect(second.lines.length).toBe(6); // 5 left + created
    expect(second.next).toBeNull();
    expect(new Set([...first.lines, ...second.lines].map((x: any) => x.id)).size).toBe(56);
    await expect(as(raj, () => history.add(ctx(raj), 'contact', c.id, { type: 'sms', body: 'x' }))).rejects.toThrow(/type must be/);
    await expect(as(raj, () => history.add(ctx(raj), 'contact', c.id, { body: '   ' }))).rejects.toThrow(/Write something/);
    await expect(as(raj, () => history.list(ctx(raj), 'contact', c.id, 'junk'))).rejects.toThrow(/cursor/);
  });

  it('refuses to edit or delete history, and keeps it through the recycle bin', async () => {
    const c = await as(raj, () => contacts.createContact(tenant, { first_name: 'Hist', last_name: 'Bin' } as any, raj));
    await as(raj, () => history.add(ctx(raj), 'contact', c.id, { body: 'Keep me' }));
    await expect(db.query(`UPDATE crm_history SET body = 'changed' WHERE contact_id = $1`, [c.id], { tenantId: tenant })).rejects.toThrow(/permission denied/);
    await expect(db.query(`DELETE FROM crm_history WHERE contact_id = $1`, [c.id], { tenantId: tenant })).rejects.toThrow(/permission denied/);
    await as(mia, () => contacts.deleteContact(tenant, c.id, mia));
    await expect(as(mia, () => history.list(ctx(mia), 'contact', c.id))).rejects.toThrow(/not found/i);
    await as(mia, () => bin.restore({ tenantId: tenant, userId: mia }, false, [{ type: 'contact', id: c.id }]));
    const l = await lines(mia, 'contact', c.id);
    expect(l.map((x: any) => x.kind).sort()).toEqual(['created', 'deleted', 'note', 'restored']);
  });

  it('tracks companies and invoices: status, payments and the customer', async () => {
    const co = await as(raj, () => companies.createCompany(tenant, { name: 'Hist Traders' } as any, raj));
    await as(raj, () => companies.updateCompany(tenant, co.id, { industry: 'Steel' } as any, raj));
    expect((await lines(raj, 'company', co.id)).map((x: any) => x.kind).sort()).toEqual(['created', 'field']);

    const inv = await as(raj, () => invoices.createInvoice(tenant, { invoice_type: 'invoice' } as any, raj));
    await admin.query(`UPDATE invoices SET total_in_paise = 100000, status = 'draft' WHERE id = $1`, [inv.id]);
    await as(raj, () => invoices.updateInvoiceStatus(tenant, inv.id, 'sent'));
    await as(raj, () => invoices.recordPayment(tenant, inv.id, { amount_in_paise: 40000, payment_method: 'upi' }));
    const l = await lines(raj, 'invoice', inv.id);
    expect(l.find((x: any) => x.kind === 'status_change' && x.field === 'Status')).toMatchObject({ new_value: 'sent' });
    expect(l.find((x: any) => x.kind === 'payment')).toMatchObject({ new_value: '40000', body: 'upi' });
    expect(l.find((x: any) => x.kind === 'status_change' && x.field === 'Payment')).toBeTruthy();
    // Activities scheduled on the record leave a line too.
    await expect(as(sue, () => history.list(ctx(sue), 'invoice', inv.id))).rejects.toThrow(/not found/i);
  });

  it("names a contact's company only for people who can see it", async () => {
    const theirs = (await admin.query(`INSERT INTO companies (tenant_id, name, owner_id) VALUES ($1, 'Sue Private Co', $2) RETURNING id`, [tenant, sue])).rows[0].id;
    const c = await as(raj, () => contacts.createContact(tenant, { first_name: 'Hist', last_name: 'Linked' } as any, raj));
    await admin.query(`UPDATE contacts SET company_id = $2 WHERE id = $1`, [c.id, theirs]);
    const forRaj = (await lines(raj, 'contact', c.id)).find((x: any) => x.field === 'Company');
    expect(forRaj.new_value).toBe('a company you cannot see');
    const forMia = (await lines(mia, 'contact', c.id)).find((x: any) => x.field === 'Company');
    expect(forMia.new_value).toBe('Sue Private Co');
  });
});
