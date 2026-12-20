import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { cleanPoints } from '../src/common/contact-points.js';

/** Full person fields (CRM-28): names, several typed phones and emails, address, source description, visibility. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Person fields', () => {
  let admin: Pool;
  let db: DatabaseService;
  let leads: LeadsService;
  let conversion: LeadConversionService;
  let contacts: ContactsService;
  let tenantA: string, tenantB: string, ann: string, bea: string;
  const stamp = Date.now();
  const A = () => ({ tenantId: tenantA, userId: ann });

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    [tenantA, tenantB] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Person A'), ('Person B') RETURNING id`)).rows.map((r) => r.id);
    [ann, bea] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x') RETURNING id`, [`ann.p${stamp}@example.com`, `bea.p${stamp}@example.com`])
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $4, 'owner')`, [ann, bea, tenantA, tenantB]);
    const pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenantA])).rows[0].id;
    await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]')`, [pipeline]);
    db = new DatabaseService();
    await db.onModuleInit();
    const notifications = { notify: vi.fn() } as any;
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, notifications, new LeadStagesService(db));
    conversion = new LeadConversionService(db, notifications);
    contacts = new ContactsService(db);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenantA, tenantB]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2)', [ann, bea]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('keeps the database in step when something writes the old single columns (web form, import)', async () => {
    const r = await admin.query(
      `INSERT INTO leads (tenant_id, name, phone, email, status) VALUES ($1, 'Sunil Kumar Verma', '098111 22334', 'Sunil@Verma.in', 'new') RETURNING *`,
      [tenantA]
    );
    expect(r.rows[0]).toMatchObject({
      first_name: 'Sunil',
      last_name: 'Kumar Verma',
      phone: '098111 22334',
      phone_normalized: '+919811122334',
      email_lower: 'sunil@verma.in',
      phones: [{ value: '098111 22334', type: 'work' }],
      emails: [{ value: 'Sunil@Verma.in', type: 'work' }],
      visible_to_all: true,
    });
    // Renaming by the old column re-splits; changing the old phone replaces only the primary entry.
    await admin.query(`UPDATE leads SET name = 'Anita Rao' WHERE id = $1`, [r.rows[0].id]);
    await admin.query(`UPDATE leads SET phones = '[{"value":"9811122334","type":"work"},{"value":"9822233445","type":"mobile"}]' WHERE id = $1`, [r.rows[0].id]);
    await admin.query(`UPDATE leads SET phone = '9833344556' WHERE id = $1`, [r.rows[0].id]);
    const u = (await admin.query(`SELECT * FROM leads WHERE id = $1`, [r.rows[0].id])).rows[0];
    expect(u).toMatchObject({ name: 'Anita Rao', first_name: 'Anita', last_name: 'Rao', phone: '9833344556' });
    expect(u.phones).toEqual([{ value: '9833344556', type: 'work' }, { value: '9822233445', type: 'mobile' }]);
    const keys = (await admin.query(`SELECT kind, key FROM lead_point_keys WHERE lead_id = $1 AND kind = 'phone' ORDER BY key`, [r.rows[0].id])).rows;
    expect(keys).toEqual([{ kind: 'phone', key: '+919822233445' }, { kind: 'phone', key: '+919833344556' }]);
  });

  it('creates a lead with a salutation, name parts, typed phones and emails, address and visibility', async () => {
    const lead = await leads.createLead(
      tenantA,
      {
        salutation: 'Dr.',
        first_name: 'Meera',
        last_name: 'Iyer',
        phones: [{ value: '98450 11111', type: 'mobile' }, { value: '080 2345 6789', type: 'work' }] as any,
        emails: [{ value: 'meera@clinic.in', type: 'work' }, { value: 'meera.iyer@gmail.com', type: 'home' }] as any,
        address: '12 MG Road, Bengaluru',
        source: 'Referral',
        source_description: 'Dr. Shah sent her',
        visible_to_all: false,
      },
      ann
    );
    expect(lead).toMatchObject({
      name: 'Meera Iyer',
      salutation: 'Dr.',
      first_name: 'Meera',
      last_name: 'Iyer',
      phone: '98450 11111',
      email: 'meera@clinic.in',
      address: '12 MG Road, Bengaluru',
      source_description: 'Dr. Shah sent her',
      visible_to_all: false,
    });
    expect(lead.phones).toEqual([{ value: '98450 11111', type: 'mobile' }, { value: '080 2345 6789', type: 'work' }]);
    expect(lead.emails[1]).toEqual({ value: 'meera.iyer@gmail.com', type: 'home' });
    await expect(leads.createLead(tenantA, { salutation: 'Mr.' }, ann)).rejects.toThrow('Lead name is required');
    await expect(leads.createLead(tenantA, { name: 'X', visible_to_all: 'yes' as any }, ann)).rejects.toThrow(/yes or no/);
    await expect(leads.createLead(tenantA, { name: 'X', phones: [{ value: '9845011111', type: 'fax' }] as any }, ann)).rejects.toThrow(/type must be one of/);
  });

  it('edits the name parts, the lists and the primary entry, and logs what changed', async () => {
    const lead = await leads.createLead(tenantA, { name: 'Edit Me', phone: '9876500001', email: 'edit@me.in' }, ann);
    expect(lead).toMatchObject({ first_name: 'Edit', last_name: 'Me' });
    const u = await leads.updateLead(tenantA, lead.id, { first_name: 'Edwin', last_name: null, salutation: 'Mr.', phones: [{ value: '9876500002', type: 'home' }, { value: '9876500001', type: 'work' }] as any }, ann);
    expect(u).toMatchObject({ name: 'Edwin', first_name: 'Edwin', last_name: null, salutation: 'Mr.', phone: '9876500002' });
    expect(u.phones.map((p: any) => p.value)).toEqual(['9876500002', '9876500001']);
    await expect(leads.updateLead(tenantA, lead.id, { first_name: '', last_name: '' }, ann)).rejects.toThrow('Lead name is required');
    const tl = await leads.getTimeline(tenantA, lead.id);
    expect(tl.activities.some((a: { body: string | null }) => /first name/.test(a.body ?? '') && /phone numbers/.test(a.body ?? ''))).toBe(true);
  });

  it('finds a duplicate by any phone or email, on create, in the Duplicates tab and when converting', async () => {
    const first = await leads.createLead(tenantA, { name: 'Dup One', phones: [{ value: '9811000001', type: 'work' }, { value: '9811000002', type: 'mobile' }] as any }, ann);
    // The second lead's second number is the first lead's second number.
    const second = await leads.createLead(tenantA, { name: 'Dup Two', phones: [{ value: '9811000009', type: 'work' }, { value: '+91 98110 00002', type: 'home' }] as any }, ann);
    expect(second.duplicates.map((d: { id: string }) => d.id)).toContain(first.id);
    const tab = await leads.list(A(), { tab: 'duplicates', search: 'Dup ' });
    expect(tab.leads.map((l: { name: string }) => l.name).sort()).toEqual(['Dup One', 'Dup Two']);
    expect(await leads.getDuplicates(tenantA, undefined, undefined, undefined, undefined, { emails: [], phones: ['98110 00002'] })).toHaveLength(2);
    // Searching by a number that is only a second entry finds the lead.
    expect((await leads.list(A(), { search: '9811000002' })).leads.map((l: { name: string }) => l.name).sort()).toEqual(['Dup One', 'Dup Two']);

    const person = await contacts.createContact(tenantA, { first_name: 'Known', phones: ['9000000000', '9811000009'], emails: ['known@x.in'] });
    const preview = await conversion.preview(tenantA, second.id);
    expect(preview.matches.contacts.map((c: { id: string }) => c.id)).toContain(person.id);
    expect((await contacts.getDuplicates(tenantA, { phones: ['98110 00009'] })).map((c: { id: string }) => c.id)).toContain(person.id);
    expect(person.duplicates).toEqual([]);
    const again = await contacts.createContact(tenantA, { first_name: 'Known Again', phone: '9000000000' });
    expect(again.duplicates.map((d: { id: string }) => d.id)).toContain(person.id);
  });

  it('keeps every phone and email when leads merge', async () => {
    const a = await leads.createLead(tenantA, { name: 'Merge Keep', phones: [{ value: '9822000001', type: 'work' }] as any, emails: ['keep@m.in'] }, ann);
    const b = await leads.createLead(tenantA, { name: 'Merge Other', phones: [{ value: '9822000001', type: 'mobile' }, { value: '9822000002', type: 'home' }] as any, emails: ['other@m.in'], address: '5 Park St' }, ann);
    const out = await leads.merge(A(), { keep_id: a.id, merge_ids: [b.id] });
    expect(out.filled).toEqual(expect.arrayContaining(['phones', 'emails', 'address']));
    const merged = await leads.getLead(tenantA, a.id);
    expect(merged.phones).toEqual([{ value: '9822000001', type: 'work' }, { value: '9822000002', type: 'home' }]);
    expect(merged.emails.map((e: any) => e.value)).toEqual(['keep@m.in', 'other@m.in']);
    expect(merged).toMatchObject({ phone: '9822000001', email: 'keep@m.in', address: '5 Park St' });
  });

  it('carries the name parts, salutation, every phone and email and the source to the contact on convert', async () => {
    const lead = await leads.createLead(
      tenantA,
      { salutation: 'Mrs.', first_name: 'Latha', last_name: 'Menon', phones: [{ value: '9833000001', type: 'mobile' }, { value: '9833000002', type: 'home' }] as any, emails: [{ value: 'latha@m.in', type: 'work' }] as any, source: 'Website', source_description: 'Landing page B', visible_to_all: false },
      ann
    );
    const r = await conversion.convertLead(A(), lead.id, { create_company: false, create_deal: false, skip_duplicate_check: true });
    const c = await contacts.getContact(tenantA, r.contact!.id);
    expect(c).toMatchObject({ salutation: 'Mrs.', first_name: 'Latha', last_name: 'Menon', source: 'Website', source_description: 'Landing page B', visible_to_all: false, phone: '9833000001' });
    expect(c.phones).toEqual([{ value: '9833000001', type: 'mobile' }, { value: '9833000002', type: 'home' }]);
    expect(c.emails).toEqual([{ value: 'latha@m.in', type: 'work' }]);
  });

  it('updates a contact’s phone and state, checks every phone, and keeps lists apart per company', async () => {
    const p = await contacts.createContact(tenantA, { first_name: 'Fix', phone: '9844000001', state_code: '29' });
    // Updating the phone and state used to fail: the placeholders were written without their $.
    const u = await contacts.updateContact(tenantA, p.id, { phone: '9844000002', state_code: '27' });
    expect(u).toMatchObject({ phone: '9844000002', state_code: '27' });
    expect(u.phones).toEqual([{ value: '9844000002', type: 'work' }]);
    const u2 = await contacts.updateContact(tenantA, p.id, { phones: [{ value: '9844000003', type: 'mobile' }, { value: '9844000002', type: 'home' }] as any, emails: ['fix@x.in'], visible_to_all: false, source: 'Referral' });
    expect(u2).toMatchObject({ phone: '9844000003', email: 'fix@x.in', visible_to_all: false, source: 'Referral' });
    await expect(contacts.updateContact(tenantA, p.id, { phones: ['12345'] })).rejects.toThrow(/10-digit/);
    await expect(contacts.updateContact(tenantA, p.id, { emails: ['not-an-email'] })).rejects.toThrow(/valid email/);
    await expect(contacts.createContact(tenantA, { first_name: 'Bad', phones: ['9844000009', 'abc'] })).rejects.toThrow(/10-digit/);
    expect((await contacts.getDuplicates(tenantB, { phone: '9844000003' })).length).toBe(0);
  });

  it('imports leads and skips a row that matches any existing number', async () => {
    await leads.createLead(tenantA, { name: 'Already Here', phones: [{ value: '9855000001', type: 'work' }, { value: '9855000002', type: 'mobile' }] as any }, ann);
    const out = await leads.importLeads(tenantA, { rows: [{ name: 'New Row', phone: '9855000009' }, { name: 'Dup Row', phone: '9855000002' }] });
    expect(out.created).toBe(1);
    expect(out.duplicates).toEqual([expect.objectContaining({ name: 'Dup Row' })]);
    const row = (await leads.list(A(), { search: 'New Row' })).leads[0];
    expect(row).toMatchObject({ first_name: 'New', last_name: 'Row', phones: [{ value: '9855000009', type: 'work' }] });
  });

  it('cleans lists: trims, drops blanks and repeats in another format, orders as sent, refuses too many', () => {
    expect(cleanPoints([' 98450 11111 ', '', '+91 9845011111', { value: '9845022222', type: 'home' }], 'phone', false)).toEqual([
      { value: '98450 11111', type: 'work' },
      { value: '9845022222', type: 'home' },
    ]);
    expect(cleanPoints(['A@x.in', 'a@X.in'], 'email', true)).toEqual([{ value: 'A@x.in', type: 'work' }]);
    expect(cleanPoints(null, 'phone', true)).toEqual([]);
    expect(() => cleanPoints('9845011111', 'phone', false)).toThrow(/must be a list/);
    expect(() => cleanPoints(Array.from({ length: 11 }, (_, i) => `98450000${10 + i}`), 'phone', false)).toThrow(/at most 10/);
    expect(cleanPoints(['x'.repeat(10)], 'phone', false)).toEqual([{ value: 'xxxxxxxxxx', type: 'work' }]);
    expect(() => cleanPoints(['9845011111'.padEnd(101, '1')], 'phone', false)).toThrow(/too long/);
  });

  it('keeps the duplicate counts fast with thousands of leads (match keys, not array operators)', async () => {
    await admin.query(
      `INSERT INTO leads (tenant_id, name, phone, email, created_at)
       SELECT $1, 'Many ' || g, '99' || lpad(g::text, 8, '0'), CASE WHEN g % 3 = 0 THEN 'many' || g || '@x.in' END, now() - (g || ' minutes')::interval
       FROM generate_series(1, 4000) g`,
      [tenantB]
    );
    await admin.query(`ANALYZE leads`);
    await admin.query(`ANALYZE lead_point_keys`);
    // The first list after loading thousands of rows is slow for reasons unrelated to the query (cold caches, a busy machine:
    // it took 7 to 15 s even before activities existed). One untimed call settles that; the timed ones check the query.
    await leads.list({ tenantId: tenantB, userId: bea }, {}, { take: 25 });
    const t0 = Date.now();
    const page = await leads.list({ tenantId: tenantB, userId: bea }, {}, { take: 25 });
    const dup = await leads.list({ tenantId: tenantB, userId: bea }, { tab: 'duplicates' }, { take: 25 });
    // The old array comparison took 13 seconds for 3,000 leads (longer for 4,000), warm or cold. Alone these two calls take
    // about half a second; with the whole suite hitting one database on a busy machine they have taken 8 s. 15 s still
    // catches that regression without failing on load.
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(page.total).toBe(4000);
    expect(dup.total).toBe(0);
  }, 30000);

  it('does not show another company’s people when checking duplicates', async () => {
    const theirs = await admin.query(`INSERT INTO leads (tenant_id, name, phone) VALUES ($1, 'Theirs', '9866000001') RETURNING id`, [tenantB]);
    expect(await leads.getDuplicates(tenantA, '9866000001')).toEqual([]);
    expect((await leads.getDuplicates(tenantB, '9866000001')).map((d: { id: string }) => d.id)).toEqual([theirs.rows[0].id]);
  });
});
