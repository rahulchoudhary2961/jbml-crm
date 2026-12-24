import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { requestWho } from '../src/common/request-context.js';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { CompaniesService } from '../src/contacts/companies.service.js';
import { SearchService } from '../src/collab/search.service.js';
import { HistoryService } from '../src/history/history.service.js';
import { RecycleBinService } from '../src/recycle-bin/recycle-bin.service.js';
import { FormLayoutsService } from '../src/form-layouts/form-layouts.service.js';
import { SavedViewsService } from '../src/views/saved-views.service.js';
import { EmailTemplatesService } from '../src/email-templates/email-templates.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';

/**
 * Several phones and emails on a company (CRM-28, CRM-08), and duplicate warnings that check the whole company.
 * Mia is a Sales manager (sees everything); Raj and Sue are Employees (their own records).
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Phones and emails of a company', () => {
  let admin: Pool, db: DatabaseService;
  let contacts: ContactsService, companies: CompaniesService, search: SearchService, history: HistoryService, bin: RecycleBinService, conversion: LeadConversionService;
  let tenant: string, other: string, mia: string, raj: string, sue: string, zed: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const add = (userId: string, data: Record<string, unknown>, t = tenant) => as(userId, () => companies.createCompany(t, data as any, userId), t);
  const edit = (userId: string, id: string, data: Record<string, unknown>) => as(userId, () => companies.updateCompany(tenant, id, data as any, userId));
  const find = async (userId: string, text: string, t = tenant) => (await as(userId, () => companies.list(ctx(userId, t), { search: text }), t)).companies.map((c: { name: string }) => c.name).sort();
  const values = (list: { value: string }[]) => list.map((p) => p.value);
  const lead = async (owner: string, f: { name: string; phones?: string[]; emails?: string[]; company?: string }) =>
    (
      await admin.query(`INSERT INTO leads (tenant_id, name, owner_id, phones, emails, company_name) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [
        tenant, f.name, owner, JSON.stringify((f.phones ?? []).map((value) => ({ value, type: 'mobile' }))), JSON.stringify((f.emails ?? []).map((value) => ({ value, type: 'work' }))), f.company ?? null,
      ])
    ).rows[0].id as string;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Company points A'), ('Company points B') RETURNING id`)).rows.map((r) => r.id);
    [mia, raj, sue, zed] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x') RETURNING id`, ['mia', 'raj', 'sue', 'zed'].map((n) => `${n}.cpts${stamp}@example.com`))
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'member'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $6, 'owner')`, [mia, raj, sue, zed, tenant, other]);
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) SELECT $1, id, $2 FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'`, [tenant, mia]);
    const pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]')`, [pipeline]);
    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    contacts = new ContactsService(db, cf);
    companies = new CompaniesService(db, cf);
    search = new SearchService(db);
    history = new HistoryService(db);
    bin = new RecycleBinService(db);
    conversion = new LeadConversionService(db, { notify: vi.fn() } as any, cf);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[mia, raj, sue, zed]]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('keeps every phone and email, the first one as the primary, and drops repeats', async () => {
    const c = await add(mia, { name: 'Deccan Pumps', phones: [{ value: '022 2345 6789', type: 'work' }, { value: '98111 00055', type: 'mobile' }, { value: '+91 9811100055', type: 'work' }, { value: '1800 200 300', type: 'other' }], emails: ['Sales@Deccan.in', 'accounts@deccan.in', 'sales@deccan.in'] });
    expect(values(c.phones)).toEqual(['022 2345 6789', '98111 00055', '1800 200 300']);
    expect(c.phone).toBe('022 2345 6789');
    expect(values(c.emails).map((e: string) => e.toLowerCase())).toEqual(['sales@deccan.in', 'accounts@deccan.in']);
    expect(c.email.toLowerCase()).toBe('sales@deccan.in');
  });

  it('still takes a single phone: a new one replaces the primary, one already on the list moves to the front, an empty one hands over to the next', async () => {
    const c = await add(mia, { name: 'Old Caller', phone: '98222 00001' });
    expect(c.phones).toEqual([{ value: '98222 00001', type: 'work' }]);
    await edit(mia, c.id, { phones: [{ value: '98222 00001', type: 'work' }, { value: '98222 00002', type: 'mobile' }] });
    expect(values((await edit(mia, c.id, { phone: '98222 00003' })).phones)).toEqual(['98222 00003', '98222 00002']);
    const moved = await edit(mia, c.id, { phone: '+91 98222 00002' });
    expect(moved.phones).toEqual([{ value: '+91 98222 00002', type: 'mobile' }]);
    await edit(mia, c.id, { phones: ['98222 00004', '98222 00005'] });
    const next = await edit(mia, c.id, { phone: '' });
    expect([next.phone, values(next.phones)]).toEqual(['98222 00005', ['98222 00005']]);
    // Both sent at once: the list wins.
    const both = await edit(mia, c.id, { phone: '98222 00009', phones: ['98222 00006'] });
    expect(both.phone).toBe('98222 00006');
  });

  it('refuses words, a wrong email and more than ten entries, and says so', async () => {
    await expect(add(mia, { name: 'Bad 1', phones: ['call me'] })).rejects.toThrow(/Enter a phone number/);
    await expect(add(mia, { name: 'Bad 2', emails: ['not-an-email'] })).rejects.toThrow(/email/i);
    await expect(add(mia, { name: 'Bad 3', phones: Array.from({ length: 11 }, (_, i) => `98333000${10 + i}`) })).rejects.toThrow(/10/);
    expect((await admin.query(`SELECT count(*)::int AS n FROM companies WHERE tenant_id = $1 AND name LIKE 'Bad %'`, [tenant])).rows[0].n).toBe(0);
  });

  it('finds a company by any of its numbers, however they are typed, and by any of its emails', async () => {
    await add(mia, { name: 'Findable Mills', phones: ['98444 00001', '98444 00002', '1800 444 555'], emails: ['one@findable.in', 'two@findable.in'] });
    for (const text of ['9844400002', '98444 00002', '+91 98444-00002', '098444 00002', '1800444555', 'two@findable']) expect(await find(mia, text), text).toEqual(['Findable Mills']);
    const hits = await search.search(ctx(mia), '98444 00002');
    expect(hits.results.filter((h) => h.type === 'company').map((h) => h.title)).toEqual(['Findable Mills']);
    const picked = await as(mia, () => contacts.searchClients(tenant, 'two@findable.in'));
    expect(picked.companies.map((c: any) => [c.name, c.phone, c.email])).toEqual([['Findable Mills', '98444 00001', 'one@findable.in']]);
    // Digits inside a name or a GSTIN are not taken for a phone number.
    expect(await find(mia, 'Mills 98444')).toEqual([]);
  });

  it('does not find a number for another company or for someone who may not see the record, nor from the recycle bin', async () => {
    const c = await add(mia, { name: 'Quiet Works', phones: ['98555 00001', '98555 00002'] });
    await admin.query('UPDATE companies SET visible_to_all = false WHERE id = $1', [c.id]);
    expect(await find(zed, '9855500002', other)).toEqual([]);
    expect(await find(raj, '9855500002')).toEqual([]);
    expect(await find(mia, '9855500002')).toEqual(['Quiet Works']);
    await as(mia, () => companies.deleteCompany(tenant, c.id, mia));
    const keys = async () => (await admin.query('SELECT count(*)::int AS n FROM company_point_keys WHERE company_id = $1', [c.id])).rows[0].n;
    expect(await keys()).toBe(0);
    await as(mia, () => bin.restore(ctx(mia), true, [{ type: 'company', id: c.id }]));
    expect(await keys()).toBe(2);
  });

  it('writes the changes on the timeline in plain words', async () => {
    const c = await add(mia, { name: 'Storied Ltd', phones: ['98666 00001'], emails: ['a@storied.in'] });
    await edit(mia, c.id, { phones: ['98666 00001', '98666 00002'], emails: ['b@storied.in', 'c@storied.in'] });
    const text = JSON.stringify((await as(mia, () => history.list(ctx(mia), 'company', c.id))).lines);
    for (const part of ['Other phones', '98666 00002', 'Email', 'b@storied.in', 'Other emails', 'c@storied.in']) expect(text).toContain(part);
    expect(text).not.toContain('"value"');
  });

  describe('duplicate warnings check the whole company', () => {
    it('names a company the person may not see only by its owner', async () => {
      const c = await add(sue, { name: 'Secret Steel', phones: ['98777 00001', '98777 00002'], emails: ['hq@secret.in'] });
      await admin.query('UPDATE companies SET visible_to_all = false, owner_id = $2 WHERE id = $1', [c.id, sue]);
      for (const q of [{ name: 'secret steel' }, { phones: ['+91 9877700002'] }, { emails: ['HQ@secret.in'] }]) {
        const seen = await as(raj, () => companies.getDuplicates(tenant, q));
        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({ id: c.id, hidden: true, owner_id: sue, owner_name: `sue.cpts${stamp}@example.com`, phone: null, gstin: null, email: null });
        expect(JSON.stringify(seen)).not.toMatch(/Secret|98777|hq@/);
        expect((await as(mia, () => companies.getDuplicates(tenant, q)))[0]).toMatchObject({ name: 'Secret Steel' });
        expect(await as(zed, () => companies.getDuplicates(other, q), other)).toEqual([]);
      }
      expect(await as(raj, () => companies.getDuplicates(tenant, { name: 'secret steel' }, c.id))).toEqual([]);
    });

    it('does the same for a person', async () => {
      const p = await as(sue, () => contacts.createContact(tenant, { first_name: 'Hidden', last_name: 'Helen', phones: ['98888 00001', '98888 00002'], emails: ['helen@secret.in'] }, sue));
      await admin.query('UPDATE contacts SET visible_to_all = false, owner_id = $2 WHERE id = $1', [p.id, sue]);
      const seen = await as(raj, () => contacts.getDuplicates(tenant, { phones: ['9888800002'] }));
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({ id: p.id, hidden: true, owner_id: sue, email: null, phone: null });
      expect(JSON.stringify(seen)).not.toMatch(/Helen|98888|helen/);
      expect((await as(mia, () => contacts.getDuplicates(tenant, { emails: ['helen@secret.in'] })))[0]).toMatchObject({ first_name: 'Hidden' });
    });

    it('stops a conversion that would copy a record of someone else, and says who to ask', async () => {
      const id = await lead(raj, { name: 'Helen Again', phones: ['98888 00001'], company: 'Secret Steel' });
      const p = (await as(raj, () => conversion.preview(tenant, id, raj))) as any;
      expect(p.matches.contacts).toEqual([]);
      expect(p.matches.hidden.contacts[0]).toMatchObject({ hidden: true, owner_id: sue });
      expect(p.matches.hidden.companies[0]).toMatchObject({ hidden: true, owner_id: sue });
      const err = await as(raj, () => conversion.convertLead(ctx(raj), id, { create_company: true, company_name: 'Secret Steel' } as any)).catch((e) => e);
      expect(err.getStatus?.()).toBe(409);
      expect(err.getResponse().message).toContain(`sue.cpts${stamp}@example.com`);
      expect(JSON.stringify(err.getResponse())).not.toMatch(/Hidden|98888|helen@/);
      // Chosen on purpose, it goes through.
      await expect(as(raj, () => conversion.convertLead(ctx(raj), id, { skip_duplicate_check: true } as any))).resolves.toBeTruthy();
    });
  });

  it('keeps the lists right when the single phone is changed by something else that writes it, as a web form or a rule does', async () => {
    const c = await add(mia, { name: 'Formed Ltd', phones: ['98123 00001', '98123 00002'] });
    await admin.query("UPDATE companies SET phone = '98123 00003', email = 'New@formed.in' WHERE id = $1", [c.id]);
    const now = await as(mia, () => companies.getCompany(tenant, c.id));
    expect([values(now.phones), values(now.emails), now.email]).toEqual([['98123 00003', '98123 00002'], ['New@formed.in'], 'New@formed.in']);
    expect(await find(mia, '9812300003')).toEqual(['Formed Ltd']);
    expect(await find(mia, '9812300001')).toEqual([]);
  });

  it('offers the two lists in the form layout, the email in saved views, and the email in templates', async () => {
    const layouts = new FormLayoutsService(db);
    const answer = (await as(mia, () => layouts.get(ctx(mia), 'company'))) as any;
    expect(answer.fields.keys).toEqual(expect.arrayContaining(['phones', 'emails']));
    expect(answer.fields.keys).not.toContain('phone');
    const view = await new SavedViewsService(db).create(ctx(mia), { entity: 'companies', name: 'Mail list', columns: ['email', 'phone', 'nonsense'], filters: {} } as any);
    expect(view.columns).toEqual(['email', 'phone']);
    const c = await add(mia, { name: 'Lettered Ltd', emails: ['post@lettered.in'] });
    const templates = new EmailTemplatesService(db, new CustomFieldsService(db));
    const r = await templates.preview(ctx(mia), { name: 'T', record_type: 'company', subject: 'Hi', body: '{{client_email}}' }, 'company', c.id);
    expect(r.body).toBe('post@lettered.in');
  });

  it('gives the new company the phones and emails of the lead only when no person is made', async () => {
    const numbers = { phones: ['98999 00001', '98999 00002'], emails: ['x@firm.in'] };
    const get = async (name: string) => (await admin.query('SELECT phone, phones, email FROM companies WHERE tenant_id = $1 AND name = $2', [tenant, name])).rows[0];
    const alone = await lead(mia, { name: 'Firm Only', company: 'Lone Firm', ...numbers });
    await as(mia, () => conversion.convertLead(ctx(mia), alone, { create_contact: false, skip_duplicate_check: true } as any));
    const firm = await get('Lone Firm');
    expect([firm.phone, values(firm.phones), firm.email]).toEqual(['98999 00001', numbers.phones, 'x@firm.in']);
    const both = await lead(mia, { name: 'With Person', company: 'Peopled Firm', ...numbers });
    await as(mia, () => conversion.convertLead(ctx(mia), both, { skip_duplicate_check: true } as any));
    expect(await get('Peopled Firm')).toMatchObject({ phone: null, phones: [], email: null });
  });
});
