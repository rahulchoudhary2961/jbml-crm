import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { CompaniesService } from '../src/contacts/companies.service.js';
import { SavedViewsService } from '../src/views/saved-views.service.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * The contact and company lists (CRM-34), on the real database with row-level security and CRM roles on.
 * Mia is a Sales manager (reads everything); Raj and Sue are Employees (their own records).
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Contact and company lists', () => {
  let admin: Pool;
  let db: DatabaseService;
  let contacts: ContactsService, companies: CompaniesService, cf: CustomFieldsService, views: SavedViewsService;
  let tenant: string, other: string, ann: string, mia: string, raj: string, sue: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
  const ctx = (userId: string) => ({ tenantId: tenant, userId });
  const person = async (first: string, last: string, owner: string, o: { phone?: string; email?: string; company?: string; source?: string; title?: string; created?: string } = {}) =>
    (
      await admin.query(
        `INSERT INTO contacts (tenant_id, first_name, last_name, owner_id, phones, emails, company_id, source, title, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10::timestamptz, now())) RETURNING id`,
        [tenant, first, last, owner, JSON.stringify(o.phone ? [{ value: o.phone, type: 'mobile' }] : []), JSON.stringify(o.email ? [{ value: o.email, type: 'work' }] : []), o.company ?? null, o.source ?? null, o.title ?? null, o.created ?? null]
      )
    ).rows[0].id as string;
  const org = async (name: string, owner: string, o: { industry?: string; state?: string; gstin?: string } = {}) =>
    (await admin.query(`INSERT INTO companies (tenant_id, name, owner_id, industry, state_code, gstin) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [tenant, name, owner, o.industry ?? null, o.state ?? null, o.gstin ?? null])).rows[0].id as string;
  const people = async (userId: string, raw: Record<string, unknown> = {}) => (await as(userId, () => contacts.list(ctx(userId), raw, { take: 200 }))).contacts.map((c: { first_name: string }) => c.first_name);
  const orgs = async (userId: string, raw: Record<string, unknown> = {}) => (await as(userId, () => companies.list(ctx(userId), raw, { take: 200 }))).companies.map((c: { name: string }) => c.name);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Contacts List A'), ('Contacts List B') RETURNING id`)).rows.map((r) => r.id);
    [ann, mia, raj, sue] = (
      await admin.query(
        `INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x') RETURNING id`,
        ['ann', 'mia', 'raj', 'sue'].map((n) => `${n}.clist${stamp}@example.com`)
      )
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $5, 'member')`, [ann, mia, raj, sue, tenant]);
    const manager = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, manager, mia]);
    db = new DatabaseService();
    await db.onModuleInit();
    cf = new CustomFieldsService(db);
    contacts = new ContactsService(db, cf);
    companies = new CompaniesService(db, cf);
    views = new SavedViewsService(db);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, mia, raj, sue]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('searches, filters, sorts and pages people on the server', async () => {
    const acme = await org('Acme Traders', raj);
    await person('Priya', 'Shah', raj, { phone: '+919811100001', email: 'priya@acme.in', company: acme, source: 'Referral', title: 'Buyer', created: '2031-03-05T00:30:00+05:30' });
    await person('Anil', 'Rao', raj, { phone: '+919811100002', source: 'Web', created: '2031-03-09T10:00:00+05:30' });
    await person('Zed', 'Khan', sue, { email: 'zed@example.in', created: '2031-04-01T10:00:00+05:30' });
    expect(await people(mia, { sort: 'name' })).toEqual(['Anil', 'Priya', 'Zed']);
    // Search: a name, an email, the digits of a phone in any format, a company, a title.
    expect(await people(mia, { search: 'shah' })).toEqual(['Priya']);
    expect(await people(mia, { search: 'zed@' })).toEqual(['Zed']);
    expect(await people(mia, { search: '98111 00002' })).toEqual(['Anil']);
    expect(await people(mia, { search: 'acme' })).toEqual(['Priya']);
    expect(await people(mia, { search: 'buyer' })).toEqual(['Priya']);
    // Company, owner, source, and the created range in India days (Priya's 00:30 IST is 4 March in UTC).
    expect(await people(mia, { company_id: acme })).toEqual(['Priya']);
    expect(await people(mia, { company_id: 'none', sort: 'name' })).toEqual(['Anil', 'Zed']);
    expect(await people(mia, { owner: sue })).toEqual(['Zed']);
    expect(await people(mia, { source: 'Web' })).toEqual(['Anil']);
    expect(await people(mia, { from: '2031-03-05', to: '2031-03-05' })).toEqual(['Priya']);
    // Sorts, with the id as tiebreak.
    expect(await people(mia, { sort: 'created', dir: 'desc' })).toEqual(['Zed', 'Anil', 'Priya']);
    expect((await people(mia, { sort: 'company' }))[0]).toBe('Priya');
    // Employees see their own; another company sees none.
    expect((await people(raj, { sort: 'name' }))).toEqual(['Anil', 'Priya']);
    expect(await people(sue)).toEqual(['Zed']);
    expect((await db.query('SELECT id FROM contacts', [], { tenantId: other })).rows).toEqual([]);
    await expect(as(mia, () => contacts.list(ctx(mia), { sort: 'colour' }))).rejects.toBeInstanceOf(BadRequestException);
    await expect(as(mia, () => contacts.list(ctx(mia), { company_id: 'nope' }))).rejects.toBeInstanceOf(BadRequestException);
    await expect(as(mia, () => contacts.list(ctx(mia), { from: 'soon' }))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('pages a long list in a stable order with the real total', async () => {
    for (let i = 0; i < 120; i++) await person(`Page${String(i).padStart(3, '0')}`, 'Test', mia);
    const seen: string[] = [];
    let total = 0;
    for (let skip = 0; skip < 120; skip += 50) {
      const r = await as(mia, () => contacts.list(ctx(mia), { search: 'Page', sort: 'title' }, { skip, take: 50 }));
      total = r.total;
      seen.push(...r.contacts.map((c: { id: string }) => c.id));
    }
    expect(total).toBe(120);
    expect(new Set(seen).size).toBe(120);
    const past = await as(mia, () => contacts.list(ctx(mia), { search: 'Page' }, { skip: 900, take: 50 }));
    expect(past.total).toBe(120);
    expect(past.all_count).toBeGreaterThanOrEqual(123);
  });

  it('searches, filters, sorts and counts people for companies', async () => {
    const x = await org('Xylo Works', mia, { industry: 'Steel', state: '27', gstin: '27AAAAA0000A1Z5' });
    const y = await org('Yodel Foods', raj, { industry: 'Food', state: '29' });
    await person('Emp1', 'A', mia, { company: x });
    await person('Emp2', 'B', mia, { company: x });
    expect(await orgs(mia, { search: 'xylo' })).toEqual(['Xylo Works']);
    expect(await orgs(mia, { search: '27AAAAA' })).toEqual(['Xylo Works']);
    expect(await orgs(mia, { industry: 'Food' })).toEqual(['Yodel Foods']);
    expect(await orgs(mia, { state_code: '27' })).toEqual(['Xylo Works']);
    const byPeople = (await as(mia, () => companies.list(ctx(mia), { sort: 'people', dir: 'desc' }, { take: 10 }))).companies;
    expect(byPeople[0]).toMatchObject({ name: 'Xylo Works', contact_count: 2 });
    expect(await orgs(raj, {})).toEqual(expect.arrayContaining(['Yodel Foods', 'Acme Traders']));
    expect(await orgs(raj, {})).not.toContain('Xylo Works');
    void y;
  });

  it('sorts and filters people by a custom field', async () => {
    const field = await cf.create({ tenantId: tenant, userId: ann }, { entity: 'contact', label: 'Region', type: 'text' });
    const a = await person('RegA', 'T', mia);
    const b = await person('RegB', 'T', mia);
    await admin.query(`UPDATE contacts SET custom = jsonb_build_object($2::text, 'north') WHERE id = $1`, [a, field.code]);
    await admin.query(`UPDATE contacts SET custom = jsonb_build_object($2::text, 'south') WHERE id = $1`, [b, field.code]);
    expect(await people(mia, { [field.code]: 'o', search: 'Reg', sort: field.code })).toEqual(['RegA', 'RegB']);
    expect(await people(mia, { [field.code]: 'o', search: 'Reg', sort: field.code, dir: 'desc' })).toEqual(['RegB', 'RegA']);
    expect(await people(mia, { [field.code]: 'south' })).toEqual(['RegB']);
  });

  it('keeps a person or company out of exports when told to, and validates the flag', async () => {
    const created = await contacts.createContact(tenant, { first_name: 'Quiet', include_in_export: false }, mia);
    expect((await admin.query(`SELECT include_in_export FROM contacts WHERE id = $1`, [created.id])).rows[0].include_in_export).toBe(false);
    expect((await contacts.createContact(tenant, { first_name: 'Loud' }, mia)).include_in_export).toBe(true);
    await contacts.updateContact(tenant, created.id, { include_in_export: true }, mia);
    expect((await admin.query(`SELECT include_in_export FROM contacts WHERE id = $1`, [created.id])).rows[0].include_in_export).toBe(true);
    await expect(contacts.updateContact(tenant, created.id, { include_in_export: 'no' as any }, mia)).rejects.toThrow(/yes or no/);
    const c = await companies.createCompany(tenant, { name: 'Hush Ltd', include_in_export: false }, mia);
    expect(c.include_in_export).toBe(false);
    await expect(companies.updateCompany(tenant, c.id, { include_in_export: 1 as any }, mia)).rejects.toThrow(/yes or no/);
  });

  it('hands over or deletes many at once, only what the person may edit, and by filter', async () => {
    const mine = await Promise.all(['Bulk1', 'Bulk2', 'Bulk3'].map((n) => person(n, 'Q', raj)));
    const hers = await person('Bulk4', 'Q', sue);
    // Raj gives his three (and tries Sue's) to Mia: Sue's is not his to change, so it is named and left.
    const r = await as(raj, () => contacts.bulk(ctx(raj), { ids: [...mine, hers], action: 'assign', owner_id: mia }));
    expect(r.updated).toBe(3);
    expect(r.skipped.map((s) => s.id)).toEqual([hers]);
    expect((await admin.query(`SELECT owner_id FROM contacts WHERE id = ANY($1::uuid[]) ORDER BY first_name`, [[...mine, hers]])).rows.map((x) => x.owner_id)).toEqual([mia, mia, mia, sue]);
    // By filter: everything matching, for a role that may edit it all.
    const r2 = await as(mia, () => contacts.bulk(ctx(mia), { filter: { search: 'Bulk' }, action: 'assign', owner_id: raj }));
    expect(r2.updated).toBe(4);
    // Delete goes to the recycle bin and out of the list.
    const r3 = await as(mia, () => contacts.bulk(ctx(mia), { filter: { search: 'Bulk' }, action: 'delete' }));
    expect(r3.updated).toBe(4);
    expect(await people(mia, { search: 'Bulk' })).toEqual([]);
    expect((await admin.query(`SELECT count(*)::int AS n FROM contacts WHERE first_name LIKE 'Bulk%' AND deleted_at IS NOT NULL AND tenant_id = $1`, [tenant])).rows[0].n).toBe(4);
    // Bad input.
    await expect(as(mia, () => contacts.bulk(ctx(mia), { filter: { search: 'zzz-none' }, action: 'delete' }))).rejects.toThrow(/at least one/);
    await expect(as(mia, () => contacts.bulk(ctx(mia), { ids: [mine[0]], action: 'assign', owner_id: '00000000-0000-0000-0000-000000000000' }))).rejects.toThrow(/active/);
    await expect(as(mia, () => contacts.bulk(ctx(mia), { ids: [mine[0]], action: 'burn' }))).rejects.toThrow(/action must be/);
    // The same for companies: an Employee cannot delete what a role does not allow (Employees delete none of these).
    const co = await org('Bulk Co', raj);
    const rc = await as(mia, () => companies.bulk(ctx(mia), { ids: [co], action: 'assign', owner_id: sue }));
    expect(rc.updated).toBe(1);
    await expect(as(raj, () => companies.bulk(ctx(raj), { ids: [co], action: 'assign', owner_id: raj }))).resolves.toMatchObject({ updated: 0 });
    void ForbiddenException;
  });

  it('limits the client picker to what the person may see', async () => {
    await person('Pickable', 'Mine', raj);
    await person('Pickable', 'Hers', sue);
    const names = async (u: string) => (await as(u, () => contacts.searchClients(tenant, 'Pickable'))).contacts.map((c: { last_name: string }) => c.last_name).sort();
    expect(await names(raj)).toEqual(['Mine']);
    expect(await names(mia)).toEqual(['Hers', 'Mine']);
  });

  it('keeps saved views for contacts and companies', async () => {
    const v = await views.create(ctx(mia), { entity: 'contacts', name: 'Referrals', filters: { source: 'Referral', sort: 'name', owner: 'any', evil: 'x' }, columns: ['company', 'email', 'nonsense'], layout: 'list' });
    expect(v).toMatchObject({ entity: 'contacts', filters: { source: 'Referral', sort: 'name', owner: 'any' }, columns: ['company', 'email'] });
    const c = await views.create(ctx(mia), { entity: 'companies', name: 'Steel', filters: { industry: 'Steel' } });
    expect(c.filters).toEqual({ industry: 'Steel' });
    await expect(views.create(ctx(mia), { entity: 'vehicles', name: 'x' })).rejects.toThrow(/entity must be/);
  });
});
