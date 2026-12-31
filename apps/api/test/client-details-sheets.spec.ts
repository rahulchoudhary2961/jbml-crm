import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { DetailTemplatesService, type DetailTemplate } from '../src/crm-lists/detail-templates.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { CompaniesService } from '../src/contacts/companies.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { CompanyImportService } from '../src/contacts/company-import.service.js';
import { ExportsService } from '../src/exports/exports.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';
import { requestWho } from '../src/common/request-context.js';

/** Legal details (CRM-08) in exports, imports and lead conversion, on the real database with row-level security and roles on. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Client details in and out', () => {
  let admin: Pool, db: DatabaseService;
  let templates: DetailTemplatesService, contacts: ContactsService, companies: CompaniesService;
  let tenant: string, other: string, ann: string, raj: string, zed: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const named = async (name: string, t = tenant, who = ann) => (await as(who, () => templates.list(ctx(who, t)), t)).templates.find((x) => x.name === name) as DetailTemplate;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1, idleTimeoutMillis: 0 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name, state) VALUES ('Sheets A', '27'), ('Sheets B', '27') RETURNING id`)).rows.map((r) => r.id);
    [ann, raj, zed] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, ['ann', 'raj', 'zed'].map((n) => `${n}.sheets${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, raj, zed, tenant, other]);
    db = new DatabaseService();
    await db.onModuleInit();
    templates = new DetailTemplatesService(db);
    contacts = new ContactsService(db);
    companies = new CompaniesService(db);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, raj, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  const table = async (kind: string) => {
    const f = await as(ann, () => new ExportsService(db, new CustomFieldsService(db), null as any, null as any, contacts, companies, null as any).csv(ctx(ann), kind, {}));
    const [head, ...rows] = String((f as any).csv).replace(/^\uFEFF/, '').trim().split(/\r?\n/).map((l) => [...l.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => (m[1] ?? m[2] ?? '').replaceAll('""', '"')));
    return rows.map((r) => Object.fromEntries(head.map((k, i) => [k, r[i] ?? ''])));
  };
  /** What the import screen sends for a row of our own export. */
  const back = async (kind: 'contact' | 'company', row: Record<string, string>) => {
    const { sheet } = await as(ann, () => templates.list(ctx(ann)));
    const sets = [2, 3].flatMap((n) => sheet.set.map((c) => [`set:${n}:${c.code}`, row[`Details ${n}: ${c.label}`] ?? '']));
    return { kind_of_client: row[sheet.kind], ...Object.fromEntries(sheet[kind].map((c) => [`detail:${c.code}`, row[c.heading] ?? ''])), ...Object.fromEntries(sets) };
  };

  it('leaves the columns out of an export when nobody has details', async () => {
    await as(ann, () => contacts.createContact(tenant, { first_name: 'Plain' }, ann));
    expect(Object.keys((await table('contacts'))[0]).filter((k) => /Kind|Details|Other client/.test(k))).toEqual([]);
  });

  it('brings a contact’s and a company’s details out and in again, also when two templates have a field of one name', async () => {
    const one = await as(ann, () => templates.save(ctx(ann), null, { name: 'Trust', fields: [{ label: 'Deed no.' }] }));
    const two = await as(ann, () => templates.save(ctx(ann), null, { name: 'Society', fields: [{ label: 'Deed no.' }, { code: 'pan', label: 'PAN card' }] }));
    const sole = await named('Sole proprietor');
    await as(ann, () => contacts.createContact(tenant, { first_name: 'Meera', detail_template_id: sole.id, details: { gstin: '29AAPFU0939F1ZR', trade_name: 'Meera, "Silks"' } }, ann));
    await as(ann, () => contacts.createContact(tenant, { first_name: 'Soc', detail_template_id: two.id, details: { [two.fields[0].code]: 'S-2' } }, ann));
    await as(ann, () => contacts.createContact(tenant, { first_name: 'Tru', detail_template_id: one.id, details: { [one.fields[0].code]: 'T-1' } }, ann));
    const out = await table('contacts');
    const by = (n: string) => out.find((r) => r['First name'] === n)!;
    expect(by('Meera')).toMatchObject({ 'Kind of client': 'Sole proprietor', 'Details: GSTIN': '29AAPFU0939F1ZR', 'Details: Trade name': 'Meera, "Silks"' });
    const names = ['Meera', 'Soc', 'Tru'];
    const rows = await Promise.all(names.map(async (n) => ({ first_name: `${n}2`, ...(await back('contact', by(n))) })));
    expect(await as(ann, () => contacts.importContacts(tenant, { rows: rows as any }, ann))).toMatchObject({ created: 3, errors: [] });
    for (const n of names) {
      const r = (await admin.query('SELECT first_name, detail_template_id, details, state_code FROM contacts WHERE tenant_id = $1 AND first_name IN ($2, $3) ORDER BY first_name', [tenant, n, n + '2'])).rows;
      expect(r[1]).toEqual({ ...r[0], first_name: n + '2' });
    }
    const co = await named('Company or LLP');
    await as(ann, () => companies.createCompany(tenant, { name: 'Out Ltd', detail_template_id: co.id, details: { tan: 'MUMA12345B' }, detail_sets: [{ name: 'Goa', gstin: '30AAPFU0939F1Z8' }] }, ann));
    const c = (await table('companies')).find((r) => r.Company === 'Out Ltd')!;
    expect(c).toMatchObject({ 'Kind of client': 'Company or LLP', 'Details: TAN': 'MUMA12345B', 'Details 2: Set name': 'Goa', 'Details 2: Set GSTIN': '30AAPFU0939F1Z8', 'Details 2: Set state': 'Goa' });
    const imp = new CompanyImportService(db);
    const again = await back('company', c);
    expect(await as(ann, () => imp.importRows(ctx(ann), { rows: [{ name: 'In Ltd', ...again }] }))).toMatchObject({ created: 1, errors: [] });
    expect((await admin.query("SELECT detail_template_id, details FROM companies WHERE tenant_id = $1 AND name = 'In Ltd'", [tenant])).rows[0]).toEqual({ detail_template_id: co.id, details: { tan: 'MUMA12345B' } });
    // A branch's GSTIN is a company that is here already.
    expect((await as(ann, () => imp.importRows(ctx(ann), { rows: [{ name: 'Another name', gstin: '30AAPFU0939F1Z8' }] }))).skipped).toHaveLength(1);
  });

  it('brings a client’s further sets out and in again, for a company and a person, and names a wrong one', async () => {
    const co = await named('Company or LLP');
    const sets = [{ name: 'Delhi', gstin: '07AAPFU0939F1ZX', address: '1 MG Road, Mysuru', detail_template_id: co.id, details: { tan: 'MUMA12345B' }, is_default: true }, { name: 'No number', state_code: '24', pan: 'AAPFU0939F' }];
    await as(ann, () => companies.createCompany(tenant, { name: 'Many Ltd', detail_sets: sets }, ann));
    await as(ann, () => contacts.createContact(tenant, { first_name: 'Manu', detail_sets: sets }, ann));
    const plain = (list: any[]) => list.map(({ id, ...s }) => { expect(id).toMatch(/-/); return s; });
    const imp = new CompanyImportService(db);
    const firm = await back('company', (await table('companies')).find((r) => r.Company === 'Many Ltd')!);
    expect(await as(ann, () => imp.importRows(ctx(ann), { rows: [{ name: 'Many Two', ...firm }] }))).toMatchObject({ created: 1, errors: [] });
    const c = (await admin.query("SELECT name, detail_sets FROM companies WHERE tenant_id = $1 AND name LIKE 'Many %' ORDER BY name", [tenant])).rows;
    expect(c).toHaveLength(2);
    expect(plain(c[1].detail_sets)).toEqual(plain(c[0].detail_sets));
    expect(c[1].detail_sets[0]).toMatchObject({ gstin: '07AAPFU0939F1ZX', state_code: '07', address: '1 MG Road, Mysuru', details: { tan: 'MUMA12345B' }, is_default: true });
    const person = await back('contact', (await table('contacts')).find((r) => r['First name'] === 'Manu')!);
    expect(await as(ann, () => contacts.importContacts(tenant, { rows: [{ first_name: 'Manu2', ...person }] as any }, ann))).toMatchObject({ created: 1, errors: [] });
    const p = (await admin.query("SELECT detail_sets FROM contacts WHERE tenant_id = $1 AND first_name LIKE 'Manu%' ORDER BY first_name", [tenant])).rows;
    expect(plain(p[1].detail_sets)).toEqual(plain(p[0].detail_sets));
    const bad = await as(ann, () => imp.importRows(ctx(ann), { rows: [
      { name: 'Bad set', 'set:2:name': 'Goa', 'set:2:gstin': '30NOPE' }, { name: 'Bad yes', 'set:2:name': 'Goa', 'set:2:default': 'maybe' }, { name: 'Two', 'set:2:name': 'Goa', 'set:3:name': 'goa' }, { name: 'Unnamed', 'set:3:state': 'Goa' },
    ] }));
    expect(bad.errors.map((e) => e.row)).toEqual([2, 3, 4]);
    expect(bad.errors.map((e) => e.message).join()).toMatch(/Goa: .*GSTIN.*Yes or No.*two sets/);
    expect((await admin.query("SELECT detail_sets FROM companies WHERE tenant_id = $1 AND name = 'Unnamed'", [tenant])).rows[0].detail_sets[0]).toMatchObject({ name: 'Details 3', state_code: '30' });
  });

  it('names a row whose details are wrong and brings the rest in, choosing the kind that fits', async () => {
    const r = await as(ann, () => contacts.importContacts(tenant, { rows: [
      { first_name: 'BadPan', 'detail:pan': 'nope' }, { first_name: 'BadKind', kind_of_client: 'Martian' }, { first_name: 'NoRoom', kind_of_client: 'Individual', 'detail:udyam': 'UDYAM-MH-01-0001234' },
      { first_name: 'Fits', 'detail:udyam': 'udyam-mh-01-0001234', 'detail:pan': '-' }, { first_name: 'Nothing' },
    ] as any }, ann));
    expect(r.created).toBe(2);
    expect(r.errors.map((e: any) => e.row)).toEqual([2, 3, 4]);
    expect(r.errors.map((e: any) => e.message).join()).toMatch(/PAN.*Martian.*Udyam number is not one of the details of “Individual”/);
    const rows = (await admin.query("SELECT first_name, detail_template_id, details FROM contacts WHERE tenant_id = $1 AND first_name IN ('Fits', 'Nothing') ORDER BY 1", [tenant])).rows;
    expect(rows).toEqual([
      { first_name: 'Fits', detail_template_id: (await named('Sole proprietor')).id, details: { udyam: 'UDYAM-MH-01-0001234' } },
      { first_name: 'Nothing', detail_template_id: (await named('Individual')).id, details: {} },
    ]);
  });

  it('a converted lead gives its client the usual kind, and a GSTIN without a company to the person', async () => {
    const lead = async (extra: Record<string, string>) => (await admin.query(`INSERT INTO leads (tenant_id, name, gstin, company_name, status) VALUES ($1, 'Gita Rao', '29AAPFU0939F1ZR', $2, 'new') RETURNING id`, [tenant, extra.company ?? null])).rows[0].id;
    const conv = new LeadConversionService(db, { notify: async () => undefined } as any);
    const go = (id: string) => as(ann, () => (conv as any).convertLead(ctx(ann), id, { create_deal: false })) as Promise<any>;
    await go(await lead({}));
    const p = (await admin.query("SELECT detail_template_id, details, state_code FROM contacts WHERE tenant_id = $1 AND first_name = 'Gita'", [tenant])).rows;
    expect(p).toEqual([{ detail_template_id: (await named('Sole proprietor')).id, details: { gstin: '29AAPFU0939F1ZR' }, state_code: '29' }]);
    await go(await lead({ company: 'Rao Pvt Ltd' }));
    const c = (await admin.query("SELECT gstin, detail_template_id, details FROM companies WHERE tenant_id = $1 AND name = 'Rao Pvt Ltd'", [tenant])).rows[0];
    expect(c).toEqual({ gstin: '29AAPFU0939F1ZR', detail_template_id: (await named('Company or LLP')).id, details: {} });
  });
});
